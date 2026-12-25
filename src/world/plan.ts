import { Interface } from "ethers";
import { artifactAt } from "../bundle/legacy.js";
import type { Bundle } from "../bundle/types.js";
import { AAF } from "../core/aaf.js";
import { ACCF } from "../core/accf.js";
import { ARW } from "../core/arw.js";
import { AITO } from "../core/aito.js";
import { ATB } from "../core/atb.js";
import { COEV } from "../core/coevolution.js";
import { FHEIF } from "../core/fheif.js";
import { GEOF } from "../core/geof.js";
import { SEF } from "../core/sef.js";
import { STR } from "../core/str.js";
import type { WorldConfig, WorldFile } from "./types.js";

/**
 * The deployment plan of a FOGA world: every reference registry of the twenty-three covenants plus the pieces a
 * world needs before any cell exists. Scenario-dependent components (policies, schemes, specifications,
 * eligibility modules that need a scheme id, adapters bound to a policy, per-cell accounts) are NOT part
 * of the world; the genesis runner creates them in T0/T1.
 *
 * Step ids are `<erc>/<ContractName>`; libraries are linked automatically by name within a repo.
 */
export interface DeployStep {
  id: string;
  bundleKey: string;
  /** Constructor arguments, computed once every previous step is known. */
  args: (ctx: PlanContext) => unknown[];
  /** Skip the step entirely (recorded as "skipped") when it returns a reason. */
  skip?: (ctx: PlanContext) => string | null;
  note?: string;
}

export interface WireStep {
  id: string;
  /**
   * Returns a list of transactions to send, each as a contract call description; `as` names the bundle key whose ABI
   * encodes the call when it is not the target's own (3.2.0: an ERC-1967 proxy is called through its implementation's).
   */
  calls: (ctx: PlanContext) => { stepId: string; fn: string; args: unknown[]; as?: string; note?: string }[];
  skip?: (ctx: PlanContext) => string | null;
}

export interface PlanContext {
  config: WorldConfig;
  bundle: Bundle;
  world: WorldFile;
  deployer: string;
  addr: (stepId: string) => string;
}

/**
 * The ERC8004Eligibility parameters a world config that names none gets (ERC-8447 revision 2.5, 2.1.3): a bond of 0.0001
 * ETH per declaration and per swarm, a tip of a tenth of it to whoever voids a lapsed one, and a maturity of two minutes —
 * short enough to wait out on a public chain, long enough that a declaration never counts in the block it was made in.
 */
export const DEFAULT_SWARM_ELIGIBILITY = { bond: "100000000000000", tip: "10000000000000", maturity: 120 } as const;

export function swarmEligibilityParams(c: { config: { params: WorldConfig["params"] } }): { bond: bigint; tip: bigint; maturity: number } {
  const p = c.config.params.swarm ?? DEFAULT_SWARM_ELIGIBILITY;
  return { bond: BigInt(p.bond), tip: BigInt(p.tip), maturity: Number(p.maturity) };
}

/** 3.2.0: the official ERC-8004 registries (erc-8004/erc-8004-contracts) and ERC-8458's verifier, as world step ids. */
export const ERC8004 = {
  /** The Reputation Registry: the address agents and readers use (an ERC-1967 proxy, as on public chains). */
  reputation: "reputation8004",
  /** Its implementation, ReputationRegistryUpgradeable 2.0.0. */
  reputationImpl: "8004/ReputationRegistryUpgradeable",
  /** The placeholder implementation the proxy is created with: the official deployment's proxy -> MinimalUUPS -> upgrade pattern. */
  minimalUUPS: "8004/HardhatMinimalUUPS",
} as const;
export const INCOME = { verifier: "8458/IncomeStatementVerifier", testAsset: "foga/FogaTestAsset" } as const;

/**
 * Why a world gets no Reputation Registry from FOGA, or null when it does. An attached world reads the chain's own
 * (its config lists it; FOGA never deploys one into a public world, where agents and readers use the official
 * instance). A world whose identity registry is the stub of an earlier lock cannot bind one: that stub has no
 * `isAuthorizedOrOwner`, the call the official registry makes to refuse feedback from an agent's owner and operators.
 */
