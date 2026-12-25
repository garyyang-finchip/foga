import { getAddress } from "ethers";
import { z } from "zod";
import { EntryStatus, EntryStatusName, cellEnvironmentId, type EnvRef } from "../core/arw.js";
import { plainGet, resolveEnvironment, seededRandom, walk, type WalkRecord } from "../core/arw-walk.js";
import { operatorScope } from "../genesis/operator-scope.js";
import { cellEnvironment, environmentBaseUrl, environmentId, environmentRef, keepWalkRecord, knownEntries, nodeWalkPorts, recordEntry, walkFact, walkRecords, walkTick } from "../node/environment.js";
import { ok, refused, safetyGate, type Gate } from "../node/policy.js";
import { derivedJobId, zAddress, zBool, zBytes32, zJobId } from "./common.js";
import { missingOf } from "./meditation.js";
import type { ActCapability, ReadCapability } from "./types.js";

/**
 * ERC-8584 as capabilities (4.0.0; docs/walk.md). The environment side: the entry the account publishes for the
 * environment its node serves, kept in step, suspended, resumed, retired or handed to a successor. The walker side: a
 * walk on command, the records kept, the entries known. Reads for anyone where the matter is public (the entry, a
 * resolution); the records of walks are the operator's.
 */

export const ENVIRONMENT_MEANING = "An environment is what a cell lets others walk through: places made of what it already publishes, with their exits, read without identification. Publishing the entry commits the account to the descriptor its node serves; nothing in it is a claim about the cell. A walk is reading with no objective: the records stay with the cell and are published nowhere.";

async function environmentScopeGate(node: import("../node/node.js").Node, fns: string[]): Promise<Gate> {
  const scope = operatorScope(node.kernel, ["environment"]);
  const wanted = scope.names.map((n, i) => ({ n, i })).filter((x) => fns.some((f) => x.n.includes(`.${f}(`)));
  const only = { targets: wanted.map((x) => scope.targets[x.i]), selectors: wanted.map((x) => scope.selectors[x.i]), names: wanted.map((x) => x.n) };
  const missing = await missingOf(node, only);
  return missing.length ? refused("wallet", `the operator's allow-list lacks ${missing.map((i) => only.names[i]).join(", ")} (foga cell owner scope_complete --groups environment, or foga cell extend --covenants 8584)`) : ok("wallet", `the environment pairs are allowed (${only.names.join(", ")})`);
}

const entryView = (v: { status: number; statusName: string; version: number; descriptorDigest: string; descriptorURI: string; controller: string }) => ({ status: v.statusName, version: v.version, descriptorDigest: v.descriptorDigest, descriptorURI: v.descriptorURI, controller: v.controller });

