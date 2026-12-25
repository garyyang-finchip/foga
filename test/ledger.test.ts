import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BASE_CHART_V1 } from "../src/core/atb-chart.js";
import { canonicalHash, loadChart, merkleRoot, seriesIdOf } from "../src/core/atb-resolve.js";
import { FOGA_CHART, FOGA_POLICY, FOGA_POLICY_ID, FOGA_POLICY_V1, FOGA_POLICY_V1_ID, FOGA_POLICY_V2, FOGA_POLICY_V2_ID, FOGA_POLICY_V3, FOGA_POLICY_V3_ID, FOGA_POLICY_V4, FOGA_POLICY_V4_ID, meteredClassAmount, meteredPosting, meteredSettlementPosting, postsMetered, weiPerToken, assetAdjustPosting, assetCarryOverPosting, assetQuantityOf, assetTransferPosting, authorizationDocument, carryOverPosting, citationFor, closeReference, fogaPolicyOf, gasPosting, incomePosting, journalOf, keepsNamedAssets, namedAsset, nativeDenomination, ownerPosting, periodBounds, periodOf, policyIdOfJournal, recomputationReport, resolveCellJournal, reviewInputOf, streamDescriptor, streamInput, unattributedPosting, type StreamContext } from "../src/core/ledger.js";
import type { IncomeStatement } from "../src/core/income.js";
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

