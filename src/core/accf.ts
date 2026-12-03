import { getAddress, keccak256, zeroPadValue, type Contract, type ContractRunner } from "ethers";
import { abi, keccakUtf8 } from "./canonical.js";
import { eventArgs, type World } from "./world.js";

/**
 * ERC-8523 AI Cell Completeness Framework (ACCF): the programmatic covenant of this program. A unit registry (the
 * unit descriptor, the cell manifest, membership, control, succession), a profile registry (what a policy asks for)
 * and a statement registry (assessments of a unit against a profile, with evidence read through adapters), over the
 * 27 baseline classes in three groups — infrastructure (1-10), protocol (11-19), economic (20-27). Cell completeness
 * is computed, never stored: `evaluate(unit, policy)` derives it from the statements, the unit's current record and the
 * consumer's policy.
 *
 * This module is the kernel's view of the three registries: the hashing that must agree with the registries and with
 * the upstream tool bit for bit (manifest root, dependency closure and digest, descriptor and document commitments,
 * profile ids — checked against the upstream vectors and examples in test/accf.test.ts), the Baseline class table, the
 * economic rules of the Baseline, the calldata encoders the catalog's steps use, the receipts' decoders and the reads
 * the node, the card and the doctor need. What a FOGA cell states about itself is src/core/completeness.ts.
 */
export const ACCF = {
  manifestLib: "8523/ACCFManifestLib",
  grantLib: "8523/ACCFGrantLib",
  units: "8523/ACCFUnitRegistry",
  profiles: "8523/ACCFProfileRegistry",
  statements: "8523/ACCFStatementRegistry",
  adapter8419: "8523/ACCFAdapter8419",
  adapter8468: "8523/ACCFAdapter8468",
  adapter8490: "8523/ACCFAdapter8490",
} as const;

/**
 * As published in assets/erc-8523/vectors/interfaces.json (0.1.5, the bundle's since 2.1.3). The statements interface
 * changed in 0.1.3 with the window limits of a policy and the authorization expiry of a statement: the registries
 * attached before 2.1.3 (0.1.2) answer for 0xaa9326b9 (ACCF_INTERFACE_IDS_V012) and are read with that revision's ABI
 * (bundle/legacy.ts).
 */
export const ACCF_INTERFACE_IDS = {
  IACCFUnits: "0x1cb642c7",
  IACCFProfiles: "0x0a1ba6c9",
  IACCFStatements: "0x2702b483",
  IACCFEvidenceAdapter: "0x9acebfb5",
} as const;

/** The statements interface of 0.1.2, which the registries attached before 2.1.3 declare. */
export const ACCF_INTERFACE_IDS_V012 = { IACCFStatements: "0xaa9326b9" } as const;

export const ACCF_CLOCK_MODE = "mode=timestamp";

// ------------------------------------------------------------------------------------------------ constants

export const AXES = ["infrastructure", "protocol", "economic"] as const;
export type AxisName = (typeof AXES)[number];

/** Entries 0..7: the configuration sections of a manifest. */
export const SECTIONS = ["execution", "intelligence", "state", "capability", "maintenance", "protocol", "economic", "control"] as const;
/** Entries 8..11: the schemes of the four lifecycle capabilities. */
export const SCHEMES = ["lineage", "interaction", "maintenance", "composition"] as const;
export type SectionName = (typeof SECTIONS)[number];
export type SchemeName = (typeof SCHEMES)[number];

export const ENTRY_INDEX: Readonly<Record<string, number>> = Object.freeze(Object.fromEntries([...SECTIONS.map((name, i) => [name, i]), ...SCHEMES.map((name, i) => [`scheme:${name}`, 8 + i])]));
/** The name of entry `i` (0..11) as a dependency list spells it. */
export const ENTRY_NAMES: readonly string[] = [...SECTIONS, ...SCHEMES.map((s) => `scheme:${s}`)];
export const FIRST_EXTENSION_ENTRY = 12;
export const LAST_ENTRY = 239;

export const DEP_AUTHORIZATION = 1n << 253n;
export const DEP_CONTROL = 1n << 254n;
export const DEP_BOUNDARY = 1n << 255n;
export const ENTRY_MASK = (1n << 240n) - 1n;
export const DEPENDENCY_MASK = ENTRY_MASK | DEP_AUTHORIZATION | DEP_CONTROL | DEP_BOUNDARY;
export const MANIFEST_DOMAIN = keccakUtf8("ACCF manifest root v1");

export const RESULTS = ["undetermined", "satisfied", "not-satisfied", "not-applicable"] as const;
export type ResultName = (typeof RESULTS)[number];
export const RESULT = { undetermined: 0, satisfied: 1, "not-satisfied": 2, "not-applicable": 3 } as const;

export const STATES = ["none", "active", "degraded", "suspended", "maintenance", "retired"] as const;
export type StateName = (typeof STATES)[number];
export const STATE = { none: 0, active: 1, degraded: 2, suspended: 3, maintenance: 4, retired: 5 } as const;

export const PROBE_STATUS = ["undetermined", "supported", "not-supported"] as const;

export const KINDS = { registration: 0, derivation: 1, migration: 2, succession: 3, repair: 4, upgrade: 5, composition: 6, decomposition: 7, "control-change": 8, retirement: 9, suspension: 10, resumption: 11, "boundary-change": 12 } as const;
export type KindName = keyof typeof KINDS;
export const FIRST_EXTENSION_KIND = 128;
export function kindName(kind: number): string {
  if (kind >= FIRST_EXTENSION_KIND) return "extension";
  return (Object.entries(KINDS).find(([, v]) => v === kind)?.[0] as string | undefined) ?? `kind ${kind}`;
}

/** Operator scopes: a transition needs the scope of its kind and of every change it makes. */
export const SCOPES = { manifest: 1n, state: 2n, boundary: 4n, derive: 8n, succeed: 16n, compose: 32n, claim: 64n } as const;
export type ScopeName = keyof typeof SCOPES;
export const FIRST_APPLICATION_SCOPE = 1n << 128n;
export function scopeNames(scopes: bigint): string[] {
  return (Object.entries(SCOPES) as [ScopeName, bigint][]).filter(([, bit]) => (scopes & bit) !== 0n).map(([name]) => name);
}

export const LIMITS = { count: 1, generation: 2, budget: 4 } as const;

/** The flags of an evaluation; `window` (0.1.3): a statement's observation window does not meet the policy's window limit for a requirement (ACCFTypes FLAG_WINDOW, 1 << 13). */
export const FLAGS = { conflict: 1, adapterError: 2, stale: 4, revoked: 8, inapplicable: 16, evidenceLapsed: 32, method: 64, probeUndetermined: 128, state: 256, notBaseline: 512, profileDeprecated: 1024, authorizationLapsed: 2048, evidenceUnverified: 4096, window: 8192 } as const;
export type FlagName = keyof typeof FLAGS;
export function flagNames(flags: number): FlagName[] {
  return (Object.entries(FLAGS) as [FlagName, number][]).filter(([, bit]) => (flags & bit) !== 0).map(([name]) => name);
}

export const MIXING = { "single-assessor": 0, "per-axis": 1, "per-requirement": 2 } as const;
export type MixingName = keyof typeof MIXING;
export const CONFLICT = { undetermined: 0, priority: 1, unanimous: 2 } as const;
export type ConflictName = keyof typeof CONFLICT;
/** The operating states a policy may accept (bit `1 << state`): active, degraded, suspended, maintenance. */
export const STATES_ALLOWED = 0x1e;

