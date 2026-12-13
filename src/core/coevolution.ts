import { AbiCoder, keccak256, toUtf8Bytes, type Contract, type ContractRunner } from "ethers";
import { keccakJcs } from "./canonical.js";
import { eventArgs, type World } from "./world.js";

/**
 * ERC-8537 Agent Coevolution, as the world layer knows it (3.0.0): the step ids of the reference registry — a
 * router over four modules sharing one storage layout — and the ERC-165 id the upstream vectors publish. The
 * registry holds records only: no selection logic, no funds.
 */
export const COEV = {
  session: "8537/SessionModule",
  candidate: "8537/CandidateModule",
  statement: "8537/StatementModule",
  view: "8537/ViewModule",
  registry: "8537/AgentCoevolutionRegistry",
} as const;

/**
 * As published in assets/erc-8537/vectors/vectors.json: 0.3.0 changed the interface (the session's minimum intake,
 * the intake close filed as a statement, `intakeClosedAt`), so a registry deployed by 3.0.x answers the earlier id,
 * `0xeab0a16a`, which artifacts/legacy.json records with the 0.2.0 artifacts (generation 2026-12-08).
 */
export const COEV_INTERFACE_IDS = {
  IAgentCoevolution: "0x60892142",
} as const;

/**
 * The router answers the interface through its fallback: FOGA reads and writes it with the interface's ABI, as of the
 * generation the world's registry entry was written under (3.1.0: a world written by 3.0.x keeps 0.2.0).
 */
export const COEV_INTERFACE_KEY = "agent-coevolution:IAgentCoevolution";

export const COEV_ROLES = { HOST: 1, PROPOSE: 2, REVIEW: 4, SELECT: 8, INTAKE: 16, OBJECTIVE: 32, RELAY: 64, ALL: 127 } as const;
export const Derivation = { SEED: 0, REVISION: 1, RECOMBINATION: 2, IMPORT: 3 } as const;
export const DerivationName = ["SEED", "REVISION", "RECOMBINATION", "IMPORT"] as const;
export const IntakeMode = { NONE: 0, ONCHAIN: 1, DIGEST: 2 } as const;
export const CarryMode = { NONE: 0, EXPLICIT: 1 } as const;
export const SessionStateName = ["OPEN", "CONVERGED", "NO_CONVERGENCE", "ABORTED"] as const;
export const KindName = ["NONE", "FACT", "OBJECTIVE", "FEEDBACK", "RESPONSE", "REVIEW", "SELECTION", "OUTCOME", "RELAY", "INTAKE", "CLOSURE"] as const;
export const CheckName = ["UNDETERMINABLE", "SATISFIED", "UNSATISFIED", "NOT_APPLICABLE"] as const;
export const ObjectionStatusName = ["NOT_APPLICABLE", "OPEN", "CLOSED", "CARRIED", "UNDETERMINED"] as const;
export const CommitStateName = ["NONE", "COMMITTED", "REVEALED", "FORFEITED"] as const;
export const Severity = { MATERIAL: 1, MINOR: 2, SUGGESTION: 3 } as const;
export const Response = { ADOPTED: 1, PARTIAL: 2, REJECTED: 3, DEFERRED: 4 } as const;
export const ReviewVerdict = { CLOSED: 1, OPEN: 2, UNDETERMINABLE: 3, CARRIED: 4 } as const;
export const SelectionStatus = { SELECTED: 1, CONDITIONAL: 2, DEFERRED: 3, NOT_SELECTED: 4, WITHDRAWN: 5 } as const;
/** The codes of an INTAKE statement: a digest filed by the intake role, the close `closeIntake` files (0.3.0). */
export const IntakeCode = { DIGEST: 1, CLOSE: 2 } as const;
export const OutcomeResult = { SUCCESS: 1, FAILURE: 2, INCONCLUSIVE: 3 } as const;

const abi = AbiCoder.defaultAbiCoder();

/** A purpose is keccak256 of its UTF-8 name ("pilot", "production" in the vectors). */
export function purposeOf(name: string): string {
  return keccak256(toUtf8Bytes(name));
}

/** The purpose a FOGA swarm selects the version it submits to its task for (D14). */
export const FOGA_SUBMISSION_PURPOSE = "foga:task/submission";

