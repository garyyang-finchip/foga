import { basename, join } from "node:path";
import { ZeroHash, getAddress } from "ethers";
import { dataUriJcs } from "../core/canonical.js";
import { NODE_SCOPE_GROUPS, applicableGroups, type ScopeGroup } from "../genesis/operator-scope.js";
import { DECLARATION_KIND, cellObjectRecord, contentHashOf, declarationIdOf, objectMaterial, objectProblems, type CellObjectInputs, type ObjectRecord } from "../core/geof.js";
import type { Cell } from "../kernel/cell.js";
import type { Confirmed } from "../kernel/tx.js";
import type { Catalog } from "../tools/catalog.js";
import type { ActStep, Caller } from "../tools/types.js";
import { ensureDir, writeJson } from "../util/fs.js";
import { configPath } from "./config.js";
import type { Node } from "./node.js";

/**
 * ERC-8501 in the node (docs/geo.md): the cell's Object record — kind "agent", fixed fields only — declared by the account
 * in the world's GEOF registry. At birth the owner declares it through the account; afterwards the operator does, through
 * the account (the `discovery` scope), when what the record says changes — a skill offered or withdrawn, a public URL, the
 * specification binding — and the new version supersedes the last. The record's `declaredAt` is the
 * registry clock when that version was first composed and stays fixed with it, so the same cell computes the same content
 * hash until something material changes: a second declaration of the same record is never sent.
 */
export const GEO_FACTS = { object: "geo.object", pending: "geo.object.pending", watch: "watch.geo" } as const;

export interface GeoFact {
  declarationId: string;
  subjectId: string;
  contentHash: string;
  material: string;
  declaredAt: number;
  supersedes: string;
  uri: string;
  txHash: string | null;
  /** How many versions this node has declared (1 at birth). */
  version: number;
}

interface PendingFact {
  material: string;
  declaredAt: number;
}

export function geoAvailable(node: Node): boolean {
  return node.kernel.geo.available;
}

export function geoFact(node: Node): GeoFact | null {
  return node.store.getFact<GeoFact>(GEO_FACTS.object) ?? null;
}

/**
 * The node's operator scope groups: the base groups the world honours, `discovery` once the cell declares its object
 * record — at birth when the world has the registry and `geo.auto` is on (the birth opens the pair before it declares), or
 * once the node keeps a declaration — `inference` once it holds a series to meter its model requests under, and
 * `confidential` once it declares the profile its backend runs (ERC-8525, 2.1.0).
 */
export function nodeScopeGroups(node: Node, o: { birth?: boolean } = {}): ScopeGroup[] {
  const declares = o.birth ? node.kernel.geo.available && node.config.geo.auto : Boolean(geoFact(node));
  // 2.0.5: `inference` once the cell holds a series to meter its model requests under (the account is its fulfiller of record)
  const meters = !o.birth && node.kernel.aito.available && (node.store.getFact<unknown[]>("aito.series") ?? []).length > 0;
  // 2.1.0: `confidential` once the cell declares the profile its backend runs (at birth when the world has the contracts and
  // `confidential.auto` is on): its part through the account as an executor, a re-executor and a holder
  const confidential = o.birth ? node.kernel.fheif.available && node.config.confidential.auto : Boolean(node.store.getFact("fheif.profile"));
  return applicableGroups(node.kernel, [...NODE_SCOPE_GROUPS, ...(declares ? (["discovery"] as ScopeGroup[]) : []), ...(meters ? (["inference"] as ScopeGroup[]) : []), ...(confidential ? (["confidential"] as ScopeGroup[]) : [])]);
}

// ------------------------------------------------------------------------------------------------ documents

export function geoDir(node: Node): string {
  return configPath(node.loaded, node.config.geo.dir);
}

export function geoUrl(node: Node, rel: string): string | null {
  const base = node.config.runtime.http.publicUrl;
  return base ? `${base.replace(/\/+$/, "")}/documents/geo/${rel}` : null;
}

/** The file behind `/documents/geo/<rel>`: the current record (object.json) or a version by its content hash (objects/<hash>.json). */
export function publicGeoFile(node: Node, rel: string): string | null {
  const parts = rel.split("/").filter(Boolean);
  if (parts.length === 1 && parts[0] === "object.json") return join(geoDir(node), "object.json");
  if (parts.length === 2 && parts[0] === "objects" && /^0x[0-9a-f]{64}\.json$/.test(basename(parts[1]))) return join(geoDir(node), "objects", basename(parts[1]));
  return null;
}

