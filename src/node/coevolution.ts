import { basename, dirname, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { dataUriJcs, keccakJcs } from "../core/canonical.js";
import { FOGA_ACTIONS, type TaskRef } from "../core/str.js";
import { ensureDir, writeJson } from "../util/fs.js";
import { configPath } from "./config.js";
import type { Node } from "./node.js";
import { ok, refused, type Gate } from "./policy.js";

/**
 * A cell's part in recruitments and coevolution sessions, as a member (3.0.0; docs/recruitment.md, docs/coevolution.md).
 * ERC-8536: the cell applies to a swarm and assents to a round's terms through its account (D8) — the terms document it
 * accepted kept and checked against the round's commitment — and asks, before each act under a seat, whether the placement
 * authorizes it (D9). ERC-8537: what the cell contributes to a session — a blind draft committed under a salt and revealed,
 * versions with their lineage, feedback, responses — is recorded through its account with the hash of its material, the
 * material published as a document of the cell once it may be seen (a blind draft stays in the store until its reveal).
 */
export const RECRUITMENT_FACTS = { placements: "recruitment.placements" } as const;
export const COEV_FACTS = { sessions: "coevolution.sessions", records: "coevolution.records", draft: (sessionId: string) => `coevolution.draft.${sessionId}` } as const;

export interface PlacementFact {
  placementId: string;
  roundId: string;
  callId: string;
  swarmId: string;
  roleId: string;
  role: string;
  task: { chainId: string; target: string; id: string; version: string; taskHash: string };
  termsHash: string;
  termsURI: string;
  actionRoot: string;
  bid: string;
  declared: boolean;
  applied: boolean;
  txHash: string | null;
  at: string;
}

export interface SessionFact {
  sessionId: string;
  /** The placement the cell takes part under, when the session belongs to a recruited swarm's work: every act is asked of it (D9). */
  placementId: string | null;
  charterHash: string;
  firstAt: string;
}

export interface CoevRecord {
  sessionId: string;
  kind: "commitment" | "seed" | "candidate" | "feedback" | "response";
  id: string;
  hash: string;
  uri: string | null;
  txHash: string | null;
  at: string;
}

/** A blind draft and its salt: kept in the store, never served, until the reveal. */
export interface DraftFact {
  envelope: Record<string, unknown>;
  contentHash: string;
  salt: string;
  commitment: string;
}

export function coevolutionDir(node: Node): string {
  return configPath(node.loaded, node.config.coevolution.dir);
}

export function coevolutionUrl(node: Node, rel: string): string | null {
  const base = node.config.runtime.http.publicUrl;
  return base ? `${base.replace(/\/+$/, "")}/documents/coevolution/${rel}` : null;
}

/** The file behind `/documents/coevolution/<rel>`: a session's candidates, statements and notes the cell recorded, and the round terms it accepted. */
export function publicCoevolutionFile(node: Node, rel: string): string | null {
  const parts = rel.split("/").filter(Boolean);
  if (parts.length === 3 && /^\d{1,30}$/.test(parts[0]) && ["candidates", "statements"].includes(parts[1]) && /^\d{1,30}\.json$/.test(basename(parts[2]))) return join(coevolutionDir(node), parts[0], parts[1], basename(parts[2]));
  if (parts.length === 3 && /^\d{1,30}$/.test(parts[0]) && parts[1] === "notes" && /^0x[0-9a-f]{64}\.json$/.test(basename(parts[2]))) return join(coevolutionDir(node), parts[0], parts[1], basename(parts[2]));
  if (parts.length === 2 && parts[0] === "terms" && /^0x[0-9a-f]{64}\.json$/.test(basename(parts[1]))) return join(coevolutionDir(node), "terms", basename(parts[1]));
  return null;
}

export function keepCoevolutionDocument(node: Node, rel: string, doc: unknown): string {
  const file = join(coevolutionDir(node), rel);
  ensureDir(dirname(file));
  writeJson(file, doc);
  return coevolutionUrl(node, rel) ?? dataUriJcs(doc);
}

export function placementsOf(node: { store: Node["store"] }): Record<string, PlacementFact> {
  return node.store.getFact<Record<string, PlacementFact>>(RECRUITMENT_FACTS.placements) ?? {};
}

export function recordPlacement(node: { store: Node["store"] }, p: PlacementFact): void {
  node.store.setFact(RECRUITMENT_FACTS.placements, { ...placementsOf(node), [p.placementId]: p });
}

export function sessionsOf(node: { store: Node["store"] }): Record<string, SessionFact> {
  return node.store.getFact<Record<string, SessionFact>>(COEV_FACTS.sessions) ?? {};
}

/** The session as the cell knows it; a placement named for the first time binds the session to it. */
export function noteSession(node: { store: Node["store"] }, sessionId: string, charterHash: string, placementId?: string | null): SessionFact {
  const all = sessionsOf(node);
  const had = all[sessionId];
  const fact: SessionFact = { sessionId, placementId: had?.placementId ?? placementId ?? null, charterHash, firstAt: had?.firstAt ?? new Date().toISOString() };
  node.store.setFact(COEV_FACTS.sessions, { ...all, [sessionId]: fact });
  return fact;
}

export function recordsOf(node: { store: Node["store"] }, sessionId?: string): CoevRecord[] {
  const all = node.store.getFact<CoevRecord[]>(COEV_FACTS.records) ?? [];
  return sessionId ? all.filter((r) => r.sessionId === sessionId) : all;
}

export function addRecord(node: { store: Node["store"] }, r: CoevRecord): void {
  node.store.setFact(COEV_FACTS.records, [...recordsOf(node).filter((x) => !(x.sessionId === r.sessionId && x.kind === r.kind && x.id === r.id)), r]);
}

/**
 * D9: an act under a seat is asked of the placement first — authorized for that action by its assented root, at its terms
 * version; whether the swarm's charter is still the one assented to decides by action: a contribution (a version, feedback
 * and its answer) continues under the assented terms, a vote or a submission for the swarm waits for the recruiter's new
 * terms offer and the cell's acceptance of it (ERC-8536 revision 3: terms change after delivery by agreement alone).
 */
export async function seatGate(node: Node, sessionId: string, action: string, placementId?: string | null): Promise<Gate> {
  const s = sessionsOf(node)[sessionId];
  const pid = s?.placementId ?? placementId ?? null;
  if (!pid) return ok("seat", "the session is bound to no placement of this cell: the session's roles alone decide");
  const r = await node.kernel.str.authorizedFor(pid, action);
  if (!r.authorized) return refused("seat", `placement ${pid.slice(0, 10)}… does not authorize ${action} (terms v${r.termsVersion}): its assented root does not cover it, or the seat is not held`);
  const commits = action === FOGA_ACTIONS.vote || action === FOGA_ACTIONS.submit;
  if (!r.charterCurrent && commits) return refused("seat", `placement ${pid.slice(0, 10)}… authorizes ${action}, but the swarm's charter changed since the assent: ${action} waits for the recruiter's new terms offer and the cell's acceptance of it`);
  return ok("seat", `placement ${pid.slice(0, 10)}… authorizes ${action} (terms v${r.termsVersion}${r.charterCurrent ? ", charter current" : "; the charter changed since the assent — a contribution continues under the assented terms"})`);
}

/** A document the operator names: inline JSON, an http(s) URL, a data: URI or a file. */
export async function loadDocument(ref: string): Promise<unknown> {
  const t = ref.trim();
  if (t.startsWith("{") || t.startsWith("[")) return JSON.parse(t);
  if (/^https?:\/\//.test(t)) {
    const res = await fetch(t, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`${t} answered ${res.status}`);
    return res.json();
  }
  if (t.startsWith("data:")) {
    const body = t.slice(t.indexOf(",") + 1);
    return JSON.parse(t.includes(";base64,") ? Buffer.from(body, "base64").toString("utf8") : decodeURIComponent(body));
  }
  if (!existsSync(t)) throw new Error(`no file ${t}`);
  return JSON.parse(readFileSync(t, "utf8"));
}

/** A text the operator names: a file, or the text itself. */
export function loadText(ref: string): string {
  return existsSync(ref) ? readFileSync(ref, "utf8") : ref;
}

/** A response to feedback: FOGA's envelope (keccak256 of its RFC 8785 form is the claim hash the registry keeps). */
export function responseEnvelope(p: { answer: string; changes?: string[] }): Record<string, unknown> {
  return { type: "coevolution/response/v1", answer: p.answer, ...(p.changes?.length ? { changes: p.changes } : {}) };
}

export function taskOf(t: TaskRef): PlacementFact["task"] {
  return { chainId: t.chainId.toString(), target: t.target, id: t.id.toString(), version: t.version.toString(), taskHash: t.taskHash };
}

export { keccakJcs };
