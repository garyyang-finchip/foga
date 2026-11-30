import { getAddress, keccak256, type Contract, type ContractRunner, type TransactionReceipt } from "ethers";
import { abi, accountRef, jcs, keccakUtf8 } from "./canonical.js";
import { eventArgs, type World } from "./world.js";

/**
 * ERC-8501 Generative Engine Optimization Framework (GEOF): a registry of declarations about subjects, observation
 * processes with committed observations, and published profiles — the shape in which a cell declares what it is to
 * the engines that read chains. 2.0.0 carried the world layer (the registry deployed, attached, checked); 2.0.3 brings the
 * cell's declaration (docs/geo.md): one Object record, kind "agent", fixed fields only — what the cell is, where it is
 * reached, the records that back it — never the dynamic card. The account declares itself; the record is declared again
 * (superseding the last) only when what it says changes.
 */
export const GEOF = {
  registry: "8501/GEOFRegistry",
} as const;

/** Computed from the interface's AST (upstream publishes no number; the registry answers `type(IGEOFRegistry).interfaceId`). */
export const GEOF_INTERFACE_IDS = {
  IGEOFRegistry: "0x586f6e21",
} as const;

export const GEOF_CLOCK_MODE = "mode=timestamp";

/** Declaration kinds (`IGEOFRegistry.DeclarationKind`). */
export const DECLARATION_KIND = { object: 0, frame: 1, source: 2, method: 3, intent: 4, metric: 5 } as const;
export const DECLARATION_KINDS = ["object", "frame", "source", "method", "intent", "metric"] as const;

/** keccak256(utf8(canonicalSubject)). */
export function subjectIdOf(canonicalSubject: string): string {
  return keccakUtf8(canonicalSubject);
}

/** An address-rooted subject (ERC-8501 section 2.9): `caip10:eip155:<chainId>:<address, lower-case>`. */
export function accountCanonicalSubject(chainId: number | bigint, account: string): string {
  return `caip10:${accountRef(chainId, account)}`;
}

/** keccak256(utf8(JCS(record))): the content hash a declaration commits to. */
export function contentHashOf(record: unknown): string {
  return keccakUtf8(jcs(record));
}

/** keccak256(abi.encode(uint8 kind, address declarant, bytes32 contentHash)). */
export function declarationIdOf(kind: number, declarant: string, contentHash: string): string {
  return keccak256(abi.encode(["uint8", "address", "bytes32"], [kind, declarant, contentHash]));
}

export interface ObjectIdentifier {
  scheme: "url" | "caip10" | "caip19" | "urn" | "did" | "content-hash" | "other";
  value: string;
}

export interface ExternalRecord {
  system: string;
  ref: string;
  chainId?: string;
}

export interface HolderClaim {
  claimant: string;
  basis: "registry-record" | "domain-acknowledgment" | "identity-binding" | "signature" | "declared";
  evidence?: string;
}

/** An ERC-8501 Object record (geof-object.schema.json), the fields FOGA writes. */
export interface ObjectRecord {
  type: "geof:object";
  version: 1;
  subjectId: string;
  canonicalSubject: string;
  kind: "agent";
  identifiers: ObjectIdentifier[];
  externalRecords?: ExternalRecord[];
  holderClaims?: HolderClaim[];
  description?: string;
  provenance: { declarant: string; declaredAt: number };
}

export interface DeclarationRecord {
  kind: number;
  kindName: string;
  declarant: string;
  contentHash: string;
  supersedes: string;
  declaredAt: number;
  uri: string;
}

/** What a declaration of the object says that matters: everything but its provenance. Two records with the same material are one version. */
export function objectMaterial(o: ObjectRecord): string {
  const { provenance: _p, ...rest } = o;
  return keccakUtf8(jcs(rest));
}

/**
 * The checks of geof-object.schema.json that FOGA's record must pass (the package carries no JSON-schema engine): the
 * required fields and constants, the subject string's shape and its id, the enumerations, lower-case hashes, no other field.
 */
