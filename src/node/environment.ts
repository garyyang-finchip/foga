import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { getAddress } from "ethers";
import { ROLES, outcomeName } from "../core/aifp.js";
import { EntryStatus, cellEnvironmentId, type EnvRef, type InteractionHint, type Link, type PlaceRef, type PlaceResponse } from "../core/arw.js";
import { answer, buildEnvironment, type BuiltEnvironment, type EnvironmentMaterial, type PlaceMaterial } from "../core/arw-environment.js";
import { plainGet, seededRandom, wakeRecord, walk, type WakeOutcome, type WalkPorts, type WalkRecord } from "../core/arw-walk.js";
import { ensureDir, readJson, writeJson } from "../util/fs.js";
import { COMPLETENESS_FACTS } from "./completeness.js";
import { placementsOf } from "./coevolution.js";
import { profileFact } from "./confidential.js";
import { configPath } from "./config.js";
import { documentsDir, readManifest } from "./documents.js";
import { cellChannelId, marketOf } from "./flows.js";
import { geoFact } from "./geo.js";
import { streamFact } from "./ledger.js";
import type { Node } from "./node.js";

/**
 * ERC-8584 on a cell's node (4.0.0; docs/walk.md). The cell is an environment: its node serves, under `/arw/`, a
 * descriptor, an entry and the places made of what the cell already publishes — its card, skills, tenders, swarms,
 * channels and document summaries — and the account publishes the entry (the descriptor's SHA-256, its URL) in the
 * world's resolver under the identifier FOGA derives from the account. The cell is also a walker: on a wake with nothing
 * in it (the watchers' tick with no task, no message, no invitation), budget left and the account not stopped, it walks
 * with a chance from an entry it knows, keeps the record, and publishes nothing of it.
 */

export const ENVIRONMENT_FACTS = { entry: "arw.entry", walk: "watch.walk" } as const;

export interface EntryFact {
  environmentId: string;
  version: number;
  status: number;
  descriptorDigest: string;
  descriptorURI: string;
  txHash: string | null;
  at: string;
}

export interface WalkWatchFact {
  lastWalkAt: number;
  nextCheckAt: number;
  /** Reads spent today, by UTC day. */
  day: string;
  readsToday: number;
  walks: number;
  lastWake: WakeOutcome;
  lastDetail: string;
}

export function environmentDir(node: Node): string {
  return configPath(node.loaded, node.config.environment.dir);
}

export function walksDir(node: Node): string {
  return join(environmentDir(node), "walks");
}

export function environmentId(node: Node): string {
  return cellEnvironmentId(node.chainId, node.body.address);
}

export function environmentRef(node: Node): EnvRef | null {
  return node.cell && node.kernel.environments.available ? node.kernel.environments.envRef(environmentId(node)) : null;
}

export function entryFact(node: { store: Node["store"] }): EntryFact | null {
  return node.store.getFact<EntryFact>(ENVIRONMENT_FACTS.entry) ?? null;
}

export function recordEntry(node: { store: Node["store"] }, f: EntryFact): void {
  node.store.setFact(ENVIRONMENT_FACTS.entry, f);
}

/** The base URL the environment's documents are served under: the node's public URL; null where the node has none (then no entry can be published). */
export function environmentBaseUrl(node: Node): string | null {
  const base = node.config.runtime.http.publicUrl;
  return base ? base.replace(/\/+$/, "") : null;
}

// ------------------------------------------------------------------------------------------------ the environment

const FRONT_REL = { skills: "item", tenders: "item", swarms: "collection", channels: "related", documents: "describedby" } as const;

/** An entry of another cell's environment, when it is ACTIVE in the world's resolver (cached for the build). */
async function activeEnvironmentOf(node: Node, account: string, cache: Map<string, EnvRef | null>): Promise<EnvRef | null> {
  const key = account.toLowerCase();
  if (cache.has(key)) return cache.get(key)!;
  const id = cellEnvironmentId(node.chainId, account);
  const view = await node.kernel.environments.resolve(id).catch(() => null);
  const ref = view && view.status === EntryStatus.ACTIVE ? node.kernel.environments.envRef(id) : null;
  cache.set(key, ref);
  return ref;
}

/**
 * What the cell's environment is made of: nothing new is written for it. Every place is a public record the node
 * already keeps or serves; a confidential document shows its summary and answers ADMISSION_REQUIRED for its body.
 */
