import { jcs, sha256Hex } from "./canonical.js";
import { countsCommitment, evidenceCommitment, measureIdOf, resultsCommitment, sefId, tableHash, UnitKind, Validity, Verdict, DeltaValidity, type CountTable, type MeasureInput, type MetricValue } from "./sef.js";

/**
 * FOGA's recomputation client for ERC-8568 (Section 7 and Section 8): the base algorithm family (`sef:joint-counts/v1`,
 * `sef:share/v1`) over the integer tables of an observation manifest, the two normative-optional decompositions, the
 * verdict procedure of a comparison, and the documents' digests. Written against the ERC's text and held to its
 * vectors (test/fixtures/sef); it shares no code with the upstream clients, which is the point of a recomputation.
 *
 * Arithmetic: counts are integers; the entropies are computed in doubles from exact rationals (count / n) and
 * quantized once at the end — multiplied by 10^6 and rounded to the nearest integer, ties to even (Section 7.3). A tie
 * is recognized within 1e-9 of the half, which is where the exact rational cases (halves of bits) land in doubles.
 * A client that meets a quantity it does not implement reports UNSUPPORTED, never a default (Section 2).
 */

// ------------------------------------------------------------------------------------------------ documents

export interface MeasureMetric {
  id: string;
  algorithm: string;
  unit: keyof typeof UnitKind;
  input?: { table?: string; quantity?: string; numerator?: string[]; denominator?: "n" | "eligible"; includeUnknown?: boolean };
}
export interface MeasureDescriptor {
  format: "sef:measure-descriptor/v1";
  title?: string;
  version?: number;
  samplingUnit?: string;
  axes: Record<string, { declaredLabels: string[]; classification?: string }>;
  tables: Record<string, { axes: string[]; target?: "diagonal" | Record<string, string>; [k: string]: unknown }>;
  precision?: string;
  metrics: MeasureMetric[];
  [k: string]: unknown;
}
export interface ManifestTable {
  name: string;
  axes: string[];
  counts: number[] | number[][];
  target?: "diagonal" | Record<string, string>;
  unknown?: number;
  eligible?: number;
}
export interface ObservationManifest {
  format: "sef:observation-manifest/v1";
  measureId: string;
  seriesId?: string;
  scopeRuleHash: string;
  scopeInstanceHash?: string;
  contextHash?: string;
  window: { start: number; end: number };
  source?: { blockNumber: number; blockHash: string };
  axes: Record<string, string[]>;
  tables: ManifestTable[];
  evidence: { kind: string; digest: string }[];
  disclosure?: unknown;
  [k: string]: unknown;
}
export interface ComparisonPolicy {
  format: "sef:comparison-policy/v1";
  question?: string;
  defaultMode?: "DIRECT" | "ADJUSTED" | "EXCLUDE";
  perMetric?: Record<string, { mode?: "DIRECT" | "ADJUSTED" | "EXCLUDE"; adjustment?: { kind: string; weights?: number[]; replayRef?: string } }>;
  [k: string]: unknown;
}

/** SHA-256 over the RFC 8785 form of a document (Section 6.1), as `descriptorHash`, `scopeRuleHash`, `planHash`, `policyHash`, `scopeInstanceHash` and `contextHash` are made. */
export function documentDigest(doc: unknown): string {
  return sha256Hex(jcs(doc));
}

/** A measure descriptor as the registry takes it: metric ids, algorithm ids and units in the descriptor's order, and the descriptor's digest. */
export function measureInputOf(d: MeasureDescriptor, descriptorURI = ""): MeasureInput {
  return { descriptorHash: documentDigest(d), descriptorURI, metrics: d.metrics.map((m) => ({ metricId: sefId(m.id), algorithmId: sefId(m.algorithm), unit: UnitKind[m.unit] })) };
}

export function measureIdOfDescriptor(d: MeasureDescriptor): string {
  return measureIdOf(measureInputOf(d));
}

// ------------------------------------------------------------------------------------------------ arithmetic (Section 7.1)

const LOG2 = Math.log(2);
const log2 = (x: number): number => Math.log(x) / LOG2;

/** H of an integer histogram in bits; null when the total is zero (no estimate). */
export function entropyBits(counts: readonly number[]): number | null {
  let n = 0;
  for (const c of counts) {
    if (!Number.isInteger(c) || c < 0) throw new Error("counts must be non-negative integers");
    n += c;
  }
  if (n === 0) return null;
  let h = 0;
  for (const c of counts) if (c > 0) h -= (c / n) * log2(c / n);
  return h;
}

