import { concat, keccak256, toUtf8Bytes, type Contract, type ContractRunner } from "ethers";
import { eventArgs, type World } from "./world.js";

/**
 * ERC-8536 Swarm Task Recruitment (STR), as the world layer knows it (3.0.0; revision 3 since 4.0.0): the step ids of the reference
 * registry, its placement library, the ERC-8447 placement sink, the ERC-8414 task source and the ascending-bid
 * selection module, and the ERC-165 ids the upstream vectors publish. The per-round modules (a screening list, a
 * native bond) are configured by whoever opens a round and are not world contracts.
 */
export const STR = {
  placementLib: "8536/PlacementLib",
  registry: "8536/RecruitmentRegistry",
  adapter: "8536/SwarmPlacementAdapter",
  taskSource: "8536/TaskTenderSource",
  bidSelection: "8536/AscendingBidSelection",
} as const;

/**
 * As published in assets/erc-8536/vectors/interface-ids.json. Revision 3 (4.0.0) changed two of them: the registry's,
 * for `offerTerms`, the two-argument `reaffirm` and `termsOfferOf`, and the selection module's, for `snapshot`. A world
 * written under revision 2 keeps the earlier ids (0x79300075, 0x3372a1f4) in its legacy generation (docs/version-lock.md).
 */
export const STR_INTERFACE_IDS = {
  IRecruitmentRegistry: "0x3d678a22",
  IPlacementSink: "0x6840a6e6",
  IObligationSource: "0xd2c2a149",
  IScreeningModule: "0x02a549eb",
  ISelectionModule: "0x0ab56643",
  IBondModule: "0xfd390f1e",
} as const;

// ------------------------------------------------------------------------------------------------ the kernel's view


export const Mandate = { NONE: 0, DELEGATED: 1 } as const;
export const Intake = { BATCH: 0, ROLLING: 1 } as const;
export const SelectorKind = { ADDRESS: 0, MODULE: 1 } as const;
export const RoundStateName = ["NONE", "OPEN", "SELECTING", "DELIVERING", "CLOSED"] as const;
export const RoundOutcomeName = ["NONE", "FILLED", "PARTIAL", "UNFILLED", "CANCELLED"] as const;
export const ScreenName = ["PENDING", "PASS", "FAIL", "DEFERRED"] as const;
export const PlacementStateName = ["NONE", "ASSENTED", "SELECTED", "DELIVERED", "WITHDRAWN", "EXPIRED"] as const;
export const SelectionName = ["NONE", "RECOMMENDED", "WAITLISTED", "CONDITIONAL", "DELIVERABLE"] as const;
export const DeliveryKindName = ["NONE", "SEATED", "INCUMBENT"] as const;
export const DeliveryMethodName = ["NONE", "ADMIT", "SUBSTITUTE", "INCUMBENT"] as const;

/** An action reference: keccak256 of its UTF-8 name (Section 5, the action root's leaves). */
export function actionRefOf(name: string): string {
  return keccak256(toUtf8Bytes(name));
}

function pairSorted(a: string, b: string): string {
  return BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a]));
}

/** leaf = keccak256(abi.encodePacked(actionRef)); node = keccak256(sorted(a, b)); an odd node is carried up. */
export function actionLeaves(refs: string[]): string[] {
  return refs.map((r) => keccak256(r));
}

export function actionRoot(refs: string[]): string {
  let level = actionLeaves(refs);
  if (level.length === 0) throw new Error("an action root needs at least one action");
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? pairSorted(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0];
}

export function actionProof(refs: string[], index: number): string[] {
  const proof: string[] = [];
  let level = actionLeaves(refs);
  let i = index;
  while (level.length > 1) {
    const next: string[] = [];
    for (let j = 0; j < level.length; j += 2) {
      if (j + 1 < level.length) {
        if (j === i || j + 1 === i) proof.push(level[j === i ? j + 1 : j]);
        next.push(pairSorted(level[j], level[j + 1]));
      } else next.push(level[j]);
    }
    i = Math.floor(i / 2);
    level = next;
  }
  return proof;
}

