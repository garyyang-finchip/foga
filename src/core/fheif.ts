import { TypedDataEncoder, ZeroHash, getAddress, keccak256, solidityPacked, type Contract, type ContractRunner, type TransactionReceipt, type TypedDataDomain } from "ethers";
import { abi, keccakJcs, keccakUtf8 } from "./canonical.js";
import { eventArgs, type World } from "./world.js";

/**
 * ERC-8525 FHE Interaction Framework (FHE-IF): a registry of crypto profiles, key contexts with their epochs, activity
 * scopes with their policy versions and disclosure views; a ledger of protected objects, operations, disclosures,
 * evidence and anchored records; and an example authorizer (a table of grants) that answers, for one policy version,
 * whether a subject holds a capability. 2.0.0 carried the world layer (the three contracts deployed, attached,
 * checked); 2.1.0 brings the cell's part (docs/confidential.md): the test-only profile it declares, the executor of an
 * admitted operation, the holder that checks a release again before it attests, and the re-execution that supports a
 * result — through its account, under the `confidential` scope group.
 *
 * Everything here is pure, or a read or an encoding against the world's three contracts. The identifiers are computed
 * as the reference ledger computes them, and the ERC's own vectors hold them to it (test/fheif.test.ts).
 */
export const FHEIF = {
  registry: "8525/FHEIFRegistry",
  ledger: "8525/FHEIFLedger",
  authorizer: "8525/FHEIFGrantAuthorizer",
} as const;

/** As published in assets/erc-8525/vectors/constants.json. */
export const FHEIF_INTERFACE_IDS = {
  IFHEIFRegistry: "0x2b46110f",
  IFHEIFLedger: "0x037b2205",
  IFHEIFAuthorizer: "0xb293c9c5",
} as const;

/** The ledger's EIP-712 domain (name, version). */
export const FHEIF_DOMAIN = { name: "FHE Interaction Framework", version: "1" } as const;

/** A well-known identifier: the keccak256 hash of its name. */
export const wellKnown = (name: string): string => keccakUtf8(name);

export const EVAL = {
  homomorphic: wellKnown("fheif.evaluation.homomorphic"),
  mixed: wellKnown("fheif.evaluation.mixed"),
  "test-only": wellKnown("fheif.evaluation.test-only"),
} as const;
export type EvaluationClassName = keyof typeof EVAL;

export const RECORD_MODE = { open: wellKnown("fheif.record.open"), committed: wellKnown("fheif.record.committed") } as const;

export const CAP = {
  "submit-input": wellKnown("fheif.capability.submit-input"),
  "request-operation": wellKnown("fheif.capability.request-operation"),
  "execute-operation": wellKnown("fheif.capability.execute-operation"),
  "accept-result": wellKnown("fheif.capability.accept-result"),
  "request-disclosure": wellKnown("fheif.capability.request-disclosure"),
  "receive-view": wellKnown("fheif.capability.receive-view"),
  "approve-disclosure": wellKnown("fheif.capability.approve-disclosure"),
  "anchor-record": wellKnown("fheif.capability.anchor-record"),
} as const;
export type CapabilityName = keyof typeof CAP;

export const PROGRAM_IDENTITY = wellKnown("fheif.program.identity");
export const AUDIENCE_PUBLIC = "0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF";

export const PROP = {
  "input-well-formed": wellKnown("fheif.proposition.input-well-formed"),
  "input-constraint": wellKnown("fheif.proposition.input-constraint"),
  "operation-correct": wellKnown("fheif.proposition.operation-correct"),
  "decryption-correct": wellKnown("fheif.proposition.decryption-correct"),
  "disclosure-authorized": wellKnown("fheif.proposition.disclosure-authorized"),
  "business-accepted": wellKnown("fheif.proposition.business-accepted"),
} as const;

export const MECH = {
  none: wellKnown("fheif.mechanism.none"),
  "self-declared": wellKnown("fheif.mechanism.self-declared"),
  "re-execution": wellKnown("fheif.mechanism.re-execution"),
  committee: wellKnown("fheif.mechanism.committee"),
  "zk-proof": wellKnown("fheif.mechanism.zk-proof"),
  "tee-attestation": wellKnown("fheif.mechanism.tee-attestation"),
  "optimistic-challenge": wellKnown("fheif.mechanism.optimistic-challenge"),
  "designated-verifier": wellKnown("fheif.mechanism.designated-verifier"),
  "ledger-state": wellKnown("fheif.mechanism.ledger-state"),
} as const;

