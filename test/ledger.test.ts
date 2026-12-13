import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BASE_CHART_V1 } from "../src/core/atb-chart.js";
import { canonicalHash, loadChart, merkleRoot } from "../src/core/atb-resolve.js";
import { FOGA_CHART, FOGA_POLICY, FOGA_POLICY_ID, FOGA_POLICY_V1, FOGA_POLICY_V1_ID, FOGA_POLICY_V2, FOGA_POLICY_V2_ID, authorizationDocument, carryOverPosting, closeReference, fogaPolicyOf, gasPosting, incomePosting, journalOf, nativeDenomination, ownerPosting, periodBounds, periodOf, policyIdOfJournal, recomputationReport, resolveCellJournal, reviewInputOf, streamDescriptor, streamInput, unattributedPosting, type StreamContext } from "../src/core/ledger.js";
import { registerSchema, validate } from "./helpers/json-schema.js";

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

/** The five postings the policy tests close: carried in, income, gas settled by the owner, a sweep, a gap. */
function fivePostings() {
  const t = ctx.openedFrom;
  return [
    carryOverPosting({ chainId: 31337, at: t, period: 1, amountWei: 1_000_000n, block: 10, account }),
    incomePosting({ chainId: 31337, ref: "task-1", at: t + 100, period: 1, amountWei: 500n, tx: "0x" + "11".repeat(32), taskRef: "erc8414:eip155:31337:0x01:1", counterparty: "eip155:31337:0x02" }),
    gasPosting({ chainId: 31337, ref: "gas-1", at: t + 86_399, period: 1, txs: [{ tx: "0x" + "33".repeat(32), wei: 70n }], payer: `eip155:31337:${owner}` })!,
    ownerPosting({ chainId: 31337, ref: "sweep-1", at: t + 300, period: 1, amountWei: 100n, tx: "0x" + "55".repeat(32), owner, direction: "out" }),
    unattributedPosting({ chainId: 31337, ref: "u-1", at: t + 400, period: 1, differenceWei: 25n, account, block: 12 })!,
  ];
}
const onePeriod = [{ period: 1, periodEnd: ctx.openedFrom + 86_400, activity: "active" as const }];

