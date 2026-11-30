import { getAddress } from "ethers";
import { z } from "zod";
import { accountSubjectRef, subjectKeyOf } from "../core/aaf.js";
import { explainAssessment, proceeds } from "../core/admission.js";
import {
  admissionAvailable,
  admissionDesignOf,
  admissionFact,
  admissionScopeMissing,
  admissionStateOf,
  admissionSteps,
  admissionUrl,
  assessDemander,
  denyEntryOf,
  denyStep,
  keepAdmissionDocuments,
  liftStep,
  recordAdmission,
} from "../node/admission.js";
import { ok, refused, type Gate } from "../node/policy.js";
import { derivedJobId, zAddress, zJobId } from "./common.js";
import type { ActCapability, ActStep, ReadCapability } from "./types.js";

/**
 * ERC-8507 as capabilities (docs/admission.md). The status and the check are public reads: what the cell's binding is, and
 * what the guard would decide for a demander — a demander can ask before it tenders. Setting the admission up, changing the
 * unidentified rule and writing the deny list are the owner's acts through the account; the gate itself is part of the
 * taking of a tender (tender_precheck, tender_submit) and sends nothing.
 */
const AssessmentSchema = z.object({
  outcome: z.string(),
  disposition: z.string(),
  reason: z.string(),
  standing: z.string(),
  allowSide: z.string(),
  denySide: z.string(),
  bindingVersion: z.number(),
  stateDigest: z.string(),
  findings: z.array(z.object({ listId: z.string(), polarity: z.number(), result: z.string(), reason: z.string(), revision: z.number() })),
});

function noAdmission(node: Parameters<ReadCapability["handler"]>[0]["node"]): string | null {
  if (!node.kernel.admission.available) return "this world has no ERC-8507 registry and guard (foga cell extend --covenants 8507 adds them where the chain has them)";
  if (!admissionAvailable(node)) return "this world has no FOGA identity evaluator (8507/FogaIdentityEvaluator): its maintainer adds it with foga world deploy --resume";
  return null;
}

export const admission_status: ReadCapability = {
  name: "admission_status",
  title: "Admission status (ERC-8507)",
  description: "Who the cell takes tenders from: its binding in the world's guard (version, configuration hash, whether it is the configuration the cell computes now), the two lists it names (the identified, answered by FOGA's identity evaluator; the owner's deny list) with their revisions, the rules (denied: refuse; identified: proceed; unidentified: proceed or refuse, the owner's choice) and the documents. Reads only.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8507],
  input: z.object({}),
  output: z
    .object({
      available: z.boolean(),
      meaning: z.string(),
      binding: z.object({ bindingId: z.string(), version: z.number(), configHash: z.string(), inStep: z.boolean(), retired: z.boolean() }).nullable(),
      lists: z.object({ allow: z.object({ listId: z.string(), revision: z.number() }).nullable(), deny: z.object({ listId: z.string(), revision: z.number() }).nullable() }).nullable(),
      rules: z.object({ denied: z.string(), identified: z.string(), unidentified: z.string(), undetermined: z.string() }).nullable(),
      documents: z.string().nullable(),
    })
    .passthrough(),
  async handler({ node }) {
    const meaning = "The guard decides from the lists' live states: a denied demander is refused, identified or not; an identified one (an ERC-8004 agent it owns, presented by its ERC-8434 anchor) proceeds; an unidentified one as the owner chose. The cell asks before every new commitment and sends nothing when it asks; tenders already taken are settled as agreed.";
    const missing = noAdmission(node);
    if (missing || !node.cell) return { available: false, meaning: missing ?? "the cell has not been born", binding: null, lists: null, rules: null, documents: null };
    const fact = admissionFact(node);
    const d = await admissionDesignOf(node);
    const b = await node.kernel.admission.bindingOf(d.bindingId);
    const list = async (id: string) => {
      const l = await node.kernel.admission.listOf(id);
      return l ? { listId: id, revision: l.revision } : null;
    };
    const strict = node.config.admission.unidentified === "refuse";
    return {
      available: true,
      meaning,
      binding: b ? { bindingId: d.bindingId, version: b.info.version, configHash: b.info.configHash, inStep: b.info.configHash.toLowerCase() === d.configHash.toLowerCase(), retired: b.info.retired } : null,
      lists: { allow: await list(d.allowListId), deny: await list(d.denyListId) },
      rules: { denied: "refuse", identified: "proceed", unidentified: strict ? "refuse" : "proceed", undetermined: strict ? "defer (not taken)" : "proceed" },
      documents: admissionUrl(node, ""),
      recorded: fact ? { bindingId: fact.bindingId, version: fact.version, unidentified: fact.unidentified } : null,
    };
  },
};

