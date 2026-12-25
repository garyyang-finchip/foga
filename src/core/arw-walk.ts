import { createHash } from "node:crypto";
import { candidatePlaces, checkDescriptor, exitConclusion, httpsJsonTransport, placeKey, placeUrl, requestStatusOf, sameEnv, type Descriptor, type EntryResponse, type EntryView, type EnvRef, type ExitConclusion, type InteractionHint, type Link, type PlaceRef, type PlaceResponse, type RequestStatus, type Visibility } from "./arw.js";

/**
 * FOGA's walker (ERC-8584 Section 3; docs/walk.md): a cell's own strolling through environments it knows, with no
 * query, no destination and no reward — the chance process by which a cell comes upon things it did not look for.
 *
 *  W1  The caller decides at a wake opportunity that carries no content (the node's runner tick with no task, message
 *      or invitation; the genesis); the walker records the wake as the ERC asks (Section 3.8) and may rest.
 *  W2  A walk starts from a known entry, read without a query term, a question or a target.
 *  W3  The links visible at the place decide where it can go next; among two or more candidates the walker draws with
 *      every candidate at a non-zero probability (interests tilt the weights, never zero one out); it may stay, turn back
 *      or stop at any step, and two walks from one start take different paths.
 *  W4  It ends when it chooses, when its budget of logical reads is spent, or at a place whose complete list shows no way
 *      on; ending with nothing is a complete walk. What it gained is recorded apart from how it ended.
 *  W5  A question that forms on the way is asked only where a current grant and the cell's own authorization both hold
 *      (the hint says where, and is never a grant); a refusal or silence is not repeated; a reply is material.
 *  E6  Every result is kept in its four parts: the request status, the visibility, the exits' coverage and the walker's
 *      own decision; an empty sample is never "no way on"; nothing of one environment is carried into another.
 *
 * The walker is pure over its ports: who resolves an entry, who makes a GET, who answers whether a grant holds and who
 * carries a question. The node and the genesis each supply theirs; the randomness is a seeded generator so a test run is
 * repeatable and two seeds show two paths.
 */
export interface WalkPorts {
  /** `resolve` on the resolver of `env.chainId`; null when the call cannot be made (another chain, no RPC). */
  resolveEntry(env: EnvRef): Promise<EntryView | null>;
  /** An HTTP GET without a body, a cookie, an account or any header but Accept (Section 4.4). */
  get(url: string): Promise<{ status: number; body: unknown; octets: Uint8Array }>;
  /** Whether the cell holds a current grant for the action the hint names, in the hint's scope, and authorizes it itself (W5). */
  grantFor?(hint: InteractionHint, at: PlaceRef & { env: EnvRef }): Promise<{ held: boolean; authorized: boolean; scope: string; detail: string }>;
  /** Carry a question where a grant holds; bounded by the caller; a reply is material and may bring links. */
  ask?(hint: InteractionHint, question: string, at: PlaceRef & { env: EnvRef }): Promise<{ outcome: "answered" | "refused" | "silence"; reply?: { text: string; links?: Link[] } }>;
  /** The cell's interests: a question that forms from what it observes, and a tilt on candidates by their relation or id. Rule-based by default. */
  interest?(observation: PlaceResponse["observation"] | undefined, at: PlaceRef & { env: EnvRef }, exits: Link[]): { question?: string; tilt?: (candidate: PlaceRef & { env: EnvRef; rels: string[] }) => number };
  random: () => number;
  now: () => number;
  log?: (line: string) => void;
}

export interface WalkOptions {
  /** Logical reads: one for the entry, one per place read, however many requests a read takes. */
  budget: number;
  /** Place keys (`chainId:resolver:environmentId#localId`) or environment keys the cell may not enter: a hard constraint. */
  deny?: string[];
  /** The chance of ending by choice after each observed place (the walker may always stop). */
  stopChance?: number;
  /** The chance of turning back to the previous place instead of moving on. */
  backChance?: number;
  /** A place to start at instead of the entry's showcase (a specific target, as a cross-environment link names one). */
  startAt?: string;
}

export type WakeOutcome = "not-started" | "started-without-objective" | "assigned-task" | "no-budget";
export type EndingKind = "by-choice" | "no-visible-exits" | "budget-spent" | "interrupted" | "failed-start" | "runtime-failure";