export const REASON = {
  unsupported: wellKnown("fheif.reason.unsupported"),
  incompatible: wellKnown("fheif.reason.incompatible"),
  undeterminable: wellKnown("fheif.reason.undeterminable"),
  resource: wellKnown("fheif.reason.resource"),
  expired: wellKnown("fheif.reason.expired"),
  "not-yet-valid": wellKnown("fheif.reason.not-yet-valid"),
  "scope-paused": wellKnown("fheif.reason.scope-paused"),
  "scope-closed": wellKnown("fheif.reason.scope-closed"),
  "policy-superseded": wellKnown("fheif.reason.policy-superseded"),
  "epoch-not-usable": wellKnown("fheif.reason.epoch-not-usable"),
  "view-retired": wellKnown("fheif.reason.view-retired"),
  "not-authorized": wellKnown("fheif.reason.not-authorized"),
} as const;
export type ReasonName = keyof typeof REASON;

export const RECORD_KIND_FHEIF = { disclosure: wellKnown("fheif.record-kind.disclosure"), "batch-root": wellKnown("fheif.record-kind.batch-root") } as const;

/** Every name of section 3 with its identifier, in the ERC's order (the vectors list them so). */
export const WELL_KNOWN_NAMES: string[] = [
  ...Object.keys(EVAL).map((n) => `fheif.evaluation.${n}`),
  ...Object.keys(RECORD_MODE).map((n) => `fheif.record.${n}`),
  ...Object.keys(CAP).map((n) => `fheif.capability.${n}`),
  "fheif.program.identity",
  ...Object.keys(PROP).map((n) => `fheif.proposition.${n}`),
  ...Object.keys(MECH).map((n) => `fheif.mechanism.${n}`),
  ...Object.keys(REASON).map((n) => `fheif.reason.${n}`),
  ...Object.keys(RECORD_KIND_FHEIF).map((n) => `fheif.record-kind.${n}`),
];

/** The name of a well-known identifier, or the identifier itself when it is not one of section 3. */
export function nameOfIdentifier(id: string): string {
  const lower = id.toLowerCase();
  return WELL_KNOWN_NAMES.find((n) => wellKnown(n).toLowerCase() === lower) ?? id;
}

/** The banner every object of a test-only profile carries: it protects nothing, and says so. */
export const TEST_ONLY_BANNER = "FHEIF-TEST-ONLY-NOT-CONFIDENTIAL";

export const SCOPE_STATUS = ["NONE", "ACTIVE", "PAUSED", "CLOSED"] as const;
export const EPOCH_STATUS = ["NONE", "ACTIVE", "RETIRED", "REVOKED"] as const;
export const CARRY_OVER = { NONE: 0, RETAIN: 1, CONVERT: 2, RESET: 3 } as const;
export const SUCCESSOR = { NARROW_ONLY: 0, GOVERN: 1 } as const;
export const OBJECT_ORIGIN = ["NONE", "INPUT", "OUTPUT"] as const;
export const OBJECT_STATUS = ["NONE", "PROPOSED", "ACCEPTED", "REJECTED"] as const;
export const OPERATION_STATUS = ["NONE", "ADMITTED", "RESULT_SUBMITTED", "ACCEPTED", "REJECTED", "FAILED", "CANCELLED", "EXPIRED"] as const;
export const DISCLOSURE_STATUS = ["NONE", "REQUESTED", "AUTHORIZED", "RELEASED", "REFUSED", "EXPIRED"] as const;

// ------------------------------------------------------------------------------------------------ types

export interface EpochInit {
  materialHash: string;
  accessHash: string;
  releaseQuorum: number;
  holders: string[];
}

export interface PolicyInit {
  policyHash: string;
  authorizer: string;
  successorRight: number;
}

export interface InputSubmission {
  scopeId: string;
  keyContextId: string;
  keyEpoch: number;
  classId: string;
  commitment: string;
  locator: string;
}