export const ADAPTER_GAS = 200_000;
export const MAX_REFERENCES = 8;
export const MAX_ASSESSORS = 16;
export const MAX_GRANT_HOLDERS = 16;

/** The method ids the reference adapters answer with (`methodId()`), by the ERC whose record they read. */
export const ADAPTER_METHODS = {
  8419: "ACCF adapter: ERC-8419 assertion, version 1",
  8468: "ACCF adapter: ERC-8468 binding, version 1",
  8490: "ACCF adapter: ERC-8490 maintenance record, version 1",
} as const;

export function methodIdOf(text: string): string {
  return keccakUtf8(text);
}

// ------------------------------------------------------------------------------------------------ the Baseline

export interface BaselineClass {
  id: number;
  axis: 0 | 1 | 2;
  key: string;
  title: string;
  deps: readonly string[];
}

/**
 * The Baseline class table, version 1 (ACCFBaseline.sol; the upstream tool's BASELINE): [id, axis, key, title, minimum
 * dependencies]. Every class depends on the boundary: a conclusion holds for the subject, duties and boundary it was
 * reached for. A minimum is the least every deployment depends on; declared relations and an assessor's own
 * dependencies add to it.
 */
export const BASELINE_VERSION = 1;
const BASELINE_TABLE: [number, 0 | 1 | 2, string, string, string[]][] = [
  [1, 0, "execution", "Execution and resource supply", ["execution", "boundary"]],
  [2, 0, "intelligence", "Intelligence supply", ["intelligence", "boundary"]],
  [3, 0, "state", "State and memory continuity", ["state", "boundary"]],
  [4, 0, "capability", "Capability execution environment", ["capability", "intelligence", "boundary"]],
  [5, 0, "maintenance", "Maintenance and recovery", ["maintenance", "state", "boundary"]],
  [6, 0, "control", "Control relation and authorization credentials", ["control", "relation:control", "relation:authorization", "boundary"]],
  [7, 0, "lineage-mechanism", "Lineage capability: mechanism", ["scheme:lineage", "execution", "state", "capability", "maintenance", "boundary"]],
  [8, 0, "interaction-mechanism", "Interaction capability: mechanism", ["scheme:interaction", "execution", "capability", "boundary"]],
  [9, 0, "maintenance-mechanism", "Maintenance capability: mechanism", ["scheme:maintenance", "maintenance", "boundary"]],
  [10, 0, "composition-mechanism", "Composition capability: mechanism", ["scheme:composition", "capability", "boundary"]],
  [11, 1, "identity", "Subject identification and attribution of conduct", ["protocol", "boundary", "relation:control"]],
  [12, 1, "authority", "Effective permissions and authorization relations", ["protocol", "control", "relation:control", "relation:authorization", "boundary"]],
  [13, 1, "rules", "Binding, compatibility and enforcement of applicable rules", ["protocol", "capability", "boundary"]],
  [14, 1, "safety", "Safety constraints", ["protocol", "intelligence", "capability", "boundary"]],
  [15, 1, "continuity", "Commitments, obligations, exception and exit handling", ["protocol", "boundary"]],
  [16, 1, "lineage-rules", "Lineage capability: rules", ["scheme:lineage", "protocol", "relation:control", "relation:authorization", "boundary"]],
  [17, 1, "interaction-rules", "Interaction capability: rules", ["scheme:interaction", "protocol", "relation:authorization", "boundary"]],
  [18, 1, "maintenance-rules", "Maintenance capability: rules", ["scheme:maintenance", "protocol", "relation:control", "relation:authorization", "boundary"]],
  [19, 1, "composition-rules", "Composition capability: rules", ["scheme:composition", "protocol", "relation:authorization", "boundary"]],
  [20, 2, "accounting", "Accounting boundary, measurement method and observation window", ["economic", "boundary"]],
  [21, 2, "surplus", "Full cost and strictly positive surplus", ["economic", "execution", "intelligence", "boundary"]],
  [22, 2, "solvency", "Current ability to meet obligations", ["economic", "boundary", "relation:control", "relation:authorization"]],
  [23, 2, "replenishment", "Executable replenishment path", ["economic", "execution", "intelligence", "control", "relation:control", "relation:authorization", "boundary"]],
  [24, 2, "lineage-resources", "Lineage capability: resources", ["scheme:lineage", "economic", "boundary"]],
  [25, 2, "interaction-resources", "Interaction capability: resources", ["scheme:interaction", "economic", "boundary"]],
  [26, 2, "maintenance-resources", "Maintenance capability: resources", ["scheme:maintenance", "economic", "boundary"]],
  [27, 2, "composition-resources", "Composition capability: resources", ["scheme:composition", "economic", "boundary"]],
];
export const BASELINE: readonly BaselineClass[] = BASELINE_TABLE.map(([id, axis, key, title, deps]) => Object.freeze({ id, axis, key, title, deps: Object.freeze([...deps]) }));

export const BASELINE_BY_KEY: Readonly<Record<string, BaselineClass>> = Object.freeze(Object.fromEntries(BASELINE.map((c) => [c.key, c])));

// ------------------------------------------------------------------------------------------------ canonical form and commitments

/**
 * Canonical form of an ACCF document: RFC 8785 (JCS) restricted to the JSON that ACCF documents may contain —
 * no floating-point numbers (quantities are decimal strings), members sorted by UTF-16 code units, no insignificant
 * whitespace, strings escaped as JSON.stringify does. The upstream tool's `canonicalize`, member for member; an
 * `undefined` member is refused rather than dropped, so a document is committed as it will be served.
 */
export function canonicalize(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error(`ACCF documents carry safe integers only, got ${value}`);
    return String(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    for (const k of keys) if (obj[k] === undefined) throw new Error(`ACCF documents carry no undefined member (${k})`);
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalize(obj[k])).join(",") + "}";
  }
  throw new Error(`unsupported value of type ${typeof value}`);
}

/** Commitment to a document or to one manifest entry: keccak256 of the UTF-8 bytes of its canonical form. */
export function commit(document: unknown): string {
  return keccakUtf8(canonicalize(document));
}

/** Commitment of a Unit Descriptor: its metadata member (display names, notes) is not part of it. */
export function descriptorCommitment(document: Record<string, unknown>): string {
  const { metadata: _metadata, ...committed } = document;
  return commit(committed);
}

export function subjectKey(subjectType: string, subjectData: string): string {
  return keccak256(abi.encode(["bytes32", "bytes"], [subjectType, subjectData]));
}

/**
 * The subject of a cell's unit: the ERC-8419 `account` subject of its account, abi.encode(uint256 chainId, address
 * account) under keccak256("account") — the subject its KYA assertions are made about, so the ERC-8419 adapter finds
 * the unit's subject key on them.
 */
/** The claim key of an account: its address in the low 160 bits (`accountKey` of the unit registry). */
export function accountKey(account: string): string {
  return zeroPadValue(getAddress(account), 32).toLowerCase();
}

export function accountUnitSubject(chainId: number | bigint, account: string): { subjectType: string; subjectData: string } {
  return { subjectType: keccakUtf8("account"), subjectData: abi.encode(["uint256", "address"], [chainId, getAddress(account)]) };
}

// ------------------------------------------------------------------------------------------------ manifests, masks, digests

