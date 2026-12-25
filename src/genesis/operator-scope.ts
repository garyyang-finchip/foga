import { Interface } from "ethers";
import { ERC8004_ABI } from "../core/erc8004.js";
import { REPUTATION8004_ABI } from "../core/income-chain.js";
import { IDENTITY_AUTH_ABI } from "../core/income-world.js";
import type { Kernel } from "../kernel/kernel.js";
import type { CellName } from "./roles.js";

/**
 * What a cell's operator may call through its account (FogaCellAccount revision 2: `operatorAllowed`, target x
 * selector). The scope is declared in groups named after what the cell does, so a cell's allow-list reads as a
 * list of roles and the policy engine of the node (Phase 3) speaks the same vocabulary. Asset-moving selectors
 * (transfers, approvals) are not in any group: the account refuses them to the operator by construction, and the
 * owner performs them (T9).
 *
 * The groups were taken from a recording of every `execute` the genesis makes through the operator (0.5.0) and
 * are kept in step with it by the genesis itself: a call outside the scope reverts with `OperatorNotAllowed`.
 */
export type ScopeGroup = "identity" | "standing" | "skills-provider" | "labour" | "demander" | "organization-member" | "organization-coordinator" | "service-provider" | "service-client" | "maintenance" | "flows" | "completeness" | "discovery" | "inference" | "confidential" | "recruitment-member" | "recruitment-coordinator" | "coevolution" | "coevolution-host" | "ledger" | "income-writer" | "entropy" | "environment";

/** A world contract id (or a bundle key for interfaces the world entry does not expose) and a function name. */
export interface ScopeEntry {
  contract: string;
  fn: string;
  /** `iface` names a bundle key whose ABI holds the function when the world entry's ABI does not (a router). */
  iface?: string;
  /** `abi` gives the ABI outright for a contract the bundle does not build (the official ERC-8004 registry on a public chain). */
  abi?: readonly string[];
  /**
   * The same function as earlier revisions of the contract spell it (2.1.3): on a world whose entry is read with an
   * earlier lock generation's ABI (bundle/legacy.ts), the first of these that ABI has is the one allowed — the selector
   * the account of a cell born on that world already holds.
   */
  legacy?: readonly string[];
  /**
   * A function a later revision added (4.0.0: ERC-8536 revision 3's `offerTerms`): on a world whose entry is read with
   * an earlier generation's ABI the entry is left out rather than refused, so a cell born on that world keeps the scope
   * its revision has.
   */
  optional?: boolean;
}