test("three policies: a stream keeps the policy it was opened under — 3.0.x's @1 (revision 0's rules), 3.1.0's @2, and @3 from 3.1.1 — each close the hash its release computes", () => {
  const t = ctx.openedFrom;
  const postings = fivePostings();
  const cite = (c: StreamContext, closeHash: string) => closeReference({ chainId: 31337, registry: "0x0000000000000000000000000000000000008548", ctx: c, close: { closeHash, periodIndex: 1, version: 1, periodStart: t, periodEnd: t + 86_400 } }) as any;
  // the three documents, content-addressed: the two earlier ones byte for byte as their releases shipped them
  assert.deepEqual([FOGA_POLICY_V1.id, FOGA_POLICY_V2.id, FOGA_POLICY.id], ["foga:policy:native-accrual@1", "foga:policy:native-accrual@2", "x:foga:policy:native-accrual@3"]);
  assert.equal(FOGA_POLICY_V1_ID, canonicalHash(FOGA_POLICY_V1));
  assert.equal(FOGA_POLICY_V1_ID, "0xe27ffbb43daae9f06e0f5ed3bbc6044d07a0b67d63d6435772234297091792ab", "the policy id of FOGA 3.0.x");
  assert.equal(FOGA_POLICY_V2_ID, "0x1e47ed26811fb577532ab25c09d2ca8ed7dfca507f5e455d7028c56a8cd7d5df", "the policy id of FOGA 3.1.0");
  assert.equal(FOGA_POLICY_ID, "0x82dec5bc423f8f2b63f81def3b900ef2b7c783b9fa3c377ca24076a547df2a0f");
  assert.deepEqual([FOGA_POLICY_V1_ID, FOGA_POLICY_V2_ID, FOGA_POLICY_ID, "0x" + "00".repeat(32)].map((id) => fogaPolicyOf(id)?.revision), [0, 1, 1, undefined]);
  assert.equal((FOGA_POLICY.measurement as Record<string, string>).reconciliation, FOGA_POLICY_V1.reconciliation, "@3 states the reconciliation among the measurement statements");
  assert.ok(!("reconciliation" in FOGA_POLICY));

  // 3.0.x: the journal names no policy, and the close is the one the published 3.0.2 resolver computes for these postings
  const v1 = { ...ctx, policyId: FOGA_POLICY_V1_ID };
  const old = journalOf(v1, postings, onePeriod);
  assert.deepEqual([old.stream.policy, typeof old.stream.streamId, (old as any).kind], [undefined, "string", undefined]);
  assert.equal(policyIdOfJournal(old), FOGA_POLICY_V1_ID);
  const r0 = resolveCellJournal(old);
  assert.deepEqual(r0.violations, []);
  assert.equal(r0.closes[0].closeHash, "0xa3101cb0907e13578a791aa6a9dcc8812cb078378b582491c8e16ac7c90b7959", "the close hash of FOGA 3.0.2");
  assert.deepEqual([cite(v1, "0x01").revision, cite(v1, "0x01").policy.id, cite(v1, "0x01").policy.policyId], ["agent-trial-balance 1c21fca", FOGA_POLICY_V1.id, FOGA_POLICY_V1_ID]);

  // 3.1.0: the journal names @2 and keeps the form 3.1.0 published; revision 1's rules; the close the published 3.1.0 computes
  const v2 = { ...ctx, policyId: FOGA_POLICY_V2_ID };
  const mid = journalOf(v2, postings, onePeriod);
  assert.deepEqual([mid.stream.policy, typeof mid.stream.streamId, (mid as any).kind], [FOGA_POLICY_V2.id, "string", undefined]);
  assert.equal(policyIdOfJournal(mid), FOGA_POLICY_V2_ID);
  const r2 = resolveCellJournal(mid);
  assert.deepEqual(r2.violations, []);
  assert.equal(r2.closes[0].closeHash, "0xb94401f4c581428dbe7e261b222af4415d0877213dd4cd0e50f7635725fdae06", "the close hash of FOGA 3.1.0");
  assert.deepEqual([cite(v2, "0x01").revision, cite(v2, "0x01").policy.id], ["agent-trial-balance de0c4d1 (revision 1)", FOGA_POLICY_V2.id]);

  // 3.1.1: the journal in the form of the ERC's journal schema (atb, kind, the stream id an integer), @3, revision 1
  const cur = journalOf(ctx, postings, onePeriod);
  assert.deepEqual([(cur as any).atb, (cur as any).kind, cur.stream.streamId, cur.stream.policy], ["1.0", "journal", 7, FOGA_POLICY.id]);
  assert.equal(policyIdOfJournal(cur), FOGA_POLICY_ID);
  const r3 = resolveCellJournal(cur);
  assert.deepEqual(r3.violations, []);
  assert.equal((r3.closes[0].document.stream as any).policyId, FOGA_POLICY_ID);
  assert.equal((r3.closes[0].document.roots as any).lotTableRoot, merkleRoot([]), "no account is measured by lots");
  assert.equal(new Set([r0, r2, r3].map((r) => r.closes[0].closeHash)).size, 3, "each policy gives its own close");
  assert.equal(resolveCellJournal(JSON.parse(JSON.stringify(cur))).closes[0].closeHash, r3.closes[0].closeHash, "the published journal rebuilds it");
  assert.deepEqual([cite(ctx, "0x01").revision, cite(ctx, "0x01").policy.id, cite(ctx, "0x01").policy.policyId], ["agent-trial-balance de0c4d1 (revision 1)", FOGA_POLICY.id, FOGA_POLICY_ID]);
  // a stream id beyond what a JSON integer carries exactly is refused, never rounded
  assert.throws(() => journalOf({ ...ctx, streamId: 2n ** 53n }, postings, onePeriod), /JSON integer/);

  // a journal or a stream naming any other policy is not FOGA's
  assert.throws(() => resolveCellJournal({ ...cur, stream: { ...cur.stream, policy: "acme:policy@1" } }), /not FOGA's/);
  assert.equal(policyIdOfJournal({ ...cur, stream: { ...cur.stream, policy: "acme:policy@1" } }), null);
  assert.throws(() => journalOf({ ...ctx, policyId: "0x" + "00".repeat(32) }, postings, onePeriod), /not one of FOGA's/);
  assert.throws(() => streamInput({ chainId: 31337, issuer: account, unit: ctx.unit, openedFrom: t, periodSeconds: 86_400, authorizationURI: "data:,a", descriptorURI: "data:,d", policyId: "0x" + "11".repeat(32) }), /not one of FOGA's/);
  assert.equal((streamInput({ chainId: 31337, issuer: account, unit: ctx.unit, openedFrom: t, periodSeconds: 86_400, authorizationURI: "data:,a", descriptorURI: "data:,d", policyId: FOGA_POLICY_V1_ID }) as unknown[])[4], FOGA_POLICY_V1_ID, "an opening planned under an earlier policy is sent under it");
  assert.deepEqual([streamDescriptor({ chainId: 31337, issuer: account, unit: ctx.unit, openedFrom: t, periodSeconds: 86_400 }).policyId, streamDescriptor({ chainId: 31337, issuer: account, unit: ctx.unit, openedFrom: t, periodSeconds: 86_400, policyId: FOGA_POLICY_V1_ID }).policy], [FOGA_POLICY_ID, FOGA_POLICY_V1.id]);
});

test("FOGA's ledger documents under the ERC's schemas (3.1.1): the policy, the journal, the close, the authorization, the review", () => {
  const dir = join("test", "fixtures", "atb", "schemas");
  const schemas: Record<string, unknown> = {};
  for (const f of readdirSync(dir)) {
    schemas[f] = JSON.parse(readFileSync(join(dir, f), "utf8"));
    registerSchema(f, schemas[f]);
  }
  const check = (name: string, doc: unknown) => validate(schemas[`${name}.schema.json`], JSON.parse(JSON.stringify(doc)));
  const t = ctx.openedFrom;
  const journal = journalOf(ctx, fivePostings(), onePeriod);
  const close = resolveCellJournal(journal).closes[0];
  assert.deepEqual(check("accounting-policy", FOGA_POLICY), []);
  assert.deepEqual(check("journal", journal), []);
  assert.deepEqual(check("period-close", close.document), []);
  assert.deepEqual(check("authorization", authorizationDocument({ chainId: 31337, issuer: account, unit: ctx.unit, validFrom: t })), []);
  assert.deepEqual(check("review", recomputationReport({ chainId: 31337, reviewer: owner, close, onchainCloseHash: close.closeHash, journalURI: "https://cell.example/documents/ledger/journal.json" })), []);
  // the frozen policies keep their bytes, and with them what the schema says of them: @2 differs from @3 in its id's
  // namespace and its top-level reconciliation alone
  assert.deepEqual(check("accounting-policy", FOGA_POLICY_V2), [
    '$.id: "foga:policy:native-accrual@2" does not match ^(atb|x:[^:]+):policy:[a-z0-9-]+@[0-9]+$',
    "$.reconciliation: not allowed",
  ]);
});