/**
 * The actions a FOGA cell authorizes when it assents to a swarm's round (docs/recruitment.md): drafting a version of the
 * work and filing feedback in the swarm's coevolution session (ERC-8537), voting in its council (ERC-8436, which also
 * asks for the council's own rights), and submitting the work directly when the task's admission policy admits a seated
 * member. The node consults authorizedFor before each of them (D9).
 */
export const FOGA_ACTIONS = {
  candidate: "foga:coev/candidate",
  feedback: "foga:coev/feedback",
  vote: "foga:swarm/vote",
  submit: "foga:task/submit",
} as const;
export const FOGA_ACTION_LIST = [FOGA_ACTIONS.candidate, FOGA_ACTIONS.feedback, FOGA_ACTIONS.vote, FOGA_ACTIONS.submit];

export interface TaskRef {
  chainId: bigint | number;
  target: string;
  id: bigint;
  version: bigint | number;
  taskHash: string;
}

export interface RoleQuota {
  roleId: string;
  min: number;
  max: number;
}

export interface CallInput {
  task: TaskRef;
  source: string;
  mandate: number;
  mandateId: string;
  sink: string;
  swarmId: string;
  requirementHash: string;
  requirement: RoleQuota[];
  uri: string;
}

export interface RoundInput {
  policyHash: string;
  termsHash: string;
  intake: number;
  selectorKind: number;
  selector: string;
  screen: string;
  bond: string;
  observer: string;
  assentUntil: bigint | number;
  deliverUntil: bigint | number;
  cureWindow: bigint | number;
  phase: number;
  roles: RoleQuota[];
}

export interface AssentInput {
  roundId: string;
  roleId: string;
  termsHash: string;
  dataHash: string;
  actionRoot: string;
  bid: bigint;
  groupId: string;
  groupSize: number;
  expiresAt: bigint | number;
  revocable: boolean;
  charterHash: string;
  charterDeadline: bigint | number;
  charterSig: string;
}

export interface PlacementView {
  roundId: string;
  account: string;
  roleId: string;
  termsHash: string;
  dataHash: string;
  actionRoot: string;
  bid: bigint;
  state: string;
  selection: string;
  ruleRef: string;
  kind: string;
  method: string;
  seatEpoch: bigint;
  phase: number;
  deliveredAt: number;
  termsVersion: number;
  lapsedAt: number;
  lapseRef: string;
}

/** ERC-8536 Swarm Task Recruitment: mandates, calls, rounds, assents, selections, placement receipts, response duty. */
export class Recruitment {
  constructor(readonly world: World) {}

  /** Whether this world carries the recruitment registry, the placement adapter and the task source. */
  get available(): boolean {
    return this.world.has(STR.registry) && this.world.has(STR.adapter) && this.world.has(STR.taskSource);
  }

  get registryAddress(): string {
    return this.world.address(STR.registry);
  }
  get adapterAddress(): string {
    return this.world.address(STR.adapter);
  }
  get taskSourceAddress(): string {
    return this.world.address(STR.taskSource);
  }
  get bidSelectionAddress(): string {
    return this.world.address(STR.bidSelection);
  }

  registry(runner?: ContractRunner): Contract {
    return this.world.contract(STR.registry, runner);
  }
  adapter(runner?: ContractRunner): Contract {
    return this.world.contract(STR.adapter, runner);
  }

  // ---- calldata