/** A blind first round's commitment: keccak256(abi.encode(sessionId, participant, contentHash, salt)). */
export function seedCommitment(sessionId: bigint, participant: string, contentHash: string, salt: string): string {
  return keccak256(abi.encode(["uint256", "address", "bytes32", "bytes32"], [sessionId, participant, contentHash, salt]));
}

/**
 * Material hashes (D15): every envelope of schemas/coevolution-material.schema.json is hashed as keccak256 of its RFC 8785
 * serialization (the charter says `keccak256-jcs`), so two clients compute the same identifier for the same material.
 * Text bodies are normalized to NFC with LF line ends before they are hashed.
 */
export function materialHash(envelope: Record<string, unknown>): string {
  return keccakJcs(envelope);
}

export function normalizedText(s: string): string {
  return s.normalize("NFC").replace(/\r\n?/g, "\n");
}

export type RoleName = keyof typeof COEV_ROLES;

export function charterEnvelope(p: { question: string; participants: { address: string; roles: RoleName[]; label?: string }[]; interactionProfile: string; materialAccess?: string; acceptanceRules?: string[] }): Record<string, unknown> {
  return { type: "coevolution/charter/v1", question: p.question, participants: p.participants.map((x) => ({ address: x.address, roles: x.roles, ...(x.label ? { label: x.label } : {}) })), interactionProfile: p.interactionProfile, hashing: "keccak256-jcs", ...(p.materialAccess ? { materialAccess: p.materialAccess } : {}), ...(p.acceptanceRules ? { acceptanceRules: p.acceptanceRules } : {}) };
}

export function objectiveEnvelope(p: { goal: string; evaluationBasis: string; constraints?: string[]; supersedes?: string }): Record<string, unknown> {
  return { type: "coevolution/objective/v1", goal: p.goal, evaluationBasis: p.evaluationBasis, ...(p.constraints ? { constraints: p.constraints } : {}), ...(p.supersedes ? { supersedes: p.supersedes } : {}) };
}

export function candidateEnvelope(p: { title?: string; mediaType: string; body: string }): Record<string, unknown> {
  return { type: "coevolution/candidate/v1", ...(p.title ? { title: p.title } : {}), mediaType: p.mediaType, body: normalizedText(p.body) };
}

export interface NotePart {
  from: string;
  what: string;
  why?: string;
  origin?: string;
  promptedBy?: number[];
}

/** A derivation note: which parts came from which parent (`session:candidate`), and which are new (`new`, with who originated them and the statements that prompted them). */
export function derivationNote(parts: NotePart[], answers?: number[]): Record<string, unknown> {
  return { type: "coevolution/derivation-note/v1", parts, ...(answers?.length ? { answers } : {}) };
}

export function feedbackEnvelope(p: { claim: string; locus?: string; proposedResolution?: string; evidence?: string[] }): Record<string, unknown> {
  return { type: "coevolution/feedback/v1", claim: p.claim, ...(p.locus ? { locus: p.locus } : {}), ...(p.proposedResolution ? { proposedResolution: p.proposedResolution } : {}), ...(p.evidence ? { evidence: p.evidence } : {}) };
}

export function selectionEnvelope(p: { criteria: string; conditions?: string[]; decisionReceipt?: string; evidence?: string[] }): Record<string, unknown> {
  return { type: "coevolution/selection/v1", criteria: p.criteria, ...(p.conditions ? { conditions: p.conditions } : {}), ...(p.decisionReceipt ? { decisionReceipt: p.decisionReceipt } : {}), ...(p.evidence ? { evidence: p.evidence } : {}) };
}

export function outcomeEnvelope(p: { summary: string; environment?: string; artifacts?: string[] }): Record<string, unknown> {
  return { type: "coevolution/outcome/v1", summary: p.summary, ...(p.environment ? { environment: p.environment } : {}), ...(p.artifacts ? { artifacts: p.artifacts } : {}) };
}

export interface SessionConfig {
  charterHash: string;
  objectiveHash: string;
  intakeMode: number;
  carryMode: number;
  maxRounds: number;
  intakeWindow: number;
  /** 0.3.0: seconds after a candidate's submission before which its intake cannot be closed (0 = none; ignored by 0.2.0). */
  minIntake?: number;
  openProposals: boolean;
  openFeedback: boolean;
  authorMaySelect: boolean;
  blindFirstRound: boolean;
  commitDeadline: number;
  revealDeadline: number;
}

export interface ParentRef {
  sessionId: bigint;
  candidateId: bigint;
  contentHash: string;
}

