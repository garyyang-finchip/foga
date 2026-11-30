import { getAddress, keccak256, toUtf8Bytes, zeroPadValue, ZeroAddress, ZeroHash, type Contract, type ContractRunner, type TransactionReceipt } from "ethers";
import { abi, keccakUtf8 } from "./canonical.js";
import { eventArgs, type World } from "./world.js";

/**
 * ERC-8507 Agent Allowlist Framework (AAF): lists of entries under declared scopes and criteria (the registry), and
 * admission policies an adopter binds a consumer to (the guard: adopt, amend, assess, enforce, admissionOf), with
 * evaluators and relation sources as extensions. 2.0.0 carried the world layer: the registry, the guard and the
 * bound-anchor relation source over the world's ERC-8434 AIDRegistry. 2.0.3 brings the cell's admission (docs/admission.md):
 * the identifiers held to the ERC's vectors, the encoders and reads, the standard result of an assessment, and FOGA's own
 * evaluator — an account that owns an ERC-8004 identity — as the allow list of every cell's default binding. The
 * credential-history evaluator needs a KYA scheme and a task ledger, so it is a genesis-level deployment, not a world
 * contract, and not FOGA's default.
 */
export const AAF = {
  registry: "8507/AAFRegistry",
  guard: "8507/AAFGuard",
  boundAnchorRelation: "8507/AAFBoundAnchorRelation",
  /** FOGA's own evaluator (2.0.3): an account that owns an ERC-8004 identity in the world's registry — the default admission's allow list. */
  identityEvaluator: "8507/FogaIdentityEvaluator",
} as const;

/** As published in assets/erc-8507/vectors/interfaces.json. */
export const AAF_INTERFACE_IDS = {
  IAAFRegistry: "0x6ed07f52",
  IAAFGuard: "0x45d78aa2",
  IAAFEvaluator: "0x5adb69b7",
  IAAFRelationSource: "0x7d89fa6c",
  IAAFSubjectResolver: "0x190108dd",
} as const;

// ------------------------------------------------------------------------------------------------ constants

export const POLARITY = { none: 0, allow: 1, deny: 2 } as const;
export const MODE = { none: 0, enumerated: 1, committed: 2, predicate: 3, derived: 4 } as const;
export const MATCHES = ["undetermined", "match", "no-match"] as const;
export const OUTCOMES = ["indeterminate", "allow", "deny", "not-applicable"] as const;
export const OUTCOME = { indeterminate: 0, allow: 1, deny: 2, notApplicable: 3 } as const;
export const DISPOSITIONS = ["refuse", "proceed", "defer", "proceed-restricted"] as const;
export const DISPOSITION = { refuse: 0, proceed: 1, defer: 2, proceedRestricted: 3 } as const;
export const ENTRY_STATUSES = ["none", "active", "suspended", "revoked"] as const;
export const BASIS = { designation: 0, evidenced: 1 } as const;
export const ROLE = { actor: 0, object: 1 } as const;
export const REUSE = { none: 0, whileCurrent: 1, admission: 2 } as const;

export const AAF_TAGS = {
  scope: keccakUtf8("AAF.Scope.v1"),
  criteria: keccakUtf8("AAF.Criteria.v1"),
  list: keccakUtf8("AAF.List.v1"),
  state: keccakUtf8("AAF.ListState.v1"),
  setLeaf: keccakUtf8("AAF.SetLeaf.v1"),
  binding: keccakUtf8("AAF.Binding.v1"),
  digest: keccakUtf8("AAF.StateDigest.v1"),
} as const;

export const SUBJECT_KINDS = {
  account: keccakUtf8("aaf.subject.account"),
  entry: keccakUtf8("aaf.subject.entry"),
  group: keccakUtf8("aaf.subject.group"),
  instance: keccakUtf8("aaf.subject.instance"),
  digest: keccakUtf8("aaf.subject.digest"),
  name: keccakUtf8("aaf.subject.name"),
} as const;