/** x·10^6 rounded to the nearest integer, ties to even; a tie within 1e-9 of the half counts as one (Section 7.3). */
export function quantizeMicro(x: number | null): number | null {
  if (x === null) return null;
  const scaled = x * 1e6;
  const lower = Math.floor(scaled);
  const frac = scaled - lower;
  if (Math.abs(frac - 0.5) < 1e-9) return lower % 2 === 0 ? lower : lower + 1;
  return Math.round(scaled);
}

/** A two-axis table: rows X, columns Z, with the declared category counts K_X and K_Z. */
export class JointTable {
  readonly rows: number[][];
  readonly rowSums: number[];
  readonly colSums: number[];
  readonly n: number;
  constructor(
    rows: number[][],
    readonly kRows: number = rows.length,
    readonly kCols: number = rows[0]?.length ?? 0,
  ) {
    if (!rows.length || rows.some((r) => r.length !== rows[0].length)) throw new Error("a joint table needs rows of one length");
    this.rows = rows.map((r) => r.map(Number));
    this.rowSums = this.rows.map((r) => r.reduce((a, b) => a + b, 0));
    this.colSums = this.rows[0].map((_, j) => this.rows.reduce((a, r) => a + r[j], 0));
    this.n = this.rowSums.reduce((a, b) => a + b, 0);
  }
  hRows(): number | null {
    return entropyBits(this.rowSums);
  }
  hCols(): number | null {
    return entropyBits(this.colSums);
  }
  hJoint(): number | null {
    return entropyBits(this.rows.flat());
  }
  /** H(Z | X) = Σ_x p(x) H(Z | X = x). */
  hColsGivenRows(): number | null {
    if (this.n === 0) return null;
    let h = 0;
    this.rows.forEach((row, i) => {
      const e = entropyBits(row);
      if (e !== null) h += (this.rowSums[i] / this.n) * e;
    });
    return h;
  }
  hRowsGivenCols(): number | null {
    if (this.n === 0) return null;
    let h = 0;
    this.colSums.forEach((s, j) => {
      if (s > 0) h += (s / this.n) * (entropyBits(this.rows.map((r) => r[j])) as number);
    });
    return h;
  }
  /** I(X; Z) = H(Z) − H(Z | X). */
  mi(): number | null {
    if (this.n === 0) return null;
    return (this.hCols() as number) - (this.hColsGivenRows() as number);
  }
  /** U(X ← Z) = I / H(X); undefined when H(X) = 0. */
  uRowsFromCols(): number | null {
    const hx = this.hRows();
    if (hx === null || hx === 0) return null;
    return (hx - (this.hRowsGivenCols() as number)) / hx;
  }
  uColsFromRows(): number | null {
    const hz = this.hCols();
    if (hz === null || hz === 0) return null;
    return (this.mi() as number) / hz;
  }
  kObservedRows(): number {
    return this.rowSums.filter((s) => s > 0).length;
  }
  kObservedCols(): number {
    return this.colSums.filter((s) => s > 0).length;
  }
  normalizedRows(): number | null {
    const h = this.hRows();
    return h === null || this.kRows <= 1 ? null : h / log2(this.kRows);
  }
  normalizedCols(): number | null {
    const h = this.hCols();
    return h === null || this.kCols <= 1 ? null : h / log2(this.kCols);
  }
  /** The share of counted units whose column is not the row's target column: the diagonal unless a map says otherwise. */
  mismatch(target?: Map<number, number>): number | null {
    if (this.n === 0) return null;
    let onTarget = 0;
    this.rows.forEach((row, i) => {
      const t = target ? target.get(i) : i;
      if (t !== undefined && t >= 0 && t < row.length) onTarget += row[t];
    });
    return (this.n - onTarget) / this.n;
  }
}

