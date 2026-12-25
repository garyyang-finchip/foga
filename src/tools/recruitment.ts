import { getAddress } from "ethers";
import { z } from "zod";
import { accountRef, keccakJcs } from "../core/canonical.js";
import { FOGA_ACTION_LIST, actionRefOf, actionRoot } from "../core/str.js";
import { MemberStatusName, roleId as roleIdOf } from "../core/swarm.js";
import { keepCoevolutionDocument, loadDocument, placementsOf, recordPlacement, taskOf, type PlacementFact } from "../node/coevolution.js";
import { ok, refused, safetyGate, type Gate } from "../node/policy.js";
import { derivedJobId, zJobId } from "./common.js";
import type { ActCapability, ActStep, ReadCapability } from "./types.js";

/**
 * ERC-8536 as capabilities, the member's side (docs/recruitment.md). The status is a public read: the cell's placements, what
 * each authorizes, its response duty. The assent is the operator's act through the account (D8): the bonded declaration
 * the role's eligibility asks for when it has none, the application to the swarm under the charter that stands, then the
 * assent to the round's terms — the terms document checked against the round's commitment first — with the root of FOGA's
 * four actions. A withdrawal is the operator's act while the placement is not delivered. The recruiter's acts (mandates,
 * calls, rounds, delivery, the response duty) are not part of the node's catalog in 3.0.0.
 */
const zBytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "a bytes32");

export const str_status: ReadCapability = {
  name: "str_status",
  title: "The cell's placements (ERC-8536)",
  description: "Every placement the cell assented to: the round and its state, the swarm and the task version, the role, the terms it accepted (and where they are kept), the placement's state and receipt, what the seat authorizes for each of FOGA's actions (candidate, feedback, vote, submit; with the terms version and whether the swarm's charter is still the one assented to), and the response duty (an open lapse, a standing one).",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8536, 8447],
  input: z.object({}),
  output: z
    .object({
      available: z.boolean(),
      meaning: z.string(),
      actions: z.array(z.string()),
      placements: z.array(z.record(z.string(), z.unknown())),
    })
    .passthrough(),
  async handler({ node }) {
    const meaning = "A placement is the cell's assent to a round's terms and, once delivered, its seat in the swarm; it authorizes exactly the actions whose root the cell assented with, at the terms version it holds. Not accepting new terms after the task or the charter changed is never leaving: a new action simply needs an authorization that covers it, and new terms are offered by the recruiter and accepted by the cell (revision 3), never set by one side.";
    const k = node.kernel;
    if (!k.str.available || !node.cell) return { available: false, meaning: k.str.available ? "the cell has not been born" : "this world has no ERC-8536 registry (foga cell extend --covenants 8536 adds it where the chain has it)", actions: [...FOGA_ACTION_LIST], placements: [] };
    const out: Record<string, unknown>[] = [];
    for (const p of Object.values(placementsOf(node))) {
      const [view, round] = await Promise.all([k.str.placement(p.placementId), k.str.round(p.roundId)]);
      const delivered = view.state === "DELIVERED";
      const seat = delivered ? Object.fromEntries(await Promise.all(FOGA_ACTION_LIST.map(async (a) => [a, await k.str.authorizedFor(p.placementId, a)] as const))) : null;
      const standing = view.lapsedAt ? await k.str.lapseStanding(p.placementId) : false;
      out.push({ placementId: p.placementId, round: { roundId: p.roundId, state: round.state, outcome: round.outcome, assentUntil: round.assentUntil, deliverUntil: round.deliverUntil }, swarmId: p.swarmId, task: p.task, role: p.role, termsHash: p.termsHash, terms: p.termsURI.startsWith("data:") ? "kept by the node" : p.termsURI, state: view.state, selection: view.selection, receipt: delivered ? { kind: view.kind, method: view.method, seatEpoch: view.seatEpoch.toString(), phase: view.phase, termsVersion: view.termsVersion, deliveredAt: view.deliveredAt } : null, seat, duty: { lapse: view.lapsedAt ? { since: view.lapsedAt, ref: view.lapseRef, standing } : null } });
    }
    return { available: true, meaning, actions: [...FOGA_ACTION_LIST], placements: out };
  },
};

