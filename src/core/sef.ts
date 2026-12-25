import { AbiCoder, keccak256, toUtf8Bytes, type Contract, type ContractRunner } from "ethers";
import { eventArgs, type World } from "./world.js";

/**
 * ERC-8568 Swarm Entropy Framework (SEF), as the world layer knows it (4.0.0): the step ids of the measure registry and
 * the observation registry (bound to the measure registry at deployment), the ERC-165 ids the upstream vectors publish,
 * the enumerations of the ERC's objects, and the canonical encodings of Sections 5 and 6 — identifiers, table hashes
 * and the three commitments an observation carries. The arithmetic (Section 7) is in sef-recompute.ts.
 *
 * A native subject is an ERC-8447 swarm of the same chain, checked against its registry when a series is opened and
 * again, for the issuer's standing, when an observation is recorded; the registry stores provenance, structure,
 * commitments and relations, and FOGA's recomputation client (not the chain) computes every value.
 */
export const SEF = {
  measures: "8568/SEFMeasureRegistry",
  registry: "8568/SwarmEntropyRegistry",
} as const;

/** As published in assets/erc-8568/vectors/interface-ids.json; the ERC-8447 id is the one the registry checks a native subject's registry for. */
export const SEF_INTERFACE_IDS = {
  ISEFMeasureRegistry: "0x2fa64a3d",
  ISwarmEntropyRegistry: "0x1290218a",
  ISwarmRegistry8447: "0x085203a4",
} as const;

export const SubjectKind = { NATIVE_SWARM: 0, EXTERNAL: 1 } as const;
export const UnitKind = { MICROBIT: 0, PPM: 1, COUNT: 2, BYTES: 3, SECONDS: 4 } as const;
export const UnitKindName = ["MICROBIT", "PPM", "COUNT", "BYTES", "SECONDS"] as const;
export const Validity = { NOT_REPORTED: 0, VALID: 1, UNDEFINED: 2, INSUFFICIENT_PRECISION: 3, UNSUPPORTED: 4 } as const;
export const ValidityName = ["NOT_REPORTED", "VALID", "UNDEFINED", "INSUFFICIENT_PRECISION", "UNSUPPORTED"] as const;
export const IssuerRole = { EXTERNAL: 0, SWARM_ACCOUNT: 1, REPRESENTATIVE: 2, MEMBER: 3 } as const;
export const IssuerRoleName = ["EXTERNAL", "SWARM_ACCOUNT", "REPRESENTATIVE", "MEMBER"] as const;
export const Coverage = { UNKNOWN: 0, NONE_WITHIN_COVERAGE: 1, OBSERVED: 2 } as const;
export const RuleBoundaryName = ["UNKNOWN", "OPEN", "GATED", "CLOSED"] as const;
export const SeriesStatusName = ["NONE", "OPEN", "SEALED"] as const;
export const ObservationStatusName = ["NONE", "RECORDED", "SUPERSEDED", "WITHDRAWN"] as const;
export const Verdict = { INCOMPARABLE: 0, INSUFFICIENT: 1, DIRECT: 2, ADJUSTED: 3 } as const;
export const VerdictName = ["INCOMPARABLE", "INSUFFICIENT", "DIRECT", "ADJUSTED"] as const;
export const DeltaValidity = { NONE: 0, VALID: 1, INSUFFICIENT_PRECISION: 2 } as const;
export const ComparisonStateName = ["NONE", "CURRENT", "STALE"] as const;
export const RecomputationLevel = { COMMITMENT_ONLY: 0, FROM_COUNTS: 1, FROM_RAW_EVIDENCE: 2 } as const;
export const RecomputationLevelName = ["COMMITMENT_ONLY", "FROM_COUNTS", "FROM_RAW_EVIDENCE"] as const;
export const RecomputationOutcome = { MATCH: 0, DIVERGENT: 1, MATERIAL_UNAVAILABLE: 2 } as const;
export const RecomputationOutcomeName = ["MATCH", "DIVERGENT", "MATERIAL_UNAVAILABLE"] as const;