export const environment_status: ReadCapability = {
  name: "environment_status",
  title: "The cell's environment and its entry (ERC-8584)",
  description: "The environment this node serves — its identifier (derived from the account), its descriptor's digest and URL, its places — and the entry the world's resolver holds for it (status, version, digest, controller), with whether the two are in step; the walker's configuration and its last wake. Where the node has no public URL, no entry can be published: the environment is served on the loopback alone.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8584],
  input: z.object({}),
  output: z.object({ meaning: z.string(), world: z.object({ available: z.boolean(), resolver: z.string().nullable() }), environment: z.record(z.string(), z.unknown()).nullable(), entry: z.record(z.string(), z.unknown()).nullable(), inStep: z.boolean().nullable(), walker: z.record(z.string(), z.unknown()) }).passthrough(),
  async handler({ node }) {
    const k = node.kernel;
    const world = { available: k.environments.available, resolver: k.environments.available ? k.environments.resolverAddress : null };
    if (!node.cell || !k.environments.available) return { meaning: ENVIRONMENT_MEANING, world, environment: null, entry: null, inStep: null, walker: { enabled: node.config.walk.enabled, reason: "no environment without a born cell on a world with the resolver" } };
    await k.blockNumber();
    const built = await cellEnvironment(node);
    const id = environmentId(node);
    const entry = await k.environments.resolve(id);
    const base = environmentBaseUrl(node);
    const inStep = entry.status === EntryStatus.UNSET ? null : entry.descriptorDigest.toLowerCase() === built.descriptorDigest.toLowerCase() && entry.descriptorURI === built.descriptorURI;
    const w = walkFact(node);
    return {
      meaning: ENVIRONMENT_MEANING,
      world,
      environment: { env: environmentRef(node), name: built.descriptor.name, descriptorDigest: built.descriptorDigest, descriptorURI: built.descriptorURI, publicUrl: base, places: [...built.places.keys()], restricted: [...built.restricted], publishable: Boolean(base) },
      entry: entry.status === EntryStatus.UNSET ? { status: "UNSET" } : entryView(entry),
      inStep,
      walker: { enabled: node.config.walk.enabled, chance: node.config.walk.chance, budget: node.config.walk.budget, everySeconds: node.config.walk.everySeconds, dailyReads: node.config.walk.dailyReads, deny: node.config.walk.deny, lastWake: w ? { at: w.lastWalkAt ? new Date(w.lastWalkAt * 1000).toISOString() : null, wake: w.lastWake, detail: w.lastDetail, readsToday: w.readsToday, walks: w.walks, nextCheckAt: new Date(w.nextCheckAt * 1000).toISOString() } : null, records: walkRecords(node, 1000).length },
    };
  },
};

export const environment_resolve: ReadCapability = {
  name: "environment_resolve",
  title: "Resolve an environment (ERC-8584)",
  description: "Resolve an environment identifier at the world's resolver and, when it is ACTIVE, retrieve its descriptor at the URI the entry names, check it against the committed digest and read its entry batch — as a walker would, with no identification. Reports one of the ERC's results: OK, UNAVAILABLE, RETIRED, INVALID_DESCRIPTION, NOT_FOUND.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8584],
  input: z.object({ environmentId: zBytes32.optional().describe("default: this cell's own"), account: zAddress.optional().describe("a FOGA cell's account, whose environment identifier FOGA derives") }),
  output: z.object({ env: z.record(z.string(), z.unknown()), entry: z.record(z.string(), z.unknown()), result: z.string(), detail: z.string(), descriptor: z.record(z.string(), z.unknown()).nullable(), transport: z.record(z.string(), z.unknown()).nullable(), batch: z.record(z.string(), z.unknown()).nullable() }).passthrough(),
  async handler({ node }, input) {
    const k = node.kernel;
    if (!k.environments.available) throw new Error("this world has no ERC-8584 resolver");
    const id = input.environmentId ?? (input.account ? cellEnvironmentId(node.chainId, input.account) : node.cell ? environmentId(node) : null);
    if (!id) throw new Error("name an environmentId or an account");
    await k.blockNumber();
    const env: EnvRef = k.environments.envRef(id);
    const entry = await k.environments.resolve(id);
    const r = await resolveEnvironment({ resolveEntry: async (e) => (String(e.chainId) === String(node.chainId) ? k.environments.resolve(e.environmentId) : null), get: plainGet }, env);
    let batch: Record<string, unknown> | null = null;
    if (r.status === "OK" && r.transport) {
      const got = await plainGet(r.transport.entry).catch(() => null);
      batch = got && got.status === 200 ? (got.body as Record<string, unknown>) : null;
    }
    return { env, entry: entry.status === EntryStatus.UNSET ? { status: "UNSET" } : entryView(entry), result: r.status, detail: r.detail, descriptor: (r.descriptor as unknown as Record<string, unknown>) ?? null, transport: r.transport ?? null, batch };
  },
};

