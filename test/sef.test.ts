import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SEF_INTERFACE_IDS, SEF_TAGS, countsCommitment, evidenceCommitment, sefId, tableHash } from "../src/core/sef.js";
import { JointTable, Manifest, compare, compositionDecomposition, entropyBits, measureIdOfDescriptor, measureInputOf, pairedDecomposition, quantizeMicro, recompute, type ComparisonPolicy, type MeasureDescriptor, type ObservationManifest } from "../src/core/sef-recompute.js";

/**
 * ERC-8568 offline: FOGA's recomputation client held to the ERC's vectors (test/fixtures/sef/SOURCE.md) — the arithmetic
 * of Section 7 (histograms, allocation tables, the two decompositions, propagation shares), the byte-level encodings of
 * Sections 5 and 6 (domain tags, identifiers, table hashes, the three commitments of each example manifest, two
 * negatives), and the verdict procedure of Section 8 over the example policies.
 */
const FIX = join(process.cwd(), "test", "fixtures", "sef");
const rd = <T>(p: string): T => JSON.parse(readFileSync(join(FIX, p), "utf8")) as T;
const math = rd<any>("vectors/math-vectors.json");
const enc = rd<any>("vectors/encoding-vectors.json");
const reference = rd<MeasureDescriptor>("examples/measure-reference-v1.json");

test("arithmetic: histograms, allocation tables, paired and composition decompositions, propagation shares", () => {
  for (const h of math.histograms) {
    const hv = entropyBits(h.counts);
    assert.equal(h.counts.reduce((a: number, b: number) => a + b, 0), h.expected.n);
    assert.equal(h.counts.filter((c: number) => c > 0).length, h.expected.kObserved);
    assert.equal(quantizeMicro(hv), h.expected.hMicrobit);
    assert.equal(quantizeMicro(hv === null || h.expected.kDeclared <= 1 ? null : hv / Math.log2(h.expected.kDeclared)), h.expected.normalizedPpm);
  }
  for (const a of math.allocation) {
    const jt = new JointTable(a.table);
    const e = a.expected;
    assert.deepEqual(
      [quantizeMicro(jt.hRows()), quantizeMicro(jt.hCols()), quantizeMicro(jt.hColsGivenRows()), quantizeMicro(jt.hRowsGivenCols()), quantizeMicro(jt.mi()), quantizeMicro(jt.uRowsFromCols()), quantizeMicro(jt.mismatch())],
      [e.hTaskMicrobit, e.hRoleMicrobit, e.hRoleGivenTaskMicrobit, e.hTaskGivenRoleMicrobit, e.miMicrobit, e.uTaskFromRolePpm, e.mismatchPpm],
    );
  }
  for (const p of math.paired) assert.deepEqual(pairedDecomposition(new JointTable(p.table)), p.expected);
  const c = compositionDecomposition(new JointTable(math.composition.table0), new JointTable(math.composition.table1), math.composition.standardWeights) as Record<string, unknown>;
  for (const [k, v] of Object.entries(math.composition.expectedMicrobits)) assert.equal(c[k], v, k);
  for (const p of math.propagation) {
    if (p.versions) {
      const labels = [...new Set<number>([...p.versions, p.target])].sort((a, b) => a - b);
      const counts = labels.map((l) => p.versions.filter((v: number) => v === l).length);
      assert.equal(quantizeMicro(entropyBits(counts)), p.expected.hVersionMicrobit);
      assert.equal(quantizeMicro(counts[labels.indexOf(p.target)] / counts.reduce((a, b) => a + b, 0)), p.expected.targetCoveragePpm);
    } else {
      assert.equal(quantizeMicro(p.onTime / p.due), p.expected.lowerPpm);
      assert.equal(quantizeMicro((p.onTime + p.unknown) / p.due), p.expected.upperPpm);
    }
  }
});

test("quantization: ties to even at the micro unit, differences quantized once", () => {
  assert.equal(quantizeMicro(0.0000005), 0);
  assert.equal(quantizeMicro(0.0000015), 2);
  assert.equal(quantizeMicro(0.0000025), 2);
  assert.equal(quantizeMicro(null), null);
  // 1/3 and 2/3 of a bit round to 333333 and 666667; their difference, formed before rounding, is 333333, not 333334
  assert.equal(quantizeMicro(2 / 3) - quantizeMicro(1 / 3), 333334);
  assert.equal(quantizeMicro(2 / 3 - 1 / 3), 333333);
});