/**
 * Dependency mask from names: entry names, `extension:<n>` for an extension entry, `relation:control` for the
 * controller, `relation:authorization` for the authorization configuration, `boundary` for the subject, its duties
 * and its boundary.
 */
export function maskOf(names: readonly string[]): bigint {
  let mask = 0n;
  for (const name of names) {
    if (name === "relation:control") mask |= DEP_CONTROL;
    else if (name === "relation:authorization") mask |= DEP_AUTHORIZATION;
    else if (name === "boundary") mask |= DEP_BOUNDARY;
    else if (name in ENTRY_INDEX) mask |= 1n << BigInt(ENTRY_INDEX[name]);
    else if (/^extension:[0-9]+$/.test(name)) {
      const i = Number(name.slice(10));
      if (i < FIRST_EXTENSION_ENTRY || i > LAST_ENTRY) throw new Error(`extension entry ${i} is outside ${FIRST_EXTENSION_ENTRY}..${LAST_ENTRY}`);
      mask |= 1n << BigInt(i);
    } else throw new Error(`unknown dependency ${name}`);
  }
  return mask;
}

/** The names of a mask, in the order of the bits (entries ascending, then authorization, control, boundary). */
export function namesOf(mask: bigint): string[] {
  const out: string[] = [];
  for (let i = 0; i <= LAST_ENTRY; i++) if ((mask >> BigInt(i)) & 1n) out.push(i < ENTRY_NAMES.length ? ENTRY_NAMES[i] : `extension:${i}`);
  if (mask & DEP_AUTHORIZATION) out.push("relation:authorization");
  if (mask & DEP_CONTROL) out.push("relation:control");
  if (mask & DEP_BOUNDARY) out.push("boundary");
  return out;
}

export function maskHex(mask: bigint): string {
  return "0x" + mask.toString(16).padStart(64, "0");
}