/** Section 9.1: the change of a stratum-weighted entropy split into a within-stratum part and a composition part (Kitagawa), plus the standardized readings under given weights. */
export function compositionDecomposition(t0: JointTable, t1: JointTable, weights?: number[]): { raw0: number | null; raw1: number | null; rawDelta: number | null; within: number | null; composition: number | null; standard0: number | null; standard1: number | null; standardDelta: number | null; missingStrata: number[] } {
  if (t0.rows.length !== t1.rows.length) throw new Error("the two tables have different strata");
  const S = t0.rows.length;
  const out = { raw0: null as number | null, raw1: null as number | null, rawDelta: null as number | null, within: null as number | null, composition: null as number | null, standard0: null as number | null, standard1: null as number | null, standardDelta: null as number | null, missingStrata: [] as number[] };
  if (t0.n === 0 || t1.n === 0) {
    out.missingStrata = [...Array(S).keys()];
    return out;
  }
  const p0 = t0.rowSums.map((s) => s / t0.n);
  const p1 = t1.rowSums.map((s) => s / t1.n);
  const h0 = t0.rows.map((r) => entropyBits(r));
  const h1 = t1.rows.map((r) => entropyBits(r));
  let raw0 = 0;
  let raw1 = 0;
  let within = 0;
  let composition = 0;
  const missing: number[] = [];
  for (let s = 0; s < S; s++) {
    if (h0[s] !== null) raw0 += p0[s] * (h0[s] as number);
    if (h1[s] !== null) raw1 += p1[s] * (h1[s] as number);
    if (h0[s] === null || h1[s] === null) {
      missing.push(s);
      continue;
    }
    within += ((p1[s] + p0[s]) / 2) * ((h1[s] as number) - (h0[s] as number));
    composition += (((h1[s] as number) + (h0[s] as number)) / 2) * (p1[s] - p0[s]);
  }
  out.raw0 = quantizeMicro(raw0);
  out.raw1 = quantizeMicro(raw1);
  out.rawDelta = quantizeMicro(raw1 - raw0);
  out.missingStrata = missing;
  if (!missing.length) {
    out.within = quantizeMicro(within);
    out.composition = quantizeMicro(composition);
  }
  if (weights) {
    if (weights.length !== S || weights.some((w) => w < 0)) throw new Error("the standardized weights do not fit the strata");
    const total = weights.reduce((a, b) => a + b, 0);
    if (total === 0) throw new Error("the standardized weights sum to zero");
    if (!missing.length) {
      let s0 = 0;
      let s1 = 0;
      for (let s = 0; s < S; s++) {
        s0 += (weights[s] / total) * (h0[s] as number);
        s1 += (weights[s] / total) * (h1[s] as number);
      }
      out.standard0 = quantizeMicro(s0);
      out.standard1 = quantizeMicro(s1);
      out.standardDelta = quantizeMicro(s1 - s0);
    }
  }
  return out;
}

/** Section 9.2: H(after | before) and H(before | after) of a paired-state table, and their difference. */
export function pairedDecomposition(t: JointTable): { forwardMicrobit: number | null; backwardMicrobit: number | null; netMicrobit: number | null } {
  const f = t.hColsGivenRows();
  const b = t.hRowsGivenCols();
  if (f === null || b === null) return { forwardMicrobit: null, backwardMicrobit: null, netMicrobit: null };
  return { forwardMicrobit: quantizeMicro(f), backwardMicrobit: quantizeMicro(b), netMicrobit: quantizeMicro(f - b) };
}

// ------------------------------------------------------------------------------------------------ manifests

