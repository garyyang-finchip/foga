import { AAF } from "../core/aaf.js";
import { ACCF } from "../core/accf.js";
import { ARW } from "../core/arw.js";
import { ATB } from "../core/atb.js";
import { COEV } from "../core/coevolution.js";
import { FHEIF } from "../core/fheif.js";
import { GEOF } from "../core/geof.js";
import { SEF } from "../core/sef.js";
import { STR } from "../core/str.js";
import { DEFAULT_SWARM_ELIGIBILITY } from "../world/plan.js";
import type { WorldFile } from "../world/types.js";

/**
 * Layer-4 wiring checks: a view call on `subject` whose result must equal the address of `expectRef`
 * (another world contract), a value from the world's parameters, or an explicit expectation recorded in
 * the world file under wiring.expectations["<subject>.<fn>"]. Subjects or references absent from the world
 * are reported as Not applicable, never silently skipped.
 */
export interface WiringCheck {
  subject: string;
  fn: string;
  args?: (world: WorldFile) => unknown[] | null;
  expectRef?: string;
  expectParam?: (world: WorldFile) => unknown;
  label?: string;
  /** The bundle key whose ABI encodes the call when the subject is a proxy (3.2.0: the official Reputation Registry). */
  as?: string;
}

function kind(world: WorldFile, name: string): unknown[] | null {
  const kinds = (world.wiring?.["8444/kindIds"] ?? null) as Record<string, string> | null;
  return kinds?.[name] ? [kinds[name]] : null;
}

