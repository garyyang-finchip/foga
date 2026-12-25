import type { Catalog } from "../tools/catalog.js";
import type { Caller } from "../tools/types.js";
import { completenessTick, formatCompletenessWatch, type CompletenessWatch } from "./completeness-watch.js";
import { flowsTick, formatFlowsWatch, type FlowsWatch } from "./flows-watch.js";
import { formatGeoWatch, geoTick, type GeoWatch } from "./geo.js";
import { formatMaintenanceWatch, maintenanceTick, type MaintenanceWatch } from "./meditation-watch.js";
import { ledgerDue } from "../tools/ledger.js";
import { cellEnvironment, environmentBaseUrl, environmentId, formatWalkWatch, walkTick, type WalkWatch } from "./environment.js";
import { EntryStatus } from "../core/arw.js";
import type { Node } from "./node.js";
import { settlementDead } from "./runner.js";

/** The node acting for itself: the watchers propose nothing to a model and need no key beyond the operator's. */
export const WATCHER_CALLER: Caller = { id: "watcher", entrance: "runner", level: "act", visibility: "operator" };

export interface TickReport {
  at: string;
  block: number;
  heartbeat: { sent: boolean; reason: string };
  discovered: string[];
  settled: { tokenId: string; submissionId: string; outcome: string }[];
  withdrawn: { tokenId: string; outcome: string }[];
  safety: { verdict: string; reasons: string[]; changed: boolean };
  anchor: string;
  /** The cell's own upkeep (ERC-8490, 0.8.2): what the maintenance watcher found and did this tick. */
  maintenance: MaintenanceWatch;
  /** The cell's channels (ERC-8489, 0.9.0): a publication anchored, a market joined, or nothing to do. */
  flows: FlowsWatch;
  /** The cell's record and self-assessment (ERC-8523, 2.0.1): the manifest committed again, statements issued anew, or nothing to do. */
  completeness: CompletenessWatch;
  /** The cell's object record (ERC-8501, 2.0.3): a new version declared when what the cell is changed, or nothing to do. */
  geo: GeoWatch;
  /** The cell's books (ERC-8548, 3.0.0): a period closed once it ended, or nothing to do. */
  ledger: LedgerWatch;
  /** The cell's entry (ERC-8584, 4.0.0): published or updated when the served descriptor changed, or nothing to do. */
  environment: EnvironmentWatch;
  /** The cell's wake (ERC-8584, 4.0.0): a walk, rest, an assigned task or no budget. */
  walk: WalkWatch;
}

export interface EnvironmentWatch {
  action: "published" | "refused" | "none";
  reason: string;
}

export function formatEnvironmentWatch(w: EnvironmentWatch): string {
  return w.action === "none" ? "" : `; entry: ${w.action} (${w.reason})`;
}

const ENVIRONMENT_WATCH_FACT = "watch.environment";

export interface LedgerWatch {
  action: "closed" | "refused" | "none";
  period: number | null;
  reason: string;
}

export function formatLedgerWatch(w: LedgerWatch): string {
  return w.action === "none" ? "" : `; books: ${w.action === "closed" ? `period ${w.period} closed (${w.reason})` : `period ${w.period} not closed (${w.reason})`}`;
}

/** One line for the log, the same at every entrance. */
export function formatTick(r: TickReport): string {
  const settled = r.settled.filter((x) => x.outcome === "settled").length;
  const refusals = r.settled.filter((x) => x.outcome !== "settled");
  return `${r.at} block ${r.block}: anchor ${r.anchor}, heartbeat ${r.heartbeat.sent ? "sent" : "not sent"} (${r.heartbeat.reason}); ${r.discovered.length} new tender(s); ${settled} settled${refusals.length ? ` (${refusals.map((x) => `${x.tokenId}: ${x.outcome}`).join("; ")})` : ""}, ${r.withdrawn.length} withdrawn; safety ${r.safety.verdict}${r.safety.changed ? " (changed)" : ""}${formatMaintenanceWatch(r.maintenance)}${formatFlowsWatch(r.flows)}${formatCompletenessWatch(r.completeness)}${formatGeoWatch(r.geo)}${formatLedgerWatch(r.ledger)}${formatEnvironmentWatch(r.environment)}${formatWalkWatch(r.walk)}`;
}