export const SCOPE_GROUPS: Record<ScopeGroup, ScopeEntry[]> = {
  identity: [
    { contract: "identity8004", fn: "register(string)", abi: ERC8004_ABI },
    { contract: "identity8004", fn: "setAgentURI(uint256,string)", abi: ERC8004_ABI },
    { contract: "8434/AIDRegistry", fn: "bind(address,uint256)" },
    { contract: "8434/AIDRegistry", fn: "heartbeat()" },
    { contract: "8434/AIDRegistry", fn: "setDocumentURI(string,bytes32)" },
    { contract: "8434/AIDRegistry", fn: "setLivenessWindow(uint64)" },
    { contract: "8434/AIDRegistry", fn: "retire(address)" },
    { contract: "8444/ARDOnchainRegistry", fn: "register(bytes32,address,uint256,bytes32,string,string)" },
    { contract: "8444/ARDOnchainRegistry", fn: "updateDescriptor(bytes32,bytes32,string,string)" },
    { contract: "8454/AUFUnitRegistry", fn: "registerUnit(address,bytes32,string,(uint256,uint32)[])" },
    { contract: "8454/AUFUnitRegistry", fn: "publishVersion(uint256,bytes32,string,(uint256,uint32)[])" },
    // ERC-8447 revision 2.5 (2.1.3): one bonded declaration per swarm (ERC8004Eligibility v0.5); v0.3 declared once for every swarm
    { contract: "8447/ERC8004Eligibility", fn: "declareAgent(bytes32,uint256)", legacy: ["declareAgent(uint256)"] },
  ],
  standing: [{ contract: "8419/KYARegistry", fn: "attestWithProof((bytes32,bytes),bytes32,bytes,bytes,string)" }],
  "skills-provider": [
    { contract: "8338/SkillToken", fn: "mintSkill(address,address,bytes32,bytes32,string)" },
    { contract: "8338/SkillToken", fn: "updateSkill(uint256,bytes32,bytes32)" },
  ],
  labour: [
    { contract: "8414/TaskToken", fn: "submitFulfillment(uint256,bytes32,string)" },
    { contract: "8414/TaskToken", fn: "settleFulfillment(uint256,uint256,bytes)" },
    { contract: "8414/TaskToken", fn: "withdrawCredit" },
  ],
  demander: [
    { contract: "8414/TaskToken", fn: "mintTask" },
    { contract: "8414/TaskToken", fn: "fundTask(uint256,uint256)" },
    { contract: "8414/TaskToken", fn: "reclaimEscrow" },
    { contract: "8414/HashlockVerifier", fn: "commitAnswer(address,uint256,bytes32)" },
  ],
  "organization-member": [
    { contract: "8447/SwarmRegistry", fn: "join(bytes32,bytes32,bytes32)" },
    { contract: "8447/SwarmRegistry", fn: "applyToJoin" },
    { contract: "8447/SwarmRegistry", fn: "leave" },
    { contract: "8436/ACDFRegistry", fn: "castBallot(bytes32,uint32,uint32,bool)" },
  ],
  "organization-coordinator": [
    { contract: "8447/SwarmRegistry", fn: "form" },
    { contract: "8447/SwarmRegistry", fn: "setAccount(bytes32,address)" },
    // the swarm's account and the decision adapter are deployed in T4 and opened to the coordinator then (dynamic entries)
  ],
  "service-provider": [
    { contract: "8471/ADRFServiceEscrow", fn: "deliver(uint256,bytes32)" },
    { contract: "8471/ADRFServiceEscrow", fn: "settle(uint256)" },
    { contract: "8471/ADRFServiceEscrow", fn: "withdrawBalance(uint256)" },
  ],
  "service-client": [
    { contract: "8471/ADRFServiceEscrow", fn: "deposit()" },
    { contract: "8471/ADRFServiceEscrow", fn: "openCall(address,uint256,bytes32,bytes32,uint64)" },
    { contract: "8471/ADRFServiceEscrow", fn: "withdrawBalance(uint256)" },
    { contract: "8471/ADRFServiceEscrow", fn: "enact(bytes32,bytes32)" },
    { contract: "8471/ADRFDisputeRegistry", fn: "file", iface: "ai-dispute-resolution:IADRFDisputeRegistry" },
  ],
  // ERC-8490 (0.8.0): the cell's own maintenance records, submitted through the account. `enroll`, `setPolicy` and
  // `setController` are the owner's acts through `execute` and are not opened to the operator (docs/meditation.md).
  maintenance: [
    // revision 5 (2.1.3) carries each completed layer's time (uint48[4] completedAt); revision 1 did not
    { contract: "8490/AgentMeditationRegistry", fn: "report(address,(uint64,bytes32,bytes32[4],uint8,uint8,uint16,uint8,uint8,uint32,uint48,uint48,uint48[4],uint48,uint64,bytes32,string))", legacy: ["report(address,(uint64,bytes32,bytes32[4],uint8,uint8,uint16,uint8,uint8,uint32,uint48,uint48,uint48,uint64,bytes32,string))"] },
    { contract: "8490/AgentMeditationRegistry", fn: "pulse(address,uint48)" },
  ],
  // ERC-8489 (0.9.0): the cell's admission to a market, the anchoring of what it publishes and the disclosure records of its
  // own channel, through the account. Opening a channel, granting roles and registering a paradigm are the owner's acts
  // through `execute` and are not opened to the operator (docs/flows.md).
  flows: [
    { contract: "8489/AIFPParticipationRegistry", fn: "admit(bytes32,uint16,bytes32,bytes,bytes[],uint48)" },
    { contract: "8489/AIFPParticipationRegistry", fn: "readmit(bytes32,bytes,bytes[])" },
    { contract: "8489/AIFPEventAnchor", fn: "anchor(bytes32,uint8,bytes32,(uint8,bytes32)[])" },
    { contract: "8489/AIFPChannelRegistry", fn: "recordDisclosure(bytes32,uint8,bytes32,bytes32,bytes32)" },
  ],
  // ERC-8523 (2.0.1): through the account, the cell's manifest transitions — the unit registry lets the account record
  // them under the grant its controller (the owner) gave it, manifest scope only, so a retirement, a boundary change or a
  // succession is refused to the account whatever its allow-list says — and its own statements about itself, issued and
  // revoked (the account is the assessor), and policies of its own. Registering the unit, granting and approving the
  // account and changing the boundary are the owner's own acts as the unit's controller.
  completeness: [
    { contract: "8523/ACCFUnitRegistry", fn: "transition(bytes32,(uint8,uint8[],bytes32[],uint8[],uint256[],string,bytes32,string,uint8,bytes32,string))" },
    { contract: "8523/ACCFStatementRegistry", fn: "issue((bytes32,bytes32,uint8,uint8,uint256,uint256,bytes32,bytes32,uint48,uint48,uint48,bytes32,string,bytes32,(address,address,bytes32,bytes32,bool)[]))" },
    { contract: "8523/ACCFStatementRegistry", fn: "issueBatch((bytes32,bytes32,uint8,uint8,uint256,uint256,bytes32,bytes32,uint48,uint48,uint48,bytes32,string,bytes32,(address,address,bytes32,bytes32,bool)[])[])" },
    { contract: "8523/ACCFStatementRegistry", fn: "revoke(bytes32,bytes32)" },
    // 0.1.3 onwards (2.1.3): a policy carries window limits ((uint256,uint48,uint48)[] after maxAge); 0.1.2 did not
    { contract: "8523/ACCFStatementRegistry", fn: "registerPolicy((bytes32,(address,uint8)[],bytes32[],uint48,(uint256,uint48,uint48)[],uint8,uint8,uint8,bool,bytes32,string))", legacy: ["registerPolicy((bytes32,(address,uint8)[],bytes32[],uint48,uint8,uint8,uint8,bool,bytes32,string))"] },
  ],
  // ERC-8501 (2.0.3): the cell's object record, declared again through the account when what it says changes (the account is
  // the declarant; a declaration confers no control over anything)
  discovery: [{ contract: "8501/GEOFRegistry", fn: "declareObject(bytes32,bytes32,bytes32,string)" }],
  // ERC-8506 (2.0.5): the metering of the cell's model requests — the account is the fulfiller of record of its own series,
  // so its operator places each hold, claims the usage, submits the consumer's acceptance (or finalizes after the window)
  // and releases a request through it. Creating a series, registering the fulfiller, issuing and authorizing are the owner's.
  inference: [
    { contract: "8506/AITOLedger", fn: "hold((address,address,uint256,uint256,uint64,uint64,bytes32,uint256),bytes,(bytes32,bytes32,address,uint256,uint64,bytes32),bytes)" },
    { contract: "8506/AITOLedger", fn: "claimUsage(bytes32,uint256[],uint8,bytes32)" },
    { contract: "8506/AITOLedger", fn: "accept(bytes32,bytes)" },
    { contract: "8506/AITOLedger", fn: "finalize(bytes32)" },
    { contract: "8506/AITOLedger", fn: "release(bytes32)" },
  ],
  // ERC-8525 (2.1.0): the cell's part in a confidential interaction, through its account — the executor's result or its
  // report that it cannot carry an operation out, the evidence it records (a re-execution), and the holder's attestation,
  // which the ledger accepts only while the release still stands. Scopes, key contexts, grants and requests are the
  // parties' own acts; the cell takes part in what they admit it to.
  confidential: [
    { contract: "8525/FHEIFLedger", fn: "submitResult(bytes32,(bytes32,string)[])" },
    { contract: "8525/FHEIFLedger", fn: "failOperation(bytes32,bytes32)" },
    { contract: "8525/FHEIFLedger", fn: "recordEvidence(bytes32,bytes32,bytes32,bytes32,string)" },
    { contract: "8525/FHEIFLedger", fn: "attestRelease(bytes32)" },
  ],
  // ERC-8536 (3.0.0): a candidate's part in a recruitment — its assent to a round's terms, withdrawn while it may be — and
  // the swarm-side application it makes itself before (D8: the account applies and assents; no operator signature stands
  // for it). The recruiter's part: the call, its rounds, the module's selection, the deliveries and the response duty, and
  // the authorization of a call in the placement adapter of a swarm it initiated.
  "recruitment-member": [
    { contract: "8536/RecruitmentRegistry", fn: "assent" },
    { contract: "8536/RecruitmentRegistry", fn: "withdraw(bytes32)" },
    // revision 3 (4.0.0): the account accepts exactly the terms the recruiter offered for its delivered placement
    { contract: "8536/RecruitmentRegistry", fn: "reaffirm" },
    { contract: "8447/SwarmRegistry", fn: "applyToJoin" },
    // the bonded declaration a role's eligibility may ask of a candidate before its delivery (ERC-8447 revision 2.5)
    { contract: "8447/ERC8004Eligibility", fn: "declareAgent" },
  ],
  "recruitment-coordinator": [
    { contract: "8536/RecruitmentRegistry", fn: "openCall" },
    { contract: "8536/RecruitmentRegistry", fn: "retireCall(bytes32)" },
    { contract: "8536/RecruitmentRegistry", fn: "openRound" },
    { contract: "8536/RecruitmentRegistry", fn: "closeIntake(bytes32)" },
    { contract: "8536/RecruitmentRegistry", fn: "selectByModule(bytes32)" },
    { contract: "8536/RecruitmentRegistry", fn: "deliver(bytes32)" },
    { contract: "8536/RecruitmentRegistry", fn: "closeRound(bytes32)" },
    { contract: "8536/RecruitmentRegistry", fn: "reportLapse(bytes32,bytes32,bytes32)" },
    { contract: "8536/RecruitmentRegistry", fn: "cureLapse(bytes32,bytes32)" },
    // revision 3 (4.0.0): new terms for a delivered placement are the recruiter's offer, against the version they replace
    { contract: "8536/RecruitmentRegistry", fn: "offerTerms", optional: true },
    { contract: "8536/SwarmPlacementAdapter", fn: "setCallAuthorization" },
  ],
  // ERC-8537 (3.0.0): what a participant records in a coevolution session, through its account — its blind-round
  // commitment and reveal, its versions with their lineage and provenance, feedback and the answers to feedback on its
  // own versions (the registry checks the session's roles; the allow-list only opens the calls). A node's cell holds this
  // part alone.
  coevolution: [
    { contract: "8537/AgentCoevolutionRegistry", fn: "commitSeed", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "revealSeed", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "submitCandidate", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "fileFeedback", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "respond", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "declareProvenance", iface: "agent-coevolution:IAgentCoevolution" },
  ],
  // The host's, the reviewer's and the selector's part: the session opened, its roles and objective, its rounds, the
  // intake closed, the reviews, the selections and their withdrawal, the outcome, the close (the genesis's in 3.0.0).
  "coevolution-host": [
    { contract: "8537/AgentCoevolutionRegistry", fn: "openSession", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "grantRoles", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "revokeRoles", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "setObjective", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "advanceRound", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "closeIntake", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "review", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "select", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "withdrawSelection", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "reportOutcome", iface: "agent-coevolution:IAgentCoevolution" },
    { contract: "8537/AgentCoevolutionRegistry", fn: "closeSession", iface: "agent-coevolution:IAgentCoevolution" },
  ],
  // ERC-8548 (3.0.0): the close of each period of the cell's own stream, which its operator sends through the account (D1:
  // the account is the issuer; opening the stream is the owner's act), and the reviews the cell records of others' closes.
  ledger: [
    { contract: "8548/ATBRegistry", fn: "closePeriod" },
    { contract: "8548/ATBRegistry", fn: "review" },
  ],
  // ERC-8458 (3.2.0): the writer's statements, entries the account gives other agents in the ERC-8004 Reputation Registry
  // (the registry refuses them about an agent the account owns or operates). Not a node's group by default: the owner
  // enables the writer role (income.writer.enabled) and opens this pair (scope_complete --groups income-writer).
  "income-writer": [{ contract: "reputation8004", fn: "giveFeedback(uint256,int128,uint8,string,string,string,string,bytes32)", abi: REPUTATION8004_ABI }],
  // ERC-8568 (4.0.0): what a cell writes to the entropy registries through its account — a measure it registers, the
  // series it controls and their observations, corrections and withdrawals, the references it associates, and what any
  // party may write: a recomputation it attests, an annotation, a comparison (docs/entropy.md)
  entropy: [
    { contract: "8568/SEFMeasureRegistry", fn: "registerMeasure" },
    { contract: "8568/SwarmEntropyRegistry", fn: "openSeries" },
    { contract: "8568/SwarmEntropyRegistry", fn: "sealSeries" },
    { contract: "8568/SwarmEntropyRegistry", fn: "record" },
    { contract: "8568/SwarmEntropyRegistry", fn: "withdraw" },
    { contract: "8568/SwarmEntropyRegistry", fn: "associate" },
    { contract: "8568/SwarmEntropyRegistry", fn: "attestRecomputation" },
    { contract: "8568/SwarmEntropyRegistry", fn: "annotate" },
    { contract: "8568/SwarmEntropyRegistry", fn: "recordComparison" },
  ],
  // ERC-8584 (4.0.0): the cell's environment entry in the world's resolver — published, updated, suspended, resumed,
  // retired or handed to a successor by the account that controls it (docs/walk.md); a walker sends nothing
  environment: [
    { contract: "8584/ARWEntryResolver", fn: "create" },
    { contract: "8584/ARWEntryResolver", fn: "update" },
    { contract: "8584/ARWEntryResolver", fn: "suspend" },
    { contract: "8584/ARWEntryResolver", fn: "resume" },
    { contract: "8584/ARWEntryResolver", fn: "retire" },
    { contract: "8584/ARWEntryResolver", fn: "transferControl" },
  ],
};