export interface ManifestDocument {
  accf: "manifest/1";
  entries: Partial<Record<SectionName, Record<string, unknown>>>;
  schemes?: Partial<Record<SchemeName, Record<string, unknown>>>;
  extensions?: Record<string, Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

/** The committed entries of a manifest as [index, commitment] pairs, ascending. The metadata member is not part of any. */
export function manifestEntries(manifest: ManifestDocument): [number, string][] {
  const pairs: [number, string][] = [];
  for (const name of SECTIONS) if (manifest.entries?.[name] !== undefined) pairs.push([ENTRY_INDEX[name], commit(manifest.entries[name])]);
  for (const name of SCHEMES) if (manifest.schemes?.[name] !== undefined) pairs.push([ENTRY_INDEX[`scheme:${name}`], commit(manifest.schemes[name])]);
  for (const [index, value] of Object.entries(manifest.extensions ?? {})) pairs.push([Number(index), commit(value)]);
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs;
}

/** Root over manifest entries: keccak256(abi.encode(MANIFEST_DOMAIN, uint8[] indices, bytes32[] commitments)). */
export function manifestRoot(pairs: readonly (readonly [number, string])[]): string {
  return keccak256(abi.encode(["bytes32", "uint8[]", "bytes32[]"], [MANIFEST_DOMAIN, pairs.map((p) => p[0]), pairs.map((p) => p[1])]));
}

/**
 * Declared relations of a manifest as [index, mask] pairs: an entry or scheme that lists what it depends on in its own
 * `dependsOn` member. The member is part of the entry, so declaring or changing it changes the entry.
 */
export function manifestRelations(manifest: ManifestDocument): [number, bigint][] {
  const out: [number, bigint][] = [];
  for (const name of SECTIONS) {
    const deps = (manifest.entries?.[name] as { dependsOn?: string[] } | undefined)?.dependsOn;
    if (deps) out.push([ENTRY_INDEX[name], maskOf(deps)]);
  }
  for (const name of SCHEMES) {
    const deps = (manifest.schemes?.[name] as { dependsOn?: string[] } | undefined)?.dependsOn;
    if (deps) out.push([ENTRY_INDEX[`scheme:${name}`], maskOf(deps)]);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

/** `mask` closed under declared relations (ACCFManifestLib.closure). */
export function dependencyClosure(mask: bigint, relations: readonly (readonly [number, bigint])[] = []): bigint {
  const byIndex = new Map(relations.map(([i, m]) => [i, m]));
  let closed = mask;
  let frontier = mask & ENTRY_MASK;
  while (frontier !== 0n) {
    let added = 0n;
    for (let i = 0; i < 240; i++) if ((frontier >> BigInt(i)) & 1n) added |= byIndex.get(i) ?? 0n;
    frontier = added & ~closed & ENTRY_MASK;
    closed |= added;
  }
  return closed;
}

/** What a dependency digest is taken over besides the entries: the unit's record as the registry holds it. */
export interface DigestView {
  descriptorHash: string;
  boundaryVersion: number;
  controller: string;
  controlVersion: number;
  authorizationRevision: number;
  /** Entry index -> revision (an entry never set is at revision 0). */
  revisions: Readonly<Record<number, number>>;
  relations: readonly (readonly [number, bigint])[];
}

const ZERO32 = "0x" + "00".repeat(32);

/**
 * Digest of the current values of everything the closure of a mask names (ACCFManifestLib.digest). An absent entry
 * contributes zero; each entry contributes its commitment and its revision, so a restored commitment is a different
 * state from the one it restores.
 */
export function dependencyDigest(mask: bigint, pairs: readonly (readonly [number, string])[], unit: DigestView): string {
  const closed = dependencyClosure(mask, unit.relations);
  const byIndex = new Map(pairs.map(([i, c]) => [i, c]));
  const values: string[] = [];
  const revisions: number[] = [];
  for (let i = 0; i < 240; i++) {
    if ((closed >> BigInt(i)) & 1n) {
      values.push(byIndex.get(i) ?? ZERO32);
      revisions.push(unit.revisions[i] ?? 0);
    }
  }
  const boundary = closed & DEP_BOUNDARY ? keccak256(abi.encode(["bytes32", "uint32"], [unit.descriptorHash, unit.boundaryVersion])) : ZERO32;
  const control = closed & DEP_CONTROL ? keccak256(abi.encode(["address", "uint32"], [unit.controller, unit.controlVersion])) : ZERO32;
  const authorization = closed & DEP_AUTHORIZATION ? keccak256(abi.encode(["address", "uint32", "uint32"], [unit.controller, unit.controlVersion, unit.authorizationRevision])) : ZERO32;
  return keccak256(abi.encode(["uint256", "bytes32[]", "uint32[]", "bytes32", "bytes32", "bytes32"], [closed, values, revisions, boundary, control, authorization]));
}

// ------------------------------------------------------------------------------------------------ profiles

export interface RequirementDocument {
  index: number;
  axis: AxisName;
  baselineClass?: string | null;
  conditional: boolean;
  applicability?: string;
  title?: string;
  statement: string;
  dependencies: string[];
  method?: string;
  maxValidity?: number;
}

export interface ProfileDocument {
  accf: "profile/1";
  name: string;
  version: string;
  baseline: { version: number; claimed: boolean };
  applicability?: string;
  requirements: RequirementDocument[];
}

/** One requirement as the profile registry stores it. */
export interface RequirementStruct {
  axis: number;
  baselineClass: number;
  conditional: boolean;
  dependencies: bigint;
}

/** Checks a profile document against the Baseline class table (the upstream `checkProfile`); returns the problems. */
export function checkProfile(profile: ProfileDocument): string[] {
  const problems: string[] = [];
  const covered = new Set<string>();
  profile.requirements.forEach((r, index) => {
    if (r.index !== index) problems.push(`requirement ${index}: index member is ${r.index}`);
    if (!r.baselineClass) return;
    const cls = BASELINE_BY_KEY[r.baselineClass];
    if (!cls) return problems.push(`requirement ${index}: unknown Baseline class ${r.baselineClass}`);
    if (AXES[cls.axis] !== r.axis) problems.push(`requirement ${index}: class ${cls.key} is on the ${AXES[cls.axis]} axis`);
    if (r.conditional) problems.push(`requirement ${index}: a requirement of a Baseline class is not conditional`);
    const minimum = maskOf(cls.deps);
    if ((maskOf(r.dependencies) & minimum) !== minimum) problems.push(`requirement ${index}: dependencies omit part of the minimum of class ${cls.key}`);
    covered.add(cls.key);
  });
  if (profile.baseline?.claimed) for (const c of BASELINE) if (!covered.has(c.key)) problems.push(`Baseline class ${c.key} has no requirement`);
  return problems;
}

/** The requirements array `publish` takes, in the document's order: what the registry checks and keeps on chain. */
export function profileRequirements(profile: ProfileDocument): RequirementStruct[] {
  return profile.requirements.map((r) => ({
    axis: AXES.indexOf(r.axis),
    baselineClass: r.baselineClass ? BASELINE_BY_KEY[r.baselineClass].id : 0,
    conditional: r.conditional,
    dependencies: maskOf(r.dependencies),
  }));
}

/** keccak256(abi.encode(block.chainid, address(registry), publisher, contentHash)): the same content published by another publisher is another profile. */
export function computeProfileId(chainId: number | bigint, registry: string, publisher: string, contentHash: string): string {
  return keccak256(abi.encode(["uint256", "address", "address", "bytes32"], [chainId, registry, publisher, contentHash]));
}

/** The requirement indices of each axis (the registry's `axisMasks`). */
export function axisMasks(requirements: readonly { axis: number }[]): [bigint, bigint, bigint] {
  const out: [bigint, bigint, bigint] = [0n, 0n, 0n];
  requirements.forEach((r, i) => (out[r.axis] |= 1n << BigInt(i)));
  return out;
}

/** The union of the minimum dependency masks of the requirements in `coverage` (the registry's `resolveCoverage`). */
export function coverageDependencies(requirements: readonly RequirementStruct[], coverage: bigint): bigint {
  let deps = 0n;
  for (let i = 0; i < requirements.length; i++) if ((coverage >> BigInt(i)) & 1n) deps |= requirements[i].dependencies;
  return deps;
}

export function coverageOf(indices: readonly number[]): bigint {
  return indices.reduce((m, i) => m | (1n << BigInt(i)), 0n);
}

export function indicesOf(coverage: bigint): number[] {
  const out: number[] = [];
  for (let i = 0; i < 256; i++) if ((coverage >> BigInt(i)) & 1n) out.push(i);
  return out;
}

// ------------------------------------------------------------------------------------------------ evidence references

/** The ERC-8490 adapter's record id for a subject at a state version: (stateVersion << 160) | subject. */
export function recordId8490(subject: string, stateVersion: bigint | number): string {
  return "0x" + ((BigInt(stateVersion) << 160n) | BigInt(getAddress(subject))).toString(16).padStart(64, "0");
}

// ------------------------------------------------------------------------------------------------ the economic rules of the Baseline

const SCALE = 1_000_000n;
function amount(text: string): bigint {
  if (typeof text !== "string" || !/^-?[0-9]+(\.[0-9]{1,6})?$/.test(text)) throw new Error(`not a decimal amount: ${text}`);
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = text.replace("-", "").split(".");
  const value = BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, "0"));
  return negative ? -value : value;
}
function decimal(value: bigint): string {
  const sign = value < 0n ? "-" : "";
  const abs = value < 0n ? -value : value;
  return `${sign}${abs / SCALE}.${String(abs % SCALE).padStart(6, "0")}`.replace(/\.?0+$/, "") || "0";
}

/** A wei amount as an ACCF decimal (ether, at most six decimals, truncated). */
export function etherDecimal(wei: bigint): string {
  return decimal(wei / 10n ** 12n);
}

/** Inflow classes that count as activity income. A work reward counts only with a stated basis. */
export const ACTIVITY_CLASSES = ["service-revenue", "work-reward"] as const;
export const SUPPORT_CLASSES = ["controller-top-up", "loan-principal", "gift", "subsidy", "self-issued-token"] as const;
/** Cost classes every full-cost statement has to address, by an amount or by a stated reason for none. */
export const COST_CLASSES = ["inference", "compute-and-hosting", "network-fees", "maintenance", "labor", "depreciation", "obligations"] as const;

export interface EconomicFigures {
  denomination: string;
  inflows?: { class: string; amount: string; basis?: string; internal?: boolean }[];
  costs?: { class: string; amount: string; basis?: string }[];
  noCost?: Record<string, string>;
  activityInflow?: string;
  fullCost?: string;
  surplus?: string;
  disposable?: string;
  due?: string;
  minimumReplenishment?: string;
  replenishment?: { executor: "unit" | "fiduciary" | "controller-discretion"; authorization: string; fundedFrom: "unit" | "external" };
  sharedResources?: { key: string; capacity: string; allocations: { member: string; amount: string }[] }[];
}

export interface EconomicAssessment {
  notes: string[];
  activityInflow: string;
  supportInflow: string;
  eliminated: string;
  fullCost: string;
  surplus: string;
  surplusResult: "satisfied" | "not-satisfied" | "undetermined";
  surplusLabel: string;
  solvencyResult: "satisfied" | "not-satisfied" | "undetermined";
  replenishmentResult: "satisfied" | "not-satisfied" | "undetermined";
  sharingResult: "satisfied" | "not-satisfied" | "undetermined";
}

/**
 * The economic rules of the Baseline applied to the figures of an economic statement (the upstream `assessEconomic`,
 * rule for rule): missing figures give undetermined and are never read as zero; activity income minus the full cost
 * has to be above zero; a replenishment path counts when the unit or an authorized fiduciary carries it out from the
 * unit's own funds; a negative allocation never offsets another.
 */
export function assessEconomic(e: EconomicFigures): EconomicAssessment {
  const notes: string[] = [];
  const incomeStated = Array.isArray(e.inflows);
  if (!incomeStated) notes.push("activity income not stated");
  let activity = 0n;
  let support = 0n;
  let eliminated = 0n;
  for (const inflow of e.inflows ?? []) {
    const value = amount(inflow.amount);
    if (inflow.internal) eliminated += value;
    else if (inflow.class === "service-revenue" || (inflow.class === "work-reward" && inflow.basis)) activity += value;
    else {
      if (inflow.class === "work-reward") notes.push("a work reward without a stated basis is not counted");
      if (!(ACTIVITY_CLASSES as readonly string[]).includes(inflow.class) && !(SUPPORT_CLASSES as readonly string[]).includes(inflow.class)) notes.push(`inflow class ${inflow.class} is not an activity class`);
      support += value;
    }
  }
  let cost = 0n;
  const addressed = new Set(Object.keys(e.noCost ?? {}));
  for (const c of e.costs ?? []) {
    cost += amount(c.amount);
    addressed.add(c.class);
  }
  const unaddressed = COST_CLASSES.filter((c) => !addressed.has(c));
  let surplusResult: EconomicAssessment["surplusResult"];
  let surplusLabel: string;
  if (unaddressed.length) {
    surplusResult = "undetermined";
    surplusLabel = "cost basis incomplete";
    notes.push("cost classes not addressed: " + unaddressed.join(", "));
  } else if (!incomeStated) {
    surplusResult = "undetermined";
    surplusLabel = "income not stated";
  } else if (activity > cost) {
    surplusResult = "satisfied";
    surplusLabel = "positive surplus";
  } else {
    surplusResult = "not-satisfied";
    surplusLabel = activity === cost ? "break-even" : "cost coverage not achieved";
  }
  const solvencyResult: EconomicAssessment["solvencyResult"] = e.disposable === undefined || e.due === undefined || e.minimumReplenishment === undefined ? "undetermined" : amount(e.disposable) >= amount(e.due) + amount(e.minimumReplenishment) ? "satisfied" : "not-satisfied";
  const r = e.replenishment;
  const replenishmentResult: EconomicAssessment["replenishmentResult"] = !r ? "undetermined" : ["unit", "fiduciary"].includes(r.executor) && r.authorization && r.fundedFrom === "unit" ? "satisfied" : "not-satisfied";
  let sharingResult: EconomicAssessment["sharingResult"];
  if (!Array.isArray(e.sharedResources)) {
    sharingResult = "undetermined";
    notes.push("shared resources not stated");
  } else {
    sharingResult = "satisfied";
    for (const shared of e.sharedResources) {
      const capacity = amount(shared.capacity);
      const parts = shared.allocations.map((a) => amount(a.amount));
      if (capacity < 0n || parts.some((v) => v < 0n)) {
        if (sharingResult !== "not-satisfied") sharingResult = "undetermined";
        notes.push(`resource ${shared.key}: a capacity or allocation is negative`);
        continue;
      }
      const allocated = parts.reduce((sum, v) => sum + v, 0n);
      if (allocated > capacity) {
        sharingResult = "not-satisfied";
        notes.push(`resource ${shared.key}: allocations ${decimal(allocated)} exceed capacity ${shared.capacity}`);
      }
    }
  }
  return { notes, activityInflow: decimal(activity), supportInflow: decimal(support), eliminated: decimal(eliminated), fullCost: decimal(cost), surplus: decimal(activity - cost), surplusResult, surplusLabel, solvencyResult, replenishmentResult, sharingResult };
}

const RESULT_OF_CLASS: Record<string, keyof EconomicAssessment> = { surplus: "surplusResult", solvency: "solvencyResult", replenishment: "replenishmentResult", "composition-resources": "sharingResult" };

/** A statement's findings on the economic classes have to agree with what its own figures give (the upstream `checkEconomicStatement`). */
export function checkEconomicStatement(statement: { economic?: EconomicFigures; findings?: { baselineClass?: string; result: string }[] }): string[] {
  const problems: string[] = [];
  if (!statement.economic) return problems;
  const computed = assessEconomic(statement.economic);
  for (const finding of statement.findings ?? []) {
    const member = finding.baselineClass ? RESULT_OF_CLASS[finding.baselineClass] : undefined;
    if (member && computed[member] !== finding.result) problems.push(`finding on ${finding.baselineClass} is ${finding.result}, the figures give ${String(computed[member])}`);
  }
  for (const figure of ["activityInflow", "fullCost", "surplus"] as const) {
    if (statement.economic[figure] !== undefined && statement.economic[figure] !== computed[figure]) problems.push(`${figure} is stated as ${statement.economic[figure]}, the items give ${computed[figure]}`);
  }
  return problems;
}

// ------------------------------------------------------------------------------------------------ the registries' structs

export interface UnitInput {
  subjectType: string;
  subjectData: string;
  kind: string;
  rank: number;
  state: number;
  recovery: string;
  descriptorHash: string;
  descriptorURI: string;
  entries: number[];
  entryHashes: string[];
  relationEntries: number[];
  relationMasks: bigint[];
  manifestURI: string;
  lineageCommitment: string;
  detailsHash: string;
  detailsURI: string;
}

export interface TransitionInput {
  kind: number;
  entries: number[];
  entryHashes: string[];
  relationEntries: number[];
  relationMasks: bigint[];
  manifestURI: string;
  descriptorHash: string;
  descriptorURI: string;
  state: number;
  detailsHash: string;
  detailsURI: string;
}

export interface SuccessionTerms {
  claims: string[];
  retirePredecessor: boolean;
  predecessorDescriptorHash: string;
  predecessorDescriptorURI: string;
  detailsHash: string;
  detailsURI: string;
  expiry: number;
}

export interface EvidenceRef {
  adapter: string;
  source: string;
  recordId: string;
  commitment: string;
  dynamic: boolean;
}

export interface StatementInput {
  unitId: string;
  profileId: string;
  axis: number;
  result: number;
  coverage: bigint;
  dependencies: bigint;
  expectedDigest: string;
  methodId: string;
  observedFrom: number;
  observedTo: number;
  validUntil: number;
  evidenceHash: string;
  evidenceURI: string;
  supersedes: string;
  refs: EvidenceRef[];
}

export interface AssessorRule {
  assessor: string;
  axes: number;
}

/**
 * A window limit of a policy (0.1.3): for the requirements of the profile its bitmap names, the longest time since a
 * statement's observation window ended (`maxAge`) and the shortest window (`minDuration`), 0 for no bound.
 */
export interface WindowLimitStruct {
  requirements: bigint;
  maxAge: number;
  minDuration: number;
}

export interface PolicyInput {
  profileId: string;
  assessors: AssessorRule[];
  methods: string[];
  maxAge: number;
  /** 0.1.3 onwards; a 0.1.2 registry (worlds attached before 2.1.3) has none and refuses a policy that sets any (encodeRegisterPolicy). */
  windowLimits?: WindowLimitStruct[];
  mixing: number;
  conflictRule: number;
  acceptedStates: number;
  liveEvidence: boolean;
  contentHash: string;
  uri: string;
}

export interface UnitRecord {
  subjectKey: string;
  controller: string;
  recovery: string;
  kind: string;
  rank: number;
  state: number;
  stateName: StateName;
  boundaryVersion: number;
  controlVersion: number;
  authorizationRevision: number;
  authorizationExpiry: number;
  manifestVersion: number;
  generation: number;
  registeredAt: number;
  bornAt: number;
  descriptorHash: string;
  manifestRoot: string;
  entries: bigint;
  parent: string;
  lineageCommitment: string;
  memberCount: number;
  groupCount: number;
  claimCount: number;
}

export interface TransitionRecord {
  unitId: string;
  counterpart: string;
  actor: string;
  kind: number;
  kindName: string;
  state: number;
  at: number;
  boundaryVersion: number;
  controlVersion: number;
  manifestVersion: number;
  changed: bigint;
  manifestRoot: string;
  detailsHash: string;
}

export interface ProfileRecord {
  publisher: string;
  contentHash: string;
  supersedes: string;
  baseline: boolean;
  deprecated: boolean;
  count: number;
  publishedAt: number;
  axisMasks: [bigint, bigint, bigint];
  conditionalMask: bigint;
}

export interface StatementRecord {
  unitId: string;
  profileId: string;
  assessor: string;
  axis: number;
  result: number;
  resultName: ResultName;
  issuedAt: number;
  manifestVersion: number;
  boundaryVersion: number;
  controlVersion: number;
  observedFrom: number;
  observedTo: number;
  validUntil: number;
  revokedAt: number;
  /** 0.1.3 onwards: when the statement depends on the authorization configuration, the earliest expiry among the grants then in force; 0 otherwise and on a 0.1.2 registry. */
  authorizationExpiry: number;
  coverage: bigint;
  dependencies: bigint;
  dependencyDigest: string;
  manifestRoot: string;
  methodId: string;
  evidenceHash: string;
  supersedes: string;
  revocationReason: string;
}

export interface PolicyRecord {
  owner: string;
  profileId: string;
  maxAge: number;
  mixing: number;
  conflictRule: number;
  acceptedStates: number;
  liveEvidence: boolean;
  contentHash: string;
  assessors: AssessorRule[];
  methods: string[];
  /** 0.1.3 onwards; empty on a 0.1.2 registry. */
  windowLimits: WindowLimitStruct[];
}

export interface Evaluation {
  overall: number;
  overallName: ResultName;
  axes: [number, number, number];
  axisNames: [ResultName, ResultName, ResultName];
  cellComplete: boolean;
  baseline: boolean;
  stateAccepted: boolean;
  state: number;
  stateName: StateName;
  flags: number;
  flagNames: FlagName[];
  timepoint: number;
  open: bigint;
  receipt: string;
}

/** A decoded struct as a plain object: an ethers Result is an Array, so a member named like an Array method (`entries`) is not reachable by name on it. */
function plain(x: any): any {
  return x && typeof x.toObject === "function" ? x.toObject() : x;
}
const n = (x: unknown) => Number(x);
const b = (x: unknown) => BigInt(x as bigint);
const s = (x: unknown) => String(x);

function unitRecordOf(raw: any): UnitRecord {
  const u = plain(raw);
  return {
    subjectKey: s(u.subjectKey),
    controller: s(u.controller),
    recovery: s(u.recovery),
    kind: s(u.kind),
    rank: n(u.rank),
    state: n(u.state),
    stateName: STATES[n(u.state)] ?? ("none" as StateName),
    boundaryVersion: n(u.boundaryVersion),
    controlVersion: n(u.controlVersion),
    authorizationRevision: n(u.authorizationRevision),
    authorizationExpiry: n(u.authorizationExpiry),
    manifestVersion: n(u.manifestVersion),
    generation: n(u.generation),
    registeredAt: n(u.registeredAt),
    bornAt: n(u.bornAt),
    descriptorHash: s(u.descriptorHash),
    manifestRoot: s(u.manifestRoot),
    entries: b(u.entries),
    parent: s(u.parent),
    lineageCommitment: s(u.lineageCommitment),
    memberCount: n(u.memberCount),
    groupCount: n(u.groupCount),
    claimCount: n(u.claimCount),
  };
}

function statementRecordOf(raw: any): StatementRecord {
  const x = plain(raw);
  return {
    unitId: s(x.unitId),
    profileId: s(x.profileId),
    assessor: s(x.assessor),
    axis: n(x.axis),
    result: n(x.result),
    resultName: RESULTS[n(x.result)] ?? "undetermined",
    issuedAt: n(x.issuedAt),
    manifestVersion: n(x.manifestVersion),
    boundaryVersion: n(x.boundaryVersion),
    controlVersion: n(x.controlVersion),
    observedFrom: n(x.observedFrom),
    observedTo: n(x.observedTo),
    validUntil: n(x.validUntil),
    revokedAt: n(x.revokedAt),
    authorizationExpiry: x.authorizationExpiry === undefined ? 0 : n(x.authorizationExpiry),
    coverage: b(x.coverage),
    dependencies: b(x.dependencies),
    dependencyDigest: s(x.dependencyDigest),
    manifestRoot: s(x.manifestRoot),
    methodId: s(x.methodId),
    evidenceHash: s(x.evidenceHash),
    supersedes: s(x.supersedes),
    revocationReason: s(x.revocationReason),
  };
}

function evaluationOf(raw: any): Evaluation {
  const e = plain(raw);
  const axes = Array.from(e.axes, (x: any) => Number(x)) as [number, number, number];
  return {
    overall: n(e.overall),
    overallName: RESULTS[n(e.overall)] ?? "undetermined",
    axes,
    axisNames: axes.map((a) => RESULTS[a] ?? "undetermined") as [ResultName, ResultName, ResultName],
    cellComplete: Boolean(e.cellComplete),
    baseline: Boolean(e.baseline),
    stateAccepted: Boolean(e.stateAccepted),
    state: n(e.state),
    stateName: STATES[n(e.state)] ?? ("none" as StateName),
    flags: n(e.flags),
    flagNames: flagNames(n(e.flags)),
    timepoint: n(e.timepoint),
    open: b(e.open),
    receipt: s(e.receipt),
  };
}

// ------------------------------------------------------------------------------------------------ the registries

/**
 * The kernel's handle on the three ACCF registries and the three adapters of the world. `available` says whether the
 * world has them (an extension until FOGA-Cell-v3: a world written before 2.0.0 has none until it is extended).
 */
export class Completeness {
  constructor(readonly world: World) {}

