import { COST_CLASSES, assessEconomic, type EconomicFigures } from "./accf.js";

/**
 * The cell's economics report (docs/economics.md; the design memo's D6): what the cell earned and spent over a declared
 * window, computed from its own store and the chain, in three layers kept apart —
 *   1. the known revenue and costs, item by item, each with where it comes from: ERC-8414 rewards settled to the account
 *      (paid at settlement, or credited and withdrawn — each counted once), the gas the operator paid (measured), the
 *      inference the cell's ERC-8506 receipts record, priced at the prices the configuration declares (usage, then the
 *      owner's price for the model, kept private, then the declared rate into the accounting unit), and the costs the
 *      owner declares;
 *   2. the coverage: which cost classes are in, which are zero and why, which are unknown — a cost not declared is
 *      unknown, never zero (ERC-8523 section 5.5), and a resource used for free is disclosed with its supplier;
 *   3. the conclusion: a full-cost surplus only when the cost basis is complete; otherwise the surplus, the solvency and
 *      whatever they depend on are undetermined, and the known net cash flow is shown as what it is.
 * Units a cell issued to itself and consumed are an internal measure of consumption: no revenue, and no cost by themselves.
 * Pure functions over plain inputs: the node (src/node/economics.ts) gathers them.
 */
export const ECONOMICS_SCHEMA = "foga.economics/1";
export type CostClass = (typeof COST_CLASSES)[number];
/** The classes an owner declares (the program observes the network fees and prices the inference itself). */
export const DECLARED_CLASSES = ["compute-and-hosting", "labor", "depreciation", "obligations", "maintenance"] as const;
export type DeclaredClass = (typeof DECLARED_CLASSES)[number];

const SCALE = 10n ** 18n;

/** A non-negative decimal string as an 18-decimal fixed-point integer (more decimals are truncated). */
export function toFixed18(text: string): bigint {
  if (!/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(text)) throw new Error(`not a non-negative decimal: ${text}`);
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * SCALE + BigInt(fraction.slice(0, 18).padEnd(18, "0"));
}