export interface OutputSubmission {
  commitment: string;
  locator: string;
}

export interface OperationRequest {
  scopeId: string;
  policyVersion: number;
  keyContextId: string;
  inputEpoch: number;
  outputEpoch: number;
  programHash: string;
  viewId: string;
  outputClass: string;
  inputs: string[];
  requester: string;
  executor: string;
  nonce: bigint;
  validUntil: number;
}

export interface DisclosureRequest {
  scopeId: string;
  objectId: string;
  viewId: string;
  keyContextId: string;
  keyEpoch: number;
  policyVersion: number;
  audience: string;
  deliveryKeyHash: string;
  requester: string;
  nonce: bigint;
  validAfter: number;
  validUntil: number;
}

export interface GrantTerms {
  subject: string;
  capability: string;
  classId: string;
  resource: string;
  validAfter: number;
  validUntil: number;
  delegable: boolean;
}

export const FHEIF_TYPES = {
  OperationRequest: [
    { name: "scopeId", type: "bytes32" },
    { name: "policyVersion", type: "uint64" },
    { name: "keyContextId", type: "bytes32" },
    { name: "inputEpoch", type: "uint32" },
    { name: "outputEpoch", type: "uint32" },
    { name: "programHash", type: "bytes32" },
    { name: "viewId", type: "bytes32" },
    { name: "outputClass", type: "bytes32" },
    { name: "inputs", type: "bytes32[]" },
    { name: "requester", type: "address" },
    { name: "executor", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "validUntil", type: "uint64" },
  ],
  DisclosureRequest: [
    { name: "scopeId", type: "bytes32" },
    { name: "objectId", type: "bytes32" },
    { name: "viewId", type: "bytes32" },
    { name: "keyContextId", type: "bytes32" },
    { name: "keyEpoch", type: "uint32" },
    { name: "policyVersion", type: "uint64" },
    { name: "audience", type: "address" },
    { name: "deliveryKeyHash", type: "bytes32" },
    { name: "requester", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "validAfter", type: "uint64" },
    { name: "validUntil", type: "uint64" },
  ],
} as const;

const typesOf = (name: keyof typeof FHEIF_TYPES) => ({ [name]: FHEIF_TYPES[name].map((f) => ({ ...f })) });

export function fheifDomain(chainId: number | bigint, ledger: string): TypedDataDomain {
  return { name: FHEIF_DOMAIN.name, version: FHEIF_DOMAIN.version, chainId: BigInt(chainId), verifyingContract: getAddress(ledger) };
}

export function operationValue(r: OperationRequest): Record<string, unknown> {
  return { scopeId: r.scopeId, policyVersion: BigInt(r.policyVersion), keyContextId: r.keyContextId, inputEpoch: r.inputEpoch, outputEpoch: r.outputEpoch, programHash: r.programHash, viewId: r.viewId, outputClass: r.outputClass, inputs: [...r.inputs], requester: getAddress(r.requester), executor: getAddress(r.executor), nonce: BigInt(r.nonce), validUntil: BigInt(r.validUntil) };
}

export function disclosureValue(r: DisclosureRequest): Record<string, unknown> {
  return { scopeId: r.scopeId, objectId: r.objectId, viewId: r.viewId, keyContextId: r.keyContextId, keyEpoch: r.keyEpoch, policyVersion: BigInt(r.policyVersion), audience: getAddress(r.audience), deliveryKeyHash: r.deliveryKeyHash, requester: getAddress(r.requester), nonce: BigInt(r.nonce), validAfter: BigInt(r.validAfter), validUntil: BigInt(r.validUntil) };
}

export const operationTypes = () => typesOf("OperationRequest");
export const disclosureTypes = () => typesOf("DisclosureRequest");

// ------------------------------------------------------------------------------------------------ identifiers (section 3)

/** The hash of a document: keccak256 of its RFC 8785 canonical form. */
export const documentHash = (doc: unknown): string => keccakJcs(doc);

export function profileIdOf(descriptorHash: string, evaluationClass: string): string {
  return keccak256(abi.encode(["bytes32", "bytes32"], [descriptorHash, evaluationClass]));
}