export const str_assent: ActCapability = {
  name: "str_assent",
  title: "Assent to a recruitment round (ERC-8536)",
  description: "The operator, through the account (no signature stands for it): when the role's eligibility asks for a bonded ERC-8004 declaration for the swarm and the cell has none, the declaration with the module's bond; the application to the swarm under its current charter (unless the cell is already a candidate or a member); then the assent to the round's terms with the root of FOGA's four actions (candidate, feedback, vote, submit) and the bid given. The terms document is required and must hash to the round's termsHash: the cell assents only to terms it holds. Refused when the round is not open for assents, the role is not in the round, or the cell assented already.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8536, 8447],
  input: z.object({
    round: zBytes32.describe("the round id"),
    role: z.string().min(1).describe("the role: its name (author) or its id (bytes32)"),
    bid: z.string().regex(/^\d+$/).describe("the bid, in the round's units"),
    terms: z.string().min(1).describe("the round's terms document: inline JSON, an http(s) URL, a data: URI or a file"),
    claim: z.string().max(400).optional().describe("what the cell says it brings (committed as the assent's data)"),
    revocable: z.coerce.boolean().default(true),
    jobId: zJobId,
  }),
  output: z.object({ placementId: z.string(), roundId: z.string(), swarmId: z.string(), roleId: z.string(), declared: z.boolean(), applied: z.boolean(), actionRoot: z.string(), txHashes: z.array(z.string()), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.str.available) throw new Error("this world has no ERC-8536 registry: foga cell extend --covenants 8536 adds it to the cell's world file when the chain has it");
    const cell = node.body;
    const account = getAddress(cell.address);
    const gates: Gate[] = [];
    const roleId = /^0x[0-9a-fA-F]{64}$/.test(input.role) ? input.role : roleIdOf(input.role);
    const round = await k.str.round(input.round);
    const call = round.callId !== "0x" + "00".repeat(32) ? await k.str.call(round.callId) : null;
    const now = await node.now();
    if (!call) gates.push(refused("input", `round ${input.round} does not exist`));
    else {
      if (round.state !== "OPEN") gates.push(refused("policy", `round ${input.round.slice(0, 10)}… is ${round.state}, not open for assents`));
      else if (now > round.assentUntil) gates.push(refused("policy", `assents closed at ${new Date(round.assentUntil * 1000).toISOString()}`));
      if (getAddress(call.sink) !== getAddress(k.str.adapterAddress)) gates.push(refused("policy", `the call seats into ${call.sink}, not the world's swarm placement adapter: this node takes seats in ERC-8447 swarms alone`));
    }
    const pid = await k.str.placementIdOf(input.round, account);
    const before = await k.str.placement(pid);
    if (!["NONE", "WITHDRAWN", "EXPIRED"].includes(before.state)) gates.push(refused("policy", `the cell assented to this round already (placement ${pid.slice(0, 10)}…, ${before.state})`));
    // the terms the cell assents to: held, and the round's
    let terms: unknown = null;
    try {
      terms = await loadDocument(input.terms);
    } catch (e) {
      gates.push(refused("input", `the terms document could not be read: ${(e as Error).message}`));
    }
    const termsHash = terms !== null ? keccakJcs(terms) : null;
    if (termsHash && termsHash.toLowerCase() !== round.termsHash.toLowerCase()) gates.push(refused("input", `the terms document hashes to ${termsHash}; the round commits to ${round.termsHash}: the cell assents only to the terms it holds`));
    // the swarm: the charter that stands, the cell's membership, the role's eligibility
    const swarmId = call?.swarmId ?? "0x" + "00".repeat(32);
    const swarm = call ? await k.swarms.getSwarm(swarmId) : null;
    const member = call ? await k.swarms.memberStatus(swarmId, account) : null;
    const apply = member ? ["NONE", "EXITED"].includes(member.statusName) : false;
    if (member && member.statusName === "SUSPENDED") gates.push(refused("policy", "the cell is suspended in this swarm"));
    let declare: { module: string; bond: bigint } | null = null;
    if (call && k.world.has("8447/ERC8004Eligibility")) {
      const spec = await k.swarms.contract().roleSpecOf(swarmId, roleId).catch(() => null);
      const module = spec ? getAddress(spec.eligibility) : null;
      const e8004 = getAddress(k.world.address("8447/ERC8004Eligibility"));
      let needs = module === e8004;
      if (module && !needs && module !== "0x0000000000000000000000000000000000000000") {
        const composite = k.world.at("swarm-ai-framework:CompositeEligibility", module);
        const n = Number(await composite.moduleCount().catch(() => 0n));
        for (let i = 0; i < n && !needs; i++) if (getAddress(await composite.modules(i)) === e8004) needs = true;
      }
      if (needs) {
        const elig = k.world.contract("8447/ERC8004Eligibility");
        const d = await elig.declarationOf(swarmId, account);
        if (!d.declared) {
          if (!node.config.identity.agentId) gates.push(refused("policy", "the role asks for an ERC-8004 declaration and the cell has no agent id"));
          declare = { module: e8004, bond: BigInt(await elig.bond()) };
        }
      }
    }
    const [aidState, status] = await Promise.all([k.aid.stateName(account), cell.status()]);
    gates.push(safetyGate(aidState, status, apply ? "commitment" : "plain"));
    if (declare) {
      const balance = await cell.balance();
      if (balance < declare.bond) gates.push(refused("budget", `the declaration's bond is ${declare.bond} wei; the account holds ${balance}`));
    }
    const refs = FOGA_ACTION_LIST.map(actionRefOf);
    const root = actionRoot(refs);
    const expiresAt = round.deliverUntil + 86_400;
    const agent = node.config.identity.agentId ?? null;
    const assentInput = { roundId: input.round, roleId, termsHash: round.termsHash, dataHash: keccakJcs({ kind: "application", cell: accountRef(node.chainId, account), agent, claim: input.claim ?? "takes part under the round's terms" }), actionRoot: root, bid: BigInt(input.bid), groupId: "0x" + "00".repeat(32), groupSize: 0, expiresAt, revocable: input.revocable, charterHash: "0x" + "00".repeat(32), charterDeadline: 0, charterSig: "0x" };
    if (!gates.some((g) => !g.ok)) gates.push(ok("policy", `${declare ? `declare for the swarm (bond ${declare.bond} wei), ` : ""}${apply ? "apply under the current charter, " : ""}assent to round ${input.round.slice(0, 10)}… as ${input.role} with bid ${input.bid}, authorizing ${FOGA_ACTION_LIST.length} actions (root ${root.slice(0, 10)}…)`));
    const jobId = input.jobId ?? derivedJobId("str-assent", { round: input.round, account, roleId, bid: input.bid });
    const steps: ActStep[] = [];
    if (declare) steps.push({ name: "declare", kind: "plain", build: () => ({ target: declare!.module, value: declare!.bond, data: k.world.contract("8447/ERC8004Eligibility").interface.encodeFunctionData("declareAgent", [swarmId, BigInt(agent!)]), label: `declareAgent(${swarmId.slice(0, 10)}…, agent ${agent}) with ${declare!.bond} wei` }) });
    if (apply) steps.push({ name: "apply", kind: "commitment", build: () => ({ target: k.swarms.address, value: 0n, data: k.swarms.contract().interface.encodeFunctionData("applyToJoin", [swarmId, roleId, swarm!.charterHash]), label: `applyToJoin(${swarmId.slice(0, 10)}…, ${input.role}, charter ${swarm!.charterHash.slice(0, 10)}…)` }) });
    steps.push({ name: "assent", kind: "plain", build: () => ({ target: k.str.registryAddress, value: 0n, data: k.str.encodeAssent(assentInput), label: `assent(${input.round.slice(0, 10)}…, ${input.role}, bid ${input.bid})` }) });
    return {
      job: { id: jobId, kind: "recruitment", input: { assent: input.round, roleId, bid: input.bid } },
      gates,
      valueWei: declare?.bond ?? 0n,
      gasPerStep: 600_000n,
      steps: gates.some((g) => !g.ok) ? [] : steps,
      output: (confirmed) => {
        const assented = confirmed.find((c) => c.key.endsWith(":assent"));
        const placementId = assented ? k.str.placementIdFromReceipt(assented.receipt) : pid;
        if (assented && call) {
          const termsURI = keepCoevolutionDocument(node, `terms/${round.termsHash.toLowerCase()}.json`, terms);
          const fact: PlacementFact = { placementId, roundId: input.round, callId: round.callId, swarmId, roleId, role: input.role, task: taskOf(call.task), termsHash: round.termsHash, termsURI, actionRoot: root, bid: input.bid, declared: Boolean(declare), applied: apply, txHash: assented.txHash, at: new Date().toISOString() };
          recordPlacement(node, fact);
        }
        return { placementId, roundId: input.round, swarmId, roleId, declared: Boolean(declare), applied: apply, actionRoot: root, txHashes: confirmed.map((c) => c.txHash), jobId };
      },
    };
  },
};