/** Domain tags (Section 14): keccak256 of the ASCII strings. */
export const SEF_TAGS = {
  TYPE_MEASURE: keccak256(toUtf8Bytes("sef.type.measure.v1")),
  TYPE_SERIES: keccak256(toUtf8Bytes("sef.type.series.v1")),
  TYPE_OBSERVATION: keccak256(toUtf8Bytes("sef.type.observation.v1")),
  TYPE_COMPARISON: keccak256(toUtf8Bytes("sef.type.comparison.v1")),
  TYPE_RECOMPUTATION: keccak256(toUtf8Bytes("sef.type.recomputation.v1")),
  TYPE_ASSOCIATION: keccak256(toUtf8Bytes("sef.type.association.v1")),
  TYPE_ANNOTATION: keccak256(toUtf8Bytes("sef.type.annotation.v1")),
  COMMIT_COUNTS: keccak256(toUtf8Bytes("sef.commit.counts.v1")),
  COMMIT_EVIDENCE: keccak256(toUtf8Bytes("sef.commit.evidence.v1")),
  COMMIT_RESULTS: keccak256(toUtf8Bytes("sef.commit.results.v1")),
} as const;

/** The evidence reference kinds of Section 12, as the registry records them (keccak256 of the kind string). */
export const SEF_EVIDENCE_KINDS = {
  memberChange: "sef.evidence.member-change.v1",
  maintenanceCycle: "sef.evidence.maintenance-cycle.v1",
  informationIn: "sef.evidence.information-in.v1",
  informationOut: "sef.evidence.information-out.v1",
  selection: "sef.evidence.selection.v1",
  resourceChange: "sef.evidence.resource-change.v1",
  custom: "sef.evidence.custom.v1",
} as const;
export const ANNOTATION_OBJECTION = "sef.annotation.objection.v1";

/** `metricId` / `algorithmId` / an evidence or annotation kind: keccak256 of the identifier string. */
export function sefId(identifier: string): string {
  return keccak256(toUtf8Bytes(identifier));
}

const coder = AbiCoder.defaultAbiCoder();

export interface MetricSpec {
  metricId: string;
  algorithmId: string;
  unit: number;
}
export interface MeasureInput {
  descriptorHash: string;
  descriptorURI: string;
  metrics: MetricSpec[];
}
export interface Subject {
  kind: number;
  chainId: bigint | number;
  registry: string;
  id: string;
}
export interface SeriesInput {
  subject: Subject;
  measureId: string;
  scopeRuleHash: string;
  planHash: string;
  parentSeriesId: string;
  selectionHash: string;
  comparabilityClass: string;
  salt: string;
}
export interface MetricValue {
  value: bigint | number;
  validity: number;
}
export interface Flows {
  members: number;
  information: number;
  resources: number;
}
export interface Window {
  start: number;
  end: number;
}
export interface Commitments {
  counts: string;
  evidence: string;
  results: string;
}
export interface SourceRef {
  blockNumber: bigint | number;
  blockHash: string;
}
export interface ObservationInput {
  seriesId: string;
  window: Window;
  scopeInstanceHash: string;
  contextHash: string;
  source: SourceRef;
  commitments: Commitments;
  values: MetricValue[];
  role: number;
  flows: Flows;
  revises: string;
}
export interface MetricComparison {
  verdict: number;
  reasonCode: number;
  delta: bigint;
  deltaValidity: number;
  adjustmentHash: string;
}
export interface ComparisonInput {
  left: string;
  right: string;
  questionHash: string;
  policyHash: string;
  resultCommitment: string;
  metrics: MetricComparison[];
}
export interface RecomputationInput {
  observationId: string;
  methodHash: string;
  commitments: Commitments;
  level: number;
  outcome: number;
  values: MetricValue[];
}
export interface EvidenceRef {
  kind: string;
  version: number;
  chainId: bigint | number;
  registry: string;
  subject: string;
  ref: string;
  blockNumber: bigint | number;
  detailHash: string;
  metricMask: bigint | number;
}

/** An integer table of Section 6.2: axes in order, dense row-major counts, and the two denominators. */
export interface CountTable {
  name: string;
  axes: { id: string; labels: string[] }[];
  counts: bigint[] | number[];
  eligible: bigint | number;
  unknown: bigint | number;
}

export const ZERO32 = "0x" + "00".repeat(32);

// ------------------------------------------------------------------------------------------------ Section 5, identifiers

