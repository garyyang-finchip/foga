import { getAddress } from "ethers";
import { computeEconomics, ethOf, type DeclaredCost, type EconomicsInput, type EconomicsReport, type InferenceModelInput, type ReplenishmentExecution, type ReplenishmentRules } from "../core/economics.js";
import type { ActStep } from "../tools/types.js";
import { COMPLETENESS_FACTS, keepDocument, type UnitFact } from "./completeness.js";
import { latestCloseReference, streamFact } from "./ledger.js";
import { meteredRequests, priceOf, seriesFacts, type MeteredRequest } from "./inference.js";
import { modelIdentity, publicModelName } from "./model/identity.js";
import type { Node } from "./node.js";
import { ROLE } from "./node.js";

/**
 * The economics report in the node (docs/economics.md): the inputs read off the cell's store, its configuration and the
 * chain, the report computed by src/core/economics.ts and kept at documents/completeness/economics.json; and the
 * replenishment path — the owner, as the cell's fiduciary, turns the cell's own income into the next period's gas,
 * inference and hosting by the rules its configuration declares, through economics_replenish alone, every execution kept.
 */
export const ECONOMICS_FACTS = { replenishments: "economics.replenishments" } as const;
export const ECONOMICS_FILE = "economics.json";

export function replenishments(node: { store: Node["store"] }): ReplenishmentExecution[] {
  return node.store.getFact<ReplenishmentExecution[]>(ECONOMICS_FACTS.replenishments) ?? [];
}

export function replenishmentRules(node: Node): ReplenishmentRules | null {
  const r = node.config.economics.replenishment;
  if (!r) return null;
  return { ...(r.gas ? { gas: { floorWei: r.gas.floorWei, targetWei: r.gas.targetWei, maxPerDayWei: r.gas.maxPerDayWei } } : {}), inference: r.inference, hosting: r.hosting };
}

/** The window of the report: the configured days back from the chain's clock, never before the unit was registered (when it was). */
export async function economicsWindow(node: Node, asOf?: number): Promise<{ from: number; to: number; days: number }> {
  const to = asOf ?? (await node.now());
  const days = node.config.economics.windowDays;
  const registeredAt = node.store.getFact<UnitFact>(COMPLETENESS_FACTS.unit)?.registeredAt;
  const from = Math.min(to, Math.max(to - days * 86_400, registeredAt ?? 0));
  return { from, to, days: Math.max(1, Math.ceil((to - from) / 86_400)) };
}

/** The metered requests of one model in a window, tallied for the report. */
export function tallyModel(requests: MeteredRequest[], s: { key: string; provider: string; model: string; supply: "self" | "relay"; seriesId: string }, price: InferenceModelInput["price"]): InferenceModelInput {
  const mine = requests.filter((r) => r.seriesKey === s.key);
  const settled = mine.filter((r) => r.phase === "settled");
  const reported = settled.filter((r) => r.reportedBy !== null);
  const usage = reported.reduce((a, r) => ({ input: a.input + BigInt(r.usage?.[0] ?? "0"), output: a.output + BigInt(r.usage?.[1] ?? "0") }), { input: 0n, output: 0n });
  const released = mine.filter((r) => r.phase === "released");
  return {
    key: s.key,
    provider: s.provider,
    model: s.model,
    supply: s.supply,
    seriesId: s.seriesId,
    settled: settled.length,
    reported: reported.length,
    providerErrors: settled.filter((r) => r.outcome === "provider-error").length,
    unreported: released.filter((r) => r.error === "usage not reported").length,
    interrupted: released.filter((r) => r.error !== "usage not reported").length,
    usage: { input: usage.input.toString(), output: usage.output.toString() },
    unitsDeducted: settled.reduce((a, r) => a + BigInt(r.settlement?.deducted ?? "0"), 0n).toString(),
    price,
  };
}

