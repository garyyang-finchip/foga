import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEther } from "ethers";
import { checkEconomicStatement } from "../src/core/accf.js";
import { computeEconomics, fromFixed18, modelCost, toFixed18, type EconomicsInput, type InferenceModelInput } from "../src/core/economics.js";

/**
 * The economics report (src/core/economics.ts; the design memo's D6): three layers kept apart, an undeclared cost unknown and
 * never zero, a full-cost surplus only on a complete cost basis, every settlement branch counted once, the inference priced
 * from its receipts through the declared price and rate, and the replenishment path satisfied only when it covers every
 * resource from the cell's own income. The figures it hands the ERC-8523 statements agree with the results it states.
 */
const wei = (eth: string) => parseEther(eth).toString();

function base(over: Partial<EconomicsInput> = {}): EconomicsInput {
  return {
    cell: { name: "og", account: "0x" + "11".repeat(20), operator: "0x" + "22".repeat(20), chainId: 11155111 },
    window: { from: 1_800_000_000, to: 1_800_000_000 + 30 * 86_400, days: 30 },
    revenue: { paid: [], withdrawn: [] },
    gas: { wei: wei("0.002"), operations: 40 },
    inference: { metered: false, runner: { provider: "stub", model: null }, calls: { total: 0, metered: 0 }, models: [] },
    declared: {},
    rates: {},
    replenishment: { rules: null, executions: [] },
    balances: { accountWei: wei("0.01"), operatorWei: wei("0.05") },
    dependencies: [{ resource: "the chain's RPC endpoint", supplier: "rpc.example" }],
    ...over,
  };
}

const relay = (over: Partial<InferenceModelInput> = {}): InferenceModelInput => ({ key: "endpoint/c-0123456789abcdef", provider: "endpoint", model: "c-0123456789abcdef", supply: "relay", seriesId: "7", settled: 3, reported: 3, providerErrors: 0, unreported: 0, interrupted: 0, usage: { input: "30000", output: "4000" }, unitsDeducted: "10000", price: { currency: "USD", perMillion: { input: "1", output: "5" }, source: "the owner's own reading", asOf: "2026-12-01" }, ...over });

test("decimals: 18-place fixed point both ways", () => {
  assert.equal(toFixed18("1.5"), 1_500_000_000_000_000_000n);
  assert.equal(fromFixed18(toFixed18("0.000000000000000001")), "0.000000000000000001");
  assert.equal(fromFixed18(-toFixed18("0.25")), "-0.25");
  assert.equal(fromFixed18(toFixed18("3")), "3");
  assert.throws(() => toFixed18("-1"), /non-negative/);
});

test("the OG today: no income, gas measured, host undeclared: the known net cash flow is negative and nothing more is concluded", () => {
  const r = computeEconomics(base());
  const line = (c: string) => r.known.costs.find((l) => l.class === c)!;
  assert.equal(line("network-fees").status, "measured");
  assert.equal(line("network-fees").amount, "0.002");
  assert.equal(line("inference").status, "zero", "no model was called");
  assert.equal(line("compute-and-hosting").status, "unknown", "not declared: unknown, never zero");
  assert.equal(line("compute-and-hosting").amount, null);
  for (const c of ["labor", "depreciation", "obligations"]) assert.equal(line(c).status, "unknown", `${c} not declared`);
  assert.equal(line("maintenance").status, "zero", "the program knows its cycles' gas is in the network fees");
  assert.equal(r.coverage.complete, false);
  assert.deepEqual(r.coverage.unknown.map((u) => u.class), ["compute-and-hosting", "labor", "depreciation", "obligations"]);
  assert.equal(r.conclusion.knownNetCashFlow, "-0.002");
  assert.equal(r.conclusion.fullCost, null, "no full cost on an incomplete basis");
  assert.equal(r.conclusion.surplus, null);
  assert.equal(r.conclusion.surplusResult, "undetermined");
  assert.equal(r.figures.fullCost, undefined, "the statement's figures carry no full cost on an incomplete basis (2.1.0)");
  assert.equal(r.figures.surplus, undefined);
  assert.equal(r.conclusion.solvencyResult, "undetermined");
  assert.equal(r.conclusion.replenishmentResult, "not-satisfied", "no path: the owner's discretion is not a path");
  assert.match(r.conclusion.statement, /cost basis is incomplete/);
  assert.deepEqual(r.coverage.dependencies, [{ resource: "the chain's RPC endpoint", supplier: "rpc.example" }]);
  // the figures handed to the statements give the same results
  assert.deepEqual(checkEconomicStatement({ economic: r.figures, findings: [{ baselineClass: "surplus", result: "undetermined" }, { baselineClass: "solvency", result: "undetermined" }, { baselineClass: "replenishment", result: "not-satisfied" }] }), []);
});