export function keyContextIdOf(chainId: number | bigint, registry: string, creator: string, salt: string): string {
  return keccak256(abi.encode(["uint256", "address", "address", "bytes32", "string"], [BigInt(chainId), getAddress(registry), getAddress(creator), salt, "key-context"]));
}

export function scopeIdOf(chainId: number | bigint, registry: string, creator: string, salt: string): string {
  return keccak256(abi.encode(["uint256", "address", "address", "bytes32", "string"], [BigInt(chainId), getAddress(registry), getAddress(creator), salt, "scope"]));
}

export function viewIdOf(scopeId: string, programHash: string, outputHash: string, keyContextId: string, inputClasses: string[]): string {
  const classes = keccak256(inputClasses.length ? solidityPacked(inputClasses.map(() => "bytes32"), inputClasses) : "0x");
  return keccak256(abi.encode(["bytes32", "bytes32", "bytes32", "bytes32", "bytes32"], [scopeId, programHash, outputHash, keyContextId, classes]));
}

export function inputObjectIdOf(ledger: string, scopeId: string, keyContextId: string, keyEpoch: number, classId: string, commitment: string, submitter: string): string {
  const origin = "0x" + getAddress(submitter).slice(2).toLowerCase().padStart(64, "0");
  return keccak256(abi.encode(["address", "bytes32", "bytes32", "uint32", "bytes32", "bytes32", "uint8", "bytes32", "uint256"], [getAddress(ledger), scopeId, keyContextId, keyEpoch, classId, commitment, 1, origin, 0n]));
}

export function outputObjectIdOf(ledger: string, scopeId: string, keyContextId: string, outputEpoch: number, outputClass: string, commitment: string, operationId: string, index: number): string {
  return keccak256(abi.encode(["address", "bytes32", "bytes32", "uint32", "bytes32", "bytes32", "uint8", "bytes32", "uint256"], [getAddress(ledger), scopeId, keyContextId, outputEpoch, outputClass, commitment, 2, operationId, BigInt(index)]));
}

/** An operation's identifier: the EIP-712 digest of its request under the ledger's domain. */
export function operationIdOf(domain: TypedDataDomain, r: OperationRequest): string {
  return TypedDataEncoder.hash(domain, operationTypes(), operationValue(r));
}

/** A disclosure's identifier: the EIP-712 digest of its request under the ledger's domain. */
export function disclosureIdOf(domain: TypedDataDomain, r: DisclosureRequest): string {
  return TypedDataEncoder.hash(domain, disclosureTypes(), disclosureValue(r));
}

/** The commitment to one record kept off the ledger: keccak256(abi.encode(recordHash, salt)). */
export function recordCommitmentOf(recordHash: string, salt: string): string {
  return keccak256(abi.encode(["bytes32", "bytes32"], [recordHash, salt]));
}

const pairOf = (a: string, b: string): string => {
  const [x, y] = BigInt(a) <= BigInt(b) ? [a, b] : [b, a];
  return keccak256(abi.encode(["bytes32", "bytes32"], [x, y]));
};

/** The root of a batch of record commitments: a parent is the hash of its two children in ascending order; an odd one is carried up. */
export function batchRootOf(leaves: string[]): string {
  if (!leaves.length) throw new Error("a batch has at least one record");
  let level = [...leaves];
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? pairOf(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0];
}

/** The class identifier of a name in a party's namespace (formed like the well-known ones). */
export const classIdOf = (name: string): string => wellKnown(name);

// ------------------------------------------------------------------------------------------------ reads

export interface ProfileRecord {
  descriptorHash: string;
  evaluationClass: string;
  evaluationClassName: string;
  registrant: string;
  registeredAt: number;
}

export interface KeyContextRecord {
  profileId: string;
  controller: string;
  descriptorHash: string;
  currentEpoch: number;
}

export interface KeyEpochRecord {
  materialHash: string;
  accessHash: string;
  releaseQuorum: number;
  holderCount: number;
  status: number;
  statusName: string;
  carryOver: number;
  openedAt: number;
}

export interface ScopeRecord {
  controller: string;
  descriptorHash: string;
  recordMode: string;
  policyVersion: number;
  status: number;
  statusName: string;
}