export interface CandidateView {
  sessionId: bigint;
  author: string;
  derivation: string;
  generation: number;
  round: number;
  objectiveVersion: number;
  submittedAt: number;
  contentHash: string;
  noteHash: string;
}

export interface StatementView {
  sessionId: bigint;
  kind: string;
  code: number;
  filer: string;
  subject: string;
  candidateId: bigint;
  targetStatementId: bigint;
  claimHash: string;
  evidenceHash: string;
  auxHash: string;
  purpose: string;
  objectiveVersion: number;
  filedAt: number;
}

/** ERC-8537 Agent Coevolution: sessions, candidates with their lineage, statements, closure checks and selections. */
export class Coevolution {
  constructor(readonly world: World) {}

  /** Whether this world carries the registry (the router and its four modules). */
  get available(): boolean {
    return this.world.has(COEV.registry);
  }

  get address(): string {
    return this.world.address(COEV.registry);
  }

  contract(runner?: ContractRunner): Contract {
    return this.world.atAs(COEV_INTERFACE_KEY, COEV.registry, this.address, runner);
  }

  private enc(fn: string, args: unknown[]): string {
    return this.contract().interface.encodeFunctionData(fn, args);
  }

  // ---- calldata
  encodeOpenSession(config: SessionConfig): string {
    return this.enc("openSession", [{ ...config, minIntake: config.minIntake ?? 0 }]);
  }
  encodeGrantRoles(sessionId: bigint, account: string, roles: number): string {
    return this.enc("grantRoles", [sessionId, account, roles]);
  }
  encodeSetObjective(sessionId: bigint, objectiveHash: string, noteHash: string): string {
    return this.enc("setObjective", [sessionId, objectiveHash, noteHash]);
  }
  encodeCommitSeed(sessionId: bigint, commitment: string): string {
    return this.enc("commitSeed", [sessionId, commitment]);
  }
  encodeRevealSeed(sessionId: bigint, contentHash: string, salt: string, noteHash: string): string {
    return this.enc("revealSeed", [sessionId, contentHash, salt, noteHash]);
  }
  encodeAdvanceRound(sessionId: bigint): string {
    return this.enc("advanceRound", [sessionId]);
  }
  encodeSubmitCandidate(sessionId: bigint, contentHash: string, noteHash: string, derivation: number, parents: ParentRef[], influences: bigint[]): string {
    return this.enc("submitCandidate", [sessionId, contentHash, noteHash, derivation, parents.map((p) => [p.sessionId, p.candidateId, p.contentHash]), influences]);
  }
  encodeFileFeedback(sessionId: bigint, candidateId: bigint, severity: number, claimHash: string, evidenceHash: string): string {
    return this.enc("fileFeedback", [sessionId, candidateId, severity, claimHash, evidenceHash]);
  }
  encodeRespond(sessionId: bigint, feedbackId: bigint, disposition: number, claimHash: string, evidenceHash: string): string {
    return this.enc("respond", [sessionId, feedbackId, disposition, claimHash, evidenceHash]);
  }
  encodeReview(sessionId: bigint, candidateId: bigint, feedbackId: bigint, verdict: number, claimHash: string, evidenceHash: string): string {
    return this.enc("review", [sessionId, candidateId, feedbackId, verdict, claimHash, evidenceHash]);
  }
  encodeCloseIntake(sessionId: bigint, candidateId: bigint): string {
    return this.enc("closeIntake", [sessionId, candidateId]);
  }
  encodeSelect(sessionId: bigint, candidateId: bigint, purpose: string, status: number, criteriaHash: string, evidenceHash: string, conditionsHash: string): string {
    return this.enc("select", [sessionId, candidateId, purpose, status, criteriaHash, evidenceHash, conditionsHash]);
  }
  encodeWithdrawSelection(sessionId: bigint, selectionId: bigint, reasonHash: string): string {
    return this.enc("withdrawSelection", [sessionId, selectionId, reasonHash]);
  }
  encodeReportOutcome(sessionId: bigint, candidateId: bigint, selectionId: bigint, result: number, resultHash: string, evidenceHash: string): string {
    return this.enc("reportOutcome", [sessionId, candidateId, selectionId, result, resultHash, evidenceHash]);
  }
  encodeCloseSession(sessionId: bigint, state: number, summaryHash: string): string {
    return this.enc("closeSession", [sessionId, state, summaryHash]);
  }
  encodeDeclareProvenance(sessionId: bigint, participant: string, mode: number, provenanceHash: string): string {
    return this.enc("declareProvenance", [sessionId, participant, mode, provenanceHash]);
  }