/** The ERC's action vocabulary (vectors/constants.json); a tender is a demander invoking the cell's service. */
export const AAF_ACTIONS = {
  bid: keccakUtf8("aaf.action.bid"),
  join: keccakUtf8("aaf.action.join"),
  invoke: keccakUtf8("aaf.action.invoke"),
  useTool: keccakUtf8("aaf.action.use-tool"),
} as const;

/** The rules FOGA's identity evaluator defines (`criteria.rule`): ASCII, left-aligned in 32 bytes. */
export const IDENTITY_RULES = { registered: reasonCode("registered"), active: reasonCode("active"), bound: reasonCode("bound") } as const;

/** A reason code as the ERC writes them: short ASCII, left-aligned in 32 bytes. */
export function reasonCode(text: string): string {
  const bytes = toUtf8Bytes(text);
  if (bytes.length > 32) throw new Error(`reason code ${text} is longer than 32 bytes`);
  const out = new Uint8Array(32);
  out.set(bytes);
  return "0x" + Buffer.from(out).toString("hex");
}

/** The ASCII text of a reason code (zero bytes stripped); the hex when it is not printable. */
export function reasonText(code: string): string {
  const bytes = Buffer.from(code.replace(/^0x/, ""), "hex");
  const end = bytes.indexOf(0);
  const text = (end === -1 ? bytes : bytes.subarray(0, end)).toString("utf8");
  return /^[\x20-\x7e]*$/.test(text) ? text : code;
}

// ------------------------------------------------------------------------------------------------ types

export interface SubjectRef {
  kind: string;
  chainId: number | bigint;
  namespace: string;
  id: string;
}

export interface Scope {
  anchor: string;
  context: string;
  documentHash: string;
}

export interface CriteriaRecord {
  documentHash: string;
  module: string;
  moduleCodeHash: string;
  moduleConfig: string;
  rule: string;
  fanout: number;
}

export interface ListConfig {
  polarity: number;
  mode: number;
  scopeId: string;
  criteriaId: string;
  noticePeriod: number;
  source: string;
  sourcePin: string;
  salt: string;
}

export interface ListInfo {
  manager: string;
  polarity: number;
  mode: number;
  closed: boolean;
  depth: number;
  noticePeriod: number;
  revision: number;
  scopeId: string;
  criteriaId: string;
  source: string;
  sourcePin: string;
  setRoot: string;
  setKind: number;
  setSize: number;
}

export interface EntryInput {
  validFrom: number;
  validUntil: number;
  basis: number;
  basisHash: string;
  reason: string;
  controller: string;
  codeHash: string;
}

export interface EntryRecord {
  status: number;
  statusName: string;
  basis: number;
  serial: number;
  listedAt: number;
  validFrom: number;
  validUntil: number;
  changedAt: number;
  controller: string;
  basisHash: string;
  reason: string;
  codeHash: string;
}

export interface ListRef {
  registry: string;
  listId: string;
  pin: string;
}

export interface ActionRule {
  action: string;
  reuse: number;
}

export interface BindingConfig {
  scope: Scope;
  role: number;
  actions: ActionRule[];
  allow: ListRef[];
  allowThreshold: number;
  deny: ListRef[];
  denyThreshold: number;
  onConflict: number;
  onNoMatch: number;
  onIndeterminate: number;
  onNotApplicable: number;
  resolver: string;
  documentHash: string;
}

export interface BindingInfo {
  consumer: string;
  adoptedBy: string;
  version: number;
  retired: boolean;
  scopeId: string;
  configHash: string;
}

export interface FindingRecord {
  listId: string;
  polarity: number;
  result: number;
  resultName: string;
  reason: string;
  reasonText: string;
  revision: number;
  stateHash: string;
  criteriaId: string;
  validUntil: number;
  basis: string;
  derivedFrom: string;
}

/** The standard result of one assessment, decoded: names beside the numbers, reason codes as text. */
export interface AssessmentRecord {
  bindingId: string;
  bindingVersion: number;
  subjectKey: string;
  presenter: string;
  controller: string;
  action: string;
  context: string;
  standing: string;
  allowSide: string;
  denySide: string;
  outcome: string;
  reason: string;
  disposition: string;
  assessedAt: number;
  validUntil: number;
  stateDigest: string;
  findings: FindingRecord[];
}