export const WIRING_CHECKS: WiringCheck[] = [
  { subject: "8419/KYARegistry", fn: "getSchemeRegistry", expectRef: "8419/KYASchemeRegistry" },
  { subject: "8419/KYAPolicyRegistry", fn: "kyaRegistry", expectRef: "8419/KYARegistry" },
  { subject: "8419/ValidationRegistry8004", fn: "getIdentityRegistry", expectRef: "identity8004" },
  { subject: "8419/KYABridge8004", fn: "kyaRegistry", expectRef: "8419/KYARegistry" },
  { subject: "8419/KYABridge8004", fn: "validationRegistry", expectRef: "8419/ValidationRegistry8004" },
  { subject: "8419/KYABridge8004", fn: "identityRegistry", expectRef: "identity8004" },
  { subject: "8419/Groth16KYAVerifierAdapter", fn: "groth16", expectRef: "8419/Groth16Verifier" },
  { subject: "8419/Groth16KYAVerifierAdapter", fn: "requiredIssuerSetRoot", expectParam: (w) => w.params.kya.issuerSetRoot },
  { subject: "8419/Groth16KYAVerifierAdapter", fn: "epochLength", expectParam: (w) => w.params.kya.epochLength },

  { subject: "8434/AIDRegistry", fn: "defaultLivenessWindow", expectParam: (w) => w.params.aid.defaultLivenessWindow },
  { subject: "8434/AIDRegistry", fn: "maxLivenessWindow", expectParam: (w) => w.params.aid.maxLivenessWindow },

  { subject: "8436/ACDFRegistry", fn: "policies", expectRef: "8436/ACDFPolicyRegistry" },

  { subject: "8444/ARDOnchainRegistry", fn: "kindAdapter", args: (w) => kind(w, "skill"), expectRef: "8444/SkillAdapter", label: "kindAdapter(skill)" },
  { subject: "8444/ARDOnchainRegistry", fn: "kindAdapter", args: (w) => kind(w, "task"), expectRef: "8444/TaskAdapter", label: "kindAdapter(task)" },
  { subject: "8444/ARDOnchainRegistry", fn: "kindAdapter", args: (w) => kind(w, "agent"), expectRef: "8444/AgentAdapter", label: "kindAdapter(agent)" },
  { subject: "8444/ARDOnchainRegistry", fn: "kindAdapter", args: (w) => kind(w, "registry"), expectRef: "8444/RegistryAdapter", label: "kindAdapter(registry)" },
  { subject: "8444/AgentAdapter", fn: "identityRegistry", expectRef: "8434/AIDRegistry" },

  { subject: "8447/SwarmTenderAdapter", fn: "swarms", expectRef: "8447/SwarmRegistry" },
  { subject: "8447/SwarmTenderAdapter", fn: "task", expectRef: "8414/TaskToken" },
  { subject: "8447/ERC8004Eligibility", fn: "identity", expectRef: "identity8004" },
  // v0.5 (ERC-8447 revision 2.5, 2.1.3): the bond, the tip and the maturity the world's parameters name (a v0.3 entry has none: NotApplicable)
  { subject: "8447/ERC8004Eligibility", fn: "bond", expectParam: (w) => (w.params.swarm ?? DEFAULT_SWARM_ELIGIBILITY).bond },
  { subject: "8447/ERC8004Eligibility", fn: "tip", expectParam: (w) => (w.params.swarm ?? DEFAULT_SWARM_ELIGIBILITY).tip },
  { subject: "8447/ERC8004Eligibility", fn: "maturity", expectParam: (w) => (w.params.swarm ?? DEFAULT_SWARM_ELIGIBILITY).maturity },
  { subject: "8447/IdentityStateEligibility", fn: "identities", expectRef: "8434/AIDRegistry" },
  { subject: "8447/SwarmDecisionAdapter", fn: "swarms", expectRef: "8447/SwarmRegistry" },
  { subject: "8447/SwarmDecisionAdapter", fn: "decisions", expectRef: "8436/ACDFRegistry" },

  { subject: "8454/AUFAssertionRegistry", fn: "unitRegistry", expectRef: "8454/AUFUnitRegistry" },

  { subject: "8468/ASFTaskTenderAdapter", fn: "registry", expectRef: "8468/ASFBindingRegistry" },
  { subject: "8468/ASFTaskTenderAdapter", fn: "task", expectRef: "8414/TaskToken" },

  { subject: "8471/ADRFDisputeRegistry", fn: "policies", expectRef: "8471/ADRFPolicyRegistry" },
  { subject: "8471/ADRFDisputeRegistry", fn: "bindingModule", expectRef: "8471/ADRFBindingModule" },
  { subject: "8471/ADRFDisputeRegistry", fn: "filingModule", expectRef: "8471/ADRFFilingModule" },
  { subject: "8471/ADRFDisputeRegistry", fn: "resolutionModule", expectRef: "8471/ADRFResolutionModule" },
  { subject: "8471/ADRFDisputeRegistry", fn: "decisionModule", expectRef: "8471/ADRFDecisionModule" },
  { subject: "8471/ADRFDisputeRegistry", fn: "recordModule", expectRef: "8471/ADRFRecordModule" },
  { subject: "8471/ADRFDisputeRegistry", fn: "outcomeModule", expectRef: "8471/ADRFOutcomeModule" },
  { subject: "8471/ADRFACDFBridge", fn: "adrf", expectRef: "8471/ADRFDisputeRegistry" },
  { subject: "8471/ADRFACDFBridge", fn: "acdf", expectRef: "8436/ACDFRegistry" },
  { subject: "8471/ADRFServiceEscrow", fn: "adrf", expectRef: "8471/ADRFDisputeRegistry" },
  // revision 5 onwards (2.1.3): the reference attestor rule is built for one dispute registry (a revision-4 rule has no such getter: NotApplicable)
  { subject: "8471/AttestorQuorumRule", fn: "registry", expectRef: "8471/ADRFDisputeRegistry" },

  // ERC-8489 (an extension): one deployment is one clock domain, so the registries, the anchor and FOGA's verifier point at each other and at the world's own registries
  { subject: "8489/AIFPChannelRegistry", fn: "paradigmRegistry", expectRef: "8489/AIFPParadigmRegistry" },
  { subject: "8489/AIFPChannelRegistry", fn: "participationRegistry", expectRef: "8489/AIFPParticipationRegistry" },
  { subject: "8489/AIFPParticipationRegistry", fn: "channelRegistry", expectRef: "8489/AIFPChannelRegistry" },
  { subject: "8489/AIFPParticipationRegistry", fn: "paradigmRegistry", expectRef: "8489/AIFPParadigmRegistry" },
  { subject: "8489/AIFPParticipationRegistry", fn: "verifier", expectRef: "8489/AIFPCompositeVerifier" },
  { subject: "8489/AIFPEventAnchor", fn: "channelRegistry", expectRef: "8489/AIFPChannelRegistry" },
  { subject: "8489/AIFPEventAnchor", fn: "participationRegistry", expectRef: "8489/AIFPParticipationRegistry" },
  { subject: "8489/FogaIdentityVerifier", fn: "identityRegistry", expectRef: "identity8004" },
  { subject: "8489/FogaIdentityVerifier", fn: "aidRegistry", expectRef: "8434/AIDRegistry" },

  // The five covenants of 2.0.0: what is bound at construction points at the world's own registries
  { subject: AAF.boundAnchorRelation, fn: "anchors", expectRef: "8434/AIDRegistry" },
  { subject: AAF.identityEvaluator, fn: "identityRegistry", expectRef: "identity8004" },
  { subject: AAF.identityEvaluator, fn: "aidRegistry", expectRef: "8434/AIDRegistry" },
  { subject: ACCF.statements, fn: "units", expectRef: ACCF.units },
  { subject: ACCF.statements, fn: "profiles", expectRef: ACCF.profiles },
  { subject: FHEIF.ledger, fn: "registry", expectRef: FHEIF.registry },
  { subject: FHEIF.authorizer, fn: "registry", expectRef: FHEIF.registry },
  // 3.0.0: the placement sink seats members for the world's recruitment registry in the world's swarm registry; the selection module ranks that registry's pools
  { subject: STR.adapter, fn: "kernel", expectRef: STR.registry },
  { subject: STR.adapter, fn: "swarms", expectRef: "8447/SwarmRegistry" },
  { subject: STR.bidSelection, fn: "registry", expectRef: STR.registry },
  { subject: COEV.registry, fn: "sessionModule", expectRef: COEV.session },
  { subject: COEV.registry, fn: "candidateModule", expectRef: COEV.candidate },
  { subject: COEV.registry, fn: "statementModule", expectRef: COEV.statement },
  { subject: COEV.registry, fn: "viewModule", expectRef: COEV.view },
  { subject: ATB.journal, fn: "registry", expectRef: ATB.registry },
  // 4.0.0: the observation registry reads its measures from the world's measure registry
  { subject: SEF.registry, fn: "measureRegistry", expectRef: SEF.measures },
  // 3.2.0: the ERC-8004 Reputation Registry (a proxy) is bound to the world's identity registry: the registry ERC-8458's
  // statements are about and the one it asks to refuse self-feedback
  { subject: "reputation8004", fn: "getIdentityRegistry", expectRef: "identity8004", as: "erc-8004-contracts:ReputationRegistryUpgradeable" },
];