  encodeRegisterMandate(task: TaskRef, recruiter: string, scopeHash: string, until: bigint | number): string {
    return this.registry().interface.encodeFunctionData("registerMandate", [task, this.taskSourceAddress, recruiter, scopeHash, until]);
  }
  encodeOpenCall(input: CallInput): string {
    return this.registry().interface.encodeFunctionData("openCall", [input]);
  }
  encodeOpenRound(callId: string, input: RoundInput): string {
    return this.registry().interface.encodeFunctionData("openRound", [callId, input]);
  }
  encodeAssent(input: AssentInput): string {
    return this.registry().interface.encodeFunctionData("assent", [input]);
  }
  encodeWithdraw(placementId: string): string {
    return this.registry().interface.encodeFunctionData("withdraw(bytes32)", [placementId]);
  }
  encodeCloseIntake(roundId: string): string {
    return this.registry().interface.encodeFunctionData("closeIntake", [roundId]);
  }
  encodeSelectByModule(roundId: string): string {
    return this.registry().interface.encodeFunctionData("selectByModule", [roundId]);
  }
  encodeDeliver(placementId: string): string {
    return this.registry().interface.encodeFunctionData("deliver", [placementId]);
  }
  encodeCloseRound(roundId: string): string {
    return this.registry().interface.encodeFunctionData("closeRound", [roundId]);
  }
  encodeReportLapse(placementId: string, dutyRef: string, evidenceRef: string): string {
    return this.registry().interface.encodeFunctionData("reportLapse", [placementId, dutyRef, evidenceRef]);
  }
  encodeCureLapse(placementId: string, evidenceRef: string): string {
    return this.registry().interface.encodeFunctionData("cureLapse", [placementId, evidenceRef]);
  }
  encodeSetCallAuthorization(swarmId: string, callId: string, phase: number, roleIds: string[], on: boolean): string {
    return this.adapter().interface.encodeFunctionData("setCallAuthorization", [swarmId, callId, phase, roleIds, on]);
  }

  mandateIdFromReceipt(receipt: any): string {
    return eventArgs(this.registry().interface, receipt, "MandateRegistered", this.registryAddress).mandateId;
  }
  callIdFromReceipt(receipt: any): string {
    return eventArgs(this.registry().interface, receipt, "CallOpened", this.registryAddress).callId;
  }
  roundIdFromReceipt(receipt: any): string {
    return eventArgs(this.registry().interface, receipt, "RoundOpened", this.registryAddress).roundId;
  }
  placementIdFromReceipt(receipt: any): string {
    return eventArgs(this.registry().interface, receipt, "Assented", this.registryAddress).placementId;
  }

  // ---- views