// ------------------------------------------------------------------------------------------------ identifiers

/** keccak256(abi.encode(kind, chainId, namespace, id)). */
export function subjectKeyOf(ref: SubjectRef): string {
  return keccak256(abi.encode(["bytes32", "uint256", "address", "bytes32"], [ref.kind, ref.chainId, ref.namespace, ref.id]));
}

/** An account on a chain: `aaf.subject.account`, zero namespace, the address left-padded. */
export function accountSubjectRef(chainId: number | bigint, account: string): SubjectRef {
  return { kind: SUBJECT_KINDS.account, chainId: BigInt(chainId), namespace: ZeroAddress, id: zeroPadValue(getAddress(account), 32).toLowerCase() };
}

export function scopeIdOf(chainId: number | bigint, scope: Scope): string {
  return keccak256(abi.encode(["bytes32", "uint256", "address", "bytes32", "bytes32"], [AAF_TAGS.scope, chainId, scope.anchor, scope.context, scope.documentHash]));
}

export function criteriaIdOf(chainId: number | bigint, c: CriteriaRecord): string {
  return keccak256(abi.encode(["bytes32", "uint256", "bytes32", "address", "bytes32", "bytes32", "bytes32", "uint8"], [AAF_TAGS.criteria, chainId, c.documentHash, c.module, c.moduleCodeHash, c.moduleConfig, c.rule, c.fanout]));
}

export function listIdOf(chainId: number | bigint, registry: string, creator: string, c: Pick<ListConfig, "polarity" | "mode" | "source" | "salt">): string {
  return keccak256(abi.encode(["bytes32", "uint256", "address", "address", "uint8", "uint8", "bytes32", "bytes32"], [AAF_TAGS.list, chainId, registry, creator, c.polarity, c.mode, c.source, c.salt]));
}

export function bindingIdOf(chainId: number | bigint, guard: string, consumer: string, scopeId: string, salt: string): string {
  return keccak256(abi.encode(["bytes32", "uint256", "address", "address", "bytes32", "bytes32"], [AAF_TAGS.binding, chainId, guard, consumer, scopeId, salt]));
}

/** The ABI type of a binding configuration (`IAAFGuard.BindingConfig`); the guard records keccak256(abi.encode(config)). */
export const BINDING_CONFIG_TYPE =
  "tuple(tuple(address anchor,bytes32 context,bytes32 documentHash) scope,uint8 role,tuple(bytes32 action,uint8 reuse)[] actions,tuple(address registry,bytes32 listId,bytes32 pin)[] allow,uint8 allowThreshold,tuple(address registry,bytes32 listId,bytes32 pin)[] deny,uint8 denyThreshold,uint8 onConflict,uint8 onNoMatch,uint8 onIndeterminate,uint8 onNotApplicable,address resolver,bytes32 documentHash)";

/** keccak256(abi.encode(config)): what `bindingOf(..).info.configHash` holds for a binding adopted or amended with `config`. */
export function bindingConfigHash(config: BindingConfig): string {
  return keccak256(abi.encode([BINDING_CONFIG_TYPE], [config]));
}

/** keccak256(abi.encode(DIGEST_TAG, bindingId, version, stateHashes)): the state digest of a binding over its lists' states, allow lists first. */
export function stateDigest(bindingId: string, version: number | bigint, stateHashes: string[]): string {
  return keccak256(abi.encode(["bytes32", "bytes32", "uint64", "bytes32[]"], [AAF_TAGS.digest, bindingId, version, stateHashes]));
}

/** One side of a binding over its lists' three-valued results and its threshold (ERC-8507 section 6): an empty side matches nothing. */
export function sideOf(results: number[], threshold: number): number {
  if (!results.length) return 2;
  const matched = results.filter((r) => r === 1).length;
  const undetermined = results.filter((r) => r === 0).length;
  if (matched >= threshold) return 1;
  if (matched + undetermined < threshold) return 2;
  return 0;
}

