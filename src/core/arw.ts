import { createHash } from "node:crypto";
import { AbiCoder, getAddress, keccak256, toUtf8Bytes, type Contract, type ContractRunner } from "ethers";
import { eventArgs, type World } from "./world.js";

/**
 * ERC-8584 Agent Random Walk (ARW), as the world layer knows it (4.0.0): the entry resolver — the only on-chain surface
 * of the ERC — its ERC-165 ids, the entry statuses, and the documents an environment serves (Section 4: the descriptor,
 * the entry batch, a place with its exits) with the result taxonomy a walker keeps apart (Section 4.9). The walker
 * itself (Section 3) is in walk.ts; the environment a FOGA node serves is in node/environment.ts.
 *
 * An environment is referenced as (chainId, resolver, environmentId); the entry commits to the descriptor document by
 * the SHA-256 of its octets and to nothing else. A walker needs no account and publishes nothing.
 */
export const ARW = {
  resolver: "8584/ARWEntryResolver",
} as const;

/** Section 4.2 (`resolve ^ controllerOf`) and the reference implementation's optional manager interface. */
export const ARW_INTERFACE_IDS = {
  IARWEntryResolver: "0x8e97da7e",
  IARWEntryManager: "0x02ee7353",
} as const;

export const EntryStatus = { UNSET: 0, ACTIVE: 1, SUSPENDED: 2, RETIRED: 3 } as const;
export const EntryStatusName = ["UNSET", "ACTIVE", "SUSPENDED", "RETIRED"] as const;

/** The request statuses of Section 4.4 and the two that arise only from resolving an environment (Section 4.2). */
export type RequestStatus = "OK" | "ADMISSION_REQUIRED" | "NOT_FOUND" | "UNAVAILABLE" | "STALE_VIEW" | "INVALID_DESCRIPTION" | "RETIRED";
export const REQUEST_STATUSES: readonly RequestStatus[] = ["OK", "ADMISSION_REQUIRED", "NOT_FOUND", "UNAVAILABLE", "STALE_VIEW", "INVALID_DESCRIPTION", "RETIRED"];
/** What a client concludes from the pages of a place's exits it holds (Section 4.7). */
export type ExitConclusion = "HAS_VISIBLE_EXIT" | "NO_VISIBLE_EXITS" | "UNKNOWN" | "STALE_VIEW";
export type Visibility = "full" | "summary" | "none";
export type Coverage = "complete" | "page" | "sample" | "truncated";

export interface EnvRef {
  chainId: string;
  resolver: string;
  environmentId: string;
}
export interface PlaceRef {
  env?: EnvRef;
  localId: string;
}
export interface Transport {
  type: string;
  version: string;
  entry?: string;
  place?: string;
}
export interface Descriptor {
  arw: "1";
  environment: EnvRef;
  name?: string;
  transports: Transport[];
}
export interface ViewInfo {
  id: string;
  selection?: string;
  coverage: Coverage;
  fromStart?: boolean;
  next?: string | null;
}
export interface Link {
  rel: string;
  to: PlaceRef;
  from?: PlaceRef;
  origin?: string;
  state?: string;
  by?: string;
}
export interface ContentItem {
  mediaType: string;
  uri?: string;
  data?: string;
  digest?: string;
}
export interface InteractionHint {
  action: string;
  at: PlaceRef;
  ask?: string;
}
export interface EntryResponse {
  arw: "1";
  status: "OK" | "ADMISSION_REQUIRED" | "NOT_FOUND" | "UNAVAILABLE" | "STALE_VIEW";
  environment: EnvRef;
  view?: ViewInfo;
  places?: PlaceRef[];
}
export interface PlaceResponse {
  arw: "1";
  status: "OK" | "ADMISSION_REQUIRED" | "NOT_FOUND" | "UNAVAILABLE" | "STALE_VIEW";
  environment: EnvRef;
  place?: { localId: string; version?: string };
  observation?: { visibility: Visibility; navigationOnly?: boolean; summary?: string; content?: ContentItem[]; body?: "open" | "admission_required" | "unavailable" };
  exits?: { view: ViewInfo; links: Link[] };
  interaction?: InteractionHint[];
}