  get available(): boolean {
    return this.world.has(ACCF.units) && this.world.has(ACCF.profiles) && this.world.has(ACCF.statements);
  }

  units(runner?: ContractRunner): Contract {
    return this.world.contract(ACCF.units, runner);
  }

  profiles(runner?: ContractRunner): Contract {
    return this.world.contract(ACCF.profiles, runner);
  }

  statements(runner?: ContractRunner): Contract {
    return this.world.contract(ACCF.statements, runner);
  }

  get unitsAddress(): string {
    return this.world.address(ACCF.units);
  }

  get profilesAddress(): string {
    return this.world.address(ACCF.profiles);
  }

  get statementsAddress(): string {
    return this.world.address(ACCF.statements);
  }

  /** 0.1.3 onwards (window limits in a policy, the authorization expiry of a statement), read from the ABI the world's statements registry is read with; false for a 0.1.2 registry attached before 2.1.3. */
  get windowLimits(): boolean {
    const f = this.world.abi(ACCF.statements).find((x: any) => x.type === "function" && x.name === "registerPolicy");
    return Boolean(f?.inputs?.[0]?.components?.some((c: any) => c.name === "windowLimits"));
  }

  /** An adapter's address, or null when the world has none for that record type. */
  adapter(erc: 8419 | 8468 | 8490): string | null {
    const id = erc === 8419 ? ACCF.adapter8419 : erc === 8468 ? ACCF.adapter8468 : ACCF.adapter8490;
    return this.world.has(id) ? this.world.address(id) : null;
  }