test("encodings: domain tags, metric and algorithm ids, the reference measure, a table hash, the empty commitments", () => {
  assert.equal(SEF_TAGS.TYPE_MEASURE, enc.domainTags["sef.type.measure.v1"]);
  assert.equal(SEF_TAGS.TYPE_OBSERVATION, enc.domainTags["sef.type.observation.v1"]);
  assert.equal(SEF_TAGS.COMMIT_COUNTS, enc.domainTags["sef.commit.counts.v1"]);
  assert.equal(SEF_TAGS.COMMIT_RESULTS, enc.domainTags["sef.commit.results.v1"]);
  for (const [id, hash] of Object.entries<string>(enc.metricIds)) assert.equal(sefId(id), hash, id);
  for (const [id, hash] of Object.entries<string>(enc.algorithmIds)) assert.equal(sefId(id), hash, id);
  const input = measureInputOf(reference);
  assert.equal(input.descriptorHash, enc.measure.descriptorHash);
  assert.equal(measureIdOfDescriptor(reference), enc.measure.measureId);
  assert.equal(
    tableHash({ name: "allocation", axes: [{ id: "task", labels: ["task-1", "task-2"] }, { id: "role", labels: ["role-1", "role-2", "role-3", "role-4"] }], counts: [3, 3, 3, 3, 4, 0, 0, 0], eligible: 16, unknown: 0 }),
    enc.tableHashExample.value,
  );
  assert.equal(countsCommitment([]), enc.emptyCountsCommitment);
  assert.equal(evidenceCommitment([]), enc.emptyEvidenceCommitment);
  const ids = rd<Record<string, string>>("vectors/interface-ids.json");
  assert.equal(SEF_INTERFACE_IDS.ISEFMeasureRegistry, ids.ISEFMeasureRegistry);
  assert.equal(SEF_INTERFACE_IDS.ISwarmEntropyRegistry, ids.ISwarmEntropyRegistry);
});

test("the six example manifests recompute to the ERC's commitments and values; a changed cell or axis order changes the counts commitment", () => {
  for (const m of enc.manifests) {
    const manifest = rd<ObservationManifest>(`examples/${m.manifest}`);
    const r = recompute(reference, manifest);
    assert.equal(r.measureIdMatchesManifest, true, m.manifest);
    assert.equal(r.countsCommitment, m.countsCommitment, `${m.manifest} counts`);
    assert.equal(r.evidenceCommitment, m.evidenceCommitment, `${m.manifest} evidence`);
    assert.equal(r.resultsCommitment, m.resultsCommitment, `${m.manifest} results`);
    assert.deepEqual(
      r.values.map((v) => Number(v.value)),
      m.values,
      `${m.manifest} values`,
    );
    assert.deepEqual(
      r.values.map((v) => v.validity),
      m.validity,
      `${m.manifest} validity`,
    );
  }
  const base = rd<ObservationManifest>(`examples/${enc.negative.oneCellChanged.base}`);
  const changed = structuredClone(base);
  (changed.tables[0].counts as number[][])[0][0] -= 1;
  assert.equal(new Manifest(changed).countsCommitment(), enc.negative.oneCellChanged.countsCommitment);
  const swapped = structuredClone(base);
  swapped.axes.role = [...swapped.axes.role].reverse();
  swapped.tables[0].counts = (swapped.tables[0].counts as number[][]).map((row) => [...row].reverse());
  assert.equal(new Manifest(swapped).countsCommitment(), enc.negative.axisOrderSwapped.countsCommitment);
});

test("comparison: DIRECT under one scope rule with the difference quantized once; a restriction is never DIRECT; an undefined reading is INSUFFICIENT", () => {
  const direct = rd<ComparisonPolicy>("examples/policy-direct.json");
  const before = rd<ObservationManifest>("examples/case-a-before.json");
  const after = rd<ObservationManifest>("examples/case-a-after.json");
  const c = compare(reference, before, after, direct);
  assert.equal(c.sameScopeRule, true);
  // every allocation metric of case A is VALID on both sides: DIRECT, with the delta the two stored readings give
  const hRoleGivenTask = c.metrics.find((m) => m.metricId === "sef:allocation/h-role-given-task/v1")!;
  assert.equal(hRoleGivenTask.verdict, "DIRECT");
  assert.equal(hRoleGivenTask.reasonCode, 0);
  assert.equal(hRoleGivenTask.delta, Number(c.right.values[2].value) - Number(c.left.values[2].value));
  assert.equal(hRoleGivenTask.deltaValidity, "VALID");
  // a child series restricts the scope rule: no DIRECT verdict across it, whatever the numbers
  const child = rd<ObservationManifest>("examples/case-c-child-task1.json");
  const parentBefore = rd<ObservationManifest>("examples/case-c-replay-before.json");
  const restricted = compare(reference, parentBefore, child, direct);
  assert.equal(restricted.sameScopeRule, false);
  for (const m of restricted.metrics) assert.ok(m.verdict === "INCOMPARABLE" || m.verdict === "INSUFFICIENT", `${m.metricId}: ${m.verdict}`);
  assert.ok(restricted.metrics.some((m) => m.verdict === "INCOMPARABLE" && m.reasonCode === 0x0104));
  // the replay policy compares the same group in two windows as ADJUSTED with the replay as its adjustment
  const replay = rd<ComparisonPolicy>("examples/policy-case-c-replay.json");
  const replayed = compare(reference, parentBefore, rd<ObservationManifest>("examples/case-c-replay-after.json"), replay);
  assert.ok(replayed.metrics.some((m) => m.verdict === "ADJUSTED" && m.reasonCode === 0x0302));
  // a reading the mathematics does not define (one observed category) makes the metric INSUFFICIENT, reason VALUE_UNDEFINED
  const single = structuredClone(before);
  single.tables[0].counts = [
    [4, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const u = compare(reference, single, after, direct).metrics.find((m) => m.metricId === "sef:allocation/u-task-from-role/v1")!;
  assert.equal(u.verdict, "INSUFFICIENT");
  assert.equal(u.reasonCode, 0x0207);
});