export function objectProblems(o: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const allowed = new Set(["type", "version", "subjectId", "canonicalSubject", "kind", "identifiers", "relations", "externalRecords", "holderClaims", "description", "propositions", "provenance"]);
  for (const k of Object.keys(o)) if (!allowed.has(k)) problems.push(`unknown field ${k}`);
  for (const k of ["type", "version", "subjectId", "canonicalSubject", "kind", "identifiers", "provenance"]) if (o[k] === undefined) problems.push(`missing ${k}`);
  if (o.type !== "geof:object") problems.push("type is not geof:object");
  if (o.version !== 1) problems.push("version is not 1");
  const subject = String(o.canonicalSubject ?? "");
  if (!/^[a-z][a-z0-9+.-]*:[^:]*:.+$/.test(subject)) problems.push(`canonicalSubject ${subject} is not <scheme>:<domain>:<identifier>`);
  if (!/^0x[0-9a-f]{64}$/.test(String(o.subjectId ?? ""))) problems.push("subjectId is not a lower-case 32-byte hash");
  else if (String(o.subjectId) !== subjectIdOf(subject)) problems.push("subjectId is not keccak256 of canonicalSubject");
  const kinds = ["content", "entity", "offer", "agent", "skill", "task", "registry", "claim"];
  if (!kinds.includes(String(o.kind)) && !/^x:[a-z0-9.-]+\/[a-z0-9-]+$/.test(String(o.kind))) problems.push(`kind ${String(o.kind)} is not a GEOF kind`);
  const ids = o.identifiers as ObjectIdentifier[] | undefined;
  if (!Array.isArray(ids) || ids.length === 0) problems.push("identifiers is empty");
  else for (const i of ids) {
    if (!["url", "caip10", "caip19", "urn", "did", "content-hash", "other"].includes(i.scheme)) problems.push(`identifier scheme ${i.scheme}`);
    if (typeof i.value !== "string" || !i.value) problems.push("identifier without a value");
    if (Object.keys(i).some((k) => k !== "scheme" && k !== "value")) problems.push("identifier with another field");
  }
  for (const r of (o.externalRecords as ExternalRecord[] | undefined) ?? []) {
    if (!r.system || !r.ref) problems.push("external record without system or ref");
    if (Object.keys(r).some((k) => !["system", "ref", "chainId"].includes(k))) problems.push("external record with another field");
  }
  for (const c of (o.holderClaims as HolderClaim[] | undefined) ?? []) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(c.claimant)) problems.push(`holder claim claimant ${c.claimant}`);
    if (!["registry-record", "domain-acknowledgment", "identity-binding", "signature", "declared"].includes(c.basis)) problems.push(`holder claim basis ${c.basis}`);
    if (Object.keys(c).some((k) => !["claimant", "basis", "evidence"].includes(k))) problems.push("holder claim with another field");
  }
  const p = o.provenance as { declarant?: string; declaredAt?: number } | undefined;
  if (!p || !/^0x[0-9a-fA-F]{40}$/.test(String(p.declarant ?? ""))) problems.push("provenance.declarant is not an address");
  if (!p || !Number.isInteger(p.declaredAt) || (p.declaredAt as number) < 0) problems.push("provenance.declaredAt is not a clock value");
  return problems;
}

/** The world's GEOF registry. */
export class Geo {
  constructor(readonly world: World) {}

  get available(): boolean {
    return this.world.has(GEOF.registry);
  }

  registry(runner?: ContractRunner): Contract {
    return this.world.contract(GEOF.registry, runner);
  }

  get address(): string {
    return this.world.address(GEOF.registry);
  }

  encodeDeclareObject(subjectId: string, contentHash: string, supersedes: string, uri: string): string {
    return this.registry().interface.encodeFunctionData("declareObject", [subjectId, contentHash, supersedes, uri]);
  }

  /** The registry's ERC-6372 clock (timestamp mode). */
  async clock(): Promise<number> {
    return Number(await this.registry().clock());
  }

  /** A declaration as the registry holds it, or null when there is none under that id. */
  async declarationOf(id: string): Promise<DeclarationRecord | null> {
    try {
      const r = await this.registry().declarationOf(id);
      const declarant = getAddress(String(r[1]));
      if (declarant === "0x0000000000000000000000000000000000000000") return null;
      const kind = Number(r[0]);
      return { kind, kindName: DECLARATION_KINDS[kind] ?? String(kind), declarant, contentHash: String(r[2]), supersedes: String(r[3]), declaredAt: Number(r[4]), uri: String(r[5]) };
    } catch {
      return null;
    }
  }

  async subjectOf(id: string): Promise<string> {
    return String(await this.registry().subjectOf(id));
  }

  declarationIdFromReceipt(receipt: TransactionReceipt): string {
    return String(eventArgs(this.registry().interface, receipt, "Declared", this.address).id);
  }