export const environment_publish: ActCapability = {
  name: "environment_publish",
  title: "Publish the cell's entry (ERC-8584)",
  description: "The operator publishes, through the account, the entry of the environment this node serves: `create` under the identifier FOGA derives from the account when the resolver holds none, `update` with the current descriptor's digest and URL when the served descriptor changed (every change counts one version). Refused when the node has no public URL (nothing to point at), when the entry is in step already, when it is RETIRED, or when another account controls it.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8584],
  input: z.object({ jobId: zJobId }),
  output: z.object({ environmentId: z.string(), action: z.string(), version: z.number(), descriptorDigest: z.string(), descriptorURI: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.environments.available) throw new Error("this world has no ERC-8584 resolver");
    const cell = node.body;
    const gates: Gate[] = [await environmentScopeGate(node, ["create", "update"])];
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "plain"));
    const id = environmentId(node);
    const built = await cellEnvironment(node, true);
    const entry = await k.environments.resolve(id);
    let action: "create" | "update" | null = null;
    if (!environmentBaseUrl(node)) gates.push(refused("policy", "the node has no public URL (runtime.http.publicUrl): the environment is served on the loopback alone and no entry can point at it"));
    else if (entry.status === EntryStatus.UNSET) action = "create";
    else if (entry.status === EntryStatus.RETIRED) gates.push(refused("policy", `the entry ${id.slice(0, 10)}… is RETIRED: the identifier can never be published again`));
    else if (getAddress(entry.controller) !== getAddress(cell.address)) gates.push(refused("policy", `the entry ${id.slice(0, 10)}… is controlled by ${entry.controller}, not by this account`));
    else if (entry.descriptorDigest.toLowerCase() === built.descriptorDigest.toLowerCase() && entry.descriptorURI === built.descriptorURI) gates.push(refused("policy", `the entry is in step with the served descriptor (v${entry.version}, ${built.descriptorDigest.slice(0, 10)}…); nothing to publish`));
    else action = "update";
    if (action) gates.push(ok("policy", `${action} ${id.slice(0, 10)}… → digest ${built.descriptorDigest.slice(0, 10)}…, ${built.descriptorURI}${entry.status === EntryStatus.SUSPENDED ? " (the entry stays SUSPENDED until resumed)" : ""}`));
    const jobId = input.jobId ?? derivedJobId("environment-publish", { account: cell.address, id, digest: built.descriptorDigest, uri: built.descriptorURI, version: entry.version });
    return {
      job: { id: jobId, kind: "environment", input: { environmentId: id, action, digest: built.descriptorDigest } },
      gates,
      valueWei: 0n,
      gasPerStep: 200_000n,
      steps: action && !gates.some((g) => !g.ok) ? [{ name: action, kind: "plain", build: () => ({ target: k.environments.resolverAddress, value: 0n, data: action === "create" ? k.environments.encodeCreate(id, built.descriptorDigest, built.descriptorURI) : k.environments.encodeUpdate(id, built.descriptorDigest, built.descriptorURI), label: `${action}(${id.slice(0, 10)}…, ${built.descriptorDigest.slice(0, 10)}…)` }) }] : [],
      output: (confirmed) => {
        const ev = confirmed[0] ? k.environments.entryChangedFromReceipt(confirmed[0].receipt) : null;
        if (ev) recordEntry(node, { environmentId: id, version: ev.version, status: ev.status, descriptorDigest: ev.descriptorDigest, descriptorURI: ev.descriptorURI, txHash: confirmed[0].txHash, at: new Date().toISOString() });
        return { environmentId: id, action: action ?? "", version: ev?.version ?? entry.version, descriptorDigest: built.descriptorDigest, descriptorURI: built.descriptorURI, txHash: confirmed[0]?.txHash ?? "", jobId };
      },
    };
  },
};