export function reputationSkip(c: PlanContext): string | null {
  if (c.config.mode === "attach") return "attach mode: the chain's own ERC-8004 Reputation Registry is attached when the config lists it (reputation8004); FOGA deploys none into a public world";
  const id = c.world.contracts["identity8004"];
  if (id?.bundleKey) {
    const art = artifactAt(c.bundle, id.bundleKey, id.lock);
    if (art && !art.abi.some((f: any) => f.type === "function" && f.name === "isAuthorizedOrOwner")) {
      return `the world's identity registry is the ${id.lock ?? "earliest"} lock's stub, without isAuthorizedOrOwner: the official Reputation Registry cannot refuse self-feedback against it, so ERC-8458 does not apply to this world`;
    }
  }
  return null;
}

const initializeOf = (abi: string, identity: string): string => new Interface([abi]).encodeFunctionData("initialize", [identity]);

/** An attach-mode config that lists the contract linking a library has no use for a fresh copy of the library: the upstream deployment linked its own. */
function librariesLinkedUpstream(c: PlanContext, linkedBy: string): string | null {
  return c.config.mode === "attach" && c.config.contracts?.[linkedBy] ? `${linkedBy} is attached: its libraries were linked upstream` : null;
}

export const DEPLOY_PLAN: DeployStep[] = [
  {
    id: "identity8004",
    bundleKey: "foga:Identity8004Stub",
    args: () => [],
    skip: (ctx) => (ctx.config.identity8004.mode === "address" ? "attached to an existing ERC-8004 Identity Registry" : null),
    note: "LOCAL stand-in for the ERC-8004 Identity Registry with the official registry's semantics (3.2.0); public worlds attach the official registry instead",
  },

  // 3.2.0: the official ERC-8004 Reputation Registry (erc-8004/erc-8004-contracts b9e466c), deployed as upstream deploys
  // it — an ERC-1967 proxy created on a placeholder implementation, then upgraded to ReputationRegistryUpgradeable and
  // initialized with the identity registry (the wiring step) — bound to the world's identity registry
  { id: ERC8004.reputationImpl, bundleKey: "erc-8004-contracts:ReputationRegistryUpgradeable", args: () => [], skip: reputationSkip, note: "the official Reputation Registry's implementation (getVersion 2.0.0); reached through reputation8004" },
  { id: ERC8004.minimalUUPS, bundleKey: "erc-8004-contracts:HardhatMinimalUUPS", args: () => [], skip: reputationSkip, note: "the placeholder implementation the proxy is created with (upstream's proxy -> MinimalUUPS -> upgrade pattern); its owner is the deployer" },
  {
    id: ERC8004.reputation,
    bundleKey: "erc-8004-contracts:ERC1967Proxy",
    args: (c) => [c.addr(ERC8004.minimalUUPS), initializeOf("function initialize(address identityRegistry_)", c.addr("identity8004"))],
    skip: reputationSkip,
    note: "the ERC-8004 Reputation Registry: an ERC-1967 proxy, upgraded to ReputationRegistryUpgradeable by the wiring step and bound to the world's identity registry",
  },

  { id: "8338/SkillToken", bundleKey: "skill-token-standard:SkillToken", args: (c) => [c.config.params.skillToken.name, c.config.params.skillToken.symbol] },

  { id: "8414/TaskToken", bundleKey: "task-token-standard:TaskToken", args: (c) => [c.config.params.taskToken.name, c.config.params.taskToken.symbol] },
  { id: "8414/HashlockVerifier", bundleKey: "task-token-standard:HashlockVerifier", args: () => [] },

  { id: "8419/KYASchemeRegistry", bundleKey: "kya-standard:KYASchemeRegistry", args: () => [] },
  { id: "8419/KYARegistry", bundleKey: "kya-standard:KYARegistry", args: (c) => [c.addr("8419/KYASchemeRegistry")] },
  { id: "8419/KYAPolicyRegistry", bundleKey: "kya-standard:KYAPolicyRegistry", args: (c) => [c.addr("8419/KYARegistry")] },
  { id: "8419/ValidationRegistry8004", bundleKey: "kya-standard:ValidationRegistry8004", args: (c) => [c.addr("identity8004")], note: "spec-conforming ERC-8004 Validation Registry companion from kya-standard, bound to the world's identity registry" },
  { id: "8419/KYABridge8004", bundleKey: "kya-standard:KYABridge8004", args: (c) => [c.addr("8419/KYARegistry"), c.addr("8419/ValidationRegistry8004"), c.deployer] },
  { id: "8419/Groth16Verifier", bundleKey: "kya-standard:Groth16Verifier", args: () => [], note: "credential-pattern ZK-KYA verifier (kya_public_v1 circuit)" },
  { id: "8419/Groth16KYAVerifierAdapter", bundleKey: "kya-standard:Groth16KYAVerifierAdapter", args: (c) => [c.addr("8419/Groth16Verifier"), c.config.params.kya.issuerSetRoot, c.config.params.kya.epochLength, c.config.params.kya.epochGrace] },

  { id: "8434/AIDRegistry", bundleKey: "aid-standard:AIDRegistry", args: (c) => [c.config.params.aid.defaultLivenessWindow, c.config.params.aid.maxLivenessWindow] },

  { id: "8436/ACDFPolicyRegistry", bundleKey: "acd-framework:ACDFPolicyRegistry", args: () => [] },
  { id: "8436/ACDFRegistry", bundleKey: "acd-framework:ACDFRegistry", args: (c) => [c.addr("8436/ACDFPolicyRegistry")] },

  { id: "8444/ARDOnchainRegistry", bundleKey: "ard-onchain-framework:ARDOnchainRegistry", args: () => [], note: "owner = deployer; the four kinds are registered by the wiring step" },
  { id: "8444/SkillAdapter", bundleKey: "ard-onchain-framework:SkillAdapter", args: () => [] },
  { id: "8444/TaskAdapter", bundleKey: "ard-onchain-framework:TaskAdapter", args: () => [] },
  { id: "8444/AgentAdapter", bundleKey: "ard-onchain-framework:AgentAdapter", args: (c) => [c.addr("8434/AIDRegistry")], note: "bound to the world's ERC-8434 AIDRegistry (on Sepolia the upstream instance is bound to ARD's own fixture registry — see worlds/sepolia.json)" },
  { id: "8444/RegistryAdapter", bundleKey: "ard-onchain-framework:RegistryAdapter", args: () => [] },

  { id: "8447/SpecValidator", bundleKey: "swarm-ai-framework:SpecValidator", args: () => [], note: "external library" },
  { id: "8447/LifecycleLib", bundleKey: "swarm-ai-framework:LifecycleLib", args: () => [], note: "external library, links SpecValidator" },
  { id: "8447/MembershipLib", bundleKey: "swarm-ai-framework:MembershipLib", args: () => [], note: "external library" },
  { id: "8447/ResourceLib", bundleKey: "swarm-ai-framework:ResourceLib", args: () => [], note: "external library" },
  { id: "8447/SwarmRegistry", bundleKey: "swarm-ai-framework:SwarmRegistry", args: () => [[], []], note: "constructed with no resource kinds, as upstream did on Sepolia" },
  { id: "8447/AllowlistEligibility", bundleKey: "swarm-ai-framework:AllowlistEligibility", args: (c) => [c.deployer] },
  {
    id: "8447/ERC8004Eligibility",
    bundleKey: "swarm-ai-framework:ERC8004Eligibility",
    args: (c) => {
      const e = swarmEligibilityParams(c);
      return [c.addr("identity8004"), e.bond, e.tip, e.maturity];
    },
    note: "v0.5 (ERC-8447 revision 2.5): a bonded declaration per swarm that counts after the maturity (params.swarm)",
  },
  { id: "8447/IdentityStateEligibility", bundleKey: "swarm-ai-framework:IdentityStateEligibility", args: (c) => [c.addr("8434/AIDRegistry")] },
  { id: "8447/SwarmTenderAdapter", bundleKey: "swarm-ai-framework:SwarmTenderAdapter", args: (c) => [c.addr("8447/SwarmRegistry"), c.addr("8414/TaskToken")] },

  { id: "8454/AUFUnitRegistry", bundleKey: "aifi-unit-framework:AUFUnitRegistry", args: () => [] },
  { id: "8454/AUFAssertionRegistry", bundleKey: "aifi-unit-framework:AUFAssertionRegistry", args: (c) => [c.addr("8454/AUFUnitRegistry")] },

  { id: "8468/ASFEvaluation", bundleKey: "agent-safety-framework:ASFEvaluation", args: () => [], note: "external library" },
  { id: "8468/ASFLifecycle", bundleKey: "agent-safety-framework:ASFLifecycle", args: () => [], note: "external library, links ASFEvaluation" },
  { id: "8468/ASFSpecificationRegistry", bundleKey: "agent-safety-framework:ASFSpecificationRegistry", args: () => [] },
  { id: "8468/ASFBindingRegistry", bundleKey: "agent-safety-framework:ASFBindingRegistry", args: () => [], note: "links ASFEvaluation and ASFLifecycle" },

  { id: "8471/ADRFPolicyRegistry", bundleKey: "ai-dispute-resolution:ADRFPolicyRegistry", args: () => [] },
  { id: "8471/ADRFBindingModule", bundleKey: "ai-dispute-resolution:ADRFBindingModule", args: (c) => [c.addr("8471/ADRFPolicyRegistry")] },
  { id: "8471/ADRFFilingModule", bundleKey: "ai-dispute-resolution:ADRFFilingModule", args: (c) => [c.addr("8471/ADRFPolicyRegistry")] },
  { id: "8471/ADRFResolutionModule", bundleKey: "ai-dispute-resolution:ADRFResolutionModule", args: (c) => [c.addr("8471/ADRFPolicyRegistry")] },
  { id: "8471/ADRFDecisionModule", bundleKey: "ai-dispute-resolution:ADRFDecisionModule", args: (c) => [c.addr("8471/ADRFPolicyRegistry")] },
  { id: "8471/ADRFRecordModule", bundleKey: "ai-dispute-resolution:ADRFRecordModule", args: (c) => [c.addr("8471/ADRFPolicyRegistry")] },
  { id: "8471/ADRFOutcomeModule", bundleKey: "ai-dispute-resolution:ADRFOutcomeModule", args: (c) => [c.addr("8471/ADRFPolicyRegistry")] },
  {
    id: "8471/ADRFDisputeRegistry",
    bundleKey: "ai-dispute-resolution:ADRFDisputeRegistry",
    args: (c) => [
      c.addr("8471/ADRFPolicyRegistry"),
      c.addr("8471/ADRFBindingModule"),
      c.addr("8471/ADRFFilingModule"),
      c.addr("8471/ADRFResolutionModule"),
      c.addr("8471/ADRFDecisionModule"),
      c.addr("8471/ADRFRecordModule"),
      c.addr("8471/ADRFOutcomeModule"),
    ],
    note: "router over six delegatecall modules (each unit fits Sepolia's per-transaction gas cap)",
  },
  { id: "8471/DuplicateSettlementVerifier", bundleKey: "ai-dispute-resolution:DuplicateSettlementVerifier", args: () => [] },
  { id: "8471/DeclaredVersionVerifier", bundleKey: "ai-dispute-resolution:DeclaredVersionVerifier", args: () => [] },
  { id: "8471/AttestorQuorumRule", bundleKey: "ai-dispute-resolution:AttestorQuorumRule", args: (c) => [c.addr("8471/ADRFDisputeRegistry")], note: "the reference attestor rule, built for the world's dispute registry (revision 5 onwards: it reads the case's clock and sub-questions there)" },
  { id: "8471/ADRFACDFBridge", bundleKey: "ai-dispute-resolution:ADRFACDFBridge", args: (c) => [c.addr("8471/ADRFDisputeRegistry"), c.addr("8436/ACDFRegistry")] },
  { id: "8471/ADRFServiceEscrow", bundleKey: "ai-dispute-resolution:ADRFServiceEscrow", args: (c) => [c.addr("8471/ADRFDisputeRegistry")], note: "service escrow example (obligation source + executor); bound to a policy by the genesis runner" },

  // ERC-8490 (an extension in 0.8.0; docs/meditation.md): the maintenance registry a cell enrolls in through its account
  { id: "8490/AgentMeditationRegistry", bundleKey: "agent-meditation-mechanism:AgentMeditationRegistry", args: () => [], note: "Agent Meditation Mechanism registry (no constructor arguments; clock mode=timestamp)" },

  // ERC-8489 (an extension in 0.9.0; docs/flows.md): the paradigm, channel and participation registries, the composite predicate
  // verifier, the event anchor, the two companions, and FOGA's own identity predicate verifier over the world's registries
  { id: "8489/AIFPParadigmRegistry", bundleKey: "aif-paradigm:AIFPParadigmRegistry", args: () => [], note: "Agent Information Flow Paradigm: paradigm registry (clock mode=timestamp)" },
  { id: "8489/AIFPCompositeVerifier", bundleKey: "aif-paradigm:AIFPCompositeVerifier", args: () => [], note: "the composite predicate verifier (every leaf call given leafGasLimit() in full, or the evaluation fails without an outcome)" },
  { id: "8489/AIFPChannelRegistry", bundleKey: "aif-paradigm:AIFPChannelRegistry", args: (c) => [c.addr("8489/AIFPParadigmRegistry")], note: "the channel registry; the wiring step links the participation registry" },
  { id: "8489/AIFPParticipationRegistry", bundleKey: "aif-paradigm:AIFPParticipationRegistry", args: (c) => [c.addr("8489/AIFPChannelRegistry"), c.addr("8489/AIFPParadigmRegistry"), c.addr("8489/AIFPCompositeVerifier")] },
  { id: "8489/AIFPEventAnchor", bundleKey: "aif-paradigm:AIFPEventAnchor", args: (c) => [c.addr("8489/AIFPChannelRegistry"), c.addr("8489/AIFPParticipationRegistry")], note: "the event-anchor profile: a cell anchors what it publishes" },
  { id: "8489/AIFPObjectionWindow", bundleKey: "aif-paradigm:AIFPObjectionWindow", args: (c) => [c.addr("8489/AIFPChannelRegistry"), c.addr("8489/AIFPParticipationRegistry")], note: "companion (objection-window profile); not used by FOGA's paradigms in 0.9.0" },
  { id: "8489/AIFPSubjectSet", bundleKey: "aif-paradigm:AIFPSubjectSet", args: (c) => [c.deployer], note: "an allowlist subject set owned by the deployer; not used by FOGA's paradigms" },
  { id: "8489/FogaIdentityVerifier", bundleKey: "foga:FogaIdentityVerifier", args: (c) => [c.addr("identity8004"), c.addr("8434/AIDRegistry")], note: "FOGA's identity predicate verifier (ERC-8489 kind 7): the subject's account owns an ERC-8004 identity in the world's registry and its ERC-8434 anchor is ACTIVE" },

  // The five covenants of 2.0.0 (docs/world.md, "The seventeen"). A world written before them is extended in place:
  // `foga world deploy --resume` on its file adds what is missing and changes nothing that is there (worldId, addresses, wiring).
  // ERC-8501: the declaration registry (a cell's object document and profiles)
  { id: GEOF.registry, bundleKey: "geo-framework:GEOFRegistry", args: () => [], note: "Generative Engine Optimization Framework registry (no constructor arguments; clock mode=timestamp)" },

  // ERC-8506: the supplier records and the ledger; a wrapper (ERC-20 over one series) is constructed per series and is no world contract
  { id: AITO.records, bundleKey: "ai-inference-token:AITORecords", args: () => [], note: "AITO supplier records (no constructor arguments)" },
  { id: AITO.ledger, bundleKey: "ai-inference-token:AITOLedger", args: () => [], note: "AITO reference ledger: series, issuance, holds and claims (stock-quota shape; EIP-712 domain AITO/1)" },

  // ERC-8507: the registry, the guard, and the bound-anchor relation over the world's AID registry; the credential-history evaluator takes a scheme and a ledger (genesis)
  { id: AAF.registry, bundleKey: "agent-allowlist-framework:AAFRegistry", args: () => [], note: "AAF list registry (no constructor arguments)" },
  { id: AAF.guard, bundleKey: "agent-allowlist-framework:AAFGuard", args: () => [], note: "AAF guard: adopt, amend, assess, enforce, admissionOf (no constructor arguments)" },
  { id: AAF.boundAnchorRelation, bundleKey: "agent-allowlist-framework:AAFBoundAnchorRelation", args: (c) => [c.addr("8434/AIDRegistry")], note: "relation source: the anchor bound to an agent identity, over the world's ERC-8434 AIDRegistry (on Sepolia the upstream instance is bound to AAF's own fixture registry)" },
  // 2.0.3: FOGA's evaluator for the default admission (docs/admission.md): the account owns an ERC-8004 identity in the world's registry
  { id: AAF.identityEvaluator, bundleKey: "foga:FogaIdentityEvaluator", args: (c) => [c.addr("identity8004"), c.addr("8434/AIDRegistry")], note: "FOGA's ERC-8507 evaluator: the subject account owns an agent in the world's ERC-8004 registry (rules registered, active, bound over the world's ERC-8434 registry); the allow list of a cell's default admission" },

  // ERC-8523: the two external libraries, the three registries, the three evidence adapters (stateless: the source is named per probe); the interaction gate takes a policy id (genesis T10)
  { id: ACCF.manifestLib, bundleKey: "ai-cell-completeness:ACCFManifestLib", args: () => [], skip: (c) => librariesLinkedUpstream(c, ACCF.units), note: "external library (manifest roots, dependency closures, digests)" },
  { id: ACCF.grantLib, bundleKey: "ai-cell-completeness:ACCFGrantLib", args: () => [], skip: (c) => librariesLinkedUpstream(c, ACCF.units), note: "external library (operator grants)" },
  { id: ACCF.units, bundleKey: "ai-cell-completeness:ACCFUnitRegistry", args: () => [], note: "ACCF unit registry: descriptors, manifests, membership, control, succession; links ACCFManifestLib and ACCFGrantLib; clock mode=timestamp" },
  { id: ACCF.profiles, bundleKey: "ai-cell-completeness:ACCFProfileRegistry", args: () => [], note: "ACCF profile registry (no constructor arguments)" },
  { id: ACCF.statements, bundleKey: "ai-cell-completeness:ACCFStatementRegistry", args: (c) => [c.addr(ACCF.units), c.addr(ACCF.profiles)], note: "ACCF statement registry over the world's unit and profile registries; clock mode=timestamp" },
  { id: ACCF.adapter8419, bundleKey: "ai-cell-completeness:ACCFAdapter8419", args: () => [], note: "evidence adapter: one ERC-8419 assertion" },
  { id: ACCF.adapter8468, bundleKey: "ai-cell-completeness:ACCFAdapter8468", args: () => [], note: "evidence adapter: one ERC-8468 binding" },
  { id: ACCF.adapter8490, bundleKey: "ai-cell-completeness:ACCFAdapter8490", args: () => [], note: "evidence adapter: an ERC-8490 maintenance state" },

  // ERC-8525: the registry, the ledger and the grant authorizer, the two bound to the registry
  { id: FHEIF.registry, bundleKey: "fhe-interaction-framework:FHEIFRegistry", args: () => [], note: "FHE-IF registry: evaluation profiles and keys (no constructor arguments)" },
  { id: FHEIF.ledger, bundleKey: "fhe-interaction-framework:FHEIFLedger", args: (c) => [c.addr(FHEIF.registry)], note: "FHE-IF ledger of interactions, bound to the world's registry" },
  { id: FHEIF.authorizer, bundleKey: "fhe-interaction-framework:FHEIFGrantAuthorizer", args: (c) => [c.addr(FHEIF.registry)], note: "FHE-IF grant authorizer, bound to the world's registry" },

  // ERC-8536 (3.0.0): the recruitment registry with its external placement library, the ERC-8447 placement sink over the world's swarm registry, the ERC-8414 task source and the ascending-bid selection module; per-round modules (screen, bond) are not world contracts
  { id: STR.placementLib, bundleKey: "swarm-task-recruitment:PlacementLib", args: () => [], skip: (c) => librariesLinkedUpstream(c, STR.registry), note: "external library (selection and delivery)" },
  { id: STR.registry, bundleKey: "swarm-task-recruitment:RecruitmentRegistry", args: () => [], note: "STR registry: mandates, calls, rounds, assents, selections, placements; links PlacementLib; holds no value and opens no seat" },
  { id: STR.adapter, bundleKey: "swarm-task-recruitment:SwarmPlacementAdapter", args: (c) => [c.addr(STR.registry), c.addr("8447/SwarmRegistry")], note: "placement sink: opens a seat in an ERC-8447 swarm (admit, then join by the member's charter signature) when the registry delivers" },
  { id: STR.taskSource, bundleKey: "swarm-task-recruitment:TaskTenderSource", args: () => [], note: "obligation source over ERC-8414 task tenders: status, version, hash, publisher (no constructor arguments)" },
  { id: STR.bidSelection, bundleKey: "swarm-task-recruitment:AscendingBidSelection", args: (c) => [c.addr(STR.registry)], note: "selection module: a frozen pool ranked by ascending bid" },

  // ERC-8537 (3.0.0): the router over its four modules, which share one storage layout
  { id: COEV.session, bundleKey: "agent-coevolution:SessionModule", args: () => [], note: "Agent Coevolution session module (no constructor arguments)" },
  { id: COEV.candidate, bundleKey: "agent-coevolution:CandidateModule", args: () => [], note: "Agent Coevolution candidate module (no constructor arguments)" },
  { id: COEV.statement, bundleKey: "agent-coevolution:StatementModule", args: () => [], note: "Agent Coevolution statement module (no constructor arguments)" },
  { id: COEV.view, bundleKey: "agent-coevolution:ViewModule", args: () => [], note: "Agent Coevolution view module (no constructor arguments)" },
  { id: COEV.registry, bundleKey: "agent-coevolution:AgentCoevolutionRegistry", args: (c) => [c.addr(COEV.session), c.addr(COEV.candidate), c.addr(COEV.statement), c.addr(COEV.view)], note: "Agent Coevolution registry: a router over the four modules; records only, no selection logic, no funds" },

  // ERC-8548 (3.0.0): the registry (Tier A) and the journal (Tier B) with their three linked logic libraries; a stream names its ERC-8454 unit registry itself
  { id: ATB.registryLogic, bundleKey: "agent-trial-balance:ATBRegistryLogic", args: () => [], skip: (c) => librariesLinkedUpstream(c, ATB.registry), note: "external library (registry logic)" },
  { id: ATB.posting, bundleKey: "agent-trial-balance:ATBJournalPosting", args: () => [], skip: (c) => librariesLinkedUpstream(c, ATB.journal), note: "external library (journal postings)" },
  { id: ATB.sealing, bundleKey: "agent-trial-balance:ATBJournalSealing", args: () => [], skip: (c) => librariesLinkedUpstream(c, ATB.journal), note: "external library (journal seals)" },
  { id: ATB.registry, bundleKey: "agent-trial-balance:ATBRegistry", args: () => [], note: "ATB registry: streams, closes, reviews (Tier A); links ATBRegistryLogic" },
  { id: ATB.journal, bundleKey: "agent-trial-balance:ATBJournal", args: (c) => [c.addr(ATB.registry)], note: "ATB journal: charts, postings, seals (Tier B), bound to the world's registry; links ATBJournalPosting and ATBJournalSealing" },

  // ERC-8568 (4.0.0): the measure registry and the observation registry bound to it; native subjects are the world's ERC-8447 swarms, checked at the registry a series names
  { id: SEF.measures, bundleKey: "swarm-entropy-framework:SEFMeasureRegistry", args: () => [], note: "SEF measure registry: immutable, content-addressed measurement rules (no constructor arguments)" },
  { id: SEF.registry, bundleKey: "swarm-entropy-framework:SwarmEntropyRegistry", args: (c) => [c.addr(SEF.measures)], note: "SEF observation registry: series, observations, comparisons, recomputations, associations, annotations; bound to the world's measure registry; the values are recomputed off chain" },

  // ERC-8584 (4.0.0): the entry resolver, the ERC's only on-chain surface; any account publishes an unused identifier and controls it
  { id: ARW.resolver, bundleKey: "agent-random-walk:ARWEntryResolver", args: () => [], note: "ARW entry resolver: (status, version, descriptor digest, URI) per environment identifier; the environments themselves are served by their controllers (a FOGA node serves its own)" },

  // ERC-8458 (3.2.0): the optional verifier, stateless; the statements themselves are entries of the Reputation Registry
  { id: INCOME.verifier, bundleKey: "agent-income-statements:IncomeStatementVerifier", args: () => [], note: "ERC-8458's verifier: proves one payment against a statement's root (membership only); holds no state" },
  // 3.2.0: an ERC-20 of a local world, so payments, income statements and the books' named assets can be exercised end to
  // end without a token of value; never deployed into a public world
  {
    id: INCOME.testAsset,
    bundleKey: "foga:FogaTestAsset",
    args: () => ["FOGA Test Asset", "FTA", 6],
    skip: (c) => (c.config.mode === "attach" || c.config.network !== "anvil" ? "a local world's test token only" : null),
    note: "LOCAL ERC-20 for exercising ERC-8458 statements and the books' named assets (6 decimals; the deployer mints); a public world has none",
  },
];