/** 3.2.0: the ABI a check or readout of `subject` is encoded with: the one it names, else the entry's own. */
export const REPUTATION_ABI_KEY = "erc-8004-contracts:ReputationRegistryUpgradeable";

/** The ERC-1967 implementation slot: bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1). */
export const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

/** Layer-4 readouts: authority slots worth seeing even when nothing is expected of them. */
export const READOUTS: { subject: string; fn: string; as?: string }[] = [
  { subject: "reputation8004", fn: "getVersion", as: REPUTATION_ABI_KEY },
  { subject: "reputation8004", fn: "owner", as: REPUTATION_ABI_KEY },
  { subject: "8444/ARDOnchainRegistry", fn: "owner" },
  { subject: "8419/KYABridge8004", fn: "owner" },
  { subject: "8447/AllowlistEligibility", fn: "owner" },
  { subject: "8471/ADRFServiceEscrow", fn: "admin" },
  { subject: "8471/ADRFServiceEscrow", fn: "bindingId" },
  { subject: "8454/AUFUnitRegistry", fn: "unitCount" },
  // ERC-8490 (an extension): the registry's clock mode — mode=timestamp is what the maintenance module assumes
  { subject: "8490/AgentMeditationRegistry", fn: "CLOCK_MODE" },
  // ERC-8489 (an extension): the clock domain of the channel registry, and the gas bound of one predicate leaf
  { subject: "8489/AIFPChannelRegistry", fn: "CLOCK_MODE" },
  { subject: "8489/AIFPCompositeVerifier", fn: "leafGasLimit" },
  // v0.1.1 (the composite verifiers attached before 2.1.3) named it as a constant; each readout is made only where the ABI has it
  { subject: "8489/AIFPCompositeVerifier", fn: "LEAF_GAS_LIMIT" },
  // 2.0.0: the clock domains of the declaration registry and of the two ACCF registries that keep time
  { subject: GEOF.registry, fn: "CLOCK_MODE" },
  { subject: ACCF.units, fn: "CLOCK_MODE" },
  { subject: ACCF.statements, fn: "CLOCK_MODE" },
  { subject: STR.registry, fn: "CLOCK_MODE" },
  { subject: ATB.registry, fn: "streamCount" },
  // 4.0.0: the resolver's status encoding, as the ERC fixes it (ACTIVE = 1, RETIRED = 3)
  { subject: ARW.resolver, fn: "STATUS_ACTIVE" },
  { subject: ARW.resolver, fn: "STATUS_RETIRED" },
];
