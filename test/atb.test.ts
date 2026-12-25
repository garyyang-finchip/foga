import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { canonicalHash, DEFAULT_POLICY, jcsOfDocument, loadChart, merkleProof, merkleRoot, policyIdOf, policyOf, resolveJournal, type AccountingPolicy, type ChartDocument, type Journal } from "../src/core/atb-resolve.js";

/**
 * ERC-8548 offline: src/core/atb-resolve.ts, FOGA's port of the reference resolver, against the ERC's acceptance vectors
 * (test/fixtures/atb/SOURCE.md): for each of the eighteen cases of revision 4, every posting's struct and hash, every
 * close's roots, totals, lot table, period-close document, documentHash and close hash, byte for byte, the authorization
 * the registry records for each close, and the reader's status of the closes at the times the vectors name.
 */
const FIX = join("test", "fixtures", "atb");
const rd = <T = any>(p: string): T => JSON.parse(readFileSync(join(FIX, p), "utf8")) as T;
const chart = rd<ChartDocument>("profiles/base-chart-v1.json");
const ids = rd("vectors/ids.json");
// the base policies the vectors name, from the profiles the ERC ships (a profile of an earlier revision is not one of them)
const policies = new Map<string, AccountingPolicy>(
  readdirSync(join(FIX, "profiles"))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => rd<AccountingPolicy>(`profiles/${f}`))
    .filter((d) => d.kind === "accounting-policy" && d.id in ids.policies)
    .map((d) => [d.id, d]),
);

test("Base Chart v1 and the three base policies: the chart id, the account ids and the policy ids of the vectors", () => {
  const c = loadChart(chart);
  assert.equal(c.chartId, ids.chartId);
  assert.equal(ids.defaultPolicy, DEFAULT_POLICY);
  assert.deepEqual([...policies.keys()].sort(), Object.keys(ids.policies).sort());
  for (const [id, v] of Object.entries<any>(ids.policies)) {
    assert.equal(policyIdOf(policies.get(id)), v.policyId, id);
    assert.deepEqual([policies.get(id)!.profile?.kind, policies.get(id)!.lots?.method], [v.profile.kind, v.lotMethod], id);
  }
  for (const [code, a] of Object.entries<any>(ids.accounts)) {
    const mine = c.byCode.get(code)!;
    assert.deepEqual([mine.accountId, mine.nature, mine.class, mine.flags], [a.accountId, a.nature, a.class, a.flags], code);
  }
});

test("the ATB Merkle root and proofs of the vectors", () => {
  for (const v of rd<any[]>("vectors/merkle.json")) {
    assert.equal(merkleRoot(v.leaves), v.root, `${v.leafCount} leaves`);
    v.leaves.forEach((_: string, i: number) => assert.deepEqual(merkleProof(v.leaves, i), v.proofs[i], `${v.leafCount} leaves, proof ${i}`));
  }
});

const cases = readdirSync(join(FIX, "vectors", "cases")).filter((f) => f.endsWith(".journal.json")).sort();

test("eighteen acceptance cases", () => assert.equal(cases.length, 18));

for (const file of cases) {
  const name = file.replace(/\.journal\.json$/, "");
  test(`${name}: postings, roots, documents and close hashes as the vectors`, () => {
    const journal = rd<Journal>(`vectors/cases/${file}`);
    const expected = rd(`vectors/${name}.expected.json`);
    const res = resolveJournal(journal, { chart, policy: policyOf(journal, policies) });
    assert.equal(res.streamId.toString(), expected.streamId);
    assert.equal(res.chart.chartId, expected.chartId);
    assert.equal(res.policy.id, expected.policy);
    assert.equal(res.policyId, expected.policyId);
    assert.deepEqual(res.authorization, expected.authorization);
    assert.deepEqual(res.violations.map((v) => ({ ...v, close: v.close === undefined ? undefined : v.close })), expected.violations.map((v: any) => ({ ...v, close: v.close === undefined ? undefined : v.close })));
    assert.equal(res.postings.length, expected.postings.length);
    res.postings.forEach((p, i) => {
      const e = expected.postings[i];
      assert.equal(p.ref, e.ref);
      assert.equal(p.hash, e.postingHash, `${name} ${p.ref}: postingHash`);
      assert.equal(p.struct.postingRef, e.struct.postingRef);
      assert.equal(p.struct.measurementHash, e.struct.measurementHash, `${p.ref}: measurementHash`);
      assert.equal(p.struct.evidenceHash, e.struct.evidenceHash, `${p.ref}: evidenceHash`);
      assert.equal(p.struct.dimensionsHash, e.struct.dimensionsHash, `${p.ref}: dimensionsHash`);
    });
    assert.equal(res.closes.length, expected.closes.length);
    res.closes.forEach((c, i) => {
      const e = expected.closes[i];
      const at = `${name} close ${i} (period ${c.periodIndex} v${c.version})`;
      assert.deepEqual([c.periodIndex, c.version, c.periodStart, c.periodEnd, c.cutoff, c.activity], [e.periodIndex, e.version, e.periodStart, e.periodEnd, e.cutoff, e.activity], at);
      assert.deepEqual([c.prevCloseHash, c.revises, Boolean(c.affected)], [e.prevCloseHash, e.revises, e.affected], `${at}: succession`);
      assert.deepEqual([c.tables.journalRoot, c.tables.postingCount, c.tables.trialBalanceRoot, c.tables.quantityRoot, c.tables.debitTotal.toString(), c.tables.creditTotal.toString()], [e.journalRoot, e.postingCount, e.trialBalanceRoot, e.quantityRoot, e.debitTotal, e.creditTotal], `${at}: roots and totals`);
      assert.equal(jcsOfDocument(c.document), jcsOfDocument(e.document), `${at}: the period-close document`);
      assert.equal(c.documentHash, e.documentHash, `${at}: documentHash`);
      assert.equal(canonicalHash(e.document), e.documentHash, `${at}: the vector's own document hashes to its documentHash`);
      assert.equal(c.closeHash, e.closeHash, `${at}: closeHash`);
      assert.equal(c.lots.root, e.lotTableRoot, `${at}: lotTableRoot`);
      assert.equal(c.closedAt ?? null, e.closedAt ?? null, `${at}: closedAt`);
      assert.equal(c.authorizationVerified, e.authorizationVerified, `${at}: authorizationVerified`);
    });
    for (const snap of expected.statusTimeline ?? []) assert.deepEqual(res.statusesAt(snap.at), snap.statuses, `${name}: statuses at ${snap.at}`);
  });
}