/** The groups whose contracts an attach-mode world may lack (extensions); `operatorScope` skips them on such a world instead of failing. */
export const EXTENSION_GROUPS: Partial<Record<ScopeGroup, string>> = { maintenance: "8490/AgentMeditationRegistry", flows: "8489/AIFPParticipationRegistry", completeness: "8523/ACCFStatementRegistry", discovery: "8501/GEOFRegistry", inference: "8506/AITOLedger", confidential: "8525/FHEIFLedger", "recruitment-member": "8536/RecruitmentRegistry", "recruitment-coordinator": "8536/RecruitmentRegistry", coevolution: "8537/AgentCoevolutionRegistry", "coevolution-host": "8537/AgentCoevolutionRegistry", ledger: "8548/ATBRegistry", "income-writer": "reputation8004", entropy: "8568/SwarmEntropyRegistry", environment: "8584/ARWEntryResolver" };

/**
 * The operator scope a standalone cell (a node) starts with: identity, standing, skills, labour on both sides, services
 * as provider, and its own maintenance where the world has the registry (`operatorScope` leaves the group out otherwise).
 * `discovery` (ERC-8501, 2.0.3) joins a node's groups when the cell declares its object record (node/geo.ts,
 * `nodeScopeGroups`), so a cell that does not declare neither holds nor names the pair. Since 4.0.0 a node holds its
 * part in the entropy registries (ERC-8568) and the entry resolver (ERC-8584) where the world has them.
 */