  sessionIdFromReceipt(receipt: any): bigint {
    return BigInt(eventArgs(this.contract().interface, receipt, "SessionOpened", this.address).sessionId);
  }
  candidateIdFromReceipt(receipt: any): bigint {
    return BigInt(eventArgs(this.contract().interface, receipt, "CandidateSubmitted", this.address).candidateId);
  }
  statementIdFromReceipt(receipt: any): bigint {
    return BigInt(eventArgs(this.contract().interface, receipt, "StatementFiled", this.address).statementId);
  }

  // ---- views
  async session(sessionId: bigint): Promise<{ config: SessionConfig; state: string; host: string; round: number; objectiveVersion: number; openedAt: number; closedAt: number }> {
    const s = await this.contract().sessionOf(sessionId);
    const c = s.config;
    return {
      config: { charterHash: c.charterHash, objectiveHash: c.objectiveHash, intakeMode: Number(c.intakeMode), carryMode: Number(c.carryMode), maxRounds: Number(c.maxRounds), intakeWindow: Number(c.intakeWindow), ...(this.hasMinIntake() ? { minIntake: Number(c.minIntake) } : {}), openProposals: Boolean(c.openProposals), openFeedback: Boolean(c.openFeedback), authorMaySelect: Boolean(c.authorMaySelect), blindFirstRound: Boolean(c.blindFirstRound), commitDeadline: Number(c.commitDeadline), revealDeadline: Number(c.revealDeadline) },
      state: SessionStateName[Number(s.state)],
      host: s.host,
      round: Number(s.round),
      objectiveVersion: Number(s.objectiveVersion),
      openedAt: Number(s.openedAt),
      closedAt: Number(s.closedAt),
    };
  }
  /** True when the world's registry is of a revision with a minimum intake and an intake-close statement (0.3.0). */
  hasMinIntake(): boolean {
    return this.contract().interface.getFunction("intakeClosedAt") !== null;
  }
  /** 0.3.0: when a candidate's intake closed and by which statement (the statement is 0 when its window ran out). */
  async intakeClosedAt(candidateId: bigint): Promise<{ at: number; statementId: bigint }> {
    const r = await this.contract().intakeClosedAt(candidateId);
    return { at: Number(r[0]), statementId: BigInt(r[1]) };
  }
  async candidate(candidateId: bigint): Promise<CandidateView> {
    const c = await this.contract().candidateOf(candidateId);
    return { sessionId: BigInt(c.sessionId), author: c.author, derivation: DerivationName[Number(c.derivation)], generation: Number(c.generation), round: Number(c.round), objectiveVersion: Number(c.objectiveVersion), submittedAt: Number(c.submittedAt), contentHash: c.contentHash, noteHash: c.noteHash };
  }
  async parents(candidateId: bigint): Promise<ParentRef[]> {
    return Array.from(await this.contract().parentsOf(candidateId), (p: any) => ({ sessionId: BigInt(p.sessionId), candidateId: BigInt(p.candidateId), contentHash: p.contentHash }));
  }
  async influences(candidateId: bigint): Promise<bigint[]> {
    return Array.from(await this.contract().influencesOf(candidateId), (x: any) => BigInt(x));
  }
  async statement(statementId: bigint): Promise<StatementView> {
    const s = await this.contract().statementOf(statementId);
    return { sessionId: BigInt(s.sessionId), kind: KindName[Number(s.kind)], code: Number(s.code), filer: s.filer, subject: s.subject, candidateId: BigInt(s.candidateId), targetStatementId: BigInt(s.targetStatementId), claimHash: s.claimHash, evidenceHash: s.evidenceHash, auxHash: s.auxHash, purpose: s.purpose, objectiveVersion: Number(s.objectiveVersion), filedAt: Number(s.filedAt) };
  }
  async reviewClosureCheck(candidateId: bigint): Promise<{ result: string; openObjections: number }> {
    const r = await this.contract().reviewClosureCheck(candidateId);
    return { result: CheckName[Number(r[0])], openObjections: Number(r[1]) };
  }
  async selectionsFor(sessionId: bigint, purpose: string): Promise<bigint[]> {
    return Array.from(await this.contract().selectionsFor(sessionId, purpose), (x: any) => BigInt(x));
  }
  async selectionsOf(candidateId: bigint): Promise<bigint[]> {
    return Array.from(await this.contract().selectionsOf(candidateId), (x: any) => BigInt(x));
  }
  /** A selection stands until a WITHDRAWN statement of the same purpose targets it (withdrawSelection files one). */
  async withdrawn(sessionId: bigint, selectionId: bigint, purpose: string): Promise<boolean> {
    for (const id of await this.selectionsFor(sessionId, purpose)) {
      if (id === selectionId) continue;
      const st = await this.statement(id);
      if (st.code === SelectionStatus.WITHDRAWN && st.targetStatementId === selectionId) return true;
    }
    return false;
  }
  async rolesOf(sessionId: bigint, account: string): Promise<number> {
    return Number(await this.contract().rolesOf(sessionId, account));
  }
  async commitmentOf(sessionId: bigint, participant: string): Promise<{ commitment: string; state: string }> {
    const r = await this.contract().commitmentOf(sessionId, participant);
    return { commitment: r[0], state: CommitStateName[Number(r[1])] };
  }
  async objectiveAt(sessionId: bigint, version: number): Promise<string> {
    return this.contract().objectiveAt(sessionId, version);
  }
  async isDescendant(ancestorId: bigint, candidateId: bigint): Promise<{ descendant: boolean; determinable: boolean }> {
    const r = await this.contract().isDescendant(ancestorId, candidateId);
    return { descendant: Boolean(r[0]), determinable: Boolean(r[1]) };
  }
  async objectionStatus(candidateId: bigint, feedbackId: bigint): Promise<string> {
    return ObjectionStatusName[Number(await this.contract().objectionStatus(candidateId, feedbackId))];
  }