  async mandateIdOf(task: TaskRef, recruiter: string, scopeHash: string): Promise<string> {
    return this.registry().mandateIdOf(task, this.taskSourceAddress, recruiter, scopeHash);
  }
  async placementIdOf(roundId: string, account: string): Promise<string> {
    return this.registry().placementIdOf(roundId, account);
  }
  async round(roundId: string): Promise<{ callId: string; state: string; outcome: string; poolRoot: string; inputsRoot: string | null; rankRoot: string | null; assentCount: number; deliveredCount: number; phase: number; assentUntil: number; deliverUntil: number; termsHash: string; policyHash: string; observer: string; cureWindow: number }> {
    const r = await this.registry().getRound(roundId);
    // revision 3 (4.0.0): the selection module's inputs root taken at the freeze and the rank root of the order applied; a revision-2 round has neither
    return { callId: r.callId, state: RoundStateName[Number(r.state)], outcome: RoundOutcomeName[Number(r.outcome)], poolRoot: r.poolRoot, inputsRoot: r.inputsRoot ?? null, rankRoot: r.rankRoot ?? null, assentCount: Number(r.assentCount), deliveredCount: Number(r.deliveredCount), phase: Number(r.phase), assentUntil: Number(r.assentUntil), deliverUntil: Number(r.deliverUntil), termsHash: r.termsHash, policyHash: r.policyHash, observer: r.observer, cureWindow: Number(r.cureWindow) };
  }
  /** Revision 3 (4.0.0): whether the world's registry takes terms after delivery by offer and acceptance (`offerTerms`); a revision-2 registry lets the account `reaffirm` alone. */
  get termsByOffer(): boolean {
    return this.registry().interface.hasFunction("offerTerms");
  }
  async poolOf(roundId: string): Promise<string[]> {
    return [...(await this.registry().poolOf(roundId))];
  }
  async termsOfferOf(placementId: string): Promise<{ baseVersion: number; termsHash: string; actionRoot: string } | null> {
    if (!this.termsByOffer) return null;
    const o = await this.registry().termsOfferOf(placementId);
    return { baseVersion: Number(o.baseVersion), termsHash: o.termsHash, actionRoot: o.actionRoot };
  }
  encodeOfferTerms(placementId: string, baseVersion: number, termsHash: string, actionRoot: string): string {
    return this.registry().interface.encodeFunctionData("offerTerms", [placementId, baseVersion, termsHash, actionRoot]);
  }
  /** Revision 3's two-argument form on a revision-3 registry, revision 2's on an earlier one. */
  encodeReaffirm(placementId: string, baseVersion: number, termsHash: string, actionRoot: string): string {
    return this.termsByOffer ? this.registry().interface.encodeFunctionData("reaffirm", [placementId, baseVersion, termsHash, actionRoot]) : this.registry().interface.encodeFunctionData("reaffirm", [placementId, termsHash, actionRoot]);
  }
  async call(callId: string): Promise<{ recruiter: string; task: TaskRef; mandate: number; mandateId: string; sink: string; swarmId: string; roundCount: number; liveRound: string }> {
    const c = await this.registry().getCall(callId);
    return { recruiter: c.recruiter, task: { chainId: BigInt(c.task.chainId), target: c.task.target, id: BigInt(c.task.id), version: BigInt(c.task.version), taskHash: c.task.taskHash }, mandate: Number(c.mandate), mandateId: c.mandateId, sink: c.sink, swarmId: c.swarmId, roundCount: Number(c.roundCount), liveRound: c.liveRound };
  }
  async placement(placementId: string): Promise<PlacementView> {
    const p = await this.registry().getPlacement(placementId);
    return {
      roundId: p.roundId,
      account: p.account,
      roleId: p.roleId,
      termsHash: p.termsHash,
      dataHash: p.dataHash,
      actionRoot: p.actionRoot,
      bid: BigInt(p.bid),
      state: PlacementStateName[Number(p.state)],
      selection: SelectionName[Number(p.selection)],
      ruleRef: p.ruleRef,
      kind: DeliveryKindName[Number(p.kind)],
      method: DeliveryMethodName[Number(p.method)],
      seatEpoch: BigInt(p.seatEpoch),
      phase: Number(p.phase),
      deliveredAt: Number(p.deliveredAt),
      termsVersion: Number(p.termsVersion),
      lapsedAt: Number(p.lapsedAt),
      lapseRef: p.lapseRef,
    };
  }
  async authorizedFor(placementId: string, actionName: string, refs: string[] = FOGA_ACTION_LIST): Promise<{ authorized: boolean; termsVersion: number; charterCurrent: boolean }> {
    const i = refs.indexOf(actionName);
    const proof = i >= 0 ? actionProof(refs.map(actionRefOf), i) : [];
    const r = await this.registry().authorizedFor(placementId, actionRefOf(actionName), proof);
    return { authorized: Boolean(r[0]), termsVersion: Number(r[1]), charterCurrent: Boolean(r[2]) };
  }
  async seatHeld(placementId: string): Promise<boolean> {
    return this.registry().seatHeld(placementId);
  }
  async coverageMet(callId: string): Promise<{ met: boolean; missing: string[] }> {
    const r = await this.registry().coverageMet(callId);
    return { met: Boolean(r[0]), missing: Array.from(r[1] as string[]) };
  }
  async lapseStanding(placementId: string): Promise<boolean> {
    return this.registry().lapseStanding(placementId);
  }
  async deliveredOf(callId: string): Promise<string[]> {
    return Array.from((await this.registry().deliveredOf(callId)) as string[]);
  }
  async callAuthorized(swarmId: string, callId: string, phase: number, roleId: string): Promise<boolean> {
    return this.adapter().authorized(swarmId, callId, phase, roleId);
  }
}