export function measureIdOf(m: MeasureInput): string {
  return keccak256(
    coder.encode(
      ["bytes32", "bytes32", "bytes32[]", "bytes32[]", "uint8[]"],
      [SEF_TAGS.TYPE_MEASURE, m.descriptorHash, m.metrics.map((x) => x.metricId), m.metrics.map((x) => x.algorithmId), m.metrics.map((x) => x.unit)],
    ),
  );
}

const SUBJECT = "tuple(uint8 kind, uint64 chainId, address registry, bytes32 id)";

export function seriesIdOf(chainId: bigint | number, registry: string, controller: string, s: SeriesInput): string {
  const content = keccak256(
    coder.encode(
      [SUBJECT, "bytes32", "bytes32", "bytes32", "bytes32", "bytes32", "bytes32", "bytes32"],
      [s.subject, s.measureId, s.scopeRuleHash, s.planHash, s.parentSeriesId, s.selectionHash, s.comparabilityClass, s.salt],
    ),
  );
  return keccak256(coder.encode(["bytes32", "uint256", "address", "address", "bytes32"], [SEF_TAGS.TYPE_SERIES, chainId, registry, controller, content]));
}

const WINDOW = "tuple(uint48 start, uint48 end)";
const SOURCE = "tuple(uint64 blockNumber, bytes32 blockHash)";
const COMMITMENTS = "tuple(bytes32 counts, bytes32 evidence, bytes32 results)";
const VALUES = "tuple(uint64 value, uint8 validity)[]";
const FLOWS = "tuple(uint8 members, uint8 information, uint8 resources)";

export function observationIdOf(chainId: bigint | number, registry: string, issuer: string, o: ObservationInput): string {
  const values = keccak256(coder.encode([VALUES], [o.values]));
  const content = keccak256(
    coder.encode(
      ["bytes32", WINDOW, "bytes32", "bytes32", SOURCE, COMMITMENTS, "bytes32", "uint8", FLOWS, "bytes32"],
      [o.seriesId, o.window, o.scopeInstanceHash, o.contextHash, o.source, o.commitments, values, o.role, o.flows, o.revises],
    ),
  );
  return keccak256(coder.encode(["bytes32", "uint256", "address", "address", "bytes32"], [SEF_TAGS.TYPE_OBSERVATION, chainId, registry, issuer, content]));
}

const METRIC_COMPARISONS = "tuple(uint8 verdict, uint16 reasonCode, int256 delta, uint8 deltaValidity, bytes32 adjustmentHash)[]";

export function comparisonIdOf(chainId: bigint | number, registry: string, issuer: string, c: ComparisonInput): string {
  const metrics = keccak256(coder.encode([METRIC_COMPARISONS], [c.metrics]));
  const content = keccak256(coder.encode(["bytes32", "bytes32", "bytes32", "bytes32", "bytes32", "bytes32"], [c.left, c.right, c.questionHash, c.policyHash, c.resultCommitment, metrics]));
  return keccak256(coder.encode(["bytes32", "uint256", "address", "address", "bytes32"], [SEF_TAGS.TYPE_COMPARISON, chainId, registry, issuer, content]));
}

export function recomputationIdOf(chainId: bigint | number, registry: string, attester: string, r: RecomputationInput): string {
  const values = keccak256(coder.encode([VALUES], [r.values]));
  const content = keccak256(coder.encode(["bytes32", "bytes32", COMMITMENTS, "uint8", "uint8", "bytes32"], [r.observationId, r.methodHash, r.commitments, r.level, r.outcome, values]));
  return keccak256(coder.encode(["bytes32", "uint256", "address", "address", "bytes32"], [SEF_TAGS.TYPE_RECOMPUTATION, chainId, registry, attester, content]));
}

export function associationIdOf(observationId: string, r: EvidenceRef): string {
  return keccak256(coder.encode(["bytes32", "bytes32", "bytes32", "uint16", "uint64", "address", "bytes32", "bytes32"], [SEF_TAGS.TYPE_ASSOCIATION, observationId, r.kind, r.version, r.chainId, r.registry, r.subject, r.ref]));
}

// ------------------------------------------------------------------------------------------------ Section 6.2, tables and commitments

export function axisHash(axis: { id: string; labels: string[] }): string {
  return keccak256(coder.encode(["bytes32", "bytes32"], [keccak256(toUtf8Bytes(axis.id)), keccak256(coder.encode(["string[]"], [axis.labels]))]));
}

