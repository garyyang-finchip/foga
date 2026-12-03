import { z } from "zod";
import { getAddress } from "ethers";
import { TEST_ONLY_BANNER } from "../core/fheif.js";
import {
  attestRelease,
  confidentialActs,
  confidentialAvailable,
  confidentialScopeMissing,
  executeOperation,
  keepProfile,
  nodeConfidentialContext,
  profileFact,
  profilePlan,
  recordProfile,
  reexecuteOperation,
} from "../node/confidential.js";
import { scopeStep } from "../node/inference.js";
import { ok, refused, type Gate } from "../node/policy.js";
import { derivedJobId, zJobId } from "./common.js";
import type { ActCapability, ActStep, ReadCapability } from "./types.js";

/**
 * ERC-8525 as capabilities (docs/confidential.md). The read is public: the profile the cell declares (test-only: it
 * protects nothing), whether its part through the account is open, and what it did. The owner declares the profile and
 * opens the `confidential` group (no scope: a cell that takes part in no confidential interaction holds none). The
 * operator carries out an admitted operation named to the account, runs one again to support a result, and attests a
 * release as a holder after the ledger says it still stands — each through the account, each refusing with nothing sent
 * when it should not proceed.
 */
const noWorld = (node: Parameters<typeof confidentialAvailable>[0]) => (confidentialAvailable(node) ? null : "this world has no ERC-8525 registry, ledger and grant authorizer (foga cell extend --covenants 8525 adds them where the chain has them)");
const zBytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "a 32-byte hex identifier");

export const confidential_status: ReadCapability = {
  name: "confidential_status",
  title: "Confidential interactions (ERC-8525)",
  description: "The crypto profile the cell declares under ERC-8525 — the ERC's test-only profile, which protects nothing and says so — whether its part through the account (executor, evidence, holder) is open, and what it did: operations carried out or reported failed, results re-executed, releases attested or refused after the ledger was asked again. The cell makes no confidentiality claim for objects of a test-only profile.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8525],
  input: z.object({}),
  output: z.object({ available: z.boolean(), meaning: z.string() }).passthrough(),
  async handler({ node }) {
    const meaning = `A cell takes part in a confidential interaction only under an ERC-8525 scope whose key context declares its crypto profile. The program's backend runs the test-only class: plain bits under the banner ${TEST_ONLY_BANNER} — it exercises every flow and protects nothing. A scope is opened by the parties of an interaction, never by a cell that takes part in none.`;
    const missing = noWorld(node);
    if (missing || !node.cell) return { available: false, meaning: missing ?? "the cell has not been born" };
    const k = node.kernel;
    const fact = profileFact(node);
    const onChain = fact ? await k.fheif.profileOf(fact.profileId) : null;
    const scope = await confidentialScopeMissing(node);
    const acts = confidentialActs(node);
    const count = (kind: string) => acts.filter((a) => a.kind === kind).length;
    return {
      available: true,
      meaning,
      registry: k.fheif.registryAddress,
      ledger: k.fheif.ledgerAddress,
      authorizer: k.fheif.authorizerAddress,
      profile: fact ? { ...fact, onChain: Boolean(onChain), warning: "TEST ONLY. NOT CONFIDENTIAL. Objects of this profile are plain bits." } : null,
      confidentialityClaimed: false,
      part: { open: scope.targets.length === 0, missing: scope.names },
      acts: { executed: count("executed"), failed: count("failed"), reexecuted: count("re-executed"), attested: count("attested"), refused: count("refused"), last: acts.slice(-5) },
    };
  },
};