export const NODE_SCOPE_GROUPS: ScopeGroup[] = ["identity", "standing", "skills-provider", "labour", "demander", "service-provider", "maintenance", "flows", "completeness", "recruitment-member", "coevolution", "ledger", "entropy", "environment"];

/**
 * The groups each genesis cell plays. A-prime (T9) takes the successor's groups: identity and what it inherits by
 * adoption. Since 1.0.0 every cell also keeps its own maintenance (ERC-8490) and takes part in the flows (ERC-8489),
 * where the world has the registries (`operatorScope` leaves a group out otherwise); since 2.0.3 A and A-prime, the
 * cells that offer services, keep their object record (ERC-8501); since 2.0.5 A meters its model requests (ERC-8506).
 */
export const CELL_GROUPS: Record<CellName | "A-prime", ScopeGroup[]> = {
  A: ["identity", "standing", "skills-provider", "labour", "organization-member", "service-provider", "maintenance", "flows", "completeness", "discovery", "inference"],
  B: ["identity", "demander", "organization-coordinator", "organization-member", "maintenance", "flows", "completeness"],
  C: ["identity", "organization-member", "service-client", "maintenance", "flows", "completeness"],
  "A-prime": ["identity", "skills-provider", "labour", "service-provider", "maintenance", "flows", "completeness", "discovery"],
};