  // ---- encoders

  encodeRegister(input: UnitInput): string {
    return this.units().interface.encodeFunctionData("register", [input]);
  }

  encodeTransition(unitId: string, input: TransitionInput): string {
    return this.units().interface.encodeFunctionData("transition", [unitId, input]);
  }

  encodeSetOperator(unitId: string, operator: string, scopes: bigint, validUntil: number): string {
    return this.units().interface.encodeFunctionData("setOperator", [unitId, operator, scopes, validUntil]);
  }

  encodeApproveAccount(unitId: string, account: string, approved: boolean): string {
    return this.units().interface.encodeFunctionData("approveAccount", [unitId, account, approved]);
  }

  /** The account's own claim (it is the caller): the account inside the unit's boundary. */
  encodeClaimAccount(unitId: string): string {
    return this.units().interface.encodeFunctionData("claimAccount", [unitId]);
  }

  encodeRelease(unitId: string, key: string): string {
    return this.units().interface.encodeFunctionData("release", [unitId, key]);
  }

  encodeSetRecovery(unitId: string, recovery: string): string {
    return this.units().interface.encodeFunctionData("setRecovery", [unitId, recovery]);
  }

  encodeProposeSuccession(predecessorId: string, successorId: string, terms: SuccessionTerms): string {
    return this.units().interface.encodeFunctionData("proposeSuccession", [predecessorId, successorId, terms]);
  }