/** The outcome of the two sides under the binding's rules; it stands only if it is the same for every resolution of an undetermined side. */
export function outcomeOf(allowSide: number, denySide: number, onConflict: number, onNoMatch: number): number {
  const allows = allowSide === 0 ? [1, 2] : [allowSide];
  const denies = denySide === 0 ? [1, 2] : [denySide];
  const results = new Set<number>();
  for (const a of allows) for (const d of denies) results.add(a === 1 && d === 1 ? onConflict : a === 1 ? OUTCOME.allow : d === 1 ? OUTCOME.deny : onNoMatch);
  return results.size === 1 ? [...results][0] : OUTCOME.indeterminate;
}

/** The disposition an outcome takes under a binding: ALLOW proceeds, DENY refuses, the other two as the binding declares. */
export function dispositionOf(outcome: number, onIndeterminate: number, onNotApplicable: number): number {
  return outcome === OUTCOME.allow ? DISPOSITION.proceed : outcome === OUTCOME.deny ? DISPOSITION.refuse : outcome === OUTCOME.indeterminate ? onIndeterminate : onNotApplicable;
}

// ------------------------------------------------------------------------------------------------ decoding

function plain(x: any): any {
  return x && typeof x.toObject === "function" ? x.toObject() : x;
}
const n = (x: unknown) => Number(x);
const s = (x: unknown) => String(x);

function findingOf(raw: any): FindingRecord {
  const f = plain(raw);
  return { listId: s(f.listId), polarity: n(f.polarity), result: n(f.result), resultName: MATCHES[n(f.result)] ?? `match ${f.result}`, reason: s(f.reason), reasonText: reasonText(s(f.reason)), revision: n(f.revision), stateHash: s(f.stateHash), criteriaId: s(f.criteriaId), validUntil: n(f.validUntil), basis: s(f.basis), derivedFrom: s(f.derivedFrom) };
}

export function assessmentOf(raw: any): AssessmentRecord {
  const a = plain(raw);
  return {
    bindingId: s(a.bindingId),
    bindingVersion: n(a.bindingVersion),
    subjectKey: s(a.subjectKey),
    presenter: getAddress(s(a.presenter)),
    controller: getAddress(s(a.controller)),
    action: s(a.action),
    context: s(a.context),
    standing: MATCHES[n(a.standing)] ?? s(a.standing),
    allowSide: MATCHES[n(a.allowSide)] ?? s(a.allowSide),
    denySide: MATCHES[n(a.denySide)] ?? s(a.denySide),
    outcome: OUTCOMES[n(a.outcome)] ?? s(a.outcome),
    reason: reasonText(s(a.reason)),
    disposition: DISPOSITIONS[n(a.disposition)] ?? s(a.disposition),
    assessedAt: n(a.assessedAt),
    validUntil: n(a.validUntil),
    stateDigest: s(a.stateDigest),
    findings: [...(a.findings ?? [])].map(findingOf),
  };
}

// ------------------------------------------------------------------------------------------------ the registries

/** The registry and the guard of a world, and FOGA's evaluator where the world has one. */
export class Admission {
  constructor(readonly world: World) {}

  /** The world has the registry and the guard. */
  get available(): boolean {
    return this.world.has(AAF.registry) && this.world.has(AAF.guard);
  }

  /** The world also has FOGA's identity evaluator (the default admission's allow list). */
  get identityAvailable(): boolean {
    return this.available && this.world.has(AAF.identityEvaluator);
  }

  registry(runner?: ContractRunner): Contract {
    return this.world.contract(AAF.registry, runner);
  }

  guard(runner?: ContractRunner): Contract {
    return this.world.contract(AAF.guard, runner);
  }

  evaluator(runner?: ContractRunner): Contract {
    return this.world.contract(AAF.identityEvaluator, runner);
  }

  get registryAddress(): string {
    return this.world.address(AAF.registry);
  }

  get guardAddress(): string {
    return this.world.address(AAF.guard);
  }

  get evaluatorAddress(): string {
    return this.world.address(AAF.identityEvaluator);
  }

  // ---- encoders

  encodeDeclareScope(scope: Scope, uri: string): string {
    return this.registry().interface.encodeFunctionData("declareScope", [scope, uri]);
  }