export interface ViewRecord {
  scopeId: string;
  programHash: string;
  outputHash: string;
  keyContextId: string;
  policyVersion: number;
  retired: boolean;
  inputClasses: string[];
}

export interface ObjectRecord {
  scopeId: string;
  keyContextId: string;
  keyEpoch: number;
  classId: string;
  viewId: string;
  commitment: string;
  originId: string;
  submitter: string;
  policyVersion: number;
  origin: number;
  originName: string;
  status: number;
  statusName: string;
}

export interface OperationRecord {
  request: OperationRequest;
  status: number;
  statusName: string;
  submittedBy: string;
  outputs: string[];
}

export interface DisclosureRecord {
  request: DisclosureRequest;
  status: number;
  statusName: string;
  approvalsRequired: number;
  approvals: number;
  attestations: number;
}

const addr = (v: unknown): string => getAddress(String(v));

/** A read that reverts with one of the contracts' `Unknown…` errors answers "no such thing" (null); anything else is an error. */
async function orUnknown<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (e) {
    const err = e as { revert?: { name?: string }; message?: string; data?: string };
    if (err.revert?.name?.startsWith("Unknown") || /Unknown(Profile|KeyContext|Epoch|Scope|View|Subject)/.test(err.message ?? "")) return null;
    throw e;
  }
}

function operationRequestOf(r: any): OperationRequest {
  return { scopeId: String(r.scopeId), policyVersion: Number(r.policyVersion), keyContextId: String(r.keyContextId), inputEpoch: Number(r.inputEpoch), outputEpoch: Number(r.outputEpoch), programHash: String(r.programHash), viewId: String(r.viewId), outputClass: String(r.outputClass), inputs: [...r.inputs].map(String), requester: addr(r.requester), executor: addr(r.executor), nonce: BigInt(r.nonce), validUntil: Number(r.validUntil) };
}

function disclosureRequestOf(r: any): DisclosureRequest {
  return { scopeId: String(r.scopeId), objectId: String(r.objectId), viewId: String(r.viewId), keyContextId: String(r.keyContextId), keyEpoch: Number(r.keyEpoch), policyVersion: Number(r.policyVersion), audience: addr(r.audience), deliveryKeyHash: String(r.deliveryKeyHash), requester: addr(r.requester), nonce: BigInt(r.nonce), validAfter: Number(r.validAfter), validUntil: Number(r.validUntil) };
}

const grantArgs = (t: GrantTerms) => ({ subject: getAddress(t.subject), capability: t.capability, classId: t.classId, resource: t.resource, validAfter: BigInt(t.validAfter), validUntil: BigInt(t.validUntil), delegable: t.delegable });

/** The kernel's view of ERC-8525: encodings for the registry, the ledger and the grant authorizer, and their reads. */
export class Fheif {
  constructor(readonly world: World) {}

  get available(): boolean {
    return this.world.has(FHEIF.registry) && this.world.has(FHEIF.ledger) && this.world.has(FHEIF.authorizer);
  }

  registry(runner?: ContractRunner): Contract {
    return this.world.contract(FHEIF.registry, runner);
  }

  ledger(runner?: ContractRunner): Contract {
    return this.world.contract(FHEIF.ledger, runner);
  }

  authorizer(runner?: ContractRunner): Contract {
    return this.world.contract(FHEIF.authorizer, runner);
  }

  get registryAddress(): string {
    return this.world.address(FHEIF.registry);
  }

  get ledgerAddress(): string {
    return this.world.address(FHEIF.ledger);
  }

  get authorizerAddress(): string {
    return this.world.address(FHEIF.authorizer);
  }

  domain(): TypedDataDomain {
    return fheifDomain(this.world.chainId, this.ledgerAddress);
  }

  // --- the registry
  encodeRegisterProfile(descriptorHash: string, evaluationClass: string, uri: string): string {
    return this.registry().interface.encodeFunctionData("registerProfile", [descriptorHash, evaluationClass, uri]);
  }

  encodeCreateKeyContext(salt: string, profileId: string, descriptorHash: string, uri: string, firstEpoch: EpochInit): string {
    return this.registry().interface.encodeFunctionData("createKeyContext", [salt, profileId, descriptorHash, uri, { ...firstEpoch, holders: firstEpoch.holders.map((h) => getAddress(h)) }]);
  }