/** Keep a version where the node serves it (by its content hash, and as the current record); its locator. */
function keepRecord(node: Node, record: ObjectRecord, contentHash: string): string {
  const dir = geoDir(node);
  ensureDir(join(dir, "objects"));
  writeJson(join(dir, "objects", `${contentHash}.json`), record);
  writeJson(join(dir, "object.json"), record);
  return geoUrl(node, `objects/${contentHash}.json`) ?? dataUriJcs(record);
}

// ------------------------------------------------------------------------------------------------ the record

/** What the record says, read off the configuration and the facts (no chain call). */
export function objectInputs(node: Node, declaredAt: number): CellObjectInputs {
  const cfg = node.config;
  const id = cfg.identity;
  const k = node.kernel;
  const account = node.cell?.address ?? id.account;
  if (!account) throw new Error(`cell ${cfg.name} has no account yet`);
  const skills = cfg.skills.offered.filter((n) => cfg.skills.held[n]).map((n) => ({ token: k.skills.address, tokenId: String(cfg.skills.held[n].tokenId) }));
  return {
    chainId: node.chainId,
    account: getAddress(account),
    agentId: id.agentId ?? null,
    identityRegistry: k.identity.address,
    aidRegistry: k.aid.address,
    ardRecordId: id.recordId ?? null,
    specBindingId: id.adopted?.bindingId ?? id.bindingId ?? null,
    skills,
    urls: [cfg.runtime.http.publicUrl ?? "", cfg.presence.homepage ?? ""].filter(Boolean),
    description: cfg.presence.description || `FOGA cell ${cfg.name}`,
    declaredAt,
  };
}

export interface ObjectPlan {
  record: ObjectRecord;
  contentHash: string;
  material: string;
  declarationId: string;
  supersedes: string;
  /** Whether the registry lacks this version: a declaration is due. */
  due: boolean;
  /** What changed against the version declared last, in words. */
  reason: string;
  problems: string[];
}

/** The record the cell would declare now, and whether the registry holds it already. */
export async function objectPlan(node: Node): Promise<ObjectPlan> {
  const k = node.kernel;
  const material = objectMaterial(cellObjectRecord(objectInputs(node, 0)));
  const last = geoFact(node);
  const pending = node.store.getFact<PendingFact>(GEO_FACTS.pending);
  const declaredAt = last && last.material === material ? last.declaredAt : pending && pending.material === material ? pending.declaredAt : await k.geo.clock();
  const record = cellObjectRecord(objectInputs(node, declaredAt));
  const contentHash = contentHashOf(record);
  const declarationId = declarationIdOf(DECLARATION_KIND.object, record.provenance.declarant, contentHash);
  const held = await k.geo.declarationOf(declarationId);
  const supersedes = last && last.declarationId !== declarationId && (await k.geo.declarationOf(last.declarationId)) ? last.declarationId : ZeroHash;
  const reason = !last ? "no version declared yet" : last.material === material ? (held ? "the declared version says what the cell is" : "the version kept by this node is not in the registry") : "what the cell is changed since the version declared last";
  return { record, contentHash, material, declarationId, supersedes, due: !held, reason, problems: objectProblems(record as unknown as Record<string, unknown>) };
}

/** Fix `declaredAt` for this material before sending, so a resumed act sends the same record. */
export function freezeObject(node: Node, plan: ObjectPlan): void {
  node.store.setFact(GEO_FACTS.pending, { material: plan.material, declaredAt: plan.record.provenance.declaredAt } satisfies PendingFact);
}

export function declareStep(node: Node, plan: ObjectPlan, uri: string, by: "owner" | "operator"): ActStep {
  const g = node.kernel.geo;
  return { name: "geo.declare", kind: "plain", by, route: "execute", build: () => ({ target: g.address, value: 0n, data: g.encodeDeclareObject(plan.record.subjectId, plan.contentHash, plan.supersedes, uri), label: `declareObject(the cell, ${plan.contentHash.slice(0, 10)}…${plan.supersedes !== ZeroHash ? `, superseding ${plan.supersedes.slice(0, 10)}…` : ""})` }) };
}