export interface ScopeList {
  targets: string[];
  selectors: string[];
  /** `<contract>.<fn>` per entry, for the record. */
  names: string[];
}

/** The groups of a list this world can honour: an extension group whose contract the world lacks is left out. */
export function applicableGroups(k: Kernel, groups: ScopeGroup[]): ScopeGroup[] {
  return groups.filter((g) => {
    const needs = EXTENSION_GROUPS[g];
    return !needs || k.world.has(needs);
  });
}

/** Resolve groups to (target, selector) pairs on this world; the backing AID registry mirrors the primary one's entries. */
export function operatorScope(k: Kernel, groups: ScopeGroup[]): ScopeList {
  const entries: ScopeEntry[] = [];
  for (const group of groups) {
    const needs = EXTENSION_GROUPS[group];
    if (needs && !k.world.has(needs)) continue; // an extension this world does not have: nothing to allow
    entries.push(...SCOPE_GROUPS[group]);
  }
  return resolveScope(k, entries);
}

/**
 * The owner's acts through `execute` on the extension registries: ERC-8490's `enroll`, `setPolicy` and `setController`
 * (0.8.0); ERC-8489's `openChannel`, `declareBinding`, `setState`, `grant` and `registerParadigm` (0.9.0); later the
 * ERC-8468 adoption, the ERC-8523 claim, the ERC-8507 setup (2.0.3), the ERC-8506 series (2.0.5) and the ERC-8525 profile (2.1.0). With the roles
 * separated they need no allow-list entry: the account does not scope-check its owner. In a one-key cell the owner *is*
 * the operator and `execute` checks the scope for that address, so these pairs are opened for such a cell alone — at
 * birth, by the enrolling and opening capabilities and by `scope_complete` — and closed again by `operator_rotate` when
 * the roles separate. They are not a scope group: a separated cell's operator never holds them.
 */