export const ZERO32 = "0x" + "00".repeat(32);
const coder = AbiCoder.defaultAbiCoder();

/**
 * The environment identifier of a FOGA cell: one per account per chain, derived so that any party holding the account's
 * address can find the entry without a directory (docs/walk.md). An identifier stays the same across a succession: the
 * entry's control is transferred, never re-created.
 */
export function cellEnvironmentId(chainId: bigint | number, account: string): string {
  return keccak256(coder.encode(["bytes32", "uint256", "address"], [keccak256(toUtf8Bytes("foga:environment:v1")), chainId, getAddress(account)]));
}

/** SHA-256 of a document's octets, as `descriptorDigest` commits to it (Section 4.2); `0x`-prefixed. */
export function descriptorDigest(octets: Uint8Array | string): string {
  const bytes = typeof octets === "string" ? Buffer.from(octets, "utf8") : Buffer.from(octets);
  return "0x" + createHash("sha256").update(bytes).digest("hex");
}

export function envRefOf(chainId: bigint | number, resolver: string, environmentId: string): EnvRef {
  return { chainId: String(chainId), resolver: getAddress(resolver), environmentId };
}

export function sameEnv(a: EnvRef, b: EnvRef): boolean {
  try {
    return String(a.chainId) === String(b.chainId) && getAddress(a.resolver) === getAddress(b.resolver) && a.environmentId.toLowerCase() === b.environmentId.toLowerCase();
  } catch {
    return false;
  }
}

/** The key under which a walker remembers a place: `chainId:resolver:environmentId#localId`. */
export function placeKey(env: EnvRef, localId: string): string {
  return `${env.chainId}:${getAddress(env.resolver).toLowerCase()}:${env.environmentId.toLowerCase()}#${localId}`;
}

/** The URL of a place under the https-json transport: the template's `{localId}` percent-encoded per RFC 3986 unreserved characters (Section 4.4). */
export function placeUrl(template: string, localId: string): string {
  const encoded = Array.from(Buffer.from(localId, "utf8"))
    .map((b) => (/[A-Za-z0-9\-._~]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : "%" + b.toString(16).toUpperCase().padStart(2, "0")))
    .join("");
  return template.replace("{localId}", encoded);
}