export const admission_check: ReadCapability = {
  name: "admission_check",
  title: "Would the cell take my tender? (ERC-8507)",
  description: "The guard's assessment of a demander under the cell's binding, as the cell makes it before taking a tender: the outcome (allow, deny, not-applicable, indeterminate), the disposition (proceed, refuse, defer), the reason, both sides and each list's finding. A view of the guard: nothing is recorded, nothing is sent.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8507],
  input: z.object({ demander: zAddress.describe("the account that would issue the tender") }),
  output: z.object({ demander: z.string(), gated: z.boolean(), proceeds: z.boolean(), summary: z.string(), assessment: AssessmentSchema.nullable() }),
  async handler({ node }, input) {
    const who = getAddress(input.demander);
    const missing = noAdmission(node);
    const fact = admissionFact(node);
    if (missing || !fact) return { demander: who, gated: false, proceeds: true, summary: missing ?? "the cell has no admission binding: it takes tenders without one (foga cell extend --covenants 8507)", assessment: null };
    const a = await assessDemander(node, who, fact.bindingId);
    return {
      demander: who,
      gated: true,
      proceeds: proceeds(a.disposition),
      summary: explainAssessment(a, who),
      assessment: { outcome: a.outcome, disposition: a.disposition, reason: a.reason, standing: a.standing, allowSide: a.allowSide, denySide: a.denySide, bindingVersion: a.bindingVersion, stateDigest: a.stateDigest, findings: a.findings.map((f) => ({ listId: f.listId, polarity: f.polarity, result: f.resultName, reason: f.reasonText, revision: f.revision })) },
    };
  },
};

export const admission_setup: ActCapability = {
  name: "admission_setup",
  title: "Set the cell's admission up (ERC-8507)",
  description: "The owner brings the cell's admission to where its configuration says, through the account: FOGA's identity criteria registered (once per world), the scope declared, the two lists created (the identified; the owner's deny list), the binding adopted — or amended when admission.unidentified changed. What is in place is not sent again; nothing to do is refused with the state found.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8507],
  input: z.object({ jobId: zJobId }),
  output: z.object({ bindingId: z.string(), version: z.number(), unidentified: z.string(), allowListId: z.string(), denyListId: z.string(), steps: z.array(z.string()), scopeOpened: z.array(z.string()), txHashes: z.array(z.string()), jobId: z.string() }),
  async plan({ node }, input) {
    const missingWorld = noAdmission(node);
    if (missingWorld) throw new Error(missingWorld);
    const cell = node.body;
    const d = await admissionDesignOf(node);
    const s = await admissionStateOf(node, d);
    const uris = keepAdmissionDocuments(node, d);
    const { steps: setup, notes } = admissionSteps(node, d, s, uris);
    const scope = await admissionScopeMissing(node);
    const gates: Gate[] = [];
    const names = [...(scope.targets.length && setup.length ? ["scope"] : []), ...setup.map((x) => x.name)];
    if (!setup.length) gates.push(refused("policy", `the cell's ERC-8507 admission is in place: ${notes.join("; ")}`));
    else gates.push(ok("policy", `${names.join(", ")}${notes.length ? `; ${notes.join("; ")}` : ""}`));
    const steps: ActStep[] = [];
    if (scope.targets.length && setup.length) steps.push({ name: "scope", kind: "plain", by: "owner", route: "direct", build: () => ({ target: cell.address, value: 0n, data: cell.iface.encodeFunctionData("setOperatorAllowedBatch", [scope.targets, scope.selectors, true]), label: `setOperatorAllowedBatch(${scope.names.join(", ")})` }) });
    steps.push(...setup);
    // the binding's version is part of the job: a second change of the rule is a second job, even back to an earlier configuration
    const jobId = input.jobId ?? derivedJobId("admission-setup", { account: cell.address, steps: names, configHash: d.configHash, version: s.binding?.version ?? 0 });
    return {
      job: { id: jobId, kind: "admission-admin", input: { account: cell.address, steps: names, configHash: d.configHash } },
      gates,
      valueWei: 0n,
      gasPerStep: 1_500_000n,
      steps,
      output: async (confirmed) => {
        const f = await recordAdmission(node, d, confirmed.filter((c, i) => steps[i]?.name !== "scope"));
        return { bindingId: f.bindingId, version: f.version, unidentified: f.unidentified, allowListId: f.allowListId, denyListId: f.denyListId, steps: names, scopeOpened: steps[0]?.name === "scope" ? scope.names : [], txHashes: confirmed.map((c) => c.txHash), jobId };
      },
    };
  },
};