export class Manifest {
  readonly axes: Record<string, string[]> = {};
  readonly tables = new Map<string, { axes: string[]; shape: number[]; flat: number[]; eligible: number; unknown: number; target?: "diagonal" | Record<string, string> }>();
  constructor(readonly doc: ObservationManifest) {
    if (doc.format !== "sef:observation-manifest/v1") throw new Error(`not an observation manifest: ${String((doc as { format?: unknown }).format)}`);
    for (const [k, v] of Object.entries(doc.axes ?? {})) this.axes[k] = [...v];
    for (const t of doc.tables ?? []) {
      const nested = Array.isArray(t.counts[0]);
      const shape = nested ? [t.counts.length, (t.counts[0] as number[]).length] : [t.counts.length];
      if (nested && (t.counts as number[][]).some((r) => r.length !== shape[1])) throw new Error(`table ${t.name}: ragged counts`);
      const flat: number[] = nested ? (t.counts as number[][]).flat() : [...(t.counts as number[])];
      if (t.axes.length !== shape.length) throw new Error(`table ${t.name}: ${t.axes.length} axes for a shape of ${shape.length}`);
      t.axes.forEach((a, i) => {
        if (!this.axes[a]) throw new Error(`table ${t.name}: unknown axis ${a}`);
        if (this.axes[a].length !== shape[i]) throw new Error(`table ${t.name}: axis ${a} has ${this.axes[a].length} labels, the counts ${shape[i]}`);
      });
      const observed = flat.reduce((a, b) => a + b, 0);
      const unknown = Number(t.unknown ?? 0);
      const eligible = Number(t.eligible ?? observed + unknown);
      if (eligible !== observed + unknown) throw new Error(`table ${t.name}: eligible ${eligible} is not observed ${observed} + unknown ${unknown}`);
      this.tables.set(t.name, { axes: t.axes, shape, flat, eligible, unknown, target: t.target });
    }
  }
  table(name: string) {
    const t = this.tables.get(name);
    if (!t) throw new Error(`no table ${name}`);
    return t;
  }
  joint(name: string): JointTable {
    const t = this.table(name);
    if (t.shape.length !== 2) throw new Error(`table ${name} is not two-axis`);
    const rows: number[][] = [];
    for (let i = 0; i < t.shape[0]; i++) rows.push(t.flat.slice(i * t.shape[1], (i + 1) * t.shape[1]));
    return new JointTable(rows, this.axes[t.axes[0]].length, this.axes[t.axes[1]].length);
  }
  histogram(name: string): { counts: number[]; labels: string[] } {
    const t = this.table(name);
    if (t.shape.length !== 1) throw new Error(`table ${name} is not one-axis`);
    return { counts: t.flat, labels: this.axes[t.axes[0]] };
  }
  targetMap(name: string): Map<number, number> | undefined {
    const t = this.table(name);
    if (t.target === undefined || t.target === "diagonal") return undefined;
    const rows = this.axes[t.axes[0]];
    const cols = this.axes[t.axes[1]];
    const m = new Map<number, number>();
    for (const [r, c] of Object.entries(t.target)) m.set(rows.indexOf(r), cols.indexOf(c));
    return m;
  }
  /** The tables as Section 6.2 hashes them, in manifest order. */
  countTables(): CountTable[] {
    return [...this.tables.entries()].map(([name, t]) => ({ name, axes: t.axes.map((a) => ({ id: a, labels: this.axes[a] })), counts: t.flat, eligible: t.eligible, unknown: t.unknown }));
  }
  countsCommitment(): string {
    return countsCommitment(this.countTables());
  }
  evidenceCommitment(): string {
    return evidenceCommitment(this.doc.evidence ?? []);
  }
  tableHashes(): Record<string, string> {
    return Object.fromEntries(this.countTables().map((t) => [t.name, tableHash(t)]));
  }
}

// ------------------------------------------------------------------------------------------------ metrics

export type ValidityName = keyof typeof Validity;

/** The unrounded value of a metric over a manifest: undefined = not reported (no such table), null = the mathematics gives none, a throw = unsupported. */
function rawMetric(metric: MeasureMetric, man: Manifest): number | null | undefined {
  const inp = metric.input ?? {};
  if (!inp.table || !man.tables.has(inp.table)) return undefined;
  const q = inp.quantity;
  if (metric.algorithm === "sef:joint-counts/v1") {
    const dims = man.table(inp.table).shape.length;
    if (dims === 2) {
      const jt = man.joint(inp.table);
      switch (q) {
        case "h-rows":
          return jt.hRows();
        case "h-cols":
          return jt.hCols();
        case "h-joint":
          return jt.hJoint();
        case "h-cols-given-rows":
          return jt.hColsGivenRows();
        case "h-rows-given-cols":
          return jt.hRowsGivenCols();
        case "mi":
          return jt.mi();
        case "u-rows-from-cols":
          return jt.uRowsFromCols();
        case "u-cols-from-rows":
          return jt.uColsFromRows();
        case "h-rows-normalized":
          return jt.normalizedRows();
        case "h-cols-normalized":
          return jt.normalizedCols();
        case "mismatch":
          return jt.mismatch(man.targetMap(inp.table));
        case "k-observed-rows":
          return jt.kObservedRows();
        case "k-observed-cols":
          return jt.kObservedCols();
        case "n":
          return jt.n;
        default:
          throw new Error(`unsupported quantity ${q}`);
      }
    }
    if (dims === 1) {
      const { counts, labels } = man.histogram(inp.table);
      switch (q) {
        case "h":
          return entropyBits(counts);
        case "h-normalized": {
          const h = entropyBits(counts);
          return h === null || labels.length <= 1 ? null : h / log2(labels.length);
        }
        case "k-observed":
          return counts.filter((c) => c > 0).length;
        case "n":
          return counts.reduce((a, b) => a + b, 0);
        default:
          throw new Error(`unsupported quantity ${q}`);
      }
    }
    throw new Error(`unsupported table rank ${dims}`);
  }
  if (metric.algorithm === "sef:share/v1") {
    const { counts, labels } = man.histogram(inp.table);
    const t = man.table(inp.table);
    let numerator = 0;
    for (const l of inp.numerator ?? []) {
      const i = labels.indexOf(l);
      if (i < 0) throw new Error(`unknown label ${l}`);
      numerator += counts[i];
    }
    if (inp.includeUnknown) numerator += t.unknown;
    const denominator = (inp.denominator ?? "n") === "eligible" ? t.eligible : counts.reduce((a, b) => a + b, 0);
    return denominator === 0 ? null : numerator / denominator;
  }
  throw new Error(`unsupported algorithm ${metric.algorithm}`);
}