test("a complete cost basis: every class an amount or a declared zero, both settlement branches counted once, a surplus concluded", () => {
  const r = computeEconomics(
    base({
      revenue: { paid: [{ tokenId: "1", amountWei: wei("0.01"), at: "" }], withdrawn: [{ tokenId: "2", amountWei: wei("0.005"), at: "" }] },
      declared: { "compute-and-hosting": { amount: "6", currency: "USD", period: "month", basis: "a small VPS", paidBy: "owner" }, labor: { zero: "the owner's time is not billed to the cell" }, depreciation: { zero: "no owned equipment" }, obligations: { zero: "no contractual obligation" } },
      rates: { USD: { eth: "0.0004", source: "a price feed read by the owner", asOf: "2026-12-01" } },
      replenishment: { rules: { gas: { floorWei: wei("0.01"), targetWei: wei("0.05"), maxPerDayWei: wei("0.02") }, inference: false, hosting: true }, executions: [{ resource: "gas", amountWei: wei("0.004"), txHash: "0x01", at: "", rule: "below the floor" }] },
    }),
  );
  assert.equal(r.known.revenue.total, "0.015", "paid at settlement and withdrawn after a credit: each once");
  assert.equal(r.known.costs.find((l) => l.class === "compute-and-hosting")!.amount, "0.0024", "6 USD a month, 30 days, at 0.0004 ETH per USD");
  assert.equal(r.coverage.complete, true);
  assert.equal(r.conclusion.fullCost, "0.0044");
  assert.equal(r.conclusion.surplus, "0.0106");
  assert.equal(r.conclusion.surplusResult, "satisfied");
  assert.ok(r.figures.fullCost !== undefined && r.figures.surplus !== undefined, "on a complete basis the figures carry the full cost and the surplus");
  assert.equal(r.conclusion.solvencyResult, "satisfied", "0.06 ETH disposable against the next window's 0.0044 and the 0.01 floor");
  assert.equal(r.replenishment.executor, "fiduciary");
  assert.deepEqual(r.replenishment.gaps, []);
  assert.equal(r.conclusion.replenishmentResult, "satisfied", "gas by rule, no inference to buy, the declared host reimbursed: from the cell's income");
  assert.equal(r.replenishment.incomeLeftWei, wei("0.011"));
  assert.deepEqual(checkEconomicStatement({ economic: r.figures, findings: [{ baselineClass: "surplus", result: "satisfied" }, { baselineClass: "solvency", result: "satisfied" }, { baselineClass: "replenishment", result: "satisfied" }] }), []);
});