  encodeRegisterCriteria(documentHash: string, module: string, rule: string, fanout: number, uri: string): string {
    return this.registry().interface.encodeFunctionData("registerCriteria", [documentHash, module, rule, fanout, uri]);
  }

  encodeCreateList(config: ListConfig, uri: string): string {
    return this.registry().interface.encodeFunctionData("createList", [config, uri]);
  }

  encodeAddEntry(listId: string, subject: SubjectRef, input: EntryInput, basisURI: string): string {
    return this.registry().interface.encodeFunctionData("addEntry", [listId, subject, input, basisURI]);
  }

  encodeSuspendEntry(listId: string, subjectKey: string, reason: string): string {
    return this.registry().interface.encodeFunctionData("suspendEntry", [listId, subjectKey, reason]);
  }

  encodeResumeEntry(listId: string, subjectKey: string, reason: string): string {
    return this.registry().interface.encodeFunctionData("resumeEntry", [listId, subjectKey, reason]);
  }

  encodeRevokeEntry(listId: string, subjectKey: string, reason: string): string {
    return this.registry().interface.encodeFunctionData("revokeEntry", [listId, subjectKey, reason]);
  }

  encodeAdopt(config: BindingConfig, salt: string, uri: string): string {
    return this.guard().interface.encodeFunctionData("adopt", [config, salt, uri]);
  }

  encodeAmend(bindingId: string, config: BindingConfig, uri: string): string {
    return this.guard().interface.encodeFunctionData("amend", [bindingId, config, uri]);
  }

  encodeRetire(bindingId: string): string {
    return this.guard().interface.encodeFunctionData("retire", [bindingId]);
  }

  // ---- receipt decoders

  listIdFromReceipt(receipt: TransactionReceipt): string {
    return s(eventArgs(this.registry().interface, receipt, "ListCreated", this.registryAddress).listId);
  }

  bindingIdFromReceipt(receipt: TransactionReceipt): string {
    return s(eventArgs(this.guard().interface, receipt, "BindingAdopted", this.guardAddress).bindingId);
  }

  // ---- reads

  async scopeOf(scopeId: string): Promise<Scope> {
    const r = plain(await this.registry().scopeOf(scopeId));
    return { anchor: getAddress(s(r.anchor)), context: s(r.context), documentHash: s(r.documentHash) };
  }

  async criteriaOf(criteriaId: string): Promise<CriteriaRecord> {
    const r = plain(await this.registry().criteriaOf(criteriaId));
    return { documentHash: s(r.documentHash), module: getAddress(s(r.module)), moduleCodeHash: s(r.moduleCodeHash), moduleConfig: s(r.moduleConfig), rule: s(r.rule), fanout: n(r.fanout) };
  }

  /** Whether criteria are registered: a registered criteria record never has a zero document hash and module both. */
  async criteriaKnown(criteriaId: string): Promise<boolean> {
    const c = await this.criteriaOf(criteriaId);
    return c.documentHash !== ZeroHash || c.module !== ZeroAddress;
  }

  async listOf(listId: string): Promise<ListInfo | null> {
    try {
      const r = plain(await this.registry().listOf(listId));
      if (getAddress(s(r.manager)) === ZeroAddress) return null;
      return { manager: getAddress(s(r.manager)), polarity: n(r.polarity), mode: n(r.mode), closed: Boolean(r.closed), depth: n(r.depth), noticePeriod: n(r.noticePeriod), revision: n(r.revision), scopeId: s(r.scopeId), criteriaId: s(r.criteriaId), source: s(r.source), sourcePin: s(r.sourcePin), setRoot: s(r.setRoot), setKind: n(r.setKind), setSize: n(r.setSize) };
    } catch {
      return null;
    }
  }

  async stateOf(listId: string): Promise<{ revision: number; stateHash: string }> {
    const r = await this.registry().stateOf(listId);
    return { revision: n(r[0]), stateHash: s(r[1]) };
  }