  encodeAcceptSuccession(proposalId: string, terms: SuccessionTerms, descriptorHash: string, descriptorURI: string): string {
    return this.units().interface.encodeFunctionData("acceptSuccession", [proposalId, terms, descriptorHash, descriptorURI]);
  }

  encodePublish(contentHash: string, uri: string, baseline: boolean, supersedes: string, requirements: RequirementStruct[]): string {
    return this.profiles().interface.encodeFunctionData("publish", [contentHash, uri, baseline, supersedes, requirements]);
  }

  encodeDeprecate(profileId: string, reasonHash: string): string {
    return this.profiles().interface.encodeFunctionData("deprecate", [profileId, reasonHash]);
  }

  encodeRegisterPolicy(input: PolicyInput): string {
    // the struct is taken by member name, so a 0.1.2 registry's ABI would drop the window limits without a word: refuse instead
    if (!this.windowLimits && input.windowLimits?.length) throw new Error(`the world's statements registry (${this.statementsAddress}) predates window limits (ERC-8523 0.1.2); a policy that sets ${input.windowLimits.length} cannot be registered on it`);
    return this.statements().interface.encodeFunctionData("registerPolicy", [{ ...input, windowLimits: input.windowLimits ?? [] }]);
  }

  encodeIssue(input: StatementInput): string {
    return this.statements().interface.encodeFunctionData("issue", [input]);
  }

  encodeIssueBatch(inputs: StatementInput[]): string {
    return this.statements().interface.encodeFunctionData("issueBatch", [inputs]);
  }

  encodeRevoke(statementId: string, reasonHash: string): string {
    return this.statements().interface.encodeFunctionData("revoke", [statementId, reasonHash]);
  }

  // ---- receipts

  unitIdFromReceipt(receipt: any): string {
    return s(eventArgs(this.units().interface, receipt, "UnitRegistered", this.unitsAddress).unitId);
  }