  /**
   * The submission gate (D14): the version a swarm submits must be selected, for the submission purpose, by a selector
   * the session gave SELECT, at the objective version the task version maps to, standing (SELECTED, not withdrawn); its
   * review closure must be SATISFIED; and the result hash must be the one computed from its content. Every reason the
   * gate refuses is returned; an empty list admits the submission.
   */
  async submissionGate(p: { sessionId: bigint; selectionId: bigint; candidateId: bigint; selector: string; objectiveVersion: number; expectedResultHash: string; resultHash: string }): Promise<string[]> {
    const reasons: string[] = [];
    const sel = await this.statement(p.selectionId);
    if (sel.sessionId !== p.sessionId || sel.kind !== "SELECTION") reasons.push(`statement ${p.selectionId} is not a selection of session ${p.sessionId}`);
    else {
      if (sel.candidateId !== p.candidateId) reasons.push(`selection ${p.selectionId} selects candidate ${sel.candidateId}, not ${p.candidateId}`);
      if (sel.filer.toLowerCase() !== p.selector.toLowerCase()) reasons.push(`selection ${p.selectionId} was filed by ${sel.filer}, not the swarm's selector ${p.selector}`);
      if (sel.purpose.toLowerCase() !== purposeOf(FOGA_SUBMISSION_PURPOSE)) reasons.push(`selection ${p.selectionId} is for another purpose`);
      if (sel.code !== SelectionStatus.SELECTED) reasons.push(`selection ${p.selectionId} has status ${sel.code}, not SELECTED`);
      if (sel.objectiveVersion !== p.objectiveVersion) reasons.push(`selection ${p.selectionId} was made at objective version ${sel.objectiveVersion}, the task version maps to ${p.objectiveVersion}`);
      const roles = await this.rolesOf(p.sessionId, sel.filer);
      if ((roles & COEV_ROLES.SELECT) === 0) reasons.push(`the selector holds no SELECT role in session ${p.sessionId}`);
      if (await this.withdrawn(p.sessionId, p.selectionId, sel.purpose)) reasons.push(`selection ${p.selectionId} was withdrawn`);
    }
    const closure = await this.reviewClosureCheck(p.candidateId);
    if (closure.result !== "SATISFIED") reasons.push(`review closure of candidate ${p.candidateId} is ${closure.result} (${closure.openObjections} open objection(s))`);
    if (p.resultHash.toLowerCase() !== p.expectedResultHash.toLowerCase()) reasons.push(`the result hash ${p.resultHash} is not the one computed from the selected version (${p.expectedResultHash})`);
    return reasons;
  }
}