export const admission_deny: ActCapability = {
  name: "admission_deny",
  title: "Deny a demander (ERC-8507)",
  description: "The owner bars a demander from the cell's tenders: an entry in the cell's deny list (by designation; optionally until a time, with a note behind it), written through the account. From the block that adds it the guard refuses the demander, identified or not; tenders the cell has taken already are settled as agreed.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8507],
  input: z.object({ demander: zAddress, until: z.coerce.number().int().min(0).optional().describe("unix seconds the denial ends (default: until lifted)"), note: z.string().max(400).optional().describe("why, kept as the entry's basis document"), jobId: zJobId }),
  output: z.object({ demander: z.string(), subjectKey: z.string(), denyListId: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const missingWorld = noAdmission(node);
    if (missingWorld) throw new Error(missingWorld);
    const fact = admissionFact(node);
    const who = getAddress(input.demander);
    const gates: Gate[] = [];
    if (!fact) gates.push(refused("policy", "the cell has no admission binding yet (foga cell owner admission_setup)"));
    let subjectKey = subjectKeyOf(accountSubjectRef(node.chainId, who));
    let serial = 0;
    if (fact) {
      const e = await denyEntryOf(node, fact, who);
      subjectKey = e.subjectKey;
      serial = e.entry.serial;
      if (e.active) gates.push(refused("input", `${who} is on the deny list already (entry ${e.entry.serial}, since ${e.entry.listedAt}${e.entry.validUntil ? `, until ${e.entry.validUntil}` : ""})`));
      else if (e.entry.statusName === "suspended") gates.push(refused("input", `${who} has a suspended entry; lift it first`));
      else if (getAddress(who) === getAddress(node.body.address)) gates.push(refused("input", "the cell does not deny itself"));
      else gates.push(ok("policy", `${who} enters the deny list${input.until ? ` until ${input.until}` : ""}`));
    }
    if (input.until && input.until <= (await node.now())) gates.push(refused("input", `until ${input.until} is not in the future`));
    // the entry's serial is part of the job: a denial after a lift is a new job
    const jobId = input.jobId ?? derivedJobId("admission-deny", { account: node.body.address, demander: who, until: input.until ?? 0, serial });
    return {
      job: { id: jobId, kind: "admission-admin", input: { deny: who, until: input.until ?? 0 } },
      gates,
      valueWei: 0n,
      gasPerStep: 600_000n,
      steps: fact ? [denyStep(node, fact, who, { until: input.until, note: input.note })] : [],
      output: (confirmed) => ({ demander: who, subjectKey, denyListId: fact?.denyListId ?? "", txHash: confirmed[0]?.txHash ?? "", jobId }),
    };
  },
};

export const admission_lift: ActCapability = {
  name: "admission_lift",
  title: "Lift a denial (ERC-8507)",
  description: "The owner revokes a demander's entry in the cell's deny list, through the account; from that block the guard decides for the demander as for anyone else.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8507],
  input: z.object({ demander: zAddress, jobId: zJobId }),
  output: z.object({ demander: z.string(), subjectKey: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const missingWorld = noAdmission(node);
    if (missingWorld) throw new Error(missingWorld);
    const fact = admissionFact(node);
    const who = getAddress(input.demander);
    const gates: Gate[] = [];
    let subjectKey = subjectKeyOf(accountSubjectRef(node.chainId, who));
    let can = false;
    let serial = 0;
    if (!fact) gates.push(refused("policy", "the cell has no admission binding (foga cell owner admission_setup)"));
    else {
      const e = await denyEntryOf(node, fact, who);
      subjectKey = e.subjectKey;
      serial = e.entry.serial;
      can = e.entry.statusName === "active" || e.entry.statusName === "suspended";
      if (!can) gates.push(refused("input", `${who} is not on the deny list (${e.entry.statusName})`));
      else gates.push(ok("policy", `${who}'s entry ${e.entry.serial} is revoked`));
    }
    const jobId = input.jobId ?? derivedJobId("admission-lift", { account: node.body.address, demander: who, key: subjectKey, serial });
    return {
      job: { id: jobId, kind: "admission-admin", input: { lift: who } },
      gates,
      valueWei: 0n,
      gasPerStep: 300_000n,
      steps: fact && can ? [liftStep(node, fact, subjectKey, who)] : [],
      output: (confirmed) => ({ demander: who, subjectKey, txHash: confirmed[0]?.txHash ?? "", jobId }),
    };
  },
};

export const ADMISSION_READS: ReadCapability[] = [admission_status, admission_check];
export const ADMISSION_ACTS: ActCapability[] = [admission_setup, admission_deny, admission_lift];