/** A table's dense count array has one cell per label combination, row-major over its axes. */
export function tableShape(t: CountTable): number[] {
  return t.axes.map((a) => a.labels.length);
}

export function tableHash(t: CountTable): string {
  const shape = tableShape(t);
  const cells = shape.reduce((a, b) => a * b, 1);
  if (t.counts.length !== cells) throw new Error(`table ${t.name}: ${t.counts.length} counts for a shape of ${shape.join("x")} (${cells} cells)`);
  const observed = t.counts.reduce<bigint>((a, b) => a + BigInt(b), 0n);
  if (BigInt(t.eligible) !== observed + BigInt(t.unknown)) throw new Error(`table ${t.name}: eligible ${t.eligible} is not observed ${observed} + unknown ${t.unknown}`);
  return keccak256(
    coder.encode(
      ["bytes32", "bytes32[]", "uint32[]", "uint64[]", "uint64", "uint64"],
      [keccak256(toUtf8Bytes(t.name)), t.axes.map(axisHash), shape, t.counts.map((c) => BigInt(c)), t.eligible, t.unknown],
    ),
  );
}

export function countsCommitment(tables: CountTable[]): string {
  return keccak256(coder.encode(["bytes32", "bytes32[]"], [SEF_TAGS.COMMIT_COUNTS, tables.map(tableHash)]));
}

/** Evidence items: `(kind, digest)` pairs, hashed, sorted ascending and de-duplicated before the commitment. */
export function evidenceCommitment(items: { kind: string; digest: string }[]): string {
  const hashes = [...new Set(items.map((i) => keccak256(coder.encode(["bytes32", "bytes32"], [keccak256(toUtf8Bytes(i.kind)), i.digest]))))].sort((a, b) =>
    BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0,
  );
  return keccak256(coder.encode(["bytes32", "bytes32[]"], [SEF_TAGS.COMMIT_EVIDENCE, hashes]));
}

export function resultsCommitment(measureId: string, values: MetricValue[]): string {
  return keccak256(coder.encode(["bytes32", "bytes32", "uint64[]", "uint8[]"], [SEF_TAGS.COMMIT_RESULTS, measureId, values.map((v) => BigInt(v.value)), values.map((v) => v.validity)]));
}

// ------------------------------------------------------------------------------------------------ the kernel's view

export interface SeriesView {
  controller: string;
  subject: { kind: number; kindName: string; chainId: bigint; registry: string; id: string };
  measureId: string;
  scopeRuleHash: string;
  planHash: string;
  parentSeriesId: string;
  selectionHash: string;
  comparabilityClass: string;
  status: number;
  statusName: string;
  openedAt: number;
  sealedAt: number;
  observationCount: number;
}

export interface ObservationView {
  seriesId: string;
  issuer: string;
  role: number;
  roleName: string;
  issuerSeatEpoch: bigint;
  ruleBoundary: string;
  flows: Flows;
  window: Window;
  scopeInstanceHash: string;
  contextHash: string;
  source: { blockNumber: bigint; blockHash: string };
  commitments: Commitments;
  status: number;
  statusName: string;
  retrospective: boolean;
  registeredAt: number;
  registeredBlock: bigint;
  revises: string;
  supersededBy: string;
}

export class Entropy {
  constructor(readonly world: World) {}

  /** Whether this world carries both registries. */
  get available(): boolean {
    return this.world.has(SEF.measures) && this.world.has(SEF.registry);
  }
  get measuresAddress(): string {
    return this.world.address(SEF.measures);
  }
  get registryAddress(): string {
    return this.world.address(SEF.registry);
  }
  measures(runner?: ContractRunner): Contract {
    return this.world.contract(SEF.measures, runner);
  }
  registry(runner?: ContractRunner): Contract {
    return this.world.contract(SEF.registry, runner);
  }

  // ---- calldata