  encodeOpenEpoch(keyContextId: string, init: EpochInit, carryOver: number): string {
    return this.registry().interface.encodeFunctionData("openEpoch", [keyContextId, { ...init, holders: init.holders.map((h) => getAddress(h)) }, carryOver]);
  }

  encodeRevokeEpoch(keyContextId: string, epoch: number): string {
    return this.registry().interface.encodeFunctionData("revokeEpoch", [keyContextId, epoch]);
  }

  encodeCreateScope(salt: string, descriptorHash: string, uri: string, recordMode: string, firstPolicy: PolicyInit): string {
    return this.registry().interface.encodeFunctionData("createScope", [salt, descriptorHash, uri, recordMode, { ...firstPolicy, authorizer: getAddress(firstPolicy.authorizer) }]);
  }

  encodeUpdatePolicy(scopeId: string, next: PolicyInit): string {
    return this.registry().interface.encodeFunctionData("updatePolicy", [scopeId, { ...next, authorizer: getAddress(next.authorizer) }]);
  }

  encodeScopeStatus(fn: "pauseScope" | "resumeScope" | "closeScope", scopeId: string): string {
    return this.registry().interface.encodeFunctionData(fn, [scopeId]);
  }

  encodeAdmitKeyContext(scopeId: string, keyContextId: string): string {
    return this.registry().interface.encodeFunctionData("admitKeyContext", [scopeId, keyContextId]);
  }

  encodeDefineView(scopeId: string, programHash: string, outputHash: string, keyContextId: string, inputClasses: string[]): string {
    return this.registry().interface.encodeFunctionData("defineView", [scopeId, programHash, outputHash, keyContextId, inputClasses]);
  }

  encodeRetireView(viewId: string): string {
    return this.registry().interface.encodeFunctionData("retireView", [viewId]);
  }

  // --- the grant authorizer (the example module)
  encodeGrant(scopeId: string, terms: GrantTerms): string {
    return this.authorizer().interface.encodeFunctionData("grant", [scopeId, grantArgs(terms)]);
  }

  encodeRevokeGrant(grantId: string): string {
    return this.authorizer().interface.encodeFunctionData("revoke", [grantId]);
  }

  encodeSetRequiredApprovals(scopeId: string, classId: string, viewId: string, count: number): string {
    return this.authorizer().interface.encodeFunctionData("setRequiredApprovals", [scopeId, classId, viewId, BigInt(count)]);
  }

  // --- the ledger
  encodeSubmitInput(s: InputSubmission): string {
    return this.ledger().interface.encodeFunctionData("submitInput", [s]);
  }

  encodeRequestOperation(r: OperationRequest): string {
    return this.ledger().interface.encodeFunctionData("requestOperation", [operationValue(r)]);
  }

  encodeSubmitResult(operationId: string, outputs: OutputSubmission[]): string {
    return this.ledger().interface.encodeFunctionData("submitResult", [operationId, outputs]);
  }

  encodeAcceptResult(operationId: string): string {
    return this.ledger().interface.encodeFunctionData("acceptResult", [operationId]);
  }

  encodeRejectResult(operationId: string, reason: string): string {
    return this.ledger().interface.encodeFunctionData("rejectResult", [operationId, reason]);
  }

  encodeFailOperation(operationId: string, reason: string): string {
    return this.ledger().interface.encodeFunctionData("failOperation", [operationId, reason]);
  }

  encodeRequestDisclosure(r: DisclosureRequest): string {
    return this.ledger().interface.encodeFunctionData("requestDisclosure", [disclosureValue(r)]);
  }

  encodeApproveDisclosure(disclosureId: string): string {
    return this.ledger().interface.encodeFunctionData("approveDisclosure", [disclosureId]);
  }

  encodeAttestRelease(disclosureId: string): string {
    return this.ledger().interface.encodeFunctionData("attestRelease", [disclosureId]);
  }

  encodeRefuseDisclosure(disclosureId: string, reason: string): string {
    return this.ledger().interface.encodeFunctionData("refuseDisclosure", [disclosureId, reason]);
  }