export const OWNER_EXECUTE_SCOPE: ScopeEntry[] = [
  { contract: "8490/AgentMeditationRegistry", fn: "enroll(bytes32[4],(bytes32,string,uint8,uint8,uint8,uint8,uint48,uint48,uint48[4]),address,uint8)" },
  { contract: "8490/AgentMeditationRegistry", fn: "setPolicy(address,(bytes32,string,uint8,uint8,uint8,uint8,uint48,uint48,uint48[4]))" },
  { contract: "8490/AgentMeditationRegistry", fn: "setController(address,address,uint8)" },
  { contract: "8489/AIFPChannelRegistry", fn: "openChannel(bytes32,address,bytes32,string,(uint8,bytes32,bytes32,uint32,uint32,uint8,bytes32,bool)[])" },
  { contract: "8489/AIFPChannelRegistry", fn: "declareBinding(bytes32,(uint8,bytes32,bytes32,uint32,uint32,uint8,bytes32,bool))" },
  { contract: "8489/AIFPChannelRegistry", fn: "setState(bytes32,uint8)" },
  { contract: "8489/AIFPParticipationRegistry", fn: "grant(bytes32,bytes32,bytes32,uint16,bytes32,uint8,bytes32,uint48,uint48)" },
  { contract: "8489/AIFPParadigmRegistry", fn: "registerParadigm(bytes,bytes32,bytes32,bytes32[],(uint16,bytes32)[],string)" },
  // 1.0.0: a later version of the cell specification adopted as a second, runtime-enforced binding (spec_adopt)
  { contract: "8468/ASFBindingRegistry", fn: "adopt((bytes32,bytes32,address,bytes32,uint32,bytes32,bytes32,string,bytes32,uint16,uint64,uint64,bytes32,bytes32,(address,uint8)[]))" },
  // 2.0.1: the account's own claim into its unit's boundary (ERC-8523); the unit's other acts are the owner's own, as its
  // controller, and need no pair
  { contract: "8523/ACCFUnitRegistry", fn: "claimAccount(bytes32)" },
  // 2.0.3: the cell's admission (ERC-8507): the account is the consumer of its binding and the manager of its lists, so the
  // owner's setup and its deny list are calls through the account
  { contract: "8507/AAFRegistry", fn: "registerCriteria(bytes32,address,bytes32,uint8,string)" },
  { contract: "8507/AAFRegistry", fn: "declareScope((address,bytes32,bytes32),string)" },
  { contract: "8507/AAFRegistry", fn: "createList((uint8,uint8,bytes32,bytes32,uint32,bytes32,bytes32,bytes32),string)" },
  { contract: "8507/AAFRegistry", fn: "addEntry(bytes32,(bytes32,uint256,address,bytes32),(uint64,uint64,uint8,bytes32,bytes32,address,bytes32),string)" },
  { contract: "8507/AAFRegistry", fn: "revokeEntry(bytes32,bytes32,bytes32)" },
  { contract: "8507/AAFGuard", fn: "adopt(((address,bytes32,bytes32),uint8,(bytes32,uint8)[],(address,bytes32,bytes32)[],uint8,(address,bytes32,bytes32)[],uint8,uint8,uint8,uint8,uint8,address,bytes32),bytes32,string)" },
  { contract: "8507/AAFGuard", fn: "amend(bytes32,((address,bytes32,bytes32),uint8,(bytes32,uint8)[],(address,bytes32,bytes32)[],uint8,(address,bytes32,bytes32)[],uint8,uint8,uint8,uint8,uint8,address,bytes32),string)" },
  // 2.0.5: the cell's inference series (ERC-8506): the account anchors the series' records, creates the series (it is the
  // issuer and the party responsible for the supply), registers itself as its fulfiller of record, issues the units to itself
  // and authorizes the operator as the consumer — the owner's acts through the account. The holds, claims, acceptances and
  // releases are the operator's, through the account under the `inference` group; the operator signs as the consumer.
  { contract: "8506/AITORecords", fn: "anchor(bytes32,uint8,bytes32,string)" },
  { contract: "8506/AITOLedger", fn: "createSeries((address,address,bytes32,bytes32,bytes32,bytes32,uint256,uint64,uint64,bool,bool,bool,uint8,uint32,uint32,uint32,address,bytes32[],uint256[],uint256[],(bytes32,bool,bytes)[]),string)" },
  { contract: "8506/AITOLedger", fn: "setFulfiller(uint256,address,bool)" },
  { contract: "8506/AITOLedger", fn: "issue(uint256,address,uint256,bytes32)" },
  { contract: "8506/AITOLedger", fn: "authorize((address,address,uint256,uint256,uint64,uint64,bytes32,uint256))" },
  { contract: "8506/AITOLedger", fn: "revoke((address,address,uint256,uint256,uint64,uint64,bytes32,uint256))" },
  // 2.1.0: the cell's test-only profile (ERC-8525), registered through the account when no one registered it before
  { contract: "8525/FHEIFRegistry", fn: "registerProfile(bytes32,bytes32,string)" },
  // 3.0.1: the cell's books (ERC-8548), the Self stream the account opens as its unit's Definition Controller
  { contract: "8548/ATBRegistry", fn: "openStream" },
  // 3.2.0: the agent's owner acts of ERC-8458 — the writer readers read first (incomeWriter) and the agent's wallet — made
  // by the account, which owns the agent
  { contract: "identity8004", fn: "setMetadata(uint256,string,bytes)", abi: IDENTITY_AUTH_ABI },
  { contract: "identity8004", fn: "setAgentWallet(uint256,address,uint256,bytes)", abi: IDENTITY_AUTH_ABI },
  { contract: "identity8004", fn: "unsetAgentWallet(uint256)", abi: IDENTITY_AUTH_ABI },
];

