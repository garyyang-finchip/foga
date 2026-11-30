import { SCOPES } from "../core/accf.js";
import { DAY } from "../core/completeness.js";
import type { Catalog } from "../tools/catalog.js";
import type { Caller } from "../tools/types.js";
import { COMPLETENESS_FACTS, assessmentPlan, evaluateSelf, formatEvaluation, reconcilePlan, unitIdOf } from "./completeness.js";
import type { Node } from "./node.js";

/**
 * The completeness watcher (ERC-8523, 2.0.1; docs/completeness.md, "What the node does on its own"): on its pace it keeps the
 * cell's record true and its self-assessment current, one act a tick. First the manifest: when an entry the cell would
 * commit now differs from the one the registry holds (a model, program, skill, binding, scope or budget change made outside
 * an act that already committed it), the operator records an upgrade transition through the account, under the account's
 * grant — the statements that
 * depended on the change stop applying there and then. Then the statements: those that no longer apply, near their end, or
 * whose result changed are issued again through the account. Nothing to do is nothing sent, and the self view is read
 * and kept for the card. Each act is `accf_reconcile` or `accf_assess` through the catalog, as the caller `watcher`.
 */
export interface CompletenessWatch {
  checked: boolean;
  action: "none" | "skipped" | "reconciled" | "assessed" | "pending" | "refused";
  reason: string;
  nextCheckAt: number | null;
}

interface WatchFact {
  checkedAt: number;
  nextCheckAt: number;
  lastAction?: string;
}

const none = (reason: string): CompletenessWatch => ({ checked: false, action: "none", reason, nextCheckAt: null });

export async function completenessTick(node: Node, catalog: Catalog, caller: Caller, now = Math.floor(Date.now() / 1000)): Promise<CompletenessWatch> {
  const k = node.kernel;
  const cfg = node.config.completeness;
  if (!k.completeness.available) return none("this world has no ERC-8523 registries");
  if (!cfg.auto) return none("completeness.auto is off");
  if (!node.cell) return none("the cell has not been born");
  const paced = k.fact<WatchFact>(COMPLETENESS_FACTS.watch);
  if (paced && now < paced.nextCheckAt) return { ...none(`next check at ${new Date(paced.nextCheckAt * 1000).toISOString()}`), nextCheckAt: paced.nextCheckAt };
  const nextCheckAt = now + cfg.checkEverySeconds;
  const settle = (action: CompletenessWatch["action"], reason: string): CompletenessWatch => {
    k.setFact(COMPLETENESS_FACTS.watch, { checkedAt: now, nextCheckAt, lastAction: `${action}: ${reason}` } satisfies WatchFact);
    if (action !== "skipped") k.store.journal("completeness-watch", { action, reason });
    return { checked: true, action, reason, nextCheckAt };
  };
  const unitId = unitIdOf(node);
  if (!unitId) return settle("skipped", "the cell has no ERC-8523 unit (foga cell extend --covenants 8523, or foga cell owner accf_register)");
  const unit = await k.completeness.unitOf(unitId);
  if (unit.stateName === "retired") return settle("skipped", "the unit is retired");
  const g = await k.completeness.operatorOf(unitId, node.cell.address);
  const clock = await k.completeness.clock();
  const grantNote = g.scopes === 0n || g.validUntil < clock ? "the account's ERC-8523 grant is missing or ended (foga cell owner accf_register renews it)" : g.validUntil < clock + Math.floor((cfg.grantDays * DAY) / 5) ? `the account's grant ends at ${new Date(g.validUntil * 1000).toISOString()} (foga cell owner accf_register renews it)` : "";

  // 1. the manifest in step with the cell
  const rp = await reconcilePlan(node, { persist: false });
  if (rp) {
    if ((g.scopes & SCOPES.manifest) === 0n || g.validUntil < clock) return settle("refused", `the manifest changed (${rp.changed.join(", ")}) but ${grantNote}`);
    const r = await catalog.invoke(node, "accf_reconcile", { reason: `the cell's configuration changed: ${rp.changed.join(", ")}` }, caller, { mode: "act" });
    if (r.ok) return settle("reconciled", `${rp.changed.join(", ")} committed (manifest v${(r.output as { manifestVersion: number }).manifestVersion}); ${(r.output as { reopened: string[] }).reopened.length} requirement(s) to assess again`);
    if (r.gate === "pending") return settle("pending", r.reason);
    return settle("refused", `reconcile: ${r.gate}: ${r.reason}`);
  }

  // 2. the statements that do not stand any more
  const ap = await assessmentPlan(node, { persist: false });
  if (ap.issue.length) {
    const r = await catalog.invoke(node, "accf_assess", {}, caller, { mode: "act" });
    if (r.ok) {
      const out = r.output as { issued: unknown[]; self: Parameters<typeof formatEvaluation>[0] | null };
      return settle("assessed", `${out.issued.length} statement(s) issued${out.self ? `; self view ${formatEvaluation(out.self)}` : ""}${grantNote ? `; ${grantNote}` : ""}`);
    }
    if (r.gate === "pending") return settle("pending", r.reason);
    return settle("refused", `assess: ${r.gate}: ${r.reason}`);
  }

  // 3. nothing to do: the self view, read and kept for the card
  const self = await evaluateSelf(node);
  return settle("skipped", `the manifest is in step and every statement stands${self ? `; self view ${formatEvaluation(self)}` : ""}${grantNote ? `; ${grantNote}` : ""}`);
}

/** The watcher's words in a tick line: nothing between checks, one clause when it checked and did something. */
export function formatCompletenessWatch(c: CompletenessWatch): string {
  if (!c.checked || c.action === "skipped") return "";
  return `; completeness ${c.action}: ${c.reason}`;
}