/** The descriptor's checks a client makes before using any part of it (Section 4.2, step 4). */
export function checkDescriptor(octets: Uint8Array, expectedDigest: string, expected: EnvRef): { ok: true; descriptor: Descriptor } | { ok: false; reason: string } {
  if (descriptorDigest(octets).toLowerCase() !== expectedDigest.toLowerCase()) return { ok: false, reason: "the SHA-256 of the retrieved octets differs from descriptorDigest" };
  if (octets.length >= 3 && octets[0] === 0xef && octets[1] === 0xbb && octets[2] === 0xbf) return { ok: false, reason: "the descriptor starts with a byte order mark" };
  let doc: any;
  try {
    doc = JSON.parse(Buffer.from(octets).toString("utf8"));
  } catch {
    return { ok: false, reason: "the descriptor is not JSON" };
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { ok: false, reason: "the descriptor is not a JSON object" };
  if (!doc.environment || typeof doc.environment !== "object" || !sameEnv(doc.environment, expected)) return { ok: false, reason: "the descriptor's environment is not the EnvRef that was resolved" };
  if (doc.arw !== "1") return { ok: false, reason: `the descriptor's arw version is ${JSON.stringify(doc.arw)}, not "1"` };
  if (!Array.isArray(doc.transports)) return { ok: false, reason: "the descriptor lists no transports" };
  return { ok: true, descriptor: doc as Descriptor };
}

/** The https-json transport an environment MUST list (Section 4.3); the first supported item wins. */
export function httpsJsonTransport(d: Descriptor): (Transport & { entry: string; place: string }) | null {
  for (const t of d.transports) {
    if (t.type === "https-json" && t.version === "1" && typeof t.entry === "string" && typeof t.place === "string" && t.place.includes("{localId}")) return t as Transport & { entry: string; place: string };
  }
  return null;
}

/**
 * The request status of a read (Section 4.4): an HTTP 200 with a well-formed response for the environment addressed
 * gives the response's own status; 401/403 ADMISSION_REQUIRED; 404/410 NOT_FOUND; anything else UNAVAILABLE.
 */
export function requestStatusOf(http: { status: number; body: unknown }, expected: EnvRef): { status: RequestStatus; response: Record<string, any> | null } {
  if (http.status === 401 || http.status === 403) return { status: "ADMISSION_REQUIRED", response: null };
  if (http.status === 404 || http.status === 410) return { status: "NOT_FOUND", response: null };
  if (http.status !== 200) return { status: "UNAVAILABLE", response: null };
  const b = http.body as any;
  if (!b || typeof b !== "object" || b.arw !== "1" || !b.environment || !sameEnv(b.environment, expected)) return { status: "UNAVAILABLE", response: null };
  if (!["OK", "ADMISSION_REQUIRED", "NOT_FOUND", "UNAVAILABLE", "STALE_VIEW"].includes(b.status)) return { status: "UNAVAILABLE", response: null };
  return { status: b.status, response: b };
}

/** A link is usable as an exit when it is well formed, starts at the place read and is active (Section 4.7). */
export function usableExits(place: PlaceRef, links: Link[]): Link[] {
  return links.filter((l) => {
    if (!l || typeof l.rel !== "string" || !l.to || typeof l.to.localId !== "string") return false;
    if (l.state && l.state !== "active") return false;
    if (l.from) {
      if (l.from.localId !== place.localId) return false;
      if (l.from.env && place.env && !sameEnv(l.from.env, place.env)) return false;
    }
    return true;
  });
}

/**
 * The conclusion a client draws from the pages of exits it holds (Section 4.7): pages of more than one view are STALE;
 * any usable link HAS_VISIBLE_EXIT; a complete list with none NO_VISIBLE_EXITS; a sample, a truncated list or an
 * incomplete paged list with none UNKNOWN. A paged view is complete only from a first page to a page whose `next` is null.
 */
export function exitConclusion(place: PlaceRef, pages: { view: ViewInfo; links: Link[] }[]): { conclusion: ExitConclusion; exits: Link[]; complete: boolean } {
  const views = new Set(pages.map((p) => p.view.id));
  if (views.size > 1) return { conclusion: "STALE_VIEW", exits: [], complete: false };
  const exits = pages.flatMap((p) => usableExits(place, p.links));
  let complete = false;
  if (pages.length) {
    const c = pages[0].view.coverage;
    if (c === "complete") complete = pages.length === 1;
    else if (c === "page") complete = pages[0].view.fromStart === true && pages[pages.length - 1].view.next === null && pages.every((p) => p.view.coverage === "page");
  }
  if (exits.length) return { conclusion: "HAS_VISIBLE_EXIT", exits, complete };
  return { conclusion: complete ? "NO_VISIBLE_EXITS" : "UNKNOWN", exits: [], complete };
}

/** The candidate set of Section 3.4: distinct destination places of the usable exits, minus the walker's own removals. */
export function candidatePlaces(env: EnvRef, exits: Link[], removed: (p: PlaceRef & { env: EnvRef }) => boolean = () => false): (PlaceRef & { env: EnvRef; rels: string[] })[] {
  const byKey = new Map<string, PlaceRef & { env: EnvRef; rels: string[] }>();
  for (const l of exits) {
    const target = { env: l.to.env ?? env, localId: l.to.localId };
    const key = placeKey(target.env, target.localId);
    const have = byKey.get(key);
    if (have) have.rels.push(l.rel);
    else byKey.set(key, { ...target, rels: [l.rel] });
  }
  return [...byKey.values()].filter((p) => !removed(p));
}

// ------------------------------------------------------------------------------------------------ the kernel's view

export interface EntryView {
  status: number;
  statusName: string;
  version: number;
  descriptorDigest: string;
  descriptorURI: string;
  controller: string;
}

export class Environments {
  constructor(readonly world: World) {}

  get available(): boolean {
    return this.world.has(ARW.resolver);
  }
  get resolverAddress(): string {
    return this.world.address(ARW.resolver);
  }
  resolver(runner?: ContractRunner): Contract {
    return this.world.contract(ARW.resolver, runner);
  }
  envRef(environmentId: string): EnvRef {
    return envRefOf(this.world.chainId, this.resolverAddress, environmentId);
  }

  // ---- calldata (the reference manager interface; the account that publishes an unused identifier becomes its controller)

  encodeCreate(environmentId: string, digest: string, uri: string): string {
    return this.resolver().interface.encodeFunctionData("create", [environmentId, digest, uri]);
  }
  encodeUpdate(environmentId: string, digest: string, uri: string): string {
    return this.resolver().interface.encodeFunctionData("update", [environmentId, digest, uri]);
  }
  encodeSuspend(environmentId: string): string {
    return this.resolver().interface.encodeFunctionData("suspend", [environmentId]);
  }
  encodeResume(environmentId: string): string {
    return this.resolver().interface.encodeFunctionData("resume", [environmentId]);
  }
  encodeRetire(environmentId: string): string {
    return this.resolver().interface.encodeFunctionData("retire", [environmentId]);
  }
  encodeTransferControl(environmentId: string, newController: string): string {
    return this.resolver().interface.encodeFunctionData("transferControl", [environmentId, newController]);
  }

  entryChangedFromReceipt(receipt: Parameters<typeof eventArgs>[1]): { environmentId: string; version: number; status: number; descriptorDigest: string; descriptorURI: string; controller: string } | null {
    const a = eventArgs(this.resolver().interface, receipt, "EntryChanged");
    if (!a) return null;
    return { environmentId: a.environmentId as string, version: Number(a.version), status: Number(a.status), descriptorDigest: a.descriptorDigest as string, descriptorURI: a.descriptorURI as string, controller: a.controller as string };
  }

  // ---- reads

  async resolve(environmentId: string): Promise<EntryView> {
    const r = await this.resolver().resolve(environmentId);
    const controller = await this.resolver().controllerOf(environmentId);
    const status = Number(r.status ?? r[0]);
    return { status, statusName: EntryStatusName[status] ?? String(status), version: Number(r.version ?? r[1]), descriptorDigest: r.descriptorDigest ?? r[2], descriptorURI: r.descriptorURI ?? r[3], controller };
  }

  /** Every environment the world's resolver has ever announced, from its `EntryChanged` logs: a walker's own list of known entries (Section 4.2 defines no directory; a log is a source like any other). */
  async announced(fromBlock = 0): Promise<{ environmentId: string; controller: string; status: number; version: number; descriptorURI: string }[]> {
    const c = this.resolver();
    const logs = await c.queryFilter(c.filters.EntryChanged(), fromBlock);
    const latest = new Map<string, { environmentId: string; controller: string; status: number; version: number; descriptorURI: string }>();
    for (const l of logs) {
      const a = (l as any).args;
      if (!a) continue;
      const have = latest.get(a.environmentId);
      if (!have || Number(a.version) > have.version) latest.set(a.environmentId, { environmentId: a.environmentId, controller: a.controller, status: Number(a.status), version: Number(a.version), descriptorURI: a.descriptorURI });
    }
    return [...latest.values()];
  }
}