/** What the report is computed from: the store's settlements, operations, receipts and journal; the configuration; two balances. */
export async function economicsInput(node: Node, o: { asOf?: number } = {}): Promise<EconomicsInput> {
  const cfg = node.config;
  const k = node.kernel;
  const window = await economicsWindow(node, o.asOf);
  const sinceIso = new Date(window.from * 1000).toISOString();
  const jobs = node.store.jobs(null, 100_000).filter((j) => j.status === "done" && j.updatedAt >= sinceIso);
  const paid = jobs.filter((j) => j.kind === "tender-settle" && BigInt((j.result as { paidWei?: string } | null)?.paidWei ?? "0") > 0n).map((j) => ({ tokenId: String((j.result as { tokenId?: string }).tokenId ?? ""), amountWei: String((j.result as { paidWei: string }).paidWei), at: j.updatedAt }));
  const withdrawn = jobs.filter((j) => j.kind === "withdraw" && BigInt((j.result as { withdrawnWei?: string } | null)?.withdrawnWei ?? "0") > 0n).map((j) => ({ tokenId: String((j.result as { tokenId?: string }).tokenId ?? ""), amountWei: String((j.result as { withdrawnWei: string }).withdrawnWei), at: j.updatedAt }));
  const books = node.store.budgetBooks(ROLE.operator, sinceIso);
  const operations = node.store.all().filter((op) => op.signer === ROLE.operator && op.updatedAt >= sinceIso && (op.status === "confirmed" || op.status === "failed") && op.gasCostWei !== null).length;
  const requests = meteredRequests(node.store).filter((r) => r.openedAt >= sinceIso);
  const series = seriesFacts(node);
  // each series under its public name (the drill by name, an endpoint's model by its label, any other withheld)
  const models = series.map((s) => {
    const t = tallyModel(requests, s, priceOf(node, s.provider, s.model));
    const name = publicModelName(s.provider, s.model, s.seriesId);
    const [provider, ...rest] = name.split("/");
    return { ...t, key: name, provider, model: rest.join("/") };
  });
  // the runner's model calls in the window, from its journal: a call made without a request on the ledger was not metered
  const ticks = node.store.journalEntries().filter((e) => e.event === "runner-tick" && e.at >= sinceIso);
  const total = ticks.reduce((a, e) => a + Number((e.detail as { modelCalls?: number } | null)?.modelCalls ?? 0), 0);
  const meteredCalls = ticks.reduce((a, e) => a + Number(((e.detail as { inference?: { requests?: unknown[] } } | null)?.inference?.requests ?? []).length), 0);
  const probes = requests.filter((r) => r.label.startsWith("probe:")).length;
  const [accountWei, operatorWei] = await Promise.all([k.balance(node.body.address), k.balance(cfg.identity.operator)]);
  const rpcHost = (() => {
    try {
      return new URL(node.rpc).host;
    } catch {
      return "the configured endpoint";
    }
  })();
  const dependencies = [{ resource: "the chain's RPC endpoint", supplier: rpcHost }];
  // the model the cell thinks with is a dependency, and its own matter: the report says there is one, not which
  if (cfg.runtime.model.provider !== "stub") dependencies.push({ resource: "the model", supplier: "the cell's own model endpoint (undisclosed)" });
  const identity = modelIdentity(node);
  return {
    cell: { name: cfg.name, account: getAddress(node.body.address), operator: getAddress(cfg.identity.operator), chainId: node.chainId },
    window,
    revenue: { paid, withdrawn },
    gas: { wei: books.gasWei.toString(), operations },
    inference: { metered: series.length > 0, runner: { provider: identity.provider, model: identity.model }, calls: { total: total + probes, metered: meteredCalls + probes }, models },
    declared: cfg.economics.costs as Partial<Record<string, DeclaredCost>>,
    rates: cfg.economics.rates,
    replenishment: { rules: replenishmentRules(node), executions: replenishments(node).filter((x) => x.at >= sinceIso) },
    balances: { accountWei: accountWei.toString(), operatorWei: operatorWei.toString() },
    dependencies,
  };
}