export async function environmentMaterial(node: Node): Promise<EnvironmentMaterial> {
  const k = node.kernel;
  const cfg = node.config;
  const base = environmentBaseUrl(node) ?? `http://${cfg.runtime.http.listen}`;
  const env = k.environments.envRef(environmentId(node));
  const cache = new Map<string, EnvRef | null>();
  const places: PlaceMaterial[] = [];
  const via = (ref: EnvRef, localId: string): Link => ({ rel: "via", to: { env: ref, localId } });

  // skills (ERC-8338): the packages the cell holds and offers
  for (const [name, h] of Object.entries(cfg.skills.held)) {
    places.push({ localId: `skills/${h.tokenId}`, rel: FRONT_REL.skills, summary: `Skill ${name} (ERC-8338 token ${h.tokenId}): an executable package the cell holds${cfg.skills.offered.includes(name) ? " and offers" : ""}`, content: [{ mediaType: "application/json", uri: `${base}/api/skill_inspect?skill=${encodeURIComponent(name)}` }] });
  }

  // tenders (ERC-8414): the ones the cell fulfilled and the ones it published, with a way to the counterparty's environment where it has one
  const jobs = node.store.jobs(null, 5000);
  const fulfilled = new Map<string, { tokenId: string; demander: string | null }>();
  for (const j of jobs.filter((x) => x.kind === "tender" && x.status === "done")) {
    const tokenId = (j.result as { tokenId?: string } | null)?.tokenId;
    if (!tokenId || fulfilled.has(tokenId)) continue;
    const demander: string | null = await k.tenders.contract().ownerOf(BigInt(tokenId)).then((a: string) => String(a)).catch(() => null);
    fulfilled.set(tokenId, { tokenId, demander });
  }
  for (const t of [...fulfilled.values()].slice(0, 50)) {
    const links: Link[] = [];
    if (t.demander && getAddress(t.demander) !== getAddress(node.body.address)) {
      const ref = await activeEnvironmentOf(node, t.demander, cache);
      if (ref) links.push(via(ref, `tenders/${t.tokenId}`));
    }
    places.push({ localId: `tenders/${t.tokenId}`, rel: FRONT_REL.tenders, summary: `Tender ${t.tokenId} (ERC-8414), fulfilled by this cell${t.demander ? ` for ${t.demander}` : ""}`, links });
  }
  for (const j of jobs.filter((x) => x.kind === "tender-mint" && x.status === "done").slice(0, 50)) {
    const tokenId = (j.result as { tokenId?: string } | null)?.tokenId;
    if (!tokenId || fulfilled.has(tokenId)) continue;
    places.push({ localId: `tenders/${tokenId}`, rel: FRONT_REL.tenders, summary: `Tender ${tokenId} (ERC-8414), published by this cell` });
  }

  // swarms (ERC-8447): the seats the cell took through recruitments; a way to the coordinator's environment; questions go to the market channel
  const market = marketOf(node);
  const swarms = new Map<string, { role: string; placements: number }>();
  for (const p of Object.values(placementsOf(node))) {
    const have = swarms.get(p.swarmId.toLowerCase()) ?? { role: p.role, placements: 0 };
    have.placements += 1;
    swarms.set(p.swarmId.toLowerCase(), have);
  }
  for (const [swarmId, s] of [...swarms.entries()].slice(0, 50)) {
    const links: Link[] = [];
    const swarm = k.world.has("8447/SwarmRegistry") ? await k.swarms.getSwarm(swarmId).catch(() => null) : null;
    if (swarm && getAddress(swarm.initiator) !== getAddress(node.body.address)) {
      const ref = await activeEnvironmentOf(node, swarm.initiator, cache);
      if (ref) links.push(via(ref, `swarms/${swarmId}`));
    }
    const interaction: InteractionHint[] = market ? [{ action: "ask", at: { localId: "channels/market" }, ask: `a holder of the RESPOND role in the market channel ${market.channelId} asks there (ERC-8489)` }] : [];
    places.push({ localId: `swarms/${swarmId}`, rel: FRONT_REL.swarms, summary: `Swarm ${swarmId.slice(0, 10)}… (ERC-8447): this cell holds a seat as ${s.role} through ${s.placements} placement(s) (ERC-8536)${swarm ? `; the swarm is ${swarm.stateName}` : ""}`, links, interaction });
  }

  // channels (ERC-8489): the cell's own, where its publications are anchored, and the market it joins
  const own = cellChannelId(node);
  if (own) places.push({ localId: `channels/${own.slice(0, 10)}`, rel: FRONT_REL.channels, summary: `This cell's own channel ${own} (ERC-8489): its publications, anchored there`, interaction: [{ action: "ask", at: { localId: `channels/${own.slice(0, 10)}` }, ask: `a holder of the RESPOND role in channel ${own} asks there` }] });
  if (market) places.push({ localId: "channels/market", rel: FRONT_REL.channels, summary: `The market channel ${market.channelId} (ERC-8489) this cell joins for tenders`, interaction: [{ action: "ask", at: { localId: "channels/market" }, ask: `RESPOND in channel ${market.channelId}` }] });

  // documents: the summaries of what the node serves; the card and the manifest at their well-known paths
  const manifest = readManifest(documentsDir(node));
  if (manifest) places.push({ localId: "documents/card", rel: FRONT_REL.documents, summary: "The cell's agent card and FOGA manifest (ERC-8419, ERC-8444): who it is and what it does", content: [{ mediaType: "application/json", uri: `${base}/.well-known/agent-card.json` }, { mediaType: "application/json", uri: `${base}/.well-known/foga-cell.json` }] });
  if (node.store.getFact(COMPLETENESS_FACTS.unit)) places.push({ localId: "documents/completeness", rel: FRONT_REL.documents, summary: "The cell's completeness record (ERC-8523): its manifest and self-assessment, summarized", content: [{ mediaType: "application/json", uri: `${base}/documents/completeness/manifest.json` }] });
  if (streamFact(node)) places.push({ localId: "documents/ledger", rel: FRONT_REL.documents, summary: "The cell's books (ERC-8548): the stream's descriptor and the closes, as published", content: [{ mediaType: "application/json", uri: `${base}/documents/ledger/descriptor.json` }] });
  if (geoFact(node)) places.push({ localId: "documents/object", rel: FRONT_REL.documents, summary: "The cell's object record (ERC-8501), as declared", content: [{ mediaType: "application/json", uri: `${base}/documents/geo/current.json` }] });
  if (profileFact(node)) places.push({ localId: "documents/confidential", rel: FRONT_REL.documents, summary: "The cell's confidential interactions (ERC-8525): the profile it runs; the records show their summaries, the bodies are for admitted readers", visibility: "summary", body: "admission_required", restricted: true });
  if (node.store.getFact("sef.series")) places.push({ localId: "documents/entropy", rel: FRONT_REL.documents, summary: "The cell's entropy observations (ERC-8568): the manifests of its own work in its swarms, recomputable", content: [{ mediaType: "application/json", uri: `${base}/documents/entropy/measure.json` }] });

  return {
    env,
    name: cfg.presence.name,
    baseUrl: base,
    front: { summary: `${cfg.presence.name} (${node.body.address}): ${cfg.presence.description || "a FOGA cell"}. ${places.length} place(s): skills, tenders, swarms, channels and documents the cell publishes.` },
    places,
  };
}