/**
 * The watchers (design memo, Phase 3, section 2): what a node does without being asked and without a model —
 * keep the anchor alive, notice new tenders, finish what it committed to once the chain lets it (settle a pending
 * submission whose answer it holds, withdraw credited reward), and record a change of its safety state. Each duty
 * goes through the catalog like any caller, so it passes the same gates and leaves the same records. `tick` runs
 * every duty once; the serve loop (3b) calls it on the poll interval. Since 0.8.2 the duties include the cell's own
 * upkeep: a maintenance cycle when a layer is due or a document drifted (meditation-watch.ts), on its own pace; since
 * 0.9.0 its channels: a publication anchored, a market joined once eligible (flows-watch.ts); since 2.0.1 its completeness
 * record: the manifest kept in step and the self-assessment kept current (completeness-watch.ts); since 2.0.3 its object
 * record (ERC-8501): declared again when what the cell is changed (geo.ts).
 */
export class Watchers {
  constructor(
    readonly node: Node,
    readonly catalog: Catalog,
  ) {}

  async tick(): Promise<TickReport> {
    const node = this.node;
    const k = node.kernel;
    const cell = node.body;
    const block = await k.blockNumber();
    const now = await node.now();

    // 1. liveness: heartbeat when less than half the window is left
    const anchor = await k.aid.stateName(cell.address);
    let heartbeat: TickReport["heartbeat"] = { sent: false, reason: `anchor ${anchor}` };
    if (anchor === "ACTIVE" || anchor === "STALE") {
      const [window, lastSeen] = await Promise.all([k.aid.livenessWindow(cell.address), k.aid.lastSeen(cell.address)]);
      const left = Number(lastSeen) + window - now;
      if (anchor === "STALE" || left < window / 2) {
        const r = await this.catalog.invoke(node, "aid_heartbeat", { jobId: `heartbeat:${Math.floor(now / Math.max(60, Math.floor(window / 2)))}` }, WATCHER_CALLER);
        heartbeat = r.ok ? { sent: true, reason: `${left} s of ${window} s left` } : { sent: false, reason: `${r.gate}: ${r.reason}` };
      } else heartbeat = { sent: false, reason: `${left} s of ${window} s left` };
    }

    // 2. discovery: open tenders not seen before are recorded as facts for the runner (3c) and reported
    const discovered: string[] = [];
    const list = await this.catalog.invoke(node, "tender_list", {}, WATCHER_CALLER);
    if (list.ok) {
      for (const t of (list.output as { tenders: { tokenId: string; demander: string; rewardWei: string }[] }).tenders) {
        if (t.demander.toLowerCase() === cell.address.toLowerCase()) continue;
        const key = `watch.tender.${t.tokenId}`;
        if (k.fact(key) === undefined) {
          k.setFact(key, { seenAt: now, block, rewardWei: t.rewardWei, demander: t.demander });
          k.store.journal("tender-discovered", { tokenId: t.tokenId, demander: t.demander, rewardWei: t.rewardWei, block });
          discovered.push(t.tokenId);
        }
      }
    }

    // 3. completion: a pending submission of the cell whose answer a skill run holds is settled; credited reward is withdrawn
    const settled: TickReport["settled"] = [];
    const withdrawn: TickReport["withdrawn"] = [];
    const jobs = k.store.jobs(null, 1000);
    const runs = jobs.filter((j) => j.kind === "skill-run" && j.status === "done");
    const settleRefusals = k.store.decisions({ capability: "tender_settle", verdict: "refused", limit: 500 });
    for (const job of jobs.filter((j) => j.kind === "tender" && j.status === "done")) {
      const result = job.result as { tokenId?: string; submissionId?: string } | null;
      if (!result?.tokenId || result.submissionId === undefined) continue;
      const tokenId = BigInt(result.tokenId);
      const sub = await k.tenders.submissionOf(tokenId, BigInt(result.submissionId)).catch(() => null);
      if (!sub) continue;
      // a settlement the chain refused for good — the verifier holds another answer than this submission's — is not
      // asked again every tick; the refusal stands in the decisions, and the tender's credit (none) is still watched
      if (sub.status === 0 && settleRefusals.some((d) => d.jobId === `${job.id}:settle` && settlementDead(d))) continue;
      if (sub.status === 0) {
        const run = runs.find((r) => (r.result as { resultHash?: string } | null)?.resultHash?.toLowerCase() === sub.resultHash.toLowerCase());
        const answer = (run?.result as { answer?: string } | null)?.answer;
        if (!answer) continue;
        const r = await this.catalog.invoke(node, "tender_settle", { tokenId: result.tokenId, submissionId: result.submissionId, answer, jobId: `${job.id}:settle` }, WATCHER_CALLER);
        settled.push({ tokenId: result.tokenId, submissionId: result.submissionId, outcome: r.ok ? "settled" : `${r.gate}: ${r.reason}` });
      }
      const credit = await k.tenders.creditOf(tokenId, cell.address);
      if (credit > 0n) {
        const r = await this.catalog.invoke(node, "credit_withdraw", { tokenId: result.tokenId, jobId: `${job.id}:withdraw:${credit}` }, WATCHER_CALLER);
        withdrawn.push({ tokenId: result.tokenId, outcome: r.ok ? `withdrew ${credit} wei` : `${r.gate}: ${r.reason}` });
      }
    }

    // 4. safety: a change of verdict is journaled (the decision records show what it stopped)
    const status = await cell.status();
    const last = k.fact<{ verdict: string }>("watch.safety");
    const changed = !last || last.verdict !== status.verdictName;
    if (changed) {
      k.setFact("watch.safety", { verdict: status.verdictName, reasons: status.reasonNames, at: now });
      k.store.journal("safety-changed", { from: last?.verdict ?? null, to: status.verdictName, reasons: status.reasonNames, restrictions: status.restrictions, block });
    }

    // 5. upkeep: a maintenance cycle when a required layer is due or a document drifted, bounded by pace, cooldown and budget
    let maintenance: MaintenanceWatch;
    try {
      maintenance = await maintenanceTick(node, this.catalog, WATCHER_CALLER);
    } catch (e) {
      maintenance = { checked: true, action: "refused", reason: `the maintenance watcher failed: ${(e as Error).message}`, due: [], drift: [], nextCheckAt: null };
      k.store.journal("maintenance-watch", { action: "failed", reason: (e as Error).message });
    }

    // 6. channels: a publication not anchored is anchored, a market not joined is joined once eligible (one act a tick, on its pace)
    let flows: FlowsWatch;
    try {
      flows = await flowsTick(node, this.catalog, WATCHER_CALLER);
    } catch (e) {
      flows = { checked: true, action: "refused", reason: `the flows watcher failed: ${(e as Error).message}`, nextCheckAt: null };
      k.store.journal("flows-watch", { action: "failed", reason: (e as Error).message });
    }

    // 7. completeness: the manifest kept in step with the cell, the statements that stopped standing issued again (one act a tick, on its pace)
    let completeness: CompletenessWatch;
    try {
      completeness = await completenessTick(node, this.catalog, WATCHER_CALLER);
    } catch (e) {
      completeness = { checked: true, action: "refused", reason: `the completeness watcher failed: ${(e as Error).message}`, nextCheckAt: null };
      k.store.journal("completeness-watch", { action: "failed", reason: (e as Error).message });
    }

    // 8. the object record (ERC-8501): declared again when what the cell is changed (on its pace)
    let geo: GeoWatch;
    try {
      geo = await geoTick(node, this.catalog, WATCHER_CALLER);
    } catch (e) {
      geo = { checked: true, action: "refused", reason: `the geo watcher failed: ${(e as Error).message}`, nextCheckAt: null };
      k.store.journal("geo-watch", { action: "failed", reason: (e as Error).message });
    }

    // 9. the books (ERC-8548): the first ended period without a close is closed by the operator through the account
    let ledger: LedgerWatch = { action: "none", period: null, reason: "" };
    try {
      const period = await ledgerDue(node);
      if (period !== null) {
        const r = await this.catalog.invoke(node, "ledger_close", { period }, WATCHER_CALLER);
        ledger = r.ok ? { action: "closed", period, reason: `close hash ${String((r.output as { closeHash: string }).closeHash).slice(0, 10)}…` } : { action: "refused", period, reason: `${r.gate}: ${r.reason}` };
      }
    } catch (e) {
      ledger = { action: "refused", period: null, reason: `the ledger watcher failed: ${(e as Error).message}` };
      k.store.journal("ledger-watch", { action: "failed", reason: (e as Error).message });
    }

    // 10. the entry (ERC-8584): published once the node has a public URL, updated when the served descriptor changed (on its pace)
    let environment: EnvironmentWatch = { action: "none", reason: "" };
    try {
      environment = await this.environmentTick(now);
    } catch (e) {
      environment = { action: "refused", reason: `the environment watcher failed: ${(e as Error).message}` };
      k.store.journal("environment-watch", { action: "failed", reason: (e as Error).message });
    }

    // 11. the wake (ERC-8584): a walk with nothing in hand, on its pace; a tick that carries work records an assigned task; a stopped cell rests
    let walkReport: WalkWatch;
    try {
      const busy = k.store.countJobs("tender", ["accepted", "running"]) > 0 || settled.length > 0 || discovered.length > 0;
      const stopped = status.verdictName !== "Satisfied";
      walkReport = await walkTick(node, { busy, stopped });
    } catch (e) {
      walkReport = { checked: true, wake: "none", action: "refused", reason: `the walker failed: ${(e as Error).message}`, nextCheckAt: null };
      k.store.journal("walk", { action: "failed", reason: (e as Error).message });
    }

    return { at: new Date().toISOString(), block, heartbeat, discovered, settled, withdrawn, safety: { verdict: status.verdictName, reasons: status.reasonNames, changed }, anchor, maintenance, flows, completeness, geo, ledger, environment, walk: walkReport };
  }