export async function economicsReport(node: Node, o: { asOf?: number } = {}): Promise<EconomicsReport> {
  const report = computeEconomics(await economicsInput(node, o));
  // the close of the cell's books it rests on (ERC-8548, D5), when the cell keeps them
  if (!node.kernel.books.available) return report;
  const stream = streamFact(node);
  const reference = latestCloseReference(node);
  const note = !stream
    ? "the cell keeps no books yet (foga cell extend --covenants 8548 opens them)"
    : reference
      ? "the latest close of the cell's books: its journal recomputes it, and the figures above are the window's, not the period's"
      : `the books are open (stream ${stream.streamId}); no period has been closed yet`;
  return { ...report, books: { reference, note } };
}

/** Compute the report and keep it where the node serves it (/documents/completeness/economics.json); its locator. */
export async function keepEconomicsReport(node: Node, o: { asOf?: number } = {}): Promise<{ report: EconomicsReport; uri: string }> {
  const report = await economicsReport(node, o);
  return { report, uri: keepDocument(node, ECONOMICS_FILE, report) };
}

// ------------------------------------------------------------------------------------------------ the replenishment path

export interface ReplenishPlan {
  resource: "gas" | "inference" | "hosting";
  amountWei: bigint;
  /** The rule the amount follows, in words (kept with the execution). */
  rule: string;
  /** Why nothing is due, when nothing is. */
  refusal: string | null;
  /** How the value moves: through the account to the operator, or by the account's sweep to its owner. */
  route: "execute" | "sweep";
  to: string;
}

const DAY_MS = 86_400_000;

/**
 * What the declared path allows now for one resource: the gas, when the operator is below the floor, up to the target, at
 * most the day's maximum less what was replenished in the last 24 hours; the inference, the priced receipts of the window
 * less what was reimbursed for them; the hosting, the declared hosting cost of the window less what was reimbursed for it.
 * Every amount is bounded by the cell's own income in the window not yet used for replenishment: the path spends income,
 * never the capital the owner put in (that would be support, not replenishment).
 */
export async function replenishPlan(node: Node, resource: ReplenishPlan["resource"], requested?: bigint): Promise<ReplenishPlan> {
  const rules = replenishmentRules(node);
  const cfg = node.config;
  const oneKey = getAddress(cfg.identity.owner) === getAddress(cfg.identity.operator);
  const base = { resource, amountWei: 0n, route: (resource === "gas" && !oneKey ? "execute" : "sweep") as ReplenishPlan["route"], to: resource === "gas" ? getAddress(cfg.identity.operator) : getAddress(cfg.identity.owner) };
  const refuse = (refusal: string, rule = ""): ReplenishPlan => ({ ...base, rule, refusal });
  if (!rules) return refuse("no replenishment path is declared (economics.replenishment): the owner funds the cell at its discretion, which is not a path");
  const report = await economicsReport(node);
  const income = BigInt(report.replenishment.incomeLeftWei);
  const window = report.window;
  const since = (ms: number) => replenishments(node).filter((x) => x.resource === resource && Date.parse(x.at) >= ms);
  let due = 0n;
  let rule = "";
  if (resource === "gas") {
    if (!rules.gas) return refuse("the declared path has no rule for the operator's gas (economics.replenishment.gas)");
    const balance = await node.kernel.balance(cfg.identity.operator);
    const floor = BigInt(rules.gas.floorWei);
    const target = BigInt(rules.gas.targetWei);
    const dayMax = BigInt(rules.gas.maxPerDayWei);
    const today = since(Date.now() - DAY_MS).reduce((a, x) => a + BigInt(x.amountWei), 0n);
    rule = `the operator holds ${ethOf(balance)} ETH (floor ${ethOf(floor)}, target ${ethOf(target)}); ${ethOf(today)} of ${ethOf(dayMax)} ETH replenished in the last 24 hours`;
    if (balance >= floor) return refuse(`the operator holds ${ethOf(balance)} ETH, not below the floor of ${ethOf(floor)} ETH: nothing is due`, rule);
    due = target - balance;
    if (today + due > dayMax) due = dayMax > today ? dayMax - today : 0n;
    if (due === 0n) return refuse(`the day's maximum of ${ethOf(dayMax)} ETH is replenished already`, rule);
  } else if (resource === "inference") {
    if (!rules.inference) return refuse("the declared path does not reimburse the supplier's bill (economics.replenishment.inference)");
    const line = report.known.costs.find((l) => l.class === "inference")!;
    const bill = line.amount !== null ? toWei(line.amount) : line.knownPart ? toWei(line.knownPart) : 0n;
    const reimbursed = replenishments(node).filter((x) => x.resource === "inference" && Date.parse(x.at) >= window.from * 1000).reduce((a, x) => a + BigInt(x.amountWei), 0n);
    rule = `the priced receipts of the window come to ${ethOf(bill)} ETH; ${ethOf(reimbursed)} ETH reimbursed for them already`;
    due = bill > reimbursed ? bill - reimbursed : 0n;
    if (due === 0n) return refuse(`nothing to reimburse: ${rule}`, rule);
  } else {
    if (!rules.hosting) return refuse("the declared path does not reimburse the host (economics.replenishment.hosting)");
    const line = report.known.costs.find((l) => l.class === "compute-and-hosting")!;
    if (line.status !== "declared" || line.amount === null) return refuse(`the hosting cost is ${line.status}: the path reimburses a declared cost alone (economics.costs.compute-and-hosting, priced in ETH)`);
    if (line.paidBy === "account") return refuse("the hosting is declared as paid by the account: there is nothing to reimburse");
    const cost = toWei(line.amount);
    const reimbursed = replenishments(node).filter((x) => x.resource === "hosting" && Date.parse(x.at) >= window.from * 1000).reduce((a, x) => a + BigInt(x.amountWei), 0n);
    rule = `the declared hosting cost of the window is ${ethOf(cost)} ETH; ${ethOf(reimbursed)} ETH reimbursed for it already`;
    due = cost > reimbursed ? cost - reimbursed : 0n;
    if (due === 0n) return refuse(`nothing to reimburse: ${rule}`, rule);
  }
  if (requested !== undefined && requested < due) due = requested;
  if (income === 0n) return refuse(`the cell has no income left in the window to replenish from (income ${report.known.revenue.total} ETH, ${ethOf(BigInt(report.replenishment.incomeUsedWei))} ETH used): the path spends the cell's own income alone`, rule);
  if (due > income) {
    rule += `; bounded by the income left, ${ethOf(income)} ETH`;
    due = income;
  }
  const balance = await node.kernel.balance(node.body.address);
  if (due > balance) return refuse(`the account holds ${ethOf(balance)} ETH, less than the ${ethOf(due)} ETH due`, rule);
  return { ...base, amountWei: due, rule, refusal: null };
}