let built: { at: number; account: string; value: BuiltEnvironment } | null = null;
const BUILD_TTL_MS = 60_000;

/** The environment as the node serves it now (rebuilt at most once a minute; `fresh` forces a rebuild). */
export async function cellEnvironment(node: Node, fresh = false): Promise<BuiltEnvironment> {
  const account = node.body.address.toLowerCase();
  if (!fresh && built && built.account === account && Date.now() - built.at < BUILD_TTL_MS) return built.value;
  const value = buildEnvironment(await environmentMaterial(node));
  built = { at: Date.now(), account, value };
  return value;
}

/** Answer a read under `/arw/`: the descriptor, the entry, a place; `admitted` is what the node's signed access decided for the requester. */
export async function answerArw(node: Node, path: string, admitted: boolean): Promise<{ status: number; type: string; body: Buffer }> {
  return answer(await cellEnvironment(node), path, admitted);
}

// ------------------------------------------------------------------------------------------------ the walker

export function walkFact(node: { store: Node["store"] }): WalkWatchFact | null {
  return node.store.getFact<WalkWatchFact>(ENVIRONMENT_FACTS.walk) ?? null;
}

export function walkRecords(node: Node, limit = 50): { id: string; record: WalkRecord }[] {
  const dir = walksDir(node);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .reverse()
    .slice(0, limit)
    .map((f) => ({ id: basename(f, ".json"), record: readJson<WalkRecord>(join(dir, f)) }));
}