export function keepObject(node: Node, plan: ObjectPlan): string {
  return keepRecord(node, plan.record, plan.contentHash);
}

export function recordDeclaration(node: Node, plan: ObjectPlan, uri: string, confirmed: Confirmed | null): GeoFact {
  const last = geoFact(node);
  const fact: GeoFact = { declarationId: plan.declarationId, subjectId: plan.record.subjectId, contentHash: plan.contentHash, material: plan.material, declaredAt: plan.record.provenance.declaredAt, supersedes: plan.supersedes, uri, txHash: confirmed?.txHash ?? null, version: (last?.version ?? 0) + (last?.declarationId === plan.declarationId ? 0 : 1) };
  node.store.setFact(GEO_FACTS.object, fact);
  return fact;
}

/** The declaration at birth: the owner, through the account (the birth passes its cell handle). */
export async function declareAtBirth(node: Node, keyPrefix: string, done: (key: string) => void, cell: Cell): Promise<GeoFact | null> {
  const plan = await objectPlan(node);
  if (plan.problems.length) throw new Error(`the cell's object record does not pass the GEOF object schema: ${plan.problems.join("; ")}`);
  const uri = keepObject(node, plan);
  if (!plan.due) return recordDeclaration(node, plan, uri, null);
  freezeObject(node, plan);
  const step = declareStep(node, plan, uri, "owner");
  const intent = await step.build([]);
  const key = `${keyPrefix}.${step.name}`;
  const c = await cell.execute(key, intent.target, intent.data, { value: intent.value, by: "owner" });
  done(key);
  return recordDeclaration(node, plan, uri, c);
}

// ------------------------------------------------------------------------------------------------ the watcher

export interface GeoWatch {
  checked: boolean;
  action: "none" | "skipped" | "declared" | "pending" | "refused";
  reason: string;
  nextCheckAt: number | null;
}

const none = (reason: string): GeoWatch => ({ checked: false, action: "none", reason, nextCheckAt: null });

/** On its pace: the record compared with the one declared; a new version declared (geo_declare) when what the cell is changed. */
export async function geoTick(node: Node, catalog: Catalog, caller: Caller, now = Math.floor(Date.now() / 1000)): Promise<GeoWatch> {
  const k = node.kernel;
  const cfg = node.config.geo;
  if (!k.geo.available) return none("this world has no ERC-8501 registry");
  if (!cfg.auto) return none("geo.auto is off");
  if (!node.cell) return none("the cell has not been born");
  const paced = k.fact<{ nextCheckAt: number }>(GEO_FACTS.watch);
  if (paced && now < paced.nextCheckAt) return { ...none(`next check at ${new Date(paced.nextCheckAt * 1000).toISOString()}`), nextCheckAt: paced.nextCheckAt };
  const nextCheckAt = now + cfg.checkEverySeconds;
  const settle = (action: GeoWatch["action"], reason: string): GeoWatch => {
    k.setFact(GEO_FACTS.watch, { checkedAt: now, nextCheckAt, lastAction: `${action}: ${reason}` });
    if (action !== "skipped") k.store.journal("geo-watch", { action, reason });
    return { checked: true, action, reason, nextCheckAt };
  };
  if (!node.hasKey("operator")) return settle("skipped", "no operator key in this process");
  // a cell takes part once it declared (at birth, or extended with 8501) or its owner opened the discovery scope
  if (!geoFact(node)) {
    const sel = k.geo.registry().interface.getFunction("declareObject")!.selector;
    if (!(await node.body.contract().operatorAllowed(k.geo.address, sel))) return settle("skipped", "the cell has not declared its object record (foga cell extend --covenants 8501)");
  }
  const plan = await objectPlan(node);
  if (!plan.due) return settle("skipped", plan.reason);
  const r = await catalog.invoke(node, "geo_declare", {}, caller, { mode: "act" });
  if (r.ok) return settle("declared", `${plan.reason}: version ${(r.output as { declarationId: string }).declarationId.slice(0, 10)}… declared`);
  if (r.gate === "pending") return settle("pending", r.reason);
  return settle("refused", `${r.gate}: ${r.reason}`);
}

export function formatGeoWatch(g: GeoWatch): string {
  if (!g.checked || g.action === "skipped") return "";
  return `; geo ${g.action}: ${g.reason}`;
}