/** An ETH decimal as wei (at most 18 decimals). */
export function toWei(eth: string): bigint {
  const negative = eth.startsWith("-");
  const [whole, fraction = ""] = eth.replace("-", "").split(".");
  const v = BigInt(whole || "0") * 10n ** 18n + BigInt(fraction.slice(0, 18).padEnd(18, "0"));
  return negative ? -v : v;
}

/** The owner's step: through the account to the operator (a separated cell), or the account's sweep to its owner (the owner's own bill; a one-key cell's operator). */
export function replenishStep(node: Node, plan: ReplenishPlan): ActStep {
  const cell = node.body;
  if (plan.route === "execute") return { name: "replenish", kind: "plain", by: "owner", route: "execute", build: () => ({ target: plan.to, value: plan.amountWei, data: "0x", label: `pay the operator ${ethOf(plan.amountWei)} ETH from the account (${plan.resource})` }) };
  return { name: "replenish", kind: "plain", by: "owner", route: "direct", build: () => ({ target: cell.address, value: 0n, data: cell.iface.encodeFunctionData("sweep", ["0x0000000000000000000000000000000000000000", plan.amountWei]), label: `sweep(${ethOf(plan.amountWei)} ETH to the owner ${plan.to}, ${plan.resource})` }) };
}

export function recordReplenishment(node: { store: Node["store"] }, plan: ReplenishPlan, txHash: string): ReplenishmentExecution {
  const x: ReplenishmentExecution = { resource: plan.resource, amountWei: plan.amountWei.toString(), txHash, at: new Date().toISOString(), rule: plan.rule };
  node.store.setFact(ECONOMICS_FACTS.replenishments, [...replenishments(node), x]);
  node.store.journal("replenished", { ...x });
  return x;
}