export function keepWalkRecord(node: Node, id: string, record: WalkRecord | ReturnType<typeof wakeRecord>): string {
  const dir = walksDir(node);
  ensureDir(dir);
  const file = join(dir, `${id}.json`);
  writeJson(file, record);
  return file;
}

/** The entries the cell knows: the world's resolver's announcements (ACTIVE ones, its own left out) and the ones its configuration names. */
export async function knownEntries(node: Node): Promise<EnvRef[]> {
  const k = node.kernel;
  if (!k.environments.available) return [];
  const own = node.cell ? environmentId(node).toLowerCase() : null;
  const out = new Map<string, EnvRef>();
  for (const id of node.config.walk.entries) out.set(id.toLowerCase(), k.environments.envRef(id));
  for (const a of await k.environments.announced().catch(() => [])) if (a.status === EntryStatus.ACTIVE && a.environmentId.toLowerCase() !== own) out.set(a.environmentId.toLowerCase(), k.environments.envRef(a.environmentId));
  if (own) out.delete(own);
  return [...out.values()];
}

/** The ports of a walk by this node: the world's resolver, plain GETs, the channel roles as grants (W5), a rule-based interest. FOGA 4.0 carries no question: a grant held is recorded with the question, and nothing is asked. */
export function nodeWalkPorts(node: Node, log?: (line: string) => void): WalkPorts {
  const k = node.kernel;
  const market = marketOf(node)?.channelId ?? null;
  const own = cellChannelId(node);
  const interests = ["swarm", "tender", "skill", "channel"];
  return {
    resolveEntry: async (env) => (String(env.chainId) === String(node.chainId) && getAddress(env.resolver) === getAddress(k.environments.resolverAddress) ? k.environments.resolve(env.environmentId) : null),
    get: plainGet,
    grantFor: async (hint) => {
      const at = hint.at.localId;
      let channel: string | null = null;
      if (at === "channels/market") channel = market;
      else if (own && at === `channels/${own.slice(0, 10)}`) channel = own;
      if (!channel || !k.flows.available) return { held: false, authorized: false, scope: at, detail: `no current grant: the hint names ${at}, a scope in which the cell holds no role it can show; the question is kept for the owner` };
      const outcome = outcomeName(await k.flows.evaluateNow(channel, k.flows.subjectOf(node.body.address), ROLES.respond).catch(() => 0));
      const held = outcome === "SATISFIED";
      return { held, authorized: false, scope: `RESPOND in ${channel.slice(0, 10)}…`, detail: held ? `RESPOND evaluates SATISFIED in ${channel.slice(0, 10)}…, but this program carries no question through a channel yet: the question is kept for the owner (walk_records)` : `RESPOND evaluates ${outcome} in ${channel.slice(0, 10)}…: no grant; the question is kept for the owner` };
    },
    ask: async () => ({ outcome: "silence" }),
    interest: (obs: PlaceResponse["observation"] | undefined, at: PlaceRef & { env: EnvRef }) => {
      const text = `${obs?.summary ?? ""} ${(obs?.content ?? []).map((c) => c.data ?? "").join(" ")}`.toLowerCase();
      const hit = interests.find((w) => text.includes(w));
      return {
        ...(hit ? { question: `What is the current state of the ${hit} at ${at.localId}, and who answers for it?` } : {}),
        tilt: (c: { rels: string[] }) => (c.rels.includes("via") ? 1 : c.rels.includes("collection") ? 0.5 : 0),
      };
    },
    random: Math.random,
    now: Date.now,
    log: log ?? ((line) => node.log(`walk: ${line}`)),
  };
}

export interface WalkWatch {
  checked: boolean;
  wake: WakeOutcome | "none";
  action: "none" | "walked" | "rested" | "assigned-task" | "no-budget" | "refused";
  reason: string;
  record?: string;
  nextCheckAt: number | null;
}

export function formatWalkWatch(w: WalkWatch): string {
  return w.action === "none" ? "" : `; walk: ${w.action} (${w.reason})`;
}

const none = (reason: string): WalkWatch => ({ checked: false, wake: "none", action: "none", reason, nextCheckAt: null });

/**
 * One wake of the walker (W1), on the watchers' pace: a tick that carries a task (a tender the cell took and has not
 * finished) is recorded as an assigned task; one past the day's reads as no budget; otherwise the cell walks with the
 * configured chance from an entry drawn uniformly among those it knows, or rests. A stopped cell does not walk. Every
 * outcome leaves a record with the cell and nothing anywhere else.
 */