/** The owner-through-operator pairs on this world: the entries whose registry the world has (empty without any extension). */
export function ownerExecuteScope(k: Kernel): ScopeList {
  return resolveScope(k, OWNER_EXECUTE_SCOPE.filter((e) => k.world.has(e.contract)));
}

/** Two scope lists as one, without duplicates. */
export function mergeScope(a: ScopeList, b: ScopeList): ScopeList {
  const out: ScopeList = { targets: [...a.targets], selectors: [...a.selectors], names: [...a.names] };
  const seen = new Set(a.targets.map((t, i) => `${t.toLowerCase()}:${a.selectors[i]}`));
  for (let i = 0; i < b.targets.length; i++) {
    const id = `${b.targets[i].toLowerCase()}:${b.selectors[i]}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.targets.push(b.targets[i]);
    out.selectors.push(b.selectors[i]);
    out.names.push(b.names[i]);
  }
  return out;
}

function resolveScope(k: Kernel, entries: ScopeEntry[]): ScopeList {
  const out: ScopeList = { targets: [], selectors: [], names: [] };
  const seen = new Set<string>();
  const add = (target: string, selector: string, name: string) => {
    const id = `${target.toLowerCase()}:${selector}`;
    if (seen.has(id)) return;
    seen.add(id);
    out.targets.push(target);
    out.selectors.push(selector);
    out.names.push(name);
  };
  for (const e of entries) {
    const target = k.world.address(e.contract);
    const iface: Interface = e.abi ? new Interface(e.abi as string[]) : e.iface ? k.world.ifaceAs(e.iface, e.contract) : k.world.iface(e.contract);
    // the function as this world's revision of the contract spells it (an entry of an earlier generation: an earlier spelling)
    const fn = [e.fn, ...(e.legacy ?? [])].find((x) => iface.getFunction(x) !== null);
    const f = fn ? iface.getFunction(fn) : null;
    if ((!f || !fn) && e.optional) continue;
    if (!f || !fn) throw new Error(`operator scope: ${e.contract} has no function ${e.fn}${e.legacy?.length ? ` (nor ${e.legacy.join(", ")})` : ""}`);
    add(target, f.selector, `${e.contract}.${fn}`);
    if (e.contract === "8434/AIDRegistry" && k.aid.backing) add(k.aid.backing.address, f.selector, `${k.aid.backing.id}.${fn}`);
  }
  return out;
}