  /** The entry kept in step with the environment the node serves: one act when the resolver holds none or the digest or URL moved; nothing when in step, off, or without a public URL. */
  private async environmentTick(now: number): Promise<EnvironmentWatch> {
    const node = this.node;
    const k = node.kernel;
    const cfg = node.config.environment;
    if (!k.environments.available || !cfg.auto || !node.cell) return { action: "none", reason: "" };
    if (!environmentBaseUrl(node)) return { action: "none", reason: "" };
    const paced = k.fact<{ nextCheckAt: number }>(ENVIRONMENT_WATCH_FACT);
    if (paced && now < paced.nextCheckAt) return { action: "none", reason: "" };
    k.setFact(ENVIRONMENT_WATCH_FACT, { checkedAt: now, nextCheckAt: now + cfg.checkEverySeconds });
    const built = await cellEnvironment(node, true);
    const entry = await k.environments.resolve(environmentId(node));
    if (entry.status === EntryStatus.RETIRED) return { action: "none", reason: "" };
    if (entry.status !== EntryStatus.UNSET && (entry.controller.toLowerCase() !== node.body.address.toLowerCase() || (entry.descriptorDigest.toLowerCase() === built.descriptorDigest.toLowerCase() && entry.descriptorURI === built.descriptorURI))) return { action: "none", reason: "" };
    const r = await this.catalog.invoke(node, "environment_publish", { jobId: `environment:${built.descriptorDigest.slice(2, 18)}:v${entry.version}` }, WATCHER_CALLER);
    if (!r.ok) {
      k.store.journal("environment-watch", { action: "refused", gate: r.gate, reason: r.reason });
      return { action: "refused", reason: `${r.gate}: ${r.reason}` };
    }
    const out = r.output as { action: string; version: number };
    return { action: "published", reason: `${out.action} v${out.version}` };
  }
}