function entryAct(p: { name: string; title: string; description: string; fn: "suspend" | "resume" | "retire"; from: number[]; action: "act" | "admin"; signer?: "owner" }): ActCapability {
  return {
    name: p.name,
    title: p.title,
    description: p.description,
    action: p.action,
    visibility: "operator",
    principal: "cell",
    ...(p.signer ? { signer: p.signer } : {}),
    ercs: [8584],
    input: z.object({ jobId: zJobId }),
    output: z.object({ environmentId: z.string(), status: z.string(), version: z.number(), txHash: z.string(), jobId: z.string() }),
    async plan({ node }, input) {
      const k = node.kernel;
      if (!k.environments.available) throw new Error("this world has no ERC-8584 resolver");
      const cell = node.body;
      const gates: Gate[] = [];
      if (p.action === "act") gates.push(await environmentScopeGate(node, [p.fn]));
      const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
      gates.push(safetyGate(aidState, status, p.fn === "retire" ? "plain" : "derisk"));
      const id = environmentId(node);
      const entry = await k.environments.resolve(id);
      if (entry.status === EntryStatus.UNSET) gates.push(refused("policy", "no entry is published for this cell (environment_publish)"));
      else if (getAddress(entry.controller) !== getAddress(cell.address)) gates.push(refused("policy", `the entry is controlled by ${entry.controller}, not by this account`));
      else if (!p.from.includes(entry.status)) gates.push(refused("policy", `the entry is ${entry.statusName}: ${p.fn} applies to ${p.from.map((s) => EntryStatusName[s]).join(" or ")}`));
      else gates.push(ok("policy", `${p.fn} ${id.slice(0, 10)}… (now ${entry.statusName} v${entry.version})${p.fn === "retire" ? "; the identifier can never be published again" : ""}`));
      const jobId = input.jobId ?? derivedJobId(`environment-${p.fn}`, { account: cell.address, id, version: entry.version });
      const data = p.fn === "suspend" ? k.environments.encodeSuspend(id) : p.fn === "resume" ? k.environments.encodeResume(id) : k.environments.encodeRetire(id);
      return {
        job: { id: jobId, kind: p.action === "admin" ? "admin" : "environment", input: { environmentId: id, fn: p.fn } },
        gates,
        valueWei: 0n,
        gasPerStep: 120_000n,
        steps: gates.some((g) => !g.ok) ? [] : [{ name: p.fn, kind: "plain", ...(p.signer ? { by: "owner" as const, route: "execute" as const } : {}), build: () => ({ target: k.environments.resolverAddress, value: 0n, data, label: `${p.fn}(${id.slice(0, 10)}…)` }) }],
        output: (confirmed) => {
          const ev = confirmed[0] ? k.environments.entryChangedFromReceipt(confirmed[0].receipt) : null;
          if (ev) recordEntry(node, { environmentId: id, version: ev.version, status: ev.status, descriptorDigest: ev.descriptorDigest, descriptorURI: ev.descriptorURI, txHash: confirmed[0].txHash, at: new Date().toISOString() });
          return { environmentId: id, status: ev ? EntryStatusName[ev.status] : entry.statusName, version: ev?.version ?? entry.version, txHash: confirmed[0]?.txHash ?? "", jobId };
        },
      };
    },
  };
}

export const environment_suspend = entryAct({ name: "environment_suspend", title: "Suspend the cell's entry (ERC-8584)", description: "The operator suspends the entry through the account: resolvers answer UNAVAILABLE and no walk starts there until it is resumed. A de-risk action, allowed under a suspension of the cell.", fn: "suspend", from: [EntryStatus.ACTIVE], action: "act" });
export const environment_resume = entryAct({ name: "environment_resume", title: "Resume the cell's entry (ERC-8584)", description: "The operator resumes a suspended entry through the account: ACTIVE again at the next version, with the descriptor it had (environment_publish updates it when the served one changed).", fn: "resume", from: [EntryStatus.SUSPENDED], action: "act" });
export const environment_retire = entryAct({ name: "environment_retire", title: "Retire the cell's entry (ERC-8584)", description: "The owner retires the entry through the account: RETIRED for good, the identifier never published again. A cell that retires its environment keeps everything else; a successor derives its own identifier from its own account, or takes this one over before it is retired (environment_transfer).", fn: "retire", from: [EntryStatus.ACTIVE, EntryStatus.SUSPENDED], action: "admin", signer: "owner" });