export const confidential_profile: ActCapability = {
  name: "confidential_profile",
  title: "Declare the cell's crypto profile (ERC-8525)",
  description: "The owner declares the crypto profile the cell's backend runs — the ERC's test-only profile (plain bits; it protects nothing and says so) — found on the registry, or registered through the account when no one did (its id does not name its registrant, so it is never registered twice), and opens the operator's part through the account (the `confidential` group: a result, a failure report, evidence, a holder's attestation). No scope is opened: a cell that takes part in no confidential interaction holds none.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8525],
  input: z.object({ jobId: zJobId }),
  output: z.object({ profileId: z.string(), registrant: z.string(), registered: z.boolean(), scopeOpened: z.array(z.string()), steps: z.array(z.string()), txHashes: z.array(z.string()), jobId: z.string() }),
  async plan({ node }, input) {
    const missing = noWorld(node);
    if (missing) throw new Error(missing);
    const k = node.kernel;
    const account = getAddress(node.body.address);
    const uri = keepProfile(node);
    const plan = await profilePlan(k, uri);
    const scope = await confidentialScopeMissing(node);
    const known = profileFact(node);
    const steps: ActStep[] = [...(scope.targets.length ? [scopeStep(node, scope)] : []), ...(plan.call ? [{ name: plan.call.name, kind: "plain" as const, by: "owner" as const, route: "execute" as const, build: () => ({ target: plan.call!.target, value: 0n, data: plan.call!.data, label: plan.call!.label }) }] : [])];
    const gates: Gate[] = [];
    if (!steps.length && known && known.profileId === plan.profileId) gates.push(refused("policy", `the test-only profile ${plan.profileId.slice(0, 12)}… is declared and the account's part is open`));
    else gates.push(ok("policy", plan.call ? "the test-only profile registered through the account" : `the test-only profile ${plan.profileId.slice(0, 12)}… found on the registry (registered by ${plan.registered!.registrant})${scope.targets.length ? "; the account's part opened" : ""}`));
    const names = steps.map((s) => s.name);
    const jobId = input.jobId ?? derivedJobId("confidential-profile", { account, profileId: plan.profileId, steps: names });
    return {
      job: { id: jobId, kind: "confidential-admin", input: { account, profileId: plan.profileId, steps: names } },
      gates,
      valueWei: 0n,
      gasPerStep: 400_000n,
      steps,
      output: async (confirmed) => {
        const txs = confirmed.map((c) => c.txHash);
        const i = names.indexOf("fheif.profile");
        const after = await k.fheif.profileOf(plan.profileId);
        const fact = recordProfile(node, plan, after?.registrant ?? plan.registered?.registrant ?? account, i >= 0 ? txs[i] ?? null : null, uri, Math.floor(Date.now() / 1000));
        return { profileId: fact.profileId, registrant: fact.registrant, registered: Boolean(after), scopeOpened: names[0] === "scope" ? scope.names : [], steps: names, txHashes: txs, jobId };
      },
    };
  },
};

const actOutput = z.object({}).passthrough();

export const confidential_execute: ActCapability = {
  name: "confidential_execute",
  title: "Carry out an admitted operation (ERC-8525, test-only backend)",
  description: "The cell, through its account, carries out an admitted operation that names the account as its executor: the inputs fetched by their locators and checked against the commitments the ledger holds, the program run by the program's test-only backend (plain bits; it protects nothing), and the result submitted. An operation the backend cannot carry out — another evaluation class, an unknown program, an input that does not match its commitment — is reported as failed with the ERC's reason, never answered with a guess.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8525],
  input: z.object({ operationId: zBytes32.describe("the operation's identifier (the EIP-712 digest of its request)"), jobId: zJobId }),
  output: actOutput,
  async plan({ node, mode }, input) {
    const missing = noWorld(node);
    if (missing) throw new Error(missing);
    const op = await node.kernel.fheif.operationOf(input.operationId);
    const gates: Gate[] = [];
    if (!op) gates.push(refused("input", `operation ${input.operationId.slice(0, 10)}… is unknown`));
    else if (op.statusName !== "ADMITTED") gates.push(refused("input", `operation ${input.operationId.slice(0, 10)}… is ${op.statusName}`));
    else if (op.request.executor !== "0x0000000000000000000000000000000000000000" && getAddress(op.request.executor) !== getAddress(node.body.address)) gates.push(refused("input", `the operation names ${op.request.executor} as its executor`));
    else gates.push(ok("policy", `operation ${input.operationId.slice(0, 10)}…, executor ${getAddress(node.body.address)}`));
    const jobId = input.jobId ?? derivedJobId("confidential-execute", { operationId: input.operationId });
    return {
      job: { id: jobId, kind: "confidential", input: { operationId: input.operationId } },
      gates,
      valueWei: 0n,
      gasPerStep: 400_000n,
      steps: [],
      work: mode === "act" ? async () => executeOperation(nodeConfidentialContext(node, node.log), input.operationId, { key: jobId }) : undefined,
      output: async (_c, work) => ({ ...(work as object ?? { phase: "simulated" }), jobId }),
    };
  },
};