  encodeRecordEvidence(subjectId: string, proposition: string, mechanism: string, payloadHash: string, uri: string): string {
    return this.ledger().interface.encodeFunctionData("recordEvidence", [subjectId, proposition, mechanism, payloadHash, uri]);
  }

  // --- reads
  async profileOf(profileId: string): Promise<ProfileRecord | null> {
    const p = await orUnknown(() => this.registry().profileOf(profileId));
    if (!p || Number(p.registeredAt) === 0) return null;
    return { descriptorHash: String(p.descriptorHash), evaluationClass: String(p.evaluationClass), evaluationClassName: nameOfIdentifier(String(p.evaluationClass)), registrant: addr(p.registrant), registeredAt: Number(p.registeredAt) };
  }

  async keyContextOf(keyContextId: string): Promise<KeyContextRecord | null> {
    const c = await orUnknown(() => this.registry().keyContextOf(keyContextId));
    if (!c || String(c.controller) === "0x0000000000000000000000000000000000000000") return null;
    return { profileId: String(c.profileId), controller: addr(c.controller), descriptorHash: String(c.descriptorHash), currentEpoch: Number(c.currentEpoch) };
  }

  async epochOf(keyContextId: string, epoch: number): Promise<KeyEpochRecord | null> {
    const e = await orUnknown(() => this.registry().epochOf(keyContextId, epoch));
    if (!e) return null;
    const status = Number(e.status);
    return { materialHash: String(e.materialHash), accessHash: String(e.accessHash), releaseQuorum: Number(e.releaseQuorum), holderCount: Number(e.holderCount), status, statusName: EPOCH_STATUS[status] ?? "NONE", carryOver: Number(e.carryOver), openedAt: Number(e.openedAt) };
  }

  async isHolder(keyContextId: string, epoch: number, account: string): Promise<boolean> {
    return Boolean(await this.registry().isHolder(keyContextId, epoch, getAddress(account)));
  }

  async scopeOf(scopeId: string): Promise<ScopeRecord | null> {
    const s = await orUnknown(() => this.registry().scopeOf(scopeId));
    if (!s) return null;
    const status = Number(s.status);
    if (status === 0) return null;
    return { controller: addr(s.controller), descriptorHash: String(s.descriptorHash), recordMode: String(s.recordMode), policyVersion: Number(s.policyVersion), status, statusName: SCOPE_STATUS[status] ?? "NONE" };
  }

  async policyOf(scopeId: string, version: number): Promise<{ policyHash: string; authorizer: string; successorRight: number; activatedAt: number }> {
    const p = await this.registry().policyOf(scopeId, version);
    return { policyHash: String(p.policyHash), authorizer: addr(p.authorizer), successorRight: Number(p.successorRight), activatedAt: Number(p.activatedAt) };
  }

  async isKeyContextAdmitted(scopeId: string, keyContextId: string): Promise<boolean> {
    return Boolean(await this.registry().isKeyContextAdmitted(scopeId, keyContextId));
  }

  async viewOf(viewId: string): Promise<ViewRecord | null> {
    const v = await orUnknown(() => this.registry().viewOf(viewId));
    if (!v || String(v.scopeId) === ZeroHash) return null;
    return { scopeId: String(v.scopeId), programHash: String(v.programHash), outputHash: String(v.outputHash), keyContextId: String(v.keyContextId), policyVersion: Number(v.policyVersion), retired: Boolean(v.retired), inputClasses: [...v.inputClasses].map(String) };
  }

  async objectOf(objectId: string): Promise<ObjectRecord | null> {
    const o = await orUnknown(() => this.ledger().objectOf(objectId));
    if (!o) return null;
    const status = Number(o.status);
    if (status === 0) return null;
    const origin = Number(o.origin);
    return { scopeId: String(o.scopeId), keyContextId: String(o.keyContextId), keyEpoch: Number(o.keyEpoch), classId: String(o.classId), viewId: String(o.viewId), commitment: String(o.commitment), originId: String(o.originId), submitter: addr(o.submitter), policyVersion: Number(o.policyVersion), origin, originName: OBJECT_ORIGIN[origin] ?? "NONE", status, statusName: OBJECT_STATUS[status] ?? "NONE" };
  }