export const environment_transfer: ActCapability = {
  name: "environment_transfer",
  title: "Hand the cell's environment to a successor (ERC-8584)",
  description: "The owner hands the entry to another account through the account (a succession, ERC-8434): in that transaction the entry becomes SUSPENDED with the successor its controller; the successor publishes its own descriptor (environment_publish from its node) and the entry is ACTIVE again under the same identifier. An environment outlives its controller as a cell outlives a succession.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8584, 8434],
  input: z.object({ to: zAddress.describe("the successor's account"), jobId: zJobId }),
  output: z.object({ environmentId: z.string(), controller: z.string(), status: z.string(), version: z.number(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.environments.available) throw new Error("this world has no ERC-8584 resolver");
    const cell = node.body;
    const gates: Gate[] = [];
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "derisk"));
    const id = environmentId(node);
    const entry = await k.environments.resolve(id);
    const to = getAddress(input.to);
    if (entry.status === EntryStatus.UNSET) gates.push(refused("policy", "no entry is published for this cell (environment_publish)"));
    else if (entry.status === EntryStatus.RETIRED) gates.push(refused("policy", "the entry is RETIRED"));
    else if (getAddress(entry.controller) !== getAddress(cell.address)) gates.push(refused("policy", `the entry is controlled by ${entry.controller}, not by this account`));
    else if (to === getAddress(cell.address)) gates.push(refused("input", "the successor is this account"));
    else gates.push(ok("policy", `transferControl(${id.slice(0, 10)}…, ${to}): SUSPENDED in that transaction, ACTIVE once the successor publishes`));
    const jobId = input.jobId ?? derivedJobId("environment-transfer", { account: cell.address, id, to });
    return {
      job: { id: jobId, kind: "admin", input: { environmentId: id, to } },
      gates,
      valueWei: 0n,
      gasPerStep: 120_000n,
      steps: gates.some((g) => !g.ok) ? [] : [{ name: "transfer", kind: "plain", by: "owner", route: "execute", build: () => ({ target: k.environments.resolverAddress, value: 0n, data: k.environments.encodeTransferControl(id, to), label: `transferControl(${id.slice(0, 10)}…, ${to})` }) }],
      output: (confirmed) => {
        const ev = confirmed[0] ? k.environments.entryChangedFromReceipt(confirmed[0].receipt) : null;
        if (ev) recordEntry(node, { environmentId: id, version: ev.version, status: ev.status, descriptorDigest: ev.descriptorDigest, descriptorURI: ev.descriptorURI, txHash: confirmed[0].txHash, at: new Date().toISOString() });
        return { environmentId: id, controller: to, status: ev ? EntryStatusName[ev.status] : entry.statusName, version: ev?.version ?? entry.version, txHash: confirmed[0]?.txHash ?? "", jobId };
      },
    };
  },
};

export const walk_once: ActCapability = {
  name: "walk_once",
  title: "Walk once (ERC-8584)",
  description: "The cell walks now, as it would on a wake with nothing in it: from an entry drawn among those it knows (or the one named), reading at most its budget of places, every draw among the candidates with a non-zero weight, stopping by choice, at a dead end or when the budget is spent. No transaction, no identification, nothing published: the record stays with the cell (walk_records). Refused while the account is stopped.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8584, 8489],
  input: z.object({ environmentId: zBytes32.optional().describe("the entry to start from (default: drawn among the known entries)"), seed: z.string().max(120).optional().describe("a seed for a repeatable walk (default: random)"), jobId: zJobId }),
  output: z.object({ wake: z.string(), action: z.string(), reason: z.string(), record: z.string().nullable(), walk: z.record(z.string(), z.unknown()).nullable(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.environments.available) throw new Error("this world has no ERC-8584 resolver");
    const cell = node.body;
    const gates: Gate[] = [];
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "plain"));
    if (!node.config.walk.enabled) gates.push(refused("policy", "walks are off (walk.enabled false)"));
    else gates.push(ok("policy", `budget ${node.config.walk.budget} read(s), stop chance ${node.config.walk.stopChance}, ${node.config.walk.deny.length} denied`));
    const jobId = input.jobId ?? `walk:${Date.now()}`;
    return {
      job: { id: jobId, kind: "walk", input: { environmentId: input.environmentId ?? null, seed: input.seed ?? null }, ephemeral: true },
      gates,
      valueWei: 0n,
      steps: [],
      work: async () => {
        await k.blockNumber();
        if (input.environmentId) {
          // a named entry: the walk starts there, the wake rule and the draw of an entry set aside
          const seed = input.seed ?? `${cell.address.toLowerCase()}:${Date.now()}`;
          const record = await walk({ ...nodeWalkPorts(node), random: input.seed ? seededRandom(seed) : Math.random }, k.environments.envRef(input.environmentId), seed, { budget: node.config.walk.budget, deny: node.config.walk.deny, stopChance: node.config.walk.stopChance, backChance: node.config.walk.backChance });
          const file = keepWalkRecord(node, `${new Date().toISOString().replace(/[:.]/g, "-")}-walk`, record);
          return { wake: record.wake, action: "walked", reason: `${record.ending.kind}: ${record.reads} read(s), ${record.gains.observed} place(s) observed`, record: file, walk: record };
        }
        const w = await walkTick(node, { busy: false, stopped: false, force: true, seed: input.seed });
        const last = w.record ? walkRecords(node, 1).find((r) => w.record!.endsWith(`${r.id}.json`))?.record ?? null : null;
        return { wake: w.wake, action: w.action, reason: w.reason, record: w.record ?? null, walk: last };
      },
      output: (_confirmed, work) => ({ ...(work as { wake: string; action: string; reason: string; record: string | null; walk: Record<string, unknown> | null }), jobId }),
    };
  },
};