  encodeRegisterMeasure(m: MeasureInput): string {
    return this.measures().interface.encodeFunctionData("registerMeasure", [m]);
  }
  encodeOpenSeries(s: SeriesInput): string {
    return this.registry().interface.encodeFunctionData("openSeries", [s]);
  }
  encodeSealSeries(seriesId: string): string {
    return this.registry().interface.encodeFunctionData("sealSeries", [seriesId]);
  }
  encodeRecord(o: ObservationInput): string {
    return this.registry().interface.encodeFunctionData("record", [o]);
  }
  encodeWithdraw(observationId: string): string {
    return this.registry().interface.encodeFunctionData("withdraw", [observationId]);
  }
  encodeAssociate(observationId: string, refs: EvidenceRef[]): string {
    return this.registry().interface.encodeFunctionData("associate", [observationId, refs]);
  }
  encodeAttestRecomputation(r: RecomputationInput): string {
    return this.registry().interface.encodeFunctionData("attestRecomputation", [r]);
  }
  encodeAnnotate(target: string, kind: string, contentHash: string, uri: string): string {
    return this.registry().interface.encodeFunctionData("annotate", [target, kind, contentHash, uri]);
  }
  encodeRecordComparison(c: ComparisonInput): string {
    return this.registry().interface.encodeFunctionData("recordComparison", [c]);
  }

  // ---- receipts

  /** The id a registration emitted, or null when the receipt carries no MeasureRegistered (the content was registered before). */
  measureIdFromReceipt(receipt: Parameters<typeof eventArgs>[1]): string | null {
    try {
      const a = eventArgs(this.measures().interface, receipt, "MeasureRegistered");
      return a ? (a.measureId as string) : null;
    } catch {
      return null;
    }
  }
  seriesIdFromReceipt(receipt: Parameters<typeof eventArgs>[1]): string {
    const a = eventArgs(this.registry().interface, receipt, "SeriesOpened");
    if (!a) throw new Error("no SeriesOpened event in the receipt");
    return a.seriesId as string;
  }
  observationIdFromReceipt(receipt: Parameters<typeof eventArgs>[1]): string {
    const a = eventArgs(this.registry().interface, receipt, "ObservationRecorded");
    if (!a) throw new Error("no ObservationRecorded event in the receipt");
    return a.observationId as string;
  }
  comparisonIdFromReceipt(receipt: Parameters<typeof eventArgs>[1]): string {
    const a = eventArgs(this.registry().interface, receipt, "ComparisonRecorded");
    if (!a) throw new Error("no ComparisonRecorded event in the receipt");
    return a.comparisonId as string;
  }
  recomputationIdFromReceipt(receipt: Parameters<typeof eventArgs>[1]): string {
    const a = eventArgs(this.registry().interface, receipt, "RecomputationAttested");
    if (!a) throw new Error("no RecomputationAttested event in the receipt");
    return a.recomputationId as string;
  }

  // ---- reads