  /** Every Transitioned event of a receipt (a succession records two, one per side). */
  transitionsFromReceipt(receipt: any): { transitionId: string; unitId: string; kind: number; counterpart: string; actor: string; changed: bigint; state: number; detailsHash: string }[] {
    const iface = this.units().interface;
    const out: { transitionId: string; unitId: string; kind: number; counterpart: string; actor: string; changed: bigint; state: number; detailsHash: string }[] = [];
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== this.unitsAddress.toLowerCase()) continue;
      try {
        const p = iface.parseLog({ topics: [...log.topics], data: log.data });
        if (p?.name === "Transitioned") out.push({ transitionId: s(p.args.transitionId), unitId: s(p.args.unitId), kind: n(p.args.kind), counterpart: s(p.args.counterpart), actor: s(p.args.actor), changed: b(p.args.changed), state: n(p.args.state), detailsHash: s(p.args.detailsHash) });
      } catch {
        /* not ours */
      }
    }
    return out;
  }

  transitionIdFromReceipt(receipt: any, unitId?: string): string {
    const all = this.transitionsFromReceipt(receipt).filter((t) => !unitId || t.unitId.toLowerCase() === unitId.toLowerCase());
    if (!all.length) throw new Error("no Transitioned event in the receipt");
    return all[all.length - 1].transitionId;
  }

  proposalIdFromReceipt(receipt: any): string {
    return s(eventArgs(this.units().interface, receipt, "SuccessionProposed", this.unitsAddress).proposalId);
  }

  profileIdFromReceipt(receipt: any): string {
    return s(eventArgs(this.profiles().interface, receipt, "ProfilePublished", this.profilesAddress).profileId);
  }

  policyIdFromReceipt(receipt: any): string {
    return s(eventArgs(this.statements().interface, receipt, "PolicyRegistered", this.statementsAddress).policyId);
  }

  /** The statement ids a receipt issued, in the order they were issued. */
  statementIdsFromReceipt(receipt: any): string[] {
    const iface = this.statements().interface;
    const out: string[] = [];
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== this.statementsAddress.toLowerCase()) continue;
      try {
        const p = iface.parseLog({ topics: [...log.topics], data: log.data });
        if (p?.name === "StatementIssued") out.push(s(p.args.statementId));
      } catch {
        /* not ours */
      }
    }
    return out;
  }

  /**
   * What an adapter answers for one reference, read the way the statement registry reads it at evaluation (a static call
   * of `probe`): supported (with its validity), not supported, undetermined, or an adapter error (a revert or a malformed
   * answer — an adapter written for another version of the record's registry, say). A reference is worth attaching only
   * when its adapter supports it now.
   */
  async probe(erc: 8419 | 8468 | 8490, unitId: string, source: string, recordId: string, commitment: string): Promise<{ status: "supported" | "not-supported" | "undetermined" | "error"; validUntil: number; detail: string }> {
    const id = erc === 8419 ? ACCF.adapter8419 : erc === 8468 ? ACCF.adapter8468 : ACCF.adapter8490;
    if (!this.world.has(id)) return { status: "error", validUntil: 0, detail: `this world has no ${id}` };
    try {
      const r = await this.world.contract(id).probe.staticCall(this.unitsAddress, unitId, source, recordId, commitment, { gasLimit: ADAPTER_GAS });
      const status = PROBE_STATUS[n(r[0])];
      return { status: status ?? "error", validUntil: n(r[1]), detail: `${status ?? `status ${r[0]}`}${n(r[1]) ? ` until ${n(r[1])}` : ""}` };
    } catch (e) {
      return { status: "error", validUntil: 0, detail: `the adapter reverted or answered malformed data (${(e as Error).message.split("\n")[0].slice(0, 160)})` };
    }
  }

  // ---- reads: units

  async clock(): Promise<number> {
    return n(await this.units().clock());
  }

  async exists(unitId: string): Promise<boolean> {
    return Boolean(await this.units().exists(unitId));
  }

  async unitOf(unitId: string): Promise<UnitRecord> {
    return unitRecordOf(await this.units().unitOf(unitId));
  }

  async entryOf(unitId: string, entry: number): Promise<string> {
    return s(await this.units().entryOf(unitId, entry));
  }

  async revisionOf(unitId: string, entry: number): Promise<number> {
    return n(await this.units().revisionOf(unitId, entry));
  }

  async relationOf(unitId: string, entry: number): Promise<bigint> {
    return b(await this.units().relationOf(unitId, entry));
  }

  async dependencyClosure(unitId: string, mask: bigint): Promise<bigint> {
    return b(await this.units().dependencyClosure(unitId, mask));
  }

  async dependencyDigest(unitId: string, mask: bigint): Promise<string> {
    return s(await this.units().dependencyDigest(unitId, mask));
  }

  async isAuthorized(unitId: string, account: string, scope: bigint): Promise<boolean> {
    return Boolean(await this.units().isAuthorized(unitId, account, scope));
  }

  /** Whether the account is inside the unit's boundary: its exclusive claim is the unit's. */
  async isAccountOf(unitId: string, account: string): Promise<boolean> {
    return Boolean(await this.units().isAccountOf(unitId, account));
  }

  /** The unit holding the claim on a key (an account's key is the address in the low 160 bits), or zero. */
  async claimantOf(key: string): Promise<string> {
    return s(await this.units().claimantOf(key));
  }

  async operatorOf(unitId: string, operator: string): Promise<{ scopes: bigint; validUntil: number }> {
    const r = await this.units().operatorOf(unitId, operator);
    return { scopes: b(r[0]), validUntil: n(r[1]) };
  }

  async transitionOf(transitionId: string): Promise<TransitionRecord> {
    const t = plain(await this.units().transitionOf(transitionId));
    return { unitId: s(t.unitId), counterpart: s(t.counterpart), actor: s(t.actor), kind: n(t.kind), kindName: kindName(n(t.kind)), state: n(t.state), at: n(t.at), boundaryVersion: n(t.boundaryVersion), controlVersion: n(t.controlVersion), manifestVersion: n(t.manifestVersion), changed: b(t.changed), manifestRoot: s(t.manifestRoot), detailsHash: s(t.detailsHash) };
  }

  async transitionCount(unitId: string): Promise<number> {
    return n(await this.units().transitionCount(unitId));
  }

  async transitionAt(unitId: string, index: number): Promise<string> {
    return s(await this.units().transitionAt(unitId, index));
  }

  /** The unit's history, oldest first (the registry keeps every Transition Record). */
  async history(unitId: string, limit = 50): Promise<(TransitionRecord & { transitionId: string })[]> {
    const count = await this.transitionCount(unitId);
    const from = Math.max(0, count - limit);
    const ids = await Promise.all(Array.from({ length: count - from }, (_, i) => this.transitionAt(unitId, from + i)));
    return Promise.all(ids.map(async (id) => ({ transitionId: id, ...(await this.transitionOf(id)) })));
  }

  /** The entries 0..11 as the registry holds them: commitment, revision, declared relation. */
  async entries(unitId: string, indices: readonly number[] = ENTRY_NAMES.map((_, i) => i)): Promise<{ index: number; name: string; commitment: string; revision: number; relation: bigint }[]> {
    return Promise.all(indices.map(async (i) => {
      const [commitment, revision, relation] = await Promise.all([this.entryOf(unitId, i), this.revisionOf(unitId, i), this.relationOf(unitId, i)]);
      return { index: i, name: i < ENTRY_NAMES.length ? ENTRY_NAMES[i] : `extension:${i}`, commitment, revision, relation };
    }));
  }

  /** What `dependencyDigest` is taken over, read from the chain (for recomputing a digest off chain). */
  async digestView(unitId: string): Promise<{ unit: UnitRecord; pairs: [number, string][]; view: DigestView }> {
    const unit = await this.unitOf(unitId);
    const rows = await this.entries(unitId);
    const pairs = rows.filter((r) => r.commitment !== ZERO32).map((r) => [r.index, r.commitment] as [number, string]);
    const revisions = Object.fromEntries(rows.filter((r) => r.revision > 0).map((r) => [r.index, r.revision]));
    const relations = rows.filter((r) => r.relation !== 0n).map((r) => [r.index, r.relation] as [number, bigint]);
    return { unit, pairs, view: { descriptorHash: unit.descriptorHash, boundaryVersion: unit.boundaryVersion, controller: unit.controller, controlVersion: unit.controlVersion, authorizationRevision: unit.authorizationRevision, revisions, relations } };
  }

  // ---- reads: profiles

  async profileExists(profileId: string): Promise<boolean> {
    return Boolean(await this.profiles().profileExists(profileId));
  }

  async profileOf(profileId: string): Promise<ProfileRecord> {
    const p = plain(await this.profiles().profileOf(profileId));
    return { publisher: s(p.publisher), contentHash: s(p.contentHash), supersedes: s(p.supersedes), baseline: Boolean(p.baseline), deprecated: Boolean(p.deprecated), count: n(p.count), publishedAt: n(p.publishedAt), axisMasks: Array.from(p.axisMasks, (x: any) => BigInt(x)) as [bigint, bigint, bigint], conditionalMask: b(p.conditionalMask) };
  }

  async requirementsOf(profileId: string): Promise<RequirementStruct[]> {
    const rs = await this.profiles().requirementsOf(profileId);
    return Array.from(rs, (x: any) => plain(x)).map((r: any) => ({ axis: n(r.axis), baselineClass: n(r.baselineClass), conditional: Boolean(r.conditional), dependencies: b(r.dependencies) }));
  }

  async computeProfileId(publisher: string, contentHash: string): Promise<string> {
    return s(await this.profiles().computeProfileId(publisher, contentHash));
  }

  async baselineVersion(): Promise<number> {
    return n(await this.profiles().baselineVersion());
  }

  // ---- reads: statements and policies

  async statementOf(statementId: string): Promise<StatementRecord> {
    return statementRecordOf(await this.statements().statementOf(statementId));
  }

  async evidenceOf(statementId: string): Promise<EvidenceRef[]> {
    const rs = await this.statements().evidenceOf(statementId);
    return Array.from(rs, (x: any) => plain(x)).map((r: any) => ({ adapter: s(r.adapter), source: s(r.source), recordId: s(r.recordId), commitment: s(r.commitment), dynamic: Boolean(r.dynamic) }));
  }

  async latestOf(unitId: string, profileId: string, assessor: string, index: number): Promise<string> {
    return s(await this.statements().latestOf(unitId, profileId, assessor, index));
  }

  async policyOf(policyId: string): Promise<PolicyRecord> {
    const p = plain(await this.statements().policyOf(policyId));
    const windowLimits = p.windowLimits ? Array.from(p.windowLimits, (w: any) => plain(w)).map((w: any) => ({ requirements: b(w.requirements), maxAge: n(w.maxAge), minDuration: n(w.minDuration) })) : [];
    return { owner: s(p.owner), profileId: s(p.profileId), maxAge: n(p.maxAge), mixing: n(p.mixing), conflictRule: n(p.conflictRule), acceptedStates: n(p.acceptedStates), liveEvidence: Boolean(p.liveEvidence), contentHash: s(p.contentHash), assessors: Array.from(p.assessors, (a: any) => ({ assessor: s(a.assessor), axes: n(a.axes) })), methods: Array.from(p.methods, (m: any) => s(m)), windowLimits };
  }

  async applicability(statementId: string, liveEvidence: boolean): Promise<{ applicable: boolean; flags: number; flagNames: FlagName[] }> {
    const r = await this.statements().applicability(statementId, liveEvidence);
    return { applicable: Boolean(r[0]), flags: n(r[1]), flagNames: flagNames(n(r[1])) };
  }

  async evaluate(unitId: string, policyId: string): Promise<Evaluation> {
    return evaluationOf(await this.statements().evaluate(unitId, policyId));
  }
}

export const ZERO_BYTES32 = ZERO32;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