export const walk_records: ReadCapability = {
  name: "walk_records",
  title: "The cell's walk records (ERC-8584)",
  description: "The records the cell kept of its wakes and walks, newest first: how each wake went (not started, started without objective, an assigned task, no budget), how each walk ended (by choice, no visible exits, the budget spent, a failed start) apart from what it gained (places observed, questions kept, environments discovered), the path and every draw. Published nowhere; the operator's to read.",
  action: "read",
  visibility: "operator",
  principal: "none",
  ercs: [8584],
  input: z.object({ limit: z.coerce.number().int().min(1).max(500).default(20), full: zBool.default(false).describe("the whole records, steps and draws included") }),
  output: z.object({ records: z.array(z.record(z.string(), z.unknown())), meaning: z.string() }),
  async handler({ node }, input) {
    const records = walkRecords(node, input.limit).map(({ id, record }) => {
      const r = record as unknown as Record<string, unknown>;
      if (input.full || !("steps" in r)) return { id, ...r };
      const w = record as WalkRecord;
      return { id, version: w.version, wake: w.wake, entry: w.entry, startedAt: w.startedAt, endedAt: w.endedAt, budget: w.budget, reads: w.reads, ending: w.ending, gains: w.gains, path: w.path, steps: w.steps.length };
    });
    return { records, meaning: ENVIRONMENT_MEANING };
  },
};

export const walk_entries: ReadCapability = {
  name: "walk_entries",
  title: "The entries the cell knows (ERC-8584)",
  description: "The environments the cell may start a walk from: the ones its configuration names and every ACTIVE entry the world's resolver announced (its own left out), each with its controller and version. The ERC defines no directory; this is the cell's own list.",
  action: "read",
  visibility: "caller",
  principal: "none",
  ercs: [8584],
  input: z.object({}),
  output: z.object({ entries: z.array(z.record(z.string(), z.unknown())) }),
  async handler({ node }) {
    const k = node.kernel;
    await k.blockNumber();
    const refs = await knownEntries(node);
    const entries = [];
    for (const env of refs) {
      const v = await k.environments.resolve(env.environmentId).catch(() => null);
      entries.push({ env, ...(v ? entryView(v) : { status: "UNKNOWN" }), mine: node.cell ? env.environmentId.toLowerCase() === environmentId(node).toLowerCase() : false });
    }
    return { entries };
  },
};

export const ENVIRONMENT_CAPABILITIES = [environment_status, environment_resolve, environment_publish, environment_suspend, environment_resume, environment_retire, environment_transfer, walk_once, walk_records, walk_entries];