test("inference: priced from the receipts at the declared price and rate; unknown without a price, a rate, a usage report, or metering; zero for a series not drawn on", () => {
  const rates = { USD: { eth: "0.0004", source: "s", asOf: "d" } };
  const priced = modelCost(relay(), rates);
  assert.equal(priced.status, "priced");
  assert.equal(priced.inCurrency, "0.05", "30000 x 1 + 4000 x 5 USD per million");
  assert.equal(priced.amount, "0.00002");
  assert.equal(modelCost(relay({ price: null }), rates).status, "unknown");
  const noRate = modelCost(relay(), {});
  assert.equal(noRate.status, "unknown");
  assert.equal(noRate.inCurrency, "0.05");
  const gaps = modelCost(relay({ unreported: 1 }), rates);
  assert.equal(gaps.status, "unknown", "a request without a usage report has an unknown cost");
  assert.equal(gaps.known, "0.00002", "the reported part is still priced");
  assert.equal(modelCost(relay({ provider: "stub", key: "stub/foga-stub/1", supply: "self", price: null }), rates).status, "zero", "the drill buys nothing");
  // a series with no request in the window bought nothing: zero without a price (one for a model the cell no longer uses)
  const idle = relay({ key: "withheld/123456789012", provider: "withheld", model: "123456789012", settled: 0, reported: 0, usage: { input: "0", output: "0" }, unitsDeducted: "0", price: null });
  assert.equal(modelCost(idle, rates).status, "zero");
  assert.match(modelCost(idle, rates).basis, /no request under this series in the window/);
  assert.equal(modelCost({ ...idle, unreported: 1 }, rates).status, "unknown", "a request without a usage report is still a cost unknown");
  const withIdle = computeEconomics(base({ rates, inference: { metered: true, runner: { provider: "endpoint", model: "c-0123456789abcdef" }, calls: { total: 3, metered: 3 }, models: [relay(), idle] } }));
  assert.equal(withIdle.known.costs.find((l) => l.class === "inference")!.status, "priced", "an idle series without a price leaves the inference cost known");
  assert.equal(withIdle.known.costs.find((l) => l.class === "inference")!.amount, "0.00002");
  // in the report
  const metered = computeEconomics(base({ rates, inference: { metered: true, runner: { provider: "endpoint", model: "c-0123456789abcdef" }, calls: { total: 3, metered: 3 }, models: [relay()] } }));
  assert.equal(metered.known.costs.find((l) => l.class === "inference")!.status, "priced");
  assert.equal(metered.known.costs.find((l) => l.class === "inference")!.amount, "0.00002");
  const unmetered = computeEconomics(base({ rates, inference: { metered: true, runner: { provider: "endpoint", model: "c-0123456789abcdef" }, calls: { total: 5, metered: 3 }, models: [relay()] } }));
  const u = unmetered.known.costs.find((l) => l.class === "inference")!;
  assert.equal(u.status, "unknown");
  assert.match(u.basis, /2 of the runner's 5 model call\(s\) in the window were not metered/);
  const stubCalls = computeEconomics(base({ inference: { metered: false, runner: { provider: "stub", model: null }, calls: { total: 4, metered: 0 }, models: [] } }));
  assert.equal(stubCalls.known.costs.find((l) => l.class === "inference")!.status, "zero", "the deterministic runner buys nothing, metered or not");
});

test("declared costs: spread over the window by days; a currency without a rate leaves the class unknown", () => {
  const year = computeEconomics(base({ declared: { depreciation: { amount: "0.365", currency: "ETH", period: "year", basis: "a machine", paidBy: "owner" } } }));
  assert.equal(year.known.costs.find((l) => l.class === "depreciation")!.amount, "0.03");
  const eur = computeEconomics(base({ declared: { "compute-and-hosting": { amount: "5", currency: "EUR", period: "month", basis: "a VPS", paidBy: "owner" } } }));
  const line = eur.known.costs.find((l) => l.class === "compute-and-hosting")!;
  assert.equal(line.status, "unknown");
  assert.match(line.basis, /no rate into ETH is declared for EUR/);
});

test("the replenishment path: a gap leaves it at the owner's discretion (not satisfied); income bounds it", () => {
  const r = computeEconomics(base({ replenishment: { rules: { gas: { floorWei: wei("0.01"), targetWei: wei("0.02"), maxPerDayWei: wei("0.01") }, inference: false, hosting: false }, executions: [] } }));
  assert.equal(r.replenishment.executor, "controller-discretion");
  assert.deepEqual(r.replenishment.gaps, ["hosting (the host is the owner's)"]);
  assert.equal(r.conclusion.replenishmentResult, "not-satisfied");
  const noGas = computeEconomics(base({ declared: { "compute-and-hosting": { zero: "the node runs on the owner's own machine, which the owner keeps for other work (supplier: the owner)" } }, replenishment: { rules: { inference: false, hosting: false }, executions: [] } }));
  assert.deepEqual(noGas.replenishment.gaps, ["gas (no rule for the operator's gas)"]);
  assert.equal(noGas.conclusion.replenishmentResult, "not-satisfied");
});
