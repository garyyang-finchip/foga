import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BASE_CHART_V1 } from "../src/core/atb-chart.js";
import { canonicalHash, loadChart, merkleRoot } from "../src/core/atb-resolve.js";
import { FOGA_CHART, FOGA_POLICY, FOGA_POLICY_ID, carryOverPosting, closeReference, gasPosting, incomePosting, journalOf, nativeDenomination, ownerPosting, periodBounds, periodOf, recomputationReport, resolveCellJournal, reviewInputOf, streamInput, unattributedPosting, type StreamContext } from "../src/core/ledger.js";

/**
 * A FOGA cell's books (ERC-8548, 3.0.0): FOGA's policy and chart, the postings its records give, a journal resolved
 * without a violation of the ERC's posting rules, the recomputation a third party makes and the reference a report cites.
 */
const account = "0x00000000000000000000000000000000000000a1";
const owner = "0x00000000000000000000000000000000000000b2";
const ctx: StreamContext = { chainId: 31337, issuer: account, streamId: 7n, unit: { unitRegistry: "0x0000000000000000000000000000000000008454", unitId: 3n, unitVersion: 1, boundaryHash: "0x" + "ab".repeat(32) }, openedFrom: 1_800_000_000, periodSeconds: 86_400, authorizationHash: "0x" + "cd".repeat(32) };

test("Base Chart v1 as upstream ships it; FOGA's policy is content-addressed and native", () => {
  assert.deepEqual(BASE_CHART_V1, JSON.parse(readFileSync("test/fixtures/atb/profiles/base-chart-v1.json", "utf8")));
  assert.equal(FOGA_CHART.chartId, loadChart(BASE_CHART_V1).chartId);
  assert.equal(FOGA_POLICY_ID, canonicalHash(FOGA_POLICY));
  assert.equal(FOGA_POLICY.amountDecimals, 0);
  assert.equal(FOGA_POLICY.chart, BASE_CHART_V1.id);
  assert.deepEqual(FOGA_POLICY.cashScope.accounts, ["1000"]);
  assert.equal(FOGA_POLICY_ID, "0x" + FOGA_POLICY_ID.slice(2).toLowerCase(), "a hash");
});

test("periods: consecutive, non-overlapping, [start, end) from openedFrom", () => {
  assert.equal(periodOf(ctx.openedFrom, ctx.openedFrom, 86_400), 1);
  assert.equal(periodOf(ctx.openedFrom + 86_399, ctx.openedFrom, 86_400), 1);
  assert.equal(periodOf(ctx.openedFrom + 86_400, ctx.openedFrom, 86_400), 2);
  assert.deepEqual(periodBounds(2, ctx.openedFrom, 86_400), { start: ctx.openedFrom + 86_400, end: ctx.openedFrom + 172_800 });
  assert.throws(() => periodOf(ctx.openedFrom - 1, ctx.openedFrom, 86_400), /before the stream opened/);
});