export const str_withdraw: ActCapability = {
  name: "str_withdraw",
  title: "Withdraw an assent (ERC-8536)",
  description: "The operator withdraws the cell's assent through the account, while the placement is assented or selected and not delivered (a revocable assent; the registry decides). A delivered seat is left by leaving the swarm, not here.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8536],
  input: z.object({ placement: zBytes32, jobId: zJobId }),
  output: z.object({ placementId: z.string(), state: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.str.available) throw new Error("this world has no ERC-8536 registry");
    const cell = node.body;
    const gates: Gate[] = [];
    const p = await k.str.placement(input.placement);
    if (getAddress(p.account) !== getAddress(cell.address)) gates.push(refused("input", `placement ${input.placement.slice(0, 10)}… is not this cell's`));
    else if (!["ASSENTED", "SELECTED"].includes(p.state)) gates.push(refused("policy", `placement ${input.placement.slice(0, 10)}… is ${p.state}: only an assent that is not delivered is withdrawn`));
    else gates.push(ok("policy", `withdraw the assent of placement ${input.placement.slice(0, 10)}… (${p.state})`));
    const jobId = input.jobId ?? derivedJobId("str-withdraw", { placement: input.placement });
    return {
      job: { id: jobId, kind: "recruitment", input: { withdraw: input.placement } },
      gates,
      valueWei: 0n,
      steps: gates.some((g) => !g.ok) ? [] : [{ name: "withdraw", kind: "derisk", build: () => ({ target: k.str.registryAddress, value: 0n, data: k.str.encodeWithdraw(input.placement), label: `withdraw(${input.placement.slice(0, 10)}…)` }) }],
      output: async (confirmed) => ({ placementId: input.placement, state: (await k.str.placement(input.placement)).state, txHash: confirmed[0]?.txHash ?? "", jobId }),
    };
  },
};

export const RECRUITMENT_CAPABILITIES = [str_status, str_assent, str_withdraw];

export { MemberStatusName };