export function computeMetric(metric: MeasureMetric, man: Manifest): { value: number | null; validity: ValidityName } {
  let raw: number | null | undefined;
  try {
    raw = rawMetric(metric, man);
  } catch {
    return { value: null, validity: "UNSUPPORTED" };
  }
  if (raw === undefined) return { value: null, validity: "NOT_REPORTED" };
  if (raw === null) return { value: null, validity: "UNDEFINED" };
  const value = metric.unit === "MICROBIT" || metric.unit === "PPM" ? quantizeMicro(raw) : Math.trunc(raw);
  return { value, validity: "VALID" };
}

export interface Recomputation {
  descriptorHash: string;
  measureId: string;
  measureIdMatchesManifest: boolean;
  countsCommitment: string;
  evidenceCommitment: string;
  resultsCommitment: string;
  values: MetricValue[];
  results: { metricId: string; value: number | null; validity: ValidityName }[];
}

/** Recompute an observation from its manifest under its measure: the values as the registry stores them and the three commitments. */
export function recompute(descriptor: MeasureDescriptor, manifest: ObservationManifest): Recomputation {
  const man = new Manifest(manifest);
  const input = measureInputOf(descriptor);
  const measureId = measureIdOf(input);
  const results = descriptor.metrics.map((m) => ({ metricId: m.id, ...computeMetric(m, man) }));
  const values: MetricValue[] = results.map((r) => ({ value: r.value === null ? 0 : r.value, validity: Validity[r.validity] }));
  return {
    descriptorHash: input.descriptorHash,
    measureId,
    measureIdMatchesManifest: manifest.measureId === undefined || String(manifest.measureId).toLowerCase() === measureId,
    countsCommitment: man.countsCommitment(),
    evidenceCommitment: man.evidenceCommitment(),
    resultsCommitment: resultsCommitment(measureId, values),
    values,
    results,
  };
}

// ------------------------------------------------------------------------------------------------ comparison (Section 8)

/** The reason codes of Section 8.3: the high byte is the verdict's class (0x01 INCOMPARABLE, 0x02 INSUFFICIENT, 0x03 ADJUSTED). */
export const REASON = {
  SEMANTIC_CONFLICT: 0x0101,
  UNIT_CONFLICT: 0x0102,
  TARGET_CONFLICT: 0x0103,
  SCOPE_RULE_DIFFERS: 0x0104,
  QUESTION_NOT_ANSWERABLE: 0x0105,
  EVIDENCE_MISSING: 0x0201,
  NO_COMMON_STRATUM: 0x0202,
  ALGORITHM_UNSUPPORTED: 0x0203,
  CLOCK_NOT_ALIGNED: 0x0204,
  MATERIAL_UNAVAILABLE: 0x0205,
  PRECISION_INSUFFICIENT: 0x0206,
  VALUE_UNDEFINED: 0x0207,
  STANDARDIZED_WEIGHTS: 0x0301,
  COMMON_SCOPE_REPLAY: 0x0302,
  VERSIONED_MAPPING: 0x0303,
} as const;

export interface MetricVerdict {
  metricId: string;
  verdict: keyof typeof Verdict;
  reasonCode: number;
  delta: number;
  deltaValidity: keyof typeof DeltaValidity;
  adjustment: Record<string, unknown> | null;
}

export interface ComparisonResult {
  left: Recomputation;
  right: Recomputation;
  sameScopeRule: boolean;
  metrics: MetricVerdict[];
  policyHash: string;
}

/**
 * Compare two observations (right minus left) under a policy: DIRECT only with the same scope rule and VALID readings on
 * both sides, the difference formed from the unrounded values and quantized once; ADJUSTED with a declared adjustment;
 * INSUFFICIENT or INCOMPARABLE with the reason of its class.
 */