test("a cell's journal: carried in, a pledge, income, gas settled by the owner, a sweep; balanced, reconciled, recomputed", () => {
  const t = ctx.openedFrom;
  const postings = [
    carryOverPosting({ chainId: 31337, at: t, period: 1, amountWei: 1_000_000n, block: 10, account }),
    incomePosting({ chainId: 31337, ref: "task-1", at: t + 100, period: 1, amountWei: 500n, tx: "0x" + "11".repeat(32), taskRef: "erc8414:eip155:31337:0x01:1", counterparty: "eip155:31337:0x02" }),
    incomePosting({ chainId: 31337, ref: "swarm-1", at: t + 200, period: 1, amountWei: 250n, tx: "0x" + "22".repeat(32), taskRef: "erc8414:eip155:31337:0x01:2", via: "the swarm account 0x03", counterparty: "eip155:31337:0x03" }),
    gasPosting({ chainId: 31337, ref: "gas-1", at: t + 86_399, period: 1, txs: [{ tx: "0x" + "33".repeat(32), wei: 70n }, { tx: "0x" + "44".repeat(32), wei: 30n }], payer: `eip155:31337:${owner}` })!,
    ownerPosting({ chainId: 31337, ref: "sweep-1", at: t + 300, period: 1, amountWei: 100n, tx: "0x" + "55".repeat(32), owner, direction: "out" }),
  ];
  assert.equal(gasPosting({ chainId: 31337, ref: "gas-0", at: t, period: 1, txs: [], payer: "x" }), null, "no gas, no posting");
  assert.equal(unattributedPosting({ chainId: 31337, ref: "u", at: t, period: 1, differenceWei: 0n, account, block: 1 }), null, "a reconciled period has no gap");
  const journal = journalOf(ctx, postings, [{ period: 1, periodEnd: t + 86_400, activity: "active" }]);
  const res = resolveCellJournal(journal);
  assert.deepEqual(res.violations, []);
  const close = res.closes[0];
  assert.equal(close.tables.postingCount, 5);
  assert.equal(close.tables.debitTotal, close.tables.creditTotal);
  const cash = close.tables.rows.find((r) => r.code === "1000")!;
  assert.equal(cash.closing, 1_000_000n + 500n + 250n - 100n, "the cash account: opening, income, the sweep (gas is paid outside the account)");
  const statements = close.document.statements as any;
  assert.equal(statements.result.totals.income, "750");
  assert.equal(statements.result.totals.expenses, "100");
  assert.equal(statements.netAssetsChange.distributions, "100");
  assert.equal(statements.netAssetsChange.contributionsNonCash, "100", "the owner settled the gas: a non-cash contribution");
  assert.equal((close.document.stream as any).unitOfAccount, nativeDenomination(31337));
  assert.equal((close.document.stream as any).policyId, FOGA_POLICY_ID);
  // a third party replays the published journal in the stream's context and gets the same close
  const published = JSON.parse(JSON.stringify(journal));
  const again = resolveCellJournal(published).closes[0];
  assert.equal(again.closeHash, close.closeHash);
  const report = recomputationReport({ chainId: 31337, reviewer: owner, close: again, onchainCloseHash: close.closeHash, journalURI: "https://cell.example/documents/ledger/journal.json" });
  assert.equal(report.conclusion, "consistent");
  const input = reviewInputOf(report, "data:,") as [string, number, number, string, string, string];
  assert.deepEqual(input.slice(0, 3), [close.closeHash, 2, 1]);
  // in another stream's context the same postings give other posting hashes, so another close
  const other = resolveCellJournal(journalOf({ ...ctx, streamId: 8n }, postings, [{ period: 1, periodEnd: t + 86_400, activity: "active" }])).closes[0];
  assert.notEqual(other.tables.journalRoot, close.tables.journalRoot);
  assert.notEqual(other.closeHash, close.closeHash);
  const wrong = recomputationReport({ chainId: 31337, reviewer: owner, close: other, onchainCloseHash: close.closeHash, journalURI: "x" });
  assert.equal(wrong.conclusion, "inconsistent");
  // the citation (D5)
  const ref = closeReference({ chainId: 31337, registry: "0x0000000000000000000000000000000000008548", ctx, close: { closeHash: close.closeHash, periodIndex: 1, version: 1, periodStart: t, periodEnd: t + 86_400 } }) as any;
  assert.deepEqual([ref.chainId, ref.streamId, ref.unit.unitId, ref.period.index, ref.policy.policyId, ref.closeHash], [31337, "7", "3", 1, FOGA_POLICY_ID, close.closeHash]);
  assert.equal(merkleRoot([]), "0x" + "0".repeat(64));
});

test("an unexplained movement is disclosed as a measurement gap and keeps the books balanced", () => {
  const t = ctx.openedFrom;
  const postings = [carryOverPosting({ chainId: 31337, at: t, period: 1, amountWei: 1_000n, block: 1, account }), unattributedPosting({ chainId: 31337, ref: "u-1", at: t + 10, period: 1, differenceWei: -40n, account, block: 2 })!];
  const res = resolveCellJournal(journalOf(ctx, postings, [{ period: 1, periodEnd: t + 86_400 }]));
  assert.deepEqual(res.violations, []);
  const notes = (res.closes[0].document.notes as any).measurementGaps;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].posting, "u-1");
  assert.equal((res.closes[0].document.indicators as any).coverage, null, "a ratio is omitted when a gap affects the period");
});

test("the stream input: Self, Financial, the Definition Controller, FOGA's policy, the native unit, Tier A", () => {
  const input = streamInput({ chainId: 31337, issuer: account, unit: ctx.unit, openedFrom: ctx.openedFrom, periodSeconds: 86_400, authorizationURI: "data:,a", descriptorURI: "data:,d" }) as unknown[];
  assert.deepEqual(input.slice(1, 5), [1, 2, 1, FOGA_POLICY_ID]);
  assert.equal(input[10], "0x0000000000000000000000000000000000000000", "no journal: commit-only");
});