test("five policies: a stream keeps the policy it was opened under — 3.0.x's @1 (revision 0's rules), 3.1.0's @2, 3.1.1's @3, 3.2.0's @4 and @5 from 4.0.0 — each close the hash its release computes", () => {
  const t = ctx.openedFrom;
  const postings = fivePostings();
  const cite = (c: StreamContext, closeHash: string) => closeReference({ chainId: 31337, registry: "0x0000000000000000000000000000000000008548", ctx: c, close: { closeHash, periodIndex: 1, version: 1, periodStart: t, periodEnd: t + 86_400 } }) as any;
  // the four documents, content-addressed: the three earlier ones byte for byte as their releases shipped them
  assert.deepEqual([FOGA_POLICY_V1.id, FOGA_POLICY_V2.id, FOGA_POLICY_V3.id, FOGA_POLICY_V4.id, FOGA_POLICY.id], ["foga:policy:native-accrual@1", "foga:policy:native-accrual@2", "x:foga:policy:native-accrual@3", "x:foga:policy:native-accrual@4", "x:foga:policy:native-accrual@5"]);
  assert.equal(FOGA_POLICY_V1_ID, canonicalHash(FOGA_POLICY_V1));
  assert.equal(FOGA_POLICY_V1_ID, "0xe27ffbb43daae9f06e0f5ed3bbc6044d07a0b67d63d6435772234297091792ab", "the policy id of FOGA 3.0.x");
  assert.equal(FOGA_POLICY_V2_ID, "0x1e47ed26811fb577532ab25c09d2ca8ed7dfca507f5e455d7028c56a8cd7d5df", "the policy id of FOGA 3.1.0");
  assert.equal(FOGA_POLICY_V3_ID, "0x82dec5bc423f8f2b63f81def3b900ef2b7c783b9fa3c377ca24076a547df2a0f", "the policy id of FOGA 3.1.1");
  assert.equal(FOGA_POLICY_V4_ID, canonicalHash(FOGA_POLICY_V4));
  assert.equal(FOGA_POLICY_V4_ID, "0xbf41abb99173e16046fa07d7430324168499f6061d5dab6231ca9f2f5a9adc84", "the policy id of FOGA 3.2.0");
  assert.equal(FOGA_POLICY_ID, canonicalHash(FOGA_POLICY));
  assert.deepEqual([FOGA_POLICY_V1_ID, FOGA_POLICY_V2_ID, FOGA_POLICY_V3_ID, FOGA_POLICY_V4_ID, FOGA_POLICY_ID, "0x" + "00".repeat(32)].map((id) => fogaPolicyOf(id)?.revision), [0, 1, 1, 1, 1, undefined]);
  assert.deepEqual([FOGA_POLICY_V1_ID, FOGA_POLICY_V2_ID, FOGA_POLICY_V3_ID, FOGA_POLICY_V4_ID, FOGA_POLICY_ID].map(keepsNamedAssets), [false, false, false, true, true], "@4 and @5 keep named ERC-20 assets");
  assert.deepEqual([FOGA_POLICY_V1_ID, FOGA_POLICY_V2_ID, FOGA_POLICY_V3_ID, FOGA_POLICY_V4_ID, FOGA_POLICY_ID].map(postsMetered), [false, false, false, false, true], "only @5 posts metered inference");
  assert.equal((FOGA_POLICY_V3.measurement as Record<string, string>).reconciliation, FOGA_POLICY_V1.reconciliation, "@3 states the reconciliation among the measurement statements");
  assert.ok((FOGA_POLICY_V4.measurement as Record<string, string>).reconciliation.startsWith(FOGA_POLICY_V1.reconciliation), "@4 keeps @3's reconciliation and adds the named assets'");
  assert.equal((FOGA_POLICY.measurement as Record<string, string>).reconciliation, (FOGA_POLICY_V4.measurement as Record<string, string>).reconciliation, "@5 keeps @4's reconciliation");
  assert.ok((FOGA_POLICY.measurement as Record<string, string>).inferenceCapacity.startsWith(FOGA_POLICY_V1.measurement.inferenceCapacity), "@5 keeps the inference statement of 3.0 and adds the metered entries");
  assert.ok(!("reconciliation" in FOGA_POLICY_V3) && !("reconciliation" in FOGA_POLICY));
  assert.match((FOGA_POLICY.recognition as Record<string, string>).incomeStatements, /evidence, not income/);
  assert.match((FOGA_POLICY.recognition as Record<string, string>).meteredInference, /not named/);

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

  // 3.1.1: the journal in the form of the ERC's journal schema (atb, kind, the stream id an integer), @3, revision 1 — the
  // close 3.1.1 computed, recomputed to the same hash by 3.2.0's resolver (ERC-8548 revision 2)
  const v3 = { ...ctx, policyId: FOGA_POLICY_V3_ID };
  const at3 = journalOf(v3, postings, onePeriod);
  assert.deepEqual([(at3 as any).atb, (at3 as any).kind, at3.stream.streamId, at3.stream.policy], ["1.0", "journal", 7, FOGA_POLICY_V3.id]);
  assert.equal(policyIdOfJournal(at3), FOGA_POLICY_V3_ID);
  const r3 = resolveCellJournal(at3);
  assert.deepEqual(r3.violations, []);
  assert.equal(r3.closes[0].closeHash, "0x3da52166083b4a4d0fa0fda390bb59e69394d41eccf544b6fd5c627d0b0b76c5", "the close hash of FOGA 3.1.1");
  assert.deepEqual(Object.keys(at3.series), ["native"], "a stream under @3 names no asset");

  // 3.2.0: @4, the same form; with no asset named, the native books alone, under their own policy id
  const v4 = { ...ctx, policyId: FOGA_POLICY_V4_ID };
  const at4 = journalOf(v4, postings, onePeriod);
  assert.deepEqual([(at4 as any).atb, (at4 as any).kind, at4.stream.streamId, at4.stream.policy], ["1.0", "journal", 7, FOGA_POLICY_V4.id]);
  assert.equal(policyIdOfJournal(at4), FOGA_POLICY_V4_ID);
  const r4 = resolveCellJournal(at4);
  assert.deepEqual(r4.violations, []);
  assert.equal(r4.closes[0].closeHash, "0xa0def0f1d3320242673a36b32dc7ba872ce6d1c0e4eaca915c8062f86db86889", "the close hash of FOGA 3.2.0");
  assert.equal((r4.closes[0].document.stream as any).policyId, FOGA_POLICY_V4_ID);
  assert.equal((r4.closes[0].document.roots as any).lotTableRoot, merkleRoot([]), "no account is measured by lots");
  assert.deepEqual([cite(v4, "0x01").revision, cite(v4, "0x01").policy.id, cite(v4, "0x01").policy.policyId], ["agent-trial-balance de0c4d1 (revision 1)", FOGA_POLICY_V4.id, FOGA_POLICY_V4_ID]);

  // 4.0.0: @5, the same form; the same five postings close to another hash under their own policy id
  const cur = journalOf(ctx, postings, onePeriod);
  assert.deepEqual([(cur as any).atb, (cur as any).kind, cur.stream.streamId, cur.stream.policy], ["1.0", "journal", 7, FOGA_POLICY.id]);
  assert.equal(policyIdOfJournal(cur), FOGA_POLICY_ID);
  const r5 = resolveCellJournal(cur);
  assert.deepEqual(r5.violations, []);
  assert.equal((r5.closes[0].document.stream as any).policyId, FOGA_POLICY_ID);
  assert.equal(new Set([r0, r2, r3, r4, r5].map((r) => r.closes[0].closeHash)).size, 5, "each policy gives its own close");
  assert.equal(resolveCellJournal(JSON.parse(JSON.stringify(cur))).closes[0].closeHash, r5.closes[0].closeHash, "the published journal rebuilds it");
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
  assert.equal("assets" in streamDescriptor({ chainId: 31337, issuer: account, unit: ctx.unit, openedFrom: t, periodSeconds: 86_400, policyId: FOGA_POLICY_V3_ID }), false, "a descriptor under @3 names no asset, as 3.1.1 wrote it");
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

test("@4: the ERC-20 assets a stream names — quantities in 1400 with no amount, carried in, every transfer once, a receipt cites the named writer's statement, reconciled; never income", () => {
  const t = ctx.openedFrom;
  const asset = namedAsset(31337, "0x00000000000000000000000000000000000000F7", 6);
  assert.deepEqual(asset, { address: "0x00000000000000000000000000000000000000f7", alias: "erc20:0x00000000000000000000000000000000000000f7", identifier: "eip155:31337/erc20:0x00000000000000000000000000000000000000f7", decimals: 6 });
  const c4: StreamContext = { ...ctx, assets: [asset] };
  // the descriptor names the asset, fixed at the opening; a policy before @4 names none
  const d = streamDescriptor({ chainId: 31337, issuer: account, unit: ctx.unit, openedFrom: t, periodSeconds: 86_400, assets: [asset] });
  assert.deepEqual(d.assets, [{ asset: asset.identifier, series: asset.alias, decimals: 6 }]);
  assert.throws(() => streamDescriptor({ chainId: 31337, issuer: account, unit: ctx.unit, openedFrom: t, periodSeconds: 86_400, policyId: FOGA_POLICY_V3_ID, assets: [asset] }), /keeps no named asset/);
  // a statement of the named writer counting the account's receipts in blocks 20-30 (the reader's rule: the window, the
  // payTo, and from none of zero, payTo and the owner)
  const st = { asset: asset.address, payTo: account, owner: account, seq: 1n, root: "0x" + "77".repeat(32), window: { fromBlock: 20n, fromLog: 0, toBlock: 30n, toLog: null, toTime: 0n } } as unknown as IncomeStatement;
  const named = { reputation: "0x0000000000000000000000000000000000008004", agentId: 9n, writer: "0x00000000000000000000000000000000000000e1", statements: [{ s: st, feedbackIndex: 1n }] };
  const tx = (n: number) => "0x" + n.toString(16).padStart(2, "0").repeat(32);
  const transfer = (block: number, from: string, value: bigint) => ({ block: BigInt(block), log: 0, tx: tx(block), from, to: account, value });
  const payer = "0x00000000000000000000000000000000000000c3";
  const cited = citationFor(named, asset, account, transfer(25, payer, 400n));
  assert.deepEqual(cited, { reputation: named.reputation, agentId: 9n, writer: named.writer, feedbackIndex: 1n, seq: 1n, root: st.root });
  assert.equal(citationFor(named, asset, account, transfer(31, payer, 400n)), undefined, "outside the window");
  assert.equal(citationFor(named, asset, account, transfer(25, "0x0000000000000000000000000000000000000000", 400n)), undefined, "a mint is no payment");
  assert.equal(citationFor(named, namedAsset(31337, "0x00000000000000000000000000000000000000f8", 6), account, transfer(25, payer, 400n)), undefined, "another asset");
  const postings = [
    carryOverPosting({ chainId: 31337, at: t, period: 1, amountWei: 1_000n, block: 10, account }),
    assetCarryOverPosting({ chainId: 31337, asset, at: t, period: 1, quantity: 1_000_000n, block: 10, account })!,
    assetTransferPosting({ chainId: 31337, asset, at: t + 50, period: 1, direction: "in", quantity: 400n, tx: tx(25), log: 0, counterparty: `eip155:31337:${payer}`, statement: cited }),
    assetTransferPosting({ chainId: 31337, asset, at: t + 60, period: 1, direction: "in", quantity: 500n, tx: tx(26), log: 0, counterparty: "eip155:31337:0x0000000000000000000000000000000000000000", settlement: "settle-7-aaaaaaaa" }),
    assetTransferPosting({ chainId: 31337, asset, at: t + 70, period: 1, direction: "out", quantity: 150n, tx: tx(27), log: 1, counterparty: `eip155:31337:${payer}` }),
    assetAdjustPosting({ chainId: 31337, asset, ref: "unattributed-asset-1", at: t + 86_399, period: 1, difference: -50n, account, block: 40 })!,
  ];
  assert.equal(assetCarryOverPosting({ chainId: 31337, asset, at: t, period: 1, quantity: 0n, block: 10, account }), null, "nothing held, nothing carried in");
  assert.equal(assetAdjustPosting({ chainId: 31337, asset, ref: "x", at: t, period: 1, difference: 0n, account, block: 1 }), null, "a reconciled asset needs no adjustment");
  assert.equal(assetQuantityOf(postings, asset), 1_000_000n + 400n + 500n - 150n - 50n);
  for (const p of postings.slice(1)) {
    assert.equal((p.amounts ?? []).length, 0, `${p.ref}: no amount`);
    assert.equal((p.measurement as { status: string }).status, "gap", `${p.ref}: a measurement gap disclosed`);
  }
  assert.match(JSON.stringify(postings[2].evidence), /ERC-8458 statement of agent 9 by 0x00000000000000000000000000000000000000e1 \(feedback 1, seq 1, root 0x7777/);
  assert.match(postings[3].memo!, /task settlement settle-7-aaaaaaaa, which the books record as task income already/);
  assert.equal((postings[2].dimensions as { transfer: string }).transfer, `${tx(25)}:0`, "recorded once by its transaction and log");
  const journal = journalOf(c4, postings, onePeriod);
  assert.deepEqual(journal.series, { native: nativeDenomination(31337), [asset.alias]: asset.identifier });
  const res = resolveCellJournal(journal);
  assert.deepEqual(res.violations, []);
  const close = res.closes[0];
  const row = close.tables.qrows.find((r) => r.seriesId === seriesIdOf(asset.identifier))!;
  assert.deepEqual([row.opening, row.inQty, row.outQty, row.adjustQty, row.closing], [0n, 1_000_000n + 400n + 500n, 150n, -50n, 1_000_000n + 400n + 500n - 150n - 50n]);
  const statements = close.document.statements as any;
  assert.equal(statements.result.totals.income, "0", "a receipt of a named asset is no income");
  assert.equal(close.tables.debitTotal, 1_000n, "the only amount is the native carry-in");
  // the journal, the descriptor's policy and the close under the ERC's schemas
  const dir = join("test", "fixtures", "atb", "schemas");
  const schemas: Record<string, unknown> = {};
  for (const f of readdirSync(dir)) {
    schemas[f] = JSON.parse(readFileSync(join(dir, f), "utf8"));
    registerSchema(f, schemas[f]);
  }
  const check = (name: string, doc: unknown) => validate(schemas[`${name}.schema.json`], JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(check("journal", journal), []);
  assert.deepEqual(check("period-close", close.document), []);
  assert.deepEqual(check("accounting-policy", FOGA_POLICY), []);
  assert.deepEqual(check("accounting-policy", FOGA_POLICY_V3), []);
});

test("@5: metered inference — a settled request's tokens at the declared price and rate, the entries a reader recomputes, the payable settled by the path", () => {
  const t = ctx.openedFrom;
  // 3 USD per million input tokens and 15 per million output, at 1 ETH = 3000 USD: 1e9 wei and 5e9 wei per token
  assert.equal(weiPerToken("3", "0.000333333333333333"), "999999999.999999");
  assert.equal(weiPerToken("3", "0.0003333333333333333333"), "999999999.999999", "a rate is carried at 18 decimal places");
  assert.equal(weiPerToken("3000", "0.001"), "3000000000000");
  assert.equal(weiPerToken("0.5", "1"), "500000000000");
  assert.equal(meteredClassAmount({ class: "input", tokens: 3n, rateWei: "0.5" }), 2n, "1.5 rounds half to even: 2");
  assert.equal(meteredClassAmount({ class: "input", tokens: 5n, rateWei: "0.5" }), 2n, "2.5 rounds half to even: 2");
  assert.equal(meteredClassAmount({ class: "input", tokens: 7n, rateWei: "0.5" }), 4n, "3.5 rounds half to even: 4");
  const classes = [
    { class: "input" as const, tokens: 1234n, rateWei: weiPerToken("3", "0.0003333333333333333333") },
    { class: "output" as const, tokens: 567n, rateWei: weiPerToken("15", "0.0003333333333333333333") },
  ];
  const expense = meteredClassAmount(classes[0]) + meteredClassAmount(classes[1]);
  assert.equal(expense, 1_234_000_000_000n + 2_835_000_000_000n, "1234 × 999999999.999999 and 567 × 4999999999.999995, each rounded half to even");
  const mp = meteredPosting({ chainId: 31337, ref: "metered-1", at: t + 50, period: 1, from: t + 40, to: t + 45, classes, settlementTx: "0x" + "66".repeat(32), requestId: "0x" + "77".repeat(32), seriesId: "9", currency: "USD", priceSource: "the vendor's price list", rateSource: "a public rate" })!;
  assert.deepEqual(mp.amounts, [{ account: "5000", amount: `@${expense}` }, { account: "2000", amount: `@${-expense}` }]);
  assert.equal((mp.measurement as any).metered.length, 2);
  assert.equal(meteredPosting({ chainId: 31337, ref: "m0", at: t, period: 1, from: t, to: t + 1, classes: [{ class: "input", tokens: 10n, rateWei: "0" }], settlementTx: "0x" + "66".repeat(32), requestId: "0x1", seriesId: "9", currency: "USD", priceSource: "", rateSource: "" }), null, "a free price posts nothing");
  const pay = meteredSettlementPosting({ chainId: 31337, ref: "replenish-inference-1", at: t + 400, period: 1, amountWei: expense + 1000n, payableWei: expense, tx: "0x" + "88".repeat(32), operator: `eip155:31337:${owner}` });
  assert.deepEqual(pay.amounts, [{ account: "2000", amount: `@${expense}` }, { account: "3100", amount: "@1000" }, { account: "1000", amount: `@${-(expense + 1000n)}` }], "the payable settled, the rest a distribution");
  const postings = [carryOverPosting({ chainId: 31337, at: t, period: 1, amountWei: 10_000_000n, block: 10, account }), mp, pay];
  const journal = journalOf(ctx, postings, [{ period: 1, periodEnd: t + 86_400, activity: "active" }]);
  const res = resolveCellJournal(journal);
  assert.deepEqual(res.violations, [], "revision 4's metered checks pass: the legs equal the recomputed amounts");
  const close = res.closes[0];
  assert.equal(close.tables.debitTotal, close.tables.creditTotal);
  assert.equal(close.tables.rows.find((r) => r.code === "5000")!.closing, expense);
  assert.equal(close.tables.rows.find((r) => r.code === "2000")!.closing, 0n, "the payable is settled");
  assert.equal(close.tables.rows.find((r) => r.code === "1000")!.closing, 10_000_000n - expense - 1000n);
  // a tampered quantity: the leg no longer follows from the entries, and revision 4's reader says so
  const tampered = JSON.parse(JSON.stringify(journal));
  tampered.postings[1].measurement.metered[0].quantity = "1235";
  const bad = resolveCellJournal(tampered);
  assert.ok(bad.violations.some((v) => /MeteredAmountMismatch:5000/.test(JSON.stringify(v))), JSON.stringify(bad.violations));
});