export const confidential_reexecute: ActCapability = {
  name: "confidential_reexecute",
  title: "Re-execute an operation and record the evidence (ERC-8525)",
  description: "The cell runs an operation's program again on its inputs (checked against their commitments) and compares the output bytes with the result that was submitted; when they agree it records, through its account, the evidence `operation-correct` by `re-execution` with its report. Evidence changes no state, and a result that does not agree records nothing.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8525],
  input: z.object({ operationId: zBytes32, jobId: zJobId }),
  output: actOutput,
  async plan({ node, mode }, input) {
    const missing = noWorld(node);
    if (missing) throw new Error(missing);
    const op = await node.kernel.fheif.operationOf(input.operationId);
    const gates: Gate[] = [];
    if (!op) gates.push(refused("input", `operation ${input.operationId.slice(0, 10)}… is unknown`));
    else if (!["RESULT_SUBMITTED", "ACCEPTED"].includes(op.statusName)) gates.push(refused("input", `operation ${input.operationId.slice(0, 10)}… is ${op.statusName}: there is no result to re-execute`));
    else if (getAddress(op.submittedBy) === getAddress(node.body.address)) gates.push(refused("policy", "the cell carried this operation out: a re-execution by the executor supports nothing"));
    else gates.push(ok("policy", `operation ${input.operationId.slice(0, 10)}…, submitted by ${op.submittedBy}`));
    const jobId = input.jobId ?? derivedJobId("confidential-reexecute", { operationId: input.operationId });
    return {
      job: { id: jobId, kind: "confidential", input: { operationId: input.operationId } },
      gates,
      valueWei: 0n,
      gasPerStep: 300_000n,
      steps: [],
      work: mode === "act" ? async () => reexecuteOperation(nodeConfidentialContext(node, node.log), input.operationId, { key: jobId }) : undefined,
      output: async (_c, work) => ({ ...(work as object ?? { phase: "simulated" }), jobId }),
    };
  },
};

export const confidential_attest: ActCapability = {
  name: "confidential_attest",
  title: "Attest a release as a holder (ERC-8525)",
  description: "The cell, a holder of the object's key epoch, asks the ledger whether the release still stands — the disclosure authorized, the scope active, the policy version current, the epoch usable, the time within the request, the requester and the audience still holding their capabilities — and attests through its account only then. A refusal sends nothing. The holder contributes only once the disclosure is RELEASED (ERC-8525 0.2.0): by the attestation that completes the quorum, or, for a holder that attested before the quorum was reached, by calling this again once it is. Under the test-only profile a release decrypts nothing; the record of what it made available says so.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8525],
  input: z.object({ disclosureId: zBytes32, jobId: zJobId }),
  output: actOutput,
  async plan({ node, mode }, input) {
    const missing = noWorld(node);
    if (missing) throw new Error(missing);
    const d = await node.kernel.fheif.disclosureOf(input.disclosureId);
    const gates: Gate[] = [];
    if (!d) gates.push(refused("input", `disclosure ${input.disclosureId.slice(0, 10)}… is unknown`));
    else gates.push(ok("policy", `disclosure ${input.disclosureId.slice(0, 10)}… (${d.statusName}); the release is checked again before the attestation`));
    // the disclosure's status is part of the job: a holder that attested before the quorum calls again once it is RELEASED, and contributes then
    const jobId = input.jobId ?? derivedJobId("confidential-attest", { disclosureId: input.disclosureId, holder: node.body.address, status: d?.statusName ?? "unknown" });
    return {
      job: { id: jobId, kind: "confidential", input: { disclosureId: input.disclosureId } },
      gates,
      valueWei: 0n,
      gasPerStep: 300_000n,
      steps: [],
      work: mode === "act" ? async () => attestRelease(nodeConfidentialContext(node, node.log), input.disclosureId, { key: jobId }) : undefined,
      output: async (_c, work) => ({ ...(work as object ?? { phase: "simulated" }), jobId }),
    };
  },
};

export const CONFIDENTIAL_CAPABILITIES = [confidential_status, confidential_profile, confidential_execute, confidential_reexecute, confidential_attest];