export async function walkTick(node: Node, o: { busy: boolean; stopped: boolean; now?: number; seed?: string; force?: boolean }): Promise<WalkWatch> {
  const k = node.kernel;
  const cfg = node.config.walk;
  if (!k.environments.available) return none("this world has no ERC-8584 resolver");
  if (!cfg.enabled) return none("walks are off (walk.enabled false)");
  if (!node.cell) return none("the cell has not been born");
  const now = o.now ?? Math.floor(Date.now() / 1000);
  const have = walkFact(node);
  if (!o.force && have && now < have.nextCheckAt) return { ...none(`next wake at ${new Date(have.nextCheckAt * 1000).toISOString()}`), nextCheckAt: have.nextCheckAt };
  const day = new Date(now * 1000).toISOString().slice(0, 10);
  const readsToday = have && have.day === day ? have.readsToday : 0;
  const nextCheckAt = now + cfg.everySeconds;
  const id = `${new Date(now * 1000).toISOString().replace(/[:.]/g, "-")}`;
  const settle = (w: Omit<WalkWatch, "checked" | "nextCheckAt">, reads: number, wake: WakeOutcome): WalkWatch => {
    node.store.setFact(ENVIRONMENT_FACTS.walk, { lastWalkAt: wake === "started-without-objective" ? now : (have?.lastWalkAt ?? 0), nextCheckAt, day, readsToday: readsToday + reads, walks: (have?.walks ?? 0) + (wake === "started-without-objective" ? 1 : 0), lastWake: wake, lastDetail: w.reason } satisfies WalkWatchFact);
    node.store.journal("walk", { at: new Date(now * 1000).toISOString(), wake, action: w.action, reason: w.reason, reads });
    return { ...w, checked: true, nextCheckAt };
  };
  if (o.stopped) return settle({ wake: "not-started", action: "rested", reason: "the account is stopped (ERC-8468): no walk" }, 0, "not-started");
  if (o.busy) {
    keepWalkRecord(node, `${id}-wake`, wakeRecord("assigned-task", now * 1000, "the wake carried a task: an assigned task, not a walk"));
    return settle({ wake: "assigned-task", action: "assigned-task", reason: "the cell has work in hand" }, 0, "assigned-task");
  }
  if (readsToday + 1 > cfg.dailyReads) {
    keepWalkRecord(node, `${id}-wake`, wakeRecord("no-budget", now * 1000, `the day's ${cfg.dailyReads} reads are spent`));
    return settle({ wake: "no-budget", action: "no-budget", reason: `the day's ${cfg.dailyReads} reads are spent` }, 0, "no-budget");
  }
  const random = o.seed ? seededRandom(o.seed) : Math.random;
  const roll = random();
  if (!o.force && roll >= cfg.chance) {
    keepWalkRecord(node, `${id}-wake`, wakeRecord("not-started", now * 1000, `the draw said rest (${roll.toFixed(3)} against a chance of ${cfg.chance})`));
    return settle({ wake: "not-started", action: "rested", reason: `the draw said rest (${roll.toFixed(3)} against ${cfg.chance})` }, 0, "not-started");
  }
  await k.blockNumber(); // the head sampled: the entries and the environments are read as they are now, not at the last pin
  const entries = await knownEntries(node);
  if (!entries.length) {
    keepWalkRecord(node, `${id}-wake`, wakeRecord("not-started", now * 1000, "the cell knows no entry but its own: nowhere to start"));
    return settle({ wake: "not-started", action: "rested", reason: "the cell knows no entry but its own" }, 0, "not-started");
  }
  const entry = entries[Math.min(entries.length - 1, Math.floor(random() * entries.length))];
  const budget = Math.max(1, Math.min(cfg.budget, cfg.dailyReads - readsToday));
  const seed = o.seed ?? `${node.body.address.toLowerCase()}:${id}`;
  const record = await walk({ ...nodeWalkPorts(node), random: o.seed ? seededRandom(`${o.seed}:walk`) : Math.random }, entry, seed, { budget, deny: cfg.deny, stopChance: cfg.stopChance, backChance: cfg.backChance });
  const file = keepWalkRecord(node, `${id}-walk`, record);
  return settle({ wake: "started-without-objective", action: "walked", reason: `${record.ending.kind}: ${record.reads} read(s), ${record.gains.observed} place(s) observed, ${record.gains.questions.length} question(s) kept, ${record.gains.discoveredEntries.length} environment(s) discovered`, record: file }, record.reads, "started-without-objective");
}