export const WIRE_PLAN: WireStep[] = [
  {
    id: "8004/upgradeReputation",
    // the deployer, the placeholder's owner, upgrades the proxy to the Reputation Registry and initializes it with the
    // world's identity registry (reinitializer 2, owner only), as upstream's deployment does; an attached registry was
    // set up upstream, and a world without one has nothing to upgrade
    skip: (c) => (!c.world.contracts[ERC8004.reputation] ? "no Reputation Registry in this world" : c.world.steps.some((s) => s.id === ERC8004.reputation && s.status === "attached") ? "Reputation Registry attached: upgraded and initialized upstream" : null),
    calls: (c) => [
      {
        stepId: ERC8004.reputation,
        fn: "upgradeToAndCall",
        as: "erc-8004-contracts:HardhatMinimalUUPS",
        args: [c.addr(ERC8004.reputationImpl), initializeOf("function initialize(address identityRegistry_)", c.addr("identity8004"))],
        note: "ReputationRegistryUpgradeable, initialized with identity8004",
      },
    ],
  },
  {
    id: "8489/setParticipationRegistry",
    // the channel registry learns its participation registry once (the deployer's call); an attached registry was wired upstream
    skip: (c) => (c.world.steps.some((s) => s.id === "8489/AIFPChannelRegistry" && s.status === "attached") ? "channel registry attached: wired upstream" : !c.world.contracts["8489/AIFPChannelRegistry"] ? "no ERC-8489 channel registry in this world" : null),
    calls: (c) => [{ stepId: "8489/AIFPChannelRegistry", fn: "setParticipationRegistry", args: [c.addr("8489/AIFPParticipationRegistry")], note: "participation registry" }],
  },
  {
    id: "8444/registerKinds",
    // An attached registry was wired upstream (its owner key registered the kinds); only a registry this run deployed is wired here.
    skip: (c) => (c.world.steps.some((s) => s.id === "8444/ARDOnchainRegistry" && s.status === "attached") ? "ARD registry attached: the kinds were registered upstream" : null),
    calls: (c) => {
      const kinds = c.bundle.extras["ard-onchain-framework"]?.kindIds?.kinds as Record<string, string> | undefined;
      if (!kinds) throw new Error("bundle extras lack ARD kind ids (ard-onchain-framework/kindIds)");
      const uris = c.config.params.ard.kindURIs;
      const adapters: Record<string, string> = {
        skill: "8444/SkillAdapter",
        task: "8444/TaskAdapter",
        agent: "8444/AgentAdapter",
        registry: "8444/RegistryAdapter",
      };
      return Object.entries(adapters).map(([kind, step]) => ({
        stepId: "8444/ARDOnchainRegistry",
        fn: "registerKind",
        args: [kinds[kind], c.addr(step), uris[kind] ?? ""],
        note: `kind ${kind} -> ${step}`,
      }));
    },
  },
];