export function compare(descriptor: MeasureDescriptor, leftDoc: ObservationManifest, rightDoc: ObservationManifest, policy: ComparisonPolicy): ComparisonResult {
  if (policy.format !== "sef:comparison-policy/v1") throw new Error("not a comparison policy");
  const left = recompute(descriptor, leftDoc);
  const right = recompute(descriptor, rightDoc);
  const lman = new Manifest(leftDoc);
  const rman = new Manifest(rightDoc);
  const sameScopeRule = String(leftDoc.scopeRuleHash ?? "").toLowerCase() === String(rightDoc.scopeRuleHash ?? "").toLowerCase();
  const metrics = descriptor.metrics.map((m, idx): MetricVerdict => {
    const rule = policy.perMetric?.[m.id] ?? { mode: policy.defaultMode ?? "DIRECT" };
    const mode = rule.mode ?? policy.defaultMode ?? "DIRECT";
    const lv = left.results[idx];
    const rv = right.results[idx];
    const e: MetricVerdict = { metricId: m.id, verdict: "INSUFFICIENT", reasonCode: REASON.ALGORITHM_UNSUPPORTED, delta: 0, deltaValidity: "NONE", adjustment: null };
    const delta = (): number => {
      if (m.unit !== "MICROBIT" && m.unit !== "PPM") return (rv.value as number) - (lv.value as number);
      return quantizeMicro((rawMetric(m, rman) as number) - (rawMetric(m, lman) as number)) as number;
    };
    if (mode === "EXCLUDE") return { ...e, verdict: "INCOMPARABLE", reasonCode: REASON.QUESTION_NOT_ANSWERABLE };
    if (lv.validity === "UNSUPPORTED" || rv.validity === "UNSUPPORTED") return { ...e, verdict: "INSUFFICIENT", reasonCode: REASON.ALGORITHM_UNSUPPORTED };
    if (lv.validity !== "VALID" || rv.validity !== "VALID") return { ...e, verdict: "INSUFFICIENT", reasonCode: lv.validity === "UNDEFINED" || rv.validity === "UNDEFINED" ? REASON.VALUE_UNDEFINED : REASON.EVIDENCE_MISSING };
    if (mode === "DIRECT") {
      if (!sameScopeRule) return { ...e, verdict: "INCOMPARABLE", reasonCode: REASON.SCOPE_RULE_DIFFERS };
      return { ...e, verdict: "DIRECT", reasonCode: 0, delta: delta(), deltaValidity: "VALID" };
    }
    if (mode === "ADJUSTED") {
      const adj = rule.adjustment ?? { kind: "" };
      if (adj.kind === "standardized-weights" && m.input?.table) {
        const dec = compositionDecomposition(lman.joint(m.input.table), rman.joint(m.input.table), adj.weights);
        if (dec.missingStrata.length) return { ...e, verdict: "INSUFFICIENT", reasonCode: REASON.NO_COMMON_STRATUM, adjustment: { missingStrata: dec.missingStrata } };
        return { ...e, verdict: "ADJUSTED", reasonCode: REASON.STANDARDIZED_WEIGHTS, delta: dec.standardDelta as number, deltaValidity: "VALID", adjustment: { kind: adj.kind, weights: adj.weights, decomposition: dec } };
      }
      if (adj.kind === "common-scope-replay") return { ...e, verdict: "ADJUSTED", reasonCode: REASON.COMMON_SCOPE_REPLAY, delta: delta(), deltaValidity: "VALID", adjustment: { kind: adj.kind, replayRef: adj.replayRef } };
      return { ...e, verdict: "INSUFFICIENT", reasonCode: REASON.ALGORITHM_UNSUPPORTED };
    }
    return e;
  });
  return { left, right, sameScopeRule, metrics, policyHash: documentDigest(policy) };
}

/** A comparison's metrics as the registry takes them. */
export function metricComparisonsOf(c: ComparisonResult): { verdict: number; reasonCode: number; delta: bigint; deltaValidity: number; adjustmentHash: string }[] {
  return c.metrics.map((m) => ({
    verdict: Verdict[m.verdict],
    reasonCode: m.reasonCode,
    delta: BigInt(m.delta),
    deltaValidity: DeltaValidity[m.deltaValidity],
    adjustmentHash: m.adjustment ? sha256Hex(jcs(m.adjustment)) : "0x" + "00".repeat(32),
  }));
}