  async entryOf(listId: string, subjectKey: string): Promise<EntryRecord> {
    const e = plain(await this.registry().entryOf(listId, subjectKey));
    return { status: n(e.status), statusName: ENTRY_STATUSES[n(e.status)] ?? s(e.status), basis: n(e.basis), serial: n(e.serial), listedAt: n(e.listedAt), validFrom: n(e.validFrom), validUntil: n(e.validUntil), changedAt: n(e.changedAt), controller: getAddress(s(e.controller)), basisHash: s(e.basisHash), reason: reasonText(s(e.reason)), codeHash: s(e.codeHash) };
  }

  /** The list's own answer for a subject (no request, no evidence): MATCH, NO_MATCH or UNDETERMINED with its reason. */
  async check(listId: string, subject: SubjectRef): Promise<{ result: string; reason: string }> {
    const r = await this.registry().check(listId, subject);
    return { result: MATCHES[n(r[0])] ?? s(r[0]), reason: reasonText(s(r[1])) };
  }

  async bindingOf(bindingId: string): Promise<{ info: BindingInfo; config: BindingConfig } | null> {
    try {
      const r = await this.guard().bindingOf(bindingId);
      const info = plain(r[0]);
      const c = plain(r[1]);
      if (getAddress(s(info.consumer)) === ZeroAddress) return null;
      const refs = (xs: any[]) => [...xs].map((x) => { const y = plain(x); return { registry: getAddress(s(y.registry)), listId: s(y.listId), pin: s(y.pin) }; });
      const scope = plain(c.scope);
      return {
        info: { consumer: getAddress(s(info.consumer)), adoptedBy: getAddress(s(info.adoptedBy)), version: n(info.version), retired: Boolean(info.retired), scopeId: s(info.scopeId), configHash: s(info.configHash) },
        config: {
          scope: { anchor: getAddress(s(scope.anchor)), context: s(scope.context), documentHash: s(scope.documentHash) },
          role: n(c.role),
          actions: [...c.actions].map((x: any) => { const y = plain(x); return { action: s(y.action), reuse: n(y.reuse) }; }),
          allow: refs(c.allow),
          allowThreshold: n(c.allowThreshold),
          deny: refs(c.deny),
          denyThreshold: n(c.denyThreshold),
          onConflict: n(c.onConflict),
          onNoMatch: n(c.onNoMatch),
          onIndeterminate: n(c.onIndeterminate),
          onNotApplicable: n(c.onNotApplicable),
          resolver: getAddress(s(c.resolver)),
          documentHash: s(c.documentHash),
        },
      };
    } catch {
      return null;
    }
  }

  /** The guard's assessment of a request (a view: nothing is recorded, nothing is emitted). */
  async assess(bindingId: string, subject: SubjectRef, presenter: string, action: string, context: string, evidence: string[] = []): Promise<AssessmentRecord> {
    return assessmentOf(await this.guard().assess(bindingId, subject, presenter, action, context, evidence));
  }

  async stateDigestOf(bindingId: string): Promise<string> {
    return s(await this.guard().stateDigestOf(bindingId));
  }

  /** The configuration hash and the code hash FOGA's evaluator would be pinned to by criteria registered now. */
  async evaluatorPins(): Promise<{ moduleConfig: string; moduleCodeHash: string }> {
    const [config, code] = await Promise.all([this.evaluator().configHash(), this.world.provider.getCode(this.evaluatorAddress)]);
    return { moduleConfig: s(config), moduleCodeHash: keccak256(code) };
  }

  /** What FOGA's evaluator answers for an account (empty evidence: the identity its ERC-8434 anchor presents). */
  async evaluateIdentity(chainId: number | bigint, account: string, rule: string = IDENTITY_RULES.registered, evidence = "0x"): Promise<{ result: string; reason: string; basis: string }> {
    const request = { consumer: ZeroAddress, action: ZeroHash, context: ZeroHash, presenter: ZeroAddress, controller: ZeroAddress };
    const r = await this.evaluator().evaluate(ZeroHash, rule, accountSubjectRef(chainId, account), request, evidence);
    return { result: MATCHES[n(r[0])] ?? s(r[0]), reason: reasonText(s(r[1])), basis: s(r[3]) };
  }
}