  /** The OBJECT declarations that name a subject, as the registry's SubjectBound events list them (oldest first). */
  async objectIdsOf(subjectId: string, fromBlock = 0): Promise<string[]> {
    const logs = await this.registry().queryFilter(this.registry().filters.SubjectBound(null, subjectId), fromBlock);
    return logs.map((l) => String((l as unknown as { args: { id: string } }).args.id));
  }

  /** The processes that cite a declaration among their objects (ProcessOpened events): how often engines observing the chain took the cell up. */
  async processesCiting(objectId: string, fromBlock = 0): Promise<string[]> {
    const c = this.registry();
    const logs = await c.queryFilter(c.filters.ProcessOpened(), fromBlock);
    const out: string[] = [];
    for (const l of logs) {
      const args = (l as unknown as { args: Record<string, unknown> }).args;
      const objects = (args.objectIds ?? []) as string[];
      if ([...objects].some((x) => String(x).toLowerCase() === objectId.toLowerCase())) out.push(String(args.processId));
    }
    return out;
  }
}

// ------------------------------------------------------------------------------------------------ the cell's object

export interface CellObjectInputs {
  chainId: number | bigint;
  account: string;
  /** The ERC-8004 agent the account owns, and its registry. */
  agentId: string | null;
  identityRegistry: string;
  /** The ERC-8434 registry the account's anchor lives in. */
  aidRegistry: string;
  /** The ERC-8444 record of the agent, when it has one. */
  ardRecordId: string | null;
  /** The ERC-8468 binding the cell operates under. */
  specBindingId: string | null;
  /** The ERC-8338 skill tokens the cell offers. */
  skills: { token: string; tokenId: string }[];
  /** Where the cell is reached (its public URL, its homepage). */
  urls: string[];
  description: string;
  /** The registry clock value this version of the record was composed at: fixed for as long as the material does not change. */
  declaredAt: number;
}

/**
 * The cell's Object record (kind "agent"): the account as subject, its identifiers, the records that back it (the ERC-8004
 * agent, the ERC-8434 anchor, the ERC-8444 record, the ERC-8468 binding, the skill tokens it offers), the account's own
 * claim by its identity binding, and its description. Fixed fields only: nothing here changes between two acts of the cell
 * unless what the cell is changes. The cell's other records (its ERC-8523 unit, its admission binding) are found from the
 * account; the record does not name them, so it does not change when they do.
 */
export function cellObjectRecord(p: CellObjectInputs): ObjectRecord {
  const account = getAddress(p.account);
  const chain = `eip155:${p.chainId}`;
  const canonicalSubject = accountCanonicalSubject(p.chainId, account);
  const lower = (a: string) => getAddress(a).toLowerCase();
  const identifiers: ObjectIdentifier[] = [
    { scheme: "caip10", value: accountRef(p.chainId, account) },
    { scheme: "did", value: `did:aid:${accountRef(p.chainId, account)}` },
    ...[...new Set(p.urls.filter(Boolean))].map((u) => ({ scheme: "url" as const, value: u })),
  ];
  const externalRecords: ExternalRecord[] = [
    ...(p.agentId !== null ? [{ system: "erc-8004", ref: `${lower(p.identityRegistry)}/${p.agentId}`, chainId: chain }] : []),
    { system: "erc-8434", ref: `${lower(p.aidRegistry)}/${account.toLowerCase()}`, chainId: chain },
    ...(p.ardRecordId ? [{ system: "erc-8444", ref: p.ardRecordId.toLowerCase(), chainId: chain }] : []),
    ...(p.specBindingId ? [{ system: "erc-8468", ref: p.specBindingId.toLowerCase(), chainId: chain }] : []),
    ...[...p.skills].sort((a, b) => (BigInt(a.tokenId) < BigInt(b.tokenId) ? -1 : 1)).map((s) => ({ system: "erc-8338", ref: `${lower(s.token)}/${s.tokenId}`, chainId: chain })),
  ];
  const holderClaims: HolderClaim[] = p.agentId !== null ? [{ claimant: account, basis: "identity-binding", evidence: `the ERC-8434 anchor ${account} is bound to ERC-8004 agent ${p.agentId} in ${getAddress(p.identityRegistry)}` }] : [{ claimant: account, basis: "declared" }];
  return {
    type: "geof:object",
    version: 1,
    subjectId: subjectIdOf(canonicalSubject),
    canonicalSubject,
    kind: "agent",
    identifiers,
    externalRecords,
    holderClaims,
    description: p.description,
    provenance: { declarant: account, declaredAt: p.declaredAt },
  };
}