export interface WalkStep {
  kind: "entry" | "place" | "cross" | "back" | "ask" | "cannot-open";
  env: EnvRef;
  localId?: string;
  status: RequestStatus | "DRAW";
  visibility?: Visibility;
  body?: string;
  exits?: { conclusion: ExitConclusion; coverage: string; visible: number; candidates: number; removed: number };
  draw?: { candidates: string[]; weights: number[]; chosen: string; roll: number };
  detail?: string;
}

export interface WalkRecord {
  version: "foga.walk-record/1";
  wake: WakeOutcome;
  entry: EnvRef;
  seed: string;
  startedAt: string;
  endedAt: string;
  budget: number;
  reads: number;
  steps: WalkStep[];
  ending: { kind: EndingKind; detail: string; entryView?: "complete-empty" | "partial" | "removed-all" };
  gains: { observed: number; questions: string[]; asked: number; answered: number; refusedOrSilent: number; discoveredEntries: EnvRef[] };
  path: string[];
}

/** A small deterministic generator (mulberry32) seeded from a string, so a test run repeats and two seeds differ. */
export function seededRandom(seed: string): () => number {
  let a = Number.parseInt(createHash("sha256").update(seed).digest("hex").slice(0, 8), 16) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What a wake opportunity turned into when no walk started (Section 3.8): the caller records these beside the walks. */
export function wakeRecord(wake: Exclude<WakeOutcome, "started-without-objective">, at: number, detail: string): { version: "foga.wake-record/1"; wake: WakeOutcome; at: string; detail: string } {
  return { version: "foga.wake-record/1", wake, at: new Date(at).toISOString(), detail };
}

/** Resolve an environment as a client does (Section 4.2): the on-chain entry, then the descriptor, checked. */
export async function resolveEnvironment(ports: Pick<WalkPorts, "resolveEntry" | "get">, env: EnvRef): Promise<{ status: RequestStatus; descriptor?: Descriptor; transport?: { entry: string; place: string }; detail: string }> {
  const entry = await ports.resolveEntry(env);
  if (!entry) return { status: "UNAVAILABLE", detail: "the resolver could not be called" };
  if (entry.status === 0) return { status: "NOT_FOUND", detail: "UNSET: the identifier was never published" };
  if (entry.status === 2) return { status: "UNAVAILABLE", detail: "SUSPENDED: the environment is not offered now" };
  if (entry.status === 3) return { status: "RETIRED", detail: "RETIRED: withdrawn for good" };
  if (entry.status !== 1) return { status: "UNAVAILABLE", detail: `status ${entry.status} is not one this client knows` };
  let got: { status: number; octets: Uint8Array };
  try {
    got = await ports.get(entry.descriptorURI);
  } catch (e) {
    return { status: "UNAVAILABLE", detail: `the descriptor could not be retrieved: ${(e as Error).message}` };
  }
  if (got.status !== 200) return { status: "UNAVAILABLE", detail: `the descriptor answered HTTP ${got.status}` };
  const checked = checkDescriptor(got.octets, entry.descriptorDigest, env);
  if (!checked.ok) return { status: "INVALID_DESCRIPTION", detail: checked.reason };
  const transport = httpsJsonTransport(checked.descriptor);
  if (!transport) return { status: "UNAVAILABLE", detail: "no transport this client supports (https-json v1)" };
  return { status: "OK", descriptor: checked.descriptor, transport: { entry: transport.entry, place: transport.place }, detail: `ACTIVE v${entry.version}` };
}

interface Arrived {
  status: RequestStatus;
  response: PlaceResponse | null;
  pages: { view: { id: string; coverage: "complete" | "page" | "sample" | "truncated"; fromStart?: boolean; next?: string | null }; links: Link[] }[];
}

/** Read a place and every page of its exits (one logical read); STALE_VIEW discards the list and reads once more. */
async function readPlace(ports: WalkPorts, transport: { place: string }, env: EnvRef, localId: string): Promise<Arrived> {
  const once = async (): Promise<Arrived> => {
    const url = placeUrl(transport.place, localId);
    let got: { status: number; body: unknown };
    try {
      got = await ports.get(url);
    } catch (e) {
      return { status: "UNAVAILABLE", response: null, pages: [] };
    }
    const { status, response } = requestStatusOf(got, env);
    if (status !== "OK" || !response) return { status, response: null, pages: [] };
    const place = response as PlaceResponse;
    const pages: Arrived["pages"] = [];
    if (place.exits) {
      pages.push({ view: place.exits.view, links: place.exits.links ?? [] });
      let next = place.exits.view.coverage === "page" ? place.exits.view.next : null;
      let guard = 0;
      while (next && guard++ < 32) {
        const nextUrl = new URL(next, url).toString();
        let page: { status: number; body: unknown };
        try {
          page = await ports.get(nextUrl);
        } catch {
          break;
        }
        const r = requestStatusOf(page, env);
        if (r.status !== "OK" || !r.response?.exits) break;
        pages.push({ view: r.response.exits.view, links: r.response.exits.links ?? [] });
        next = r.response.exits.view.coverage === "page" ? r.response.exits.view.next : null;
      }
    }
    return { status, response: place, pages };
  };
  let a = await once();
  if (a.status === "OK" && a.pages.length > 1 && new Set(a.pages.map((p) => p.view.id)).size > 1) a = await once();
  return a;
}

/**
 * One walk from a known entry. The caller has already decided to walk (W1) and supplies the ports; the record it gets
 * back is the walker's own, kept locally and published nowhere.
 */
export async function walk(ports: WalkPorts, entry: EnvRef, seed: string, opts: WalkOptions): Promise<WalkRecord> {
  const random = ports.random;
  const log = ports.log ?? (() => {});
  const deny = new Set((opts.deny ?? []).map((d) => d.toLowerCase()));
  const envKey = (e: EnvRef) => `${e.chainId}:${e.resolver.toLowerCase()}:${e.environmentId.toLowerCase()}`;
  const denied = (p: PlaceRef & { env: EnvRef }) => deny.has(placeKey(p.env, p.localId).toLowerCase()) || deny.has(envKey(p.env));
  const rec: WalkRecord = {
    version: "foga.walk-record/1",
    wake: "started-without-objective",
    entry,
    seed,
    startedAt: new Date(ports.now()).toISOString(),
    endedAt: "",
    budget: opts.budget,
    reads: 0,
    steps: [],
    ending: { kind: "by-choice", detail: "" },
    gains: { observed: 0, questions: [], asked: 0, answered: 0, refusedOrSilent: 0, discoveredEntries: [] },
    path: [],
  };
  const finish = (kind: EndingKind, detail: string, entryView?: WalkRecord["ending"]["entryView"]): WalkRecord => {
    rec.ending = { kind, detail, ...(entryView ? { entryView } : {}) };
    rec.endedAt = new Date(ports.now()).toISOString();
    log(`walk ends: ${kind} (${detail}); ${rec.reads} read(s) of ${rec.budget}, ${rec.gains.observed} place(s) observed, ${rec.gains.questions.length} question(s)`);
    return rec;
  };
  const transports = new Map<string, { entry: string; place: string }>();
  const asked = new Set<string>();
  const visited = new Set<string>();
  const stack: (PlaceRef & { env: EnvRef })[] = [];

  // the entry: resolved, then read without a query
  if (rec.reads >= rec.budget) return finish("budget-spent", "no read allowed before the entry");
  const resolved = await resolveEnvironment(ports, entry);
  rec.steps.push({ kind: "entry", env: entry, status: resolved.status, detail: resolved.detail });
  if (resolved.status !== "OK" || !resolved.transport) return finish("failed-start", `the entry could not be opened: ${resolved.status} (${resolved.detail})`);
  transports.set(envKey(entry), resolved.transport);
  rec.reads += 1;
  let current: PlaceRef & { env: EnvRef };
  if (opts.startAt) current = { env: entry, localId: opts.startAt };
  else {
    let got: { status: number; body: unknown };
    try {
      got = await ports.get(resolved.transport.entry);
    } catch (e) {
      return finish("failed-start", `the entry batch could not be read: ${(e as Error).message}`);
    }
    const { status, response } = requestStatusOf(got, entry);
    rec.steps.push({ kind: "entry", env: entry, status, detail: response?.view ? `batch ${response.view.selection ?? ""} ${response.view.coverage}, ${(response as EntryResponse).places?.length ?? 0} place(s)` : "no batch" });
    if (status !== "OK" || !response) return finish("failed-start", `the entry answered ${status}`);
    const batch = response as EntryResponse;
    const offered = (batch.places ?? []).map((p) => ({ env: p.env ?? entry, localId: p.localId }));
    const allowed = offered.filter((p) => !denied(p));
    if (!offered.length) {
      if (batch.view?.coverage === "complete") return finish("no-visible-exits", "the entry's batch is complete and empty: nothing is offered", "complete-empty");
      return finish("by-choice", `the entry's batch is empty but ${batch.view?.coverage ?? "of unknown coverage"}: what else there is stays unknown`, "partial");
    }
    if (!allowed.length) return finish("by-choice", "every place the entry showed is one the cell may not enter", "removed-all");
    const roll = random();
    current = allowed[Math.floor(roll * allowed.length)];
    rec.steps.push({ kind: "place", env: entry, status: "DRAW", draw: { candidates: allowed.map((p) => placeKey(p.env, p.localId)), weights: allowed.map(() => 1), chosen: placeKey(current.env, current.localId), roll } });
  }

  // the places
  let picksWithoutArrival = 0;
  for (let guard = 0; guard < 200; guard++) {
    if (rec.reads >= rec.budget) return finish("budget-spent", `the budget of ${rec.budget} read(s) is spent before reading ${current.localId}`);
    const t = transports.get(envKey(current.env));
    if (!t) return finish("runtime-failure", `no transport for ${envKey(current.env)}`);
    rec.reads += 1;
    const arrived = await readPlace(ports, t, current.env, current.localId);
    const key = placeKey(current.env, current.localId);
    if (arrived.status !== "OK" || !arrived.response) {
      rec.steps.push({ kind: "cannot-open", env: current.env, localId: current.localId, status: arrived.status, detail: arrived.status === "ADMISSION_REQUIRED" ? "not arrived: admission is required and the walker does not apply" : arrived.status === "NOT_FOUND" ? "not arrived: not obtained now, nothing follows about its past" : "not arrived" });
      picksWithoutArrival += 1;
      if (picksWithoutArrival >= 3 || !stack.length) return finish("by-choice", `${arrived.status} at ${current.localId}; the walker chose to stop`);
      current = stack.pop()!;
      rec.steps.push({ kind: "back", env: current.env, localId: current.localId, status: "OK" });
      continue;
    }
    picksWithoutArrival = 0;
    const place = arrived.response;
    visited.add(key);
    rec.path.push(key);
    rec.gains.observed += 1;
    const concl = exitConclusion({ env: current.env, localId: current.localId }, arrived.pages);
    const obs = place.observation;
    const interest = ports.interest?.(obs, current, concl.exits) ?? {};
    let links = concl.exits;

    // W5: a question that formed, asked only under a current grant and the cell's own authorization, once
    if (interest.question && !rec.gains.questions.includes(interest.question)) {
      rec.gains.questions.push(interest.question);
      const hint = (place.interaction ?? []).find((h) => h.action === "ask" || h.action === "reply" || h.action === "post");
      if (hint && ports.grantFor && ports.ask && !asked.has(key)) {
        const g = await ports.grantFor(hint, current);
        if (g.held && g.authorized) {
          asked.add(key);
          rec.gains.asked += 1;
          const r = await ports.ask(hint, interest.question, current);
          rec.steps.push({ kind: "ask", env: current.env, localId: current.localId, status: "OK", detail: `${r.outcome}: ${interest.question} (grant ${g.scope})` });
          if (r.outcome === "answered") {
            rec.gains.answered += 1;
            if (r.reply?.links?.length) links = [...links, ...r.reply.links];
          } else rec.gains.refusedOrSilent += 1;
        } else rec.steps.push({ kind: "ask", env: current.env, localId: current.localId, status: "OK", detail: `not asked: ${g.detail}` });
      }
    }
    const candidatesAll = candidatePlaces(current.env, links);
    const candidates = candidatesAll.filter((c) => !denied(c));
    rec.steps.push({
      kind: "place",
      env: current.env,
      localId: current.localId,
      status: "OK",
      visibility: obs?.visibility,
      ...(obs?.body ? { body: obs.body } : {}),
      exits: { conclusion: concl.conclusion, coverage: arrived.pages[0]?.view.coverage ?? "none", visible: concl.exits.length, candidates: candidates.length, removed: candidatesAll.length - candidates.length },
    });
    for (const c of candidates) if (!sameEnv(c.env, current.env) && !rec.gains.discoveredEntries.some((e) => sameEnv(e, c.env))) rec.gains.discoveredEntries.push(c.env);

    // W4: the walker may stop at any point
    if (rec.gains.observed > 1 && random() < (opts.stopChance ?? 0.15)) return finish("by-choice", `enough for now, at ${current.localId}`);
    if (!candidates.length) {
      if (concl.conclusion === "NO_VISIBLE_EXITS" && !candidatesAll.length) {
        if (stack.length && random() < 0.5) {
          current = stack.pop()!;
          rec.steps.push({ kind: "back", env: current.env, localId: current.localId, status: "OK", detail: "no way on here: back" });
          continue;
        }
        return finish("no-visible-exits", `${current.localId} shows a complete list with no usable exit`);
      }
      if (candidatesAll.length) return finish("by-choice", `every exit of ${current.localId} is one the cell may not take`, "removed-all");
      return finish("by-choice", `${current.localId}: the list is ${arrived.pages[0]?.view.coverage ?? "absent"} and shows no exit; what else there is stays unknown`, "partial");
    }
    // W3: turn back sometimes; otherwise a draw among the candidates, every one with a non-zero chance
    if (stack.length && random() < (opts.backChance ?? 0.1)) {
      stack.push(current);
      current = stack.splice(stack.length - 2, 1)[0];
      rec.steps.push({ kind: "back", env: current.env, localId: current.localId, status: "OK" });
      continue;
    }
    const weights = candidates.map((c) => {
      const tilt = Math.max(0, interest.tilt?.(c) ?? 0);
      const seen = visited.has(placeKey(c.env, c.localId)) ? 0.3 : 1;
      return (1 + tilt) * seen;
    });
    const total = weights.reduce((a, b) => a + b, 0);
    const roll = random();
    let acc = 0;
    let chosen = candidates[candidates.length - 1];
    for (let i = 0; i < candidates.length; i++) {
      acc += weights[i] / total;
      if (roll < acc) {
        chosen = candidates[i];
        break;
      }
    }
    rec.steps.push({ kind: "place", env: current.env, localId: current.localId, status: "DRAW", draw: { candidates: candidates.map((c) => placeKey(c.env, c.localId)), weights, chosen: placeKey(chosen.env, chosen.localId), roll } });
    if (!sameEnv(chosen.env, current.env)) {
      // E5: a crossing resolves the target environment and keeps the specific target; nothing of this one goes along
      if (!transports.has(envKey(chosen.env))) {
        if (rec.reads >= rec.budget) return finish("budget-spent", `the budget is spent before resolving ${envKey(chosen.env)}`);
        const r = await resolveEnvironment(ports, chosen.env);
        rec.steps.push({ kind: "cross", env: chosen.env, localId: chosen.localId, status: r.status, detail: r.detail });
        if (r.status !== "OK" || !r.transport) {
          picksWithoutArrival += 1;
          if (picksWithoutArrival >= 3) return finish("by-choice", `the environment of ${chosen.localId} could not be opened (${r.status}); the walker chose to stop`);
          continue; // back at the decision where it stands
        }
        transports.set(envKey(chosen.env), r.transport);
      } else rec.steps.push({ kind: "cross", env: chosen.env, localId: chosen.localId, status: "OK", detail: "already resolved" });
    }
    stack.push(current);
    current = chosen;
  }
  return finish("interrupted", "the walk's step guard was reached");
}

/** An HTTP GET as the transport asks: no body, no cookie, no identification; the only header is Accept. */
export async function plainGet(url: string, timeoutMs = 10_000): Promise<{ status: number; body: unknown; octets: Uint8Array }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "GET", headers: { accept: "application/json" }, redirect: "manual", signal: ctl.signal, credentials: "omit" as RequestCredentials });
    const octets = new Uint8Array(await res.arrayBuffer());
    let body: unknown = null;
    try {
      body = JSON.parse(Buffer.from(octets).toString("utf8"));
    } catch {
      body = null;
    }
    return { status: res.status, body, octets };
  } finally {
    clearTimeout(timer);
  }
}