  async measureExists(measureId: string): Promise<boolean> {
    return Boolean(await this.measures().measureExists(measureId));
  }
  async measure(measureId: string): Promise<{ descriptorHash: string; descriptorURI: string; registeredBy: string; registeredAt: number; metricCount: number; metrics: MetricSpec[] }> {
    const m = await this.measures().getMeasure(measureId);
    const n = Number(m.metricCount);
    const metrics: MetricSpec[] = [];
    for (let i = 0; i < n; i++) {
      const s = await this.measures().metricAt(measureId, i);
      metrics.push({ metricId: s.metricId, algorithmId: s.algorithmId, unit: Number(s.unit) });
    }
    return { descriptorHash: m.descriptorHash, descriptorURI: m.descriptorURI, registeredBy: m.registeredBy, registeredAt: Number(m.registeredAt), metricCount: n, metrics };
  }
  async series(seriesId: string): Promise<SeriesView> {
    const s = await this.registry().getSeries(seriesId);
    return {
      controller: s.controller,
      subject: { kind: Number(s.subject.kind), kindName: Number(s.subject.kind) === SubjectKind.EXTERNAL ? "EXTERNAL" : "NATIVE_SWARM", chainId: BigInt(s.subject.chainId), registry: s.subject.registry, id: s.subject.id },
      measureId: s.measureId,
      scopeRuleHash: s.scopeRuleHash,
      planHash: s.planHash,
      parentSeriesId: s.parentSeriesId,
      selectionHash: s.selectionHash,
      comparabilityClass: s.comparabilityClass,
      status: Number(s.status),
      statusName: SeriesStatusName[Number(s.status)] ?? String(s.status),
      openedAt: Number(s.openedAt),
      sealedAt: Number(s.sealedAt),
      observationCount: Number(s.observationCount),
    };
  }
  async observationAt(seriesId: string, index: number): Promise<string> {
    return this.registry().seriesObservationAt(seriesId, index);
  }
  async observation(observationId: string): Promise<ObservationView> {
    const o = await this.registry().getObservation(observationId);
    return {
      seriesId: o.seriesId,
      issuer: o.issuer,
      role: Number(o.role),
      roleName: IssuerRoleName[Number(o.role)] ?? String(o.role),
      issuerSeatEpoch: BigInt(o.issuerSeatEpoch),
      ruleBoundary: RuleBoundaryName[Number(o.ruleBoundary)] ?? String(o.ruleBoundary),
      flows: { members: Number(o.flows.members), information: Number(o.flows.information), resources: Number(o.flows.resources) },
      window: { start: Number(o.window.start), end: Number(o.window.end) },
      scopeInstanceHash: o.scopeInstanceHash,
      contextHash: o.contextHash,
      source: { blockNumber: BigInt(o.source.blockNumber), blockHash: o.source.blockHash },
      commitments: { counts: o.commitments.counts, evidence: o.commitments.evidence, results: o.commitments.results },
      status: Number(o.status),
      statusName: ObservationStatusName[Number(o.status)] ?? String(o.status),
      retrospective: Boolean(o.retrospective),
      registeredAt: Number(o.registeredAt),
      registeredBlock: BigInt(o.registeredBlock),
      revises: o.revises,
      supersededBy: o.supersededBy,
    };
  }
  async observationValues(observationId: string): Promise<MetricValue[]> {
    const vs = await this.registry().observationValues(observationId);
    return vs.map((v: any) => ({ value: BigInt(v.value), validity: Number(v.validity) }));
  }
  async isCurrent(observationId: string): Promise<boolean> {
    return Boolean(await this.registry().isCurrent(observationId));
  }
  async comparison(comparisonId: string): Promise<{ issuer: string; left: string; right: string; questionHash: string; policyHash: string; resultCommitment: string; recordedAt: number; metrics: MetricComparison[]; stateName: string }> {
    const c = await this.registry().getComparison(comparisonId);
    const ms = await this.registry().comparisonMetrics(comparisonId);
    const state = Number(await this.registry().comparisonState(comparisonId));
    return {
      issuer: c.issuer,
      left: c.left,
      right: c.right,
      questionHash: c.questionHash,
      policyHash: c.policyHash,
      resultCommitment: c.resultCommitment,
      recordedAt: Number(c.registeredAt ?? 0),
      metrics: ms.map((m: any) => ({ verdict: Number(m.verdict), reasonCode: Number(m.reasonCode), delta: BigInt(m.delta), deltaValidity: Number(m.deltaValidity), adjustmentHash: m.adjustmentHash })),
      stateName: ComparisonStateName[state] ?? String(state),
    };
  }
  async recomputation(recomputationId: string): Promise<{ observationId: string; attester: string; methodHash: string; commitments: Commitments; level: number; levelName: string; outcome: number; outcomeName: string; values: MetricValue[] }> {
    const r = await this.registry().getRecomputation(recomputationId);
    const vs = await this.registry().recomputationValues(recomputationId);
    return {
      observationId: r.observationId,
      attester: r.attester,
      methodHash: r.methodHash,
      commitments: { counts: r.commitments.counts, evidence: r.commitments.evidence, results: r.commitments.results },
      level: Number(r.level),
      levelName: RecomputationLevelName[Number(r.level)] ?? String(r.level),
      outcome: Number(r.outcome),
      outcomeName: RecomputationOutcomeName[Number(r.outcome)] ?? String(r.outcome),
      values: vs.map((v: any) => ({ value: BigInt(v.value), validity: Number(v.validity) })),
    };
  }
  async association(associationId: string): Promise<{ observationId: string; kind: string; version: number; chainId: bigint; registry: string; subject: string; ref: string; blockNumber: bigint; detailHash: string; metricMask: bigint } | null> {
    const a = await this.registry().getAssociation(associationId);
    if (!a || a.observationId === ZERO32) return null;
    const r = a.ref;
    return { observationId: a.observationId, kind: r.kind, version: Number(r.version), chainId: BigInt(r.chainId), registry: r.registry, subject: r.subject, ref: r.ref, blockNumber: BigInt(r.blockNumber), detailHash: r.detailHash, metricMask: BigInt(r.metricMask) };
  }
}