/** An 18-decimal fixed-point integer as a decimal string, trailing zeros trimmed (negative values keep their sign). */
export function fromFixed18(value: bigint, decimals = 18): string {
  const sign = value < 0n ? "-" : "";
  const abs = value < 0n ? -value : value;
  const whole = abs / SCALE;
  const fraction = String(abs % SCALE).padStart(18, "0").slice(0, decimals).replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** Wei as an ETH decimal (18 decimals, trimmed). */
export const ethOf = (wei: bigint) => fromFixed18(wei);
/** An amount as the ERC-8523 figures write it: at most six decimals, truncated. */
export const accf6 = (fixed: bigint) => fromFixed18(fixed, 6) || "0";

export interface Rate {
  eth: string;
  source: string;
  asOf: string;
}

export type DeclaredCost = { amount: string; currency: string; period: "day" | "month" | "year"; basis: string; paidBy: "owner" | "account" } | { zero: string };

export interface DeclaredPriceInput {
  currency: string;
  perMillion: { input: string; output: string };
  source: string;
  asOf: string;
}

export interface InferenceModelInput {
  key: string;
  provider: string;
  model: string;
  supply: "self" | "relay";
  seriesId: string;
  /** Requests settled with a receipt. */
  settled: number;
  /** Of the settled, those whose usage was reported (zero included). */
  reported: number;
  /** Of the settled, those claimed as a provider error (charged nothing by the terms). */
  providerErrors: number;
  /** Requests released because the supplier reported no usage: their cost is unknown. */
  unreported: number;
  /** Requests released because the node stopped mid-request: whether the model ran, and at what cost, is unknown. */
  interrupted: number;
  usage: { input: string; output: string };
  unitsDeducted: string;
  price: DeclaredPriceInput | null;
}

export interface ReplenishmentRules {
  gas?: { floorWei: string; targetWei: string; maxPerDayWei: string };
  inference: boolean;
  hosting: boolean;
}

export interface ReplenishmentExecution {
  resource: "gas" | "inference" | "hosting";
  amountWei: string;
  txHash: string;
  at: string;
  rule: string;
}

export interface EconomicsInput {
  cell: { name: string; account: string; operator: string; chainId: number };
  window: { from: number; to: number; days: number };
  revenue: { paid: { tokenId: string; amountWei: string; at: string }[]; withdrawn: { tokenId: string; amountWei: string; at: string }[] };
  gas: { wei: string; operations: number };
  inference: {
    /** Whether the cell meters (holds a series): when it does not, the runner's model calls are counted from its journal only. */
    metered: boolean;
    runner: { provider: string; model: string | null };
    /** Model calls the runner journaled in the window, and how many of them were metered requests. */
    calls: { total: number; metered: number };
    models: InferenceModelInput[];
  };
  declared: Partial<Record<DeclaredClass, DeclaredCost>>;
  rates: Record<string, Rate>;
  replenishment: { rules: ReplenishmentRules | null; executions: ReplenishmentExecution[] };
  balances: { accountWei: string; operatorWei: string };
  /** Resources the cell depends on that carry no declared cost (the RPC endpoint, say): disclosed, not costed. */
  dependencies: { resource: string; supplier: string }[];
}

export type CostStatus = "measured" | "priced" | "declared" | "zero" | "unknown";

export interface CostLine {
  class: CostClass;
  status: CostStatus;
  /** In ETH; null when unknown. */
  amount: string | null;
  basis: string;
  /** A known part of a class whose whole is unknown (priced receipts beside unreported requests, say). */
  knownPart?: string;
  /** Who paid it, for a declared cost: the owner from its own funds, or the account. */
  paidBy?: "owner" | "account" | "operator";
}

/** A model's line as the report shows it: what it cost, never the price it was priced at or where that price was read (2.1.1). */
export interface ModelReport extends Omit<InferenceModelInput, "price"> {
  /** Whether a price was declared for it (the drill needs none). */
  priced: boolean;
  /** `amount` the whole cost in ETH (null when unknown); `known` the part priced from the reported requests (null when nothing could be priced). */
  cost: { status: CostStatus; amount: string | null; known: string | null; currency: string | null; inCurrency: string | null; rate: Rate | null; basis: string };
}

export interface EconomicsReport {
  schema: typeof ECONOMICS_SCHEMA;
  cell: EconomicsInput["cell"];
  window: { from: number; to: number; days: number; fromIso: string; toIso: string };
  accountingUnit: "ETH";
  known: {
    revenue: { total: string; paid: string; withdrawn: string; items: number; basis: string };
    costs: CostLine[];
  };
  coverage: {
    complete: boolean;
    included: CostClass[];
    zero: { class: CostClass; reason: string }[];
    unknown: { class: CostClass; why: string }[];
    dependencies: { resource: string; supplier: string }[];
  };
  conclusion: {
    knownCost: string;
    knownNetCashFlow: string;
    fullCost: string | null;
    surplus: string | null;
    surplusResult: string;
    surplusLabel: string;
    solvencyResult: string;
    replenishmentResult: string;
    statement: string;
  };
  inference: { metered: boolean; calls: { total: number; metered: number }; models: ModelReport[]; note: string };
  replenishment: { path: string; executor: string; covers: string[]; gaps: string[]; executions: ReplenishmentExecution[]; incomeUsedWei: string; incomeLeftWei: string };
  figures: EconomicFigures;
  /**
   * 3.0.0 (ERC-8548, D5): the close of the cell's books the report rests on, cited with what makes it unambiguous — the chain,
   * the registry, the unit, the stream, the period and its version, the policy and the ERC's revision; null when the cell
   * keeps no books or has closed no period yet. The report's window and the close's period need not coincide: the close is
   * the last one the cell's operator made.
   */
  books?: { reference: Record<string, unknown> | null; note: string } | null;
}

const PERIOD_DAYS = { day: 1, month: 30, year: 365 } as const;
const iso = (s: number) => new Date(s * 1000).toISOString();

/** An amount in a currency as ETH, by the declared rate (ETH is itself); null when no rate is declared for the currency. */
export function inEth(amount: bigint, currency: string, rates: Record<string, Rate>): { eth: bigint; rate: Rate | null } | null {
  if (currency.toUpperCase() === "ETH") return { eth: amount, rate: null };
  const r = rates[currency] ?? rates[currency.toUpperCase()];
  if (!r) return null;
  return { eth: (amount * toFixed18(r.eth)) / SCALE, rate: r };
}

/** The cost of one model's metered requests: usage × the declared price, into ETH by the declared rate. */
export function modelCost(m: InferenceModelInput, rates: Record<string, Rate>): ModelReport["cost"] {
  if (m.provider === "stub") return { status: "zero", amount: "0", known: "0", currency: null, inCurrency: null, rate: null, basis: "the deterministic runner runs no model and buys nothing: its receipts deduct nothing (the drill proves the metering, not a model)" };
  // a series the cell made no request under in the window bought nothing: its cost is zero, whatever its price (none needed)
  if (m.settled === 0 && m.unreported === 0 && m.interrupted === 0) return { status: "zero", amount: "0", known: "0", currency: null, inCurrency: null, rate: null, basis: "no request under this series in the window: nothing was bought" };
  if (!m.price) return { status: "unknown", amount: null, known: null, currency: null, inCurrency: null, rate: null, basis: "no price is declared for the cell's model (foga model price): its cost is unknown" };
  const priced = (BigInt(m.usage.input) * toFixed18(m.price.perMillion.input) + BigInt(m.usage.output) * toFixed18(m.price.perMillion.output)) / 1_000_000n;
  const converted = inEth(priced, m.price.currency, rates);
  const gaps = m.unreported + m.interrupted;
  // what the model cost is the cell's to show; the price it pays, and where it read it, would name the model: they stay its own
  const priceText = `${m.usage.input} input and ${m.usage.output} output tokens at the price the cell declared (kept by the cell)`;
  if (!converted) return { status: "unknown", amount: null, known: null, currency: m.price.currency, inCurrency: fromFixed18(priced), rate: null, basis: `${priceText} = ${fromFixed18(priced)} ${m.price.currency}; no rate into ETH is declared for ${m.price.currency} (economics.rates)` };
  const text = `${priceText} = ${fromFixed18(priced)} ${m.price.currency}${converted.rate ? ` at ${converted.rate.eth} ETH per ${m.price.currency} (${converted.rate.source}, ${converted.rate.asOf})` : ""}`;
  if (gaps) return { status: "unknown", amount: null, known: fromFixed18(converted.eth), currency: m.price.currency, inCurrency: fromFixed18(priced), rate: converted.rate, basis: `${text} for the reported requests; ${m.unreported} request(s) without a usage report and ${m.interrupted} interrupted one(s) have an unknown cost` };
  return { status: "priced", amount: fromFixed18(converted.eth), known: fromFixed18(converted.eth), currency: m.price.currency, inCurrency: fromFixed18(priced), rate: converted.rate, basis: text };
}

/** A declared cost spread over the window by days, into ETH; null when its currency has no declared rate. */
export function declaredInWindow(c: Exclude<DeclaredCost, { zero: string }>, days: number, rates: Record<string, Rate>): { eth: bigint; inCurrency: bigint; rate: Rate | null } | null {
  const inCurrency = (toFixed18(c.amount) * BigInt(days)) / BigInt(PERIOD_DAYS[c.period]);
  const converted = inEth(inCurrency, c.currency, rates);
  return converted ? { eth: converted.eth, inCurrency, rate: converted.rate } : null;
}

export function computeEconomics(input: EconomicsInput): EconomicsReport {
  const days = input.window.days;
  // --- layer 1: revenue
  const paid = input.revenue.paid.reduce((a, r) => a + BigInt(r.amountWei), 0n);
  const withdrawn = input.revenue.withdrawn.reduce((a, r) => a + BigInt(r.amountWei), 0n);
  const revenue = paid + withdrawn;
  const revenueBasis = `${input.revenue.paid.length} ERC-8414 settlement(s) paid to the account at settlement and ${input.revenue.withdrawn.length} credit withdrawal(s), each reward counted once`;

  // --- layer 1: costs
  const lines: CostLine[] = [];
  lines.push({ class: "network-fees", status: "measured", amount: ethOf(BigInt(input.gas.wei)), basis: `the gas the operator paid for ${input.gas.operations} operation(s) of the cell in the window, as the node's store recorded it from the receipts`, paidBy: "operator" });

  const models: ModelReport[] = input.inference.models.map(({ price, ...m }) => ({ ...m, priced: price !== null || m.provider === "stub", cost: modelCost({ ...m, price }, input.rates) }));
  const inf = input.inference;
  if (inf.calls.total === 0 && models.every((m) => m.settled + m.unreported + m.interrupted === 0)) {
    lines.push({ class: "inference", status: "zero", amount: "0", basis: "no model was called in the window (a served node in host mode calls none; the runner did not run or had nothing to decide): nothing was consumed" });
  } else if (inf.calls.total > inf.calls.metered) {
    const unmetered = inf.calls.total - inf.calls.metered;
    if (inf.runner.provider === "stub" && models.every((m) => m.provider === "stub")) lines.push({ class: "inference", status: "zero", amount: "0", basis: `the runner's model is the program's deterministic stub: no model runs and nothing is bought (${inf.calls.total} call(s), ${unmetered} not metered)` });
    else lines.push({ class: "inference", status: "unknown", amount: null, basis: `${unmetered} of the runner's ${inf.calls.total} model call(s) in the window were not metered: their cost is unknown` });
  } else {
    const unknown = models.filter((m) => m.cost.status === "unknown");
    const knownEth = models.reduce((a, m) => a + toFixed18(m.cost.known ?? "0"), 0n);
    const text = models.map((m) => `${m.key}: ${m.settled} receipt(s), ${m.unitsDeducted} units deducted; ${m.cost.basis}`).join("; ");
    if (unknown.length) lines.push({ class: "inference", status: "unknown", amount: null, basis: text, knownPart: fromFixed18(knownEth) });
    else if (models.every((m) => m.cost.status === "zero")) lines.push({ class: "inference", status: "zero", amount: "0", basis: text });
    else lines.push({ class: "inference", status: "priced", amount: fromFixed18(knownEth), basis: text });
  }

  for (const c of DECLARED_CLASSES) {
    const d = input.declared[c];
    if (!d) {
      if (c === "maintenance") lines.push({ class: c, status: "zero", amount: "0", basis: "the cell's maintenance cycles run on its node; their gas is in the network fees (a person's time spent on the cell is labor)" });
      else lines.push({ class: c, status: "unknown", amount: null, basis: `not declared (economics.costs.${c}): unknown, never zero` });
      continue;
    }
    if ("zero" in d) {
      lines.push({ class: c, status: "zero", amount: "0", basis: `declared zero: ${d.zero}` });
      continue;
    }
    const w = declaredInWindow(d, days, input.rates);
    if (!w) lines.push({ class: c, status: "unknown", amount: null, basis: `declared ${d.amount} ${d.currency} a ${d.period} (${d.basis}); no rate into ETH is declared for ${d.currency} (economics.rates)`, paidBy: d.paidBy });
    else lines.push({ class: c, status: "declared", amount: fromFixed18(w.eth), basis: `declared ${d.amount} ${d.currency} a ${d.period} (${d.basis}), ${days} day(s) of it${w.rate ? ` at ${w.rate.eth} ETH per ${d.currency} (${w.rate.source}, ${w.rate.asOf})` : ""}; paid by the ${d.paidBy}`, paidBy: d.paidBy });
  }
  lines.sort((a, b) => COST_CLASSES.indexOf(a.class) - COST_CLASSES.indexOf(b.class));

  // --- layer 2: coverage
  const unknownLines = lines.filter((l) => l.status === "unknown");
  const zeroLines = lines.filter((l) => l.status === "zero");
  const complete = unknownLines.length === 0;
  const knownCost = lines.reduce((a, l) => a + (l.amount !== null ? toFixed18(l.amount) : 0n), 0n);

  // --- the replenishment path (class 23): the owner, as fiduciary, turns the cell's own income into the next period's
  // resources by declared rules alone; a resource the path does not cover is paid at the owner's discretion
  const rules = input.replenishment.rules;
  const covers: string[] = [];
  const gaps: string[] = [];
  const inferenceLine = lines.find((l) => l.class === "inference")!;
  const hostingLine = lines.find((l) => l.class === "compute-and-hosting")!;
  if (rules) {
    if (rules.gas) covers.push(`gas: the operator topped up from the account below ${ethOf(BigInt(rules.gas.floorWei))} ETH, up to ${ethOf(BigInt(rules.gas.targetWei))} ETH, at most ${ethOf(BigInt(rules.gas.maxPerDayWei))} ETH a day`);
    else gaps.push("gas (no rule for the operator's gas)");
    if (inferenceLine.status === "zero") covers.push("inference: nothing to buy (no model cost)");
    else if (rules.inference) covers.push("inference: the owner reimbursed from the account for the supplier's bill, up to the priced receipts");
    else gaps.push("inference (the supplier's bill is the owner's)");
    if (hostingLine.status === "zero") covers.push(`hosting: ${hostingLine.basis}`);
    else if (rules.hosting && hostingLine.status === "declared") covers.push("hosting: the owner reimbursed from the account, up to the declared hosting cost");
    else gaps.push(rules.hosting ? "hosting (the rule needs a declared compute-and-hosting cost)" : "hosting (the host is the owner's)");
  }
  const executor = !rules ? "controller-discretion" : gaps.length ? "controller-discretion" : "fiduciary";
  const authorization = !rules
    ? "no replenishment path is declared: the owner funds the operator, the host and any model account at its discretion"
    : gaps.length
      ? `the declared path covers ${covers.map((c) => c.split(":")[0]).join(", ") || "nothing"}; ${gaps.join(", ")} remain at the owner's discretion`
      : `the owner, as the cell's fiduciary, carries out the declared rules from the cell's own income alone (economics_replenish), each execution kept as evidence: ${covers.join("; ")}`;
  const used = input.replenishment.executions.reduce((a, e) => a + BigInt(e.amountWei), 0n);
  const left = revenue > used ? revenue - used : 0n;

  // --- layer 3: the figures of the economic statements, and the conclusion they give
  const noCost: Record<string, string> = Object.fromEntries(zeroLines.map((l) => [l.class, l.basis]));
  const costs = lines.filter((l) => l.status === "measured" || l.status === "priced" || l.status === "declared").map((l) => ({ class: l.class, amount: accf6(toFixed18(l.amount!)), basis: l.basis }));
  const disposable = BigInt(input.balances.accountWei) + BigInt(input.balances.operatorWei);
  const minimum = rules?.gas ? BigInt(rules.gas.floorWei) : 0n;
  const figures: EconomicFigures = {
    denomination: "ETH",
    inflows: revenue > 0n ? [{ class: "service-revenue", amount: accf6(revenue), basis: revenueBasis }] : [],
    costs,
    noCost,
    disposable: accf6(disposable),
    // the obligations of the next window are this window's full cost, projected — known only when the cost basis is complete
    ...(complete ? { due: accf6(knownCost), minimumReplenishment: accf6(minimum) } : {}),
    replenishment: { executor, authorization, fundedFrom: executor === "fiduciary" ? "unit" : "external" },
    sharedResources: [],
  };
  const e = assessEconomic(figures);
  figures.activityInflow = e.activityInflow;
  // the full cost and the surplus are stated only on a complete cost basis (2.1.0): on a partial one the sum of the known
  // costs is not a full cost, and the conclusion layer says so (undetermined); the statement's finding is the same either way
  if (complete) {
    figures.fullCost = e.fullCost;
    figures.surplus = e.surplus;
  }
  const net = revenue - knownCost;
  const statement = complete
    ? `${e.surplusLabel}: income ${ethOf(revenue)} ETH against a full cost of ${fromFixed18(knownCost)} ETH over ${days} day(s)`
    : `the cost basis is incomplete (${unknownLines.map((l) => l.class).join(", ")} unknown): no surplus is concluded; the known net cash flow is ${fromFixed18(net)} ETH (income ${ethOf(revenue)} ETH, known costs ${fromFixed18(knownCost)} ETH)`;
  return {
    schema: ECONOMICS_SCHEMA,
    cell: input.cell,
    window: { ...input.window, fromIso: iso(input.window.from), toIso: iso(input.window.to) },
    accountingUnit: "ETH",
    known: { revenue: { total: ethOf(revenue), paid: ethOf(paid), withdrawn: ethOf(withdrawn), items: input.revenue.paid.length + input.revenue.withdrawn.length, basis: revenueBasis }, costs: lines },
    coverage: {
      complete,
      included: lines.filter((l) => l.status !== "unknown" && l.status !== "zero").map((l) => l.class),
      zero: zeroLines.map((l) => ({ class: l.class, reason: l.basis })),
      unknown: unknownLines.map((l) => ({ class: l.class, why: l.basis })),
      dependencies: input.dependencies,
    },
    conclusion: {
      knownCost: fromFixed18(knownCost),
      knownNetCashFlow: fromFixed18(net),
      fullCost: complete ? fromFixed18(knownCost) : null,
      surplus: complete ? fromFixed18(net) : null,
      surplusResult: e.surplusResult,
      surplusLabel: e.surplusLabel,
      solvencyResult: e.solvencyResult,
      replenishmentResult: e.replenishmentResult,
      statement,
    },
    inference: { metered: inf.metered, calls: inf.calls, models, note: "Units deducted from a series the cell issued to itself measure what it consumed: they are no revenue, and no cost by themselves. The cost is the supplier's bill (the receipts' usage at the declared price) or the machine's (compute-and-hosting)." },
    replenishment: { path: authorization, executor, covers, gaps, executions: input.replenishment.executions, incomeUsedWei: used.toString(), incomeLeftWei: left.toString() },
    figures,
  };
}