  async operationOf(operationId: string): Promise<OperationRecord | null> {
    const o = await orUnknown(() => this.ledger().operationOf(operationId));
    if (!o) return null;
    const status = Number(o.status);
    if (status === 0) return null;
    return { request: operationRequestOf(o.request), status, statusName: OPERATION_STATUS[status] ?? "NONE", submittedBy: addr(o.submittedBy), outputs: [...o.outputs].map(String) };
  }

  async disclosureOf(disclosureId: string): Promise<DisclosureRecord | null> {
    const d = await orUnknown(() => this.ledger().disclosureOf(disclosureId));
    if (!d) return null;
    const status = Number(d.status);
    if (status === 0) return null;
    return { request: disclosureRequestOf(d.request), status, statusName: DISCLOSURE_STATUS[status] ?? "NONE", approvalsRequired: Number(d.approvalsRequired), approvals: Number(d.approvals), attestations: Number(d.attestations) };
  }

  /** Whether a release could proceed now, and if not, why (the reason's name). */
  async isReleasable(disclosureId: string): Promise<{ releasable: boolean; reason: string; reasonName: string }> {
    const [releasable, reason] = await this.ledger().isReleasable(disclosureId);
    return { releasable: Boolean(releasable), reason: String(reason), reasonName: String(reason) === ZeroHash ? "none" : nameOfIdentifier(String(reason)).replace(/^fheif\.reason\./, "") };
  }

  async hasAttested(disclosureId: string, holder: string): Promise<boolean> {
    return Boolean(await this.ledger().hasAttested(disclosureId, getAddress(holder)));
  }

  async evidenceOf(subjectId: string): Promise<{ proposition: string; mechanism: string; attester: string; payloadHash: string; recordedAt: number }[]> {
    const count = Number(await this.ledger().evidenceCount(subjectId));
    const out = [];
    for (let i = 0; i < count; i++) {
      const e = await this.ledger().evidenceAt(subjectId, i);
      out.push({ proposition: nameOfIdentifier(String(e.proposition)), mechanism: nameOfIdentifier(String(e.mechanism)), attester: addr(e.attester), payloadHash: String(e.payloadHash), recordedAt: Number(e.recordedAt) });
    }
    return out;
  }

  async isAuthorized(scopeId: string, policyVersion: number, subject: string, capability: string, classId: string, resource: string): Promise<boolean> {
    return Boolean(await this.authorizer().isAuthorized(scopeId, policyVersion, getAddress(subject), capability, classId, resource));
  }

  // --- events
  private eventOf(contract: Contract, address: string, receipt: TransactionReceipt, name: string): any {
    return eventArgs(contract.interface, receipt, name, address);
  }

  grantIdFromReceipt(receipt: TransactionReceipt): string {
    return String(this.eventOf(this.authorizer(), this.authorizerAddress, receipt, "Granted").grantId);
  }

  operationIdFromReceipt(receipt: TransactionReceipt): string {
    return String(this.eventOf(this.ledger(), this.ledgerAddress, receipt, "OperationAdmitted").operationId);
  }

  outputsFromReceipt(receipt: TransactionReceipt): { objectId: string; commitment: string; locator: string }[] {
    const out: { objectId: string; commitment: string; locator: string }[] = [];
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== this.ledgerAddress.toLowerCase()) continue;
      try {
        const parsed = this.ledger().interface.parseLog({ topics: [...log.topics], data: log.data });
        if (parsed?.name === "OutputProposed") out.push({ objectId: String(parsed.args.objectId), commitment: String(parsed.args.commitment), locator: String(parsed.args.locator) });
      } catch {
        /* not ours */
      }
    }
    return out;
  }

  /** The locator an object was submitted or proposed with (its event), searched from `fromBlock`. */
  async locatorOf(objectId: string, fromBlock = 0): Promise<string | null> {
    const ledger = this.ledger();
    for (const name of ["InputSubmitted", "OutputProposed"]) {
      const logs = await ledger.queryFilter(ledger.filters[name](objectId), fromBlock);
      for (const log of logs) {
        const args = (log as unknown as { args?: { locator?: string } }).args;
        if (args?.locator !== undefined) return String(args.locator);
      }
    }
    return null;
  }
}
