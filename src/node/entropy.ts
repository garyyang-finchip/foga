import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { getAddress, keccak256, toUtf8Bytes } from "ethers";
import { dataUriJcs, keccakJcs } from "../core/canonical.js";
import { Coverage, IssuerRole, RecomputationLevel, RecomputationOutcome, SubjectKind, ZERO32, measureIdOf, type MeasureInput, type ObservationInput, type RecomputationInput, type SeriesInput } from "../core/sef.js";
import { documentDigest, measureInputOf, recompute, type MeasureDescriptor, type ObservationManifest, type Recomputation } from "../core/sef-recompute.js";
import { MEMBER_WORK_PLAN, MEMBER_WORK_SCOPE_RULE, SWARM_WORK_COMPARABILITY_LABEL, WORK_COVENANTS, WORK_METHODS, WORK_ROLES, contractsByAddress, countAt, covenantOfReceipt, emptyCounts, fogaSwarmWorkMeasure, manifestOf, type WorkRole, type WorkTables } from "../core/sef-work.js";
import { ensureDir, readJson, writeJson } from "../util/fs.js";
import { configPath } from "./config.js";
import { placementsOf, recordsOf, sessionsOf } from "./coevolution.js";
import type { Node } from "./node.js";

/**
 * ERC-8568 on a cell's node (4.0.0; docs/entropy.md): what a member of a swarm can do with the world's entropy
 * registries. It reads the series, observations, comparisons and recomputations over the swarms it holds seats in; it
 * recomputes any observation from the manifest its controller serves and attests the outcome; it compares two
 * observations under FOGA's policies; and it observes its own work in a swarm — the only material it can show whole —
 * under FOGA's measure and the member scope rule (sef-work.ts). Nothing here reads an entropy value as good or bad.
 */

export const ENTROPY_FILES = { measure: "measure.json", scopeRule: "scope-rule.json", plan: "plan.json", manifests: "manifests", recomputations: "recomputations", comparisons: "comparisons" } as const;

export const ENTROPY_FACTS = { series: "sef.series", observations: "sef.observations", recomputations: "sef.recomputations", comparisons: "sef.comparisons" } as const;

/** A series the cell opened over a swarm: one per swarm under the member scope rule. */
export interface SeriesFact {
  seriesId: string;
  swarmId: string;
  measureId: string;
  scopeRuleHash: string;
  planHash: string;
  salt: string;
  txHash: string | null;
  at: string;
}

export interface ObservationFact {
  observationId: string;
  seriesId: string;
  swarmId: string;
  window: { start: number; end: number };
  /** The manifest, as the node serves it (`/documents/entropy/manifests/<observationId>.json`). */
  manifest: string;
  values: { value: string; validity: number }[];
  revises: string | null;
  txHash: string | null;
  at: string;
}

export interface RecomputationFact {
  recomputationId: string;
  observationId: string;
  outcome: "MATCH" | "DIVERGENT";
  txHash: string | null;
  at: string;
}

export interface ComparisonFact {
  comparisonId: string;
  left: string;
  right: string;
  question: string;
  txHash: string | null;
  at: string;
}

export function entropyDir(node: Node): string {
  return configPath(node.loaded, node.config.entropy.dir);
}

export function entropyUrl(node: Node, rel: string): string | null {
  const base = node.config.runtime.http.publicUrl;
  return base ? `${base.replace(/\/+$/, "")}/documents/entropy/${rel}` : null;
}

/** The documents served under `/documents/entropy/`: the measure, the scope rule and the plan, and the manifests, recomputations and comparisons by id. */
export function publicEntropyFile(node: Node, rel: string): string | null {
  const parts = rel.split("/").filter(Boolean);
  const singles: string[] = [ENTROPY_FILES.measure, ENTROPY_FILES.scopeRule, ENTROPY_FILES.plan];
  if (parts.length === 1 && singles.includes(parts[0])) return join(entropyDir(node), parts[0]);
  if (parts.length === 2 && ([ENTROPY_FILES.manifests, ENTROPY_FILES.recomputations, ENTROPY_FILES.comparisons] as string[]).includes(parts[0]) && /^0x[0-9a-f]{64}\.json$/.test(basename(parts[1]))) return join(entropyDir(node), parts[0], basename(parts[1]));
  return null;
}

/** Keep a document where the node serves it; its locator (the public URL, or a data: URI when the node serves nothing). */
export function keepEntropyDocument(node: Node, rel: string, doc: unknown): string {
  const file = join(entropyDir(node), rel);
  ensureDir(dirname(file));
  writeJson(file, doc);
  return entropyUrl(node, rel) ?? dataUriJcs(doc);
}

/** The measure, the scope rule and the plan written where the node serves them (idempotent; called before any act). */
export function keepMeasureDocuments(node: Node): { measure: string; scopeRule: string; plan: string } {
  return {
    measure: keepEntropyDocument(node, ENTROPY_FILES.measure, fogaSwarmWorkMeasure()),
    scopeRule: keepEntropyDocument(node, ENTROPY_FILES.scopeRule, MEMBER_WORK_SCOPE_RULE),
    plan: keepEntropyDocument(node, ENTROPY_FILES.plan, MEMBER_WORK_PLAN),
  };
}

/** FOGA's measure as this node registers it: the descriptor it serves (or a `foga:` name where it serves nothing). The id does not depend on the URI. */
export function fogaMeasureInput(node: Node): MeasureInput {
  return measureInputOf(fogaSwarmWorkMeasure(), entropyUrl(node, ENTROPY_FILES.measure) ?? `foga:measure/${fogaSwarmWorkMeasure().title}`);
}

export function fogaMeasureId(): string {
  return measureIdOf(measureInputOf(fogaSwarmWorkMeasure()));
}

export const MEMBER_SCOPE = {
  scopeRule: MEMBER_WORK_SCOPE_RULE,
  plan: MEMBER_WORK_PLAN,
  scopeRuleHash: documentDigest(MEMBER_WORK_SCOPE_RULE),
  planHash: documentDigest(MEMBER_WORK_PLAN),
  comparabilityClass: keccak256(toUtf8Bytes(SWARM_WORK_COMPARABILITY_LABEL)),
};

export function seriesFacts(node: { store: Node["store"] }): Record<string, SeriesFact> {
  return node.store.getFact<Record<string, SeriesFact>>(ENTROPY_FACTS.series) ?? {};
}
export function recordSeries(node: { store: Node["store"] }, s: SeriesFact): void {
  node.store.setFact(ENTROPY_FACTS.series, { ...seriesFacts(node), [s.swarmId.toLowerCase()]: s });
}
export function observationFacts(node: { store: Node["store"] }): ObservationFact[] {
  return node.store.getFact<ObservationFact[]>(ENTROPY_FACTS.observations) ?? [];
}
export function recordObservation(node: { store: Node["store"] }, o: ObservationFact): void {
  node.store.setFact(ENTROPY_FACTS.observations, [...observationFacts(node).filter((x) => x.observationId !== o.observationId), o]);
}
export function recomputationFacts(node: { store: Node["store"] }): RecomputationFact[] {
  return node.store.getFact<RecomputationFact[]>(ENTROPY_FACTS.recomputations) ?? [];
}
export function recordRecomputation(node: { store: Node["store"] }, r: RecomputationFact): void {
  node.store.setFact(ENTROPY_FACTS.recomputations, [...recomputationFacts(node).filter((x) => x.recomputationId !== r.recomputationId), r]);
}
export function comparisonFacts(node: { store: Node["store"] }): ComparisonFact[] {
  return node.store.getFact<ComparisonFact[]>(ENTROPY_FACTS.comparisons) ?? [];
}
export function recordComparison(node: { store: Node["store"] }, c: ComparisonFact): void {
  node.store.setFact(ENTROPY_FACTS.comparisons, [...comparisonFacts(node).filter((x) => x.comparisonId !== c.comparisonId), c]);
}

/** The series input of the cell's series over a swarm: the native subject at the world's ERC-8447 registry, FOGA's measure, the member scope rule and plan, a salt from the account and the swarm. */
export function memberSeriesInput(node: Node, swarmId: string): SeriesInput {
  const k = node.kernel;
  return {
    subject: { kind: SubjectKind.NATIVE_SWARM, chainId: node.chainId, registry: k.swarms.address, id: swarmId },
    measureId: fogaMeasureId(),
    scopeRuleHash: MEMBER_SCOPE.scopeRuleHash,
    planHash: MEMBER_SCOPE.planHash,
    parentSeriesId: ZERO32,
    selectionHash: ZERO32,
    comparabilityClass: MEMBER_SCOPE.comparabilityClass,
    salt: keccak256(toUtf8Bytes(`foga:sef:member:${node.body.address.toLowerCase()}:${swarmId.toLowerCase()}`)),
  };
}

// ------------------------------------------------------------------------------------------------ the swarms and the cell's work in them

export interface SwarmSeat {
  swarmId: string;
  /** The cell's standing in the swarm as the ERC-8447 registry has it. */
  status: string;
  /** The role the measure counts the cell's operations at: coordinator when the cell initiated the swarm, member otherwise. */
  role: WorkRole;
  placements: string[];
  sessions: string[];
  account: string | null;
}

/** The swarms the cell holds or held a seat in: every swarm a placement names, with its standing read live. */
export async function swarmsOf(node: Node): Promise<SwarmSeat[]> {
  const k = node.kernel;
  if (!node.cell || !k.world.has("8447/SwarmRegistry")) return [];
  const placements = Object.values(placementsOf(node));
  const sessions = Object.values(sessionsOf(node));
  const ids = [...new Set(placements.map((p) => p.swarmId.toLowerCase()))];
  const out: SwarmSeat[] = [];
  for (const swarmId of ids) {
    const [status, swarm] = await Promise.all([k.swarms.memberStatus(swarmId, node.body.address).catch(() => null), k.swarms.getSwarm(swarmId).catch(() => null)]);
    const mine = placements.filter((p) => p.swarmId.toLowerCase() === swarmId).map((p) => p.placementId);
    out.push({
      swarmId,
      status: status?.statusName ?? "UNKNOWN",
      role: swarm && getAddress(swarm.initiator) === getAddress(node.body.address) ? "coordinator" : "member",
      placements: mine,
      sessions: sessions.filter((s) => s.placementId && mine.includes(s.placementId)).map((s) => s.sessionId),
      account: swarm?.account ?? null,
    });
  }
  return out;
}

/**
 * The tables of the cell's own work in a swarm (the member scope rule): every confirmed operation of a job that names the
 * swarm, one of its placements or one of its sessions — and the swarm's tenders the cell fulfilled — classified by the
 * covenant of the first world contract whose event the receipt carries, at the cell's role; the methods table over the
 * candidates the cell contributed to the swarm's sessions. The evidence set is the operations' transaction hashes.
 */
export async function memberWorkTables(node: Node, seat: SwarmSeat): Promise<WorkTables> {
  const k = node.kernel;
  const provider = node.world.provider;
  const byAddress = contractsByAddress(node.world.file.contracts as Record<string, { address: string }>);
  const accounts = new Set([node.body.address.toLowerCase(), ...(seat.account ? [seat.account.toLowerCase()] : [])]);
  const needles = [seat.swarmId.toLowerCase(), ...seat.placements.map((p) => p.toLowerCase()), ...seat.sessions.map((s) => `"${s}"`)];
  const jobs = node.store.jobs(null, 100_000);
  const keys = new Set<string>();
  for (const j of jobs) {
    if (j.status !== "done") continue;
    const text = `${JSON.stringify(j.input ?? null)} ${JSON.stringify(j.result ?? null)}`.toLowerCase();
    let concerns = needles.some((n) => text.includes(n));
    if (!concerns && j.kind === "tender" && seat.account) {
      const tokenId = (j.result as { tokenId?: string } | null)?.tokenId;
      if (tokenId) {
        const demander: string | null = await k.tenders.contract().ownerOf(BigInt(tokenId)).then((a: string) => String(a)).catch(() => null);
        concerns = Boolean(demander) && getAddress(demander!) === getAddress(seat.account);
      }
    }
    if (concerns) for (const key of j.operations) keys.add(key);
  }
  for (const p of Object.values(placementsOf(node))) if (p.swarmId.toLowerCase() === seat.swarmId && p.txHash) keys.add(`tx:${p.txHash}`);
  const counts = emptyCounts();
  const evidence: { kind: string; digest: string }[] = [];
  const seen = new Set<string>();
  let start = Number.MAX_SAFE_INTEGER;
  let end = 0;
  let operations = 0;
  for (const key of keys) {
    const txHash = key.startsWith("tx:") ? key.slice(3) : (node.store.get(key)?.status === "confirmed" ? node.store.get(key)!.txHash : null);
    if (!txHash || seen.has(txHash.toLowerCase())) continue;
    seen.add(txHash.toLowerCase());
    const receipt = await provider.getTransactionReceipt(txHash);
    if (!receipt || receipt.status !== 1) continue;
    countAt(counts, covenantOfReceipt(receipt.logs, byAddress, accounts), seat.role);
    evidence.push({ kind: "foga.evidence.operation.v1", digest: txHash });
    operations += 1;
    const ts = Number((await provider.getBlock(receipt.blockNumber))!.timestamp);
    start = Math.min(start, ts);
    end = Math.max(end, ts + 1);
  }
  evidence.sort((a, b) => (a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0));
  const head = (await provider.getBlock("latest"))!;
  let methods: WorkTables["methods"] = null;
  if (seat.sessions.length && k.world.has("8537/AgentCoevolutionRegistry")) {
    const mcounts = new Array<number>(WORK_METHODS.length).fill(0);
    const mevidence: { kind: string; digest: string }[] = [];
    for (const r of recordsOf(node).filter((x) => x.kind === "candidate" && seat.sessions.includes(x.sessionId))) {
      const c = await k.coev.candidate(BigInt(r.id)).catch(() => null);
      if (!c) continue;
      const i = (WORK_METHODS as readonly string[]).indexOf(c.derivation);
      if (i < 0) continue;
      mcounts[i] += 1;
      mevidence.push({ kind: "foga.evidence.candidate.v1", digest: keccakJcs({ sessionId: r.sessionId, candidateId: r.id, contentHash: c.contentHash }) });
    }
    methods = { counts: mcounts, evidence: mevidence };
  }
  return { covenants: [...WORK_COVENANTS], roles: [...WORK_ROLES], counts, operations, window: { start: operations ? start : Number(head.timestamp) - 1, end: operations ? end : Number(head.timestamp) }, source: { blockNumber: head.number, blockHash: head.hash! }, evidence, methods };
}

/** The manifest and the recomputation of one observation of the cell's own work in a swarm, as of now. */
export async function memberObservation(node: Node, seat: SwarmSeat, seriesId: string): Promise<{ manifest: ObservationManifest; recomputation: Recomputation; tables: WorkTables; input: Omit<ObservationInput, "revises"> }> {
  const tables = await memberWorkTables(node, seat);
  const descriptor = fogaSwarmWorkMeasure();
  const measureId = fogaMeasureId();
  const manifest = manifestOf({
    measureId,
    scopeRuleHash: MEMBER_SCOPE.scopeRuleHash,
    scopeInstance: { swarm: seat.swarmId, issuer: node.body.address, role: seat.role, placements: seat.placements, sessions: seat.sessions, window: tables.window, readAt: tables.source },
    context: { format: "foga:sef-context/v1", program: "foga", node: "the issuer's own operation store and the chain's receipts", seat: seat.status },
    tables,
    methods: tables.methods,
  });
  manifest.seriesId = seriesId;
  const recomputation = recompute(descriptor, manifest);
  const k = node.kernel;
  const status = await k.swarms.memberStatus(seat.swarmId, node.body.address).catch(() => null);
  const input: Omit<ObservationInput, "revises"> = {
    seriesId,
    window: manifest.window,
    scopeInstanceHash: manifest.scopeInstanceHash!,
    contextHash: manifest.contextHash!,
    source: { blockNumber: manifest.source!.blockNumber, blockHash: manifest.source!.blockHash },
    commitments: { counts: recomputation.countsCommitment, evidence: recomputation.evidenceCommitment, results: recomputation.resultsCommitment },
    values: recomputation.values,
    role: status?.statusName === "ACTIVE" ? IssuerRole.MEMBER : IssuerRole.EXTERNAL,
    flows: { members: Coverage.UNKNOWN, information: Coverage.UNKNOWN, resources: Coverage.UNKNOWN },
  };
  return { manifest, recomputation, tables, input };
}

// ------------------------------------------------------------------------------------------------ recomputation

export const RECOMPUTE_METHOD = { format: "foga:sef-method/v1", client: "foga sef-recompute (src/core/sef-recompute.ts)", level: "FROM_COUNTS", material: "the controller's manifest, as published" } as const;

/** A manifest given inline, fetched from a URL (http, https or data), or the one this node kept for the observation. */
export async function loadManifest(node: Node, o: { observationId: string; manifest?: unknown; manifestUrl?: string }): Promise<{ manifest: ObservationManifest; from: string }> {
  if (o.manifest && typeof o.manifest === "object") return { manifest: o.manifest as ObservationManifest, from: "inline" };
  if (o.manifestUrl) {
    if (o.manifestUrl.startsWith("data:")) {
      const comma = o.manifestUrl.indexOf(",");
      const meta = o.manifestUrl.slice(5, comma);
      const payload = o.manifestUrl.slice(comma + 1);
      const text = meta.endsWith(";base64") ? Buffer.from(payload, "base64").toString("utf8") : decodeURIComponent(payload);
      return { manifest: JSON.parse(text) as ObservationManifest, from: "data URI" };
    }
    if (!/^https?:\/\//.test(o.manifestUrl)) throw new Error(`the manifest URL must be http(s) or data: (${o.manifestUrl.slice(0, 40)})`);
    const res = await fetch(o.manifestUrl, { headers: { accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (res.status !== 200) throw new Error(`the manifest at ${o.manifestUrl} answered HTTP ${res.status}`);
    return { manifest: (await res.json()) as ObservationManifest, from: o.manifestUrl };
  }
  const file = join(entropyDir(node), ENTROPY_FILES.manifests, `${o.observationId.toLowerCase()}.json`);
  if (existsSync(file)) return { manifest: readJson<ObservationManifest>(file), from: "this node's documents" };
  throw new Error(`no manifest for observation ${o.observationId.slice(0, 10)}…: give it inline (manifest) or by URL (manifestUrl); a controller's node serves its own under /documents/entropy/manifests/`);
}

/** The measure descriptor an observation was taken under: FOGA's when the id is FOGA's, else fetched from the registry's descriptorURI. */
export async function descriptorFor(node: Node, measureId: string): Promise<MeasureDescriptor> {
  if (measureId.toLowerCase() === fogaMeasureId()) return fogaSwarmWorkMeasure();
  const m = await node.kernel.entropy.measure(measureId);
  if (!/^https?:\/\//.test(m.descriptorURI) && !m.descriptorURI.startsWith("data:")) throw new Error(`measure ${measureId.slice(0, 10)}… is not FOGA's and its descriptor URI (${m.descriptorURI.slice(0, 40)}) cannot be fetched`);
  const { manifest } = await loadManifest(node, { observationId: measureId, manifestUrl: m.descriptorURI });
  const d = manifest as unknown as MeasureDescriptor;
  if (documentDigest(d) !== m.descriptorHash) throw new Error(`the descriptor fetched for measure ${measureId.slice(0, 10)}… does not hash to the registered descriptorHash`);
  return d;
}

/** Recompute an observation from a manifest and read the outcome against what the registry holds. */
export async function recomputeObservation(node: Node, observationId: string, manifest: ObservationManifest): Promise<{ recomputation: Recomputation; outcome: "MATCH" | "DIVERGENT"; differences: string[]; input: RecomputationInput; onChain: { counts: string; evidence: string; results: string; values: { value: string; validity: number }[] } }> {
  const k = node.kernel;
  const obs = await k.entropy.observation(observationId);
  const values = await k.entropy.observationValues(observationId);
  const series = await k.entropy.series(obs.seriesId);
  const descriptor = await descriptorFor(node, series.measureId);
  const rc = recompute(descriptor, manifest);
  const differences: string[] = [];
  if (!rc.measureIdMatchesManifest || rc.measureId.toLowerCase() !== series.measureId.toLowerCase()) differences.push(`the manifest's measure (${manifest.measureId?.slice(0, 10)}…) is not the series' (${series.measureId.slice(0, 10)}…)`);
  if (rc.countsCommitment.toLowerCase() !== obs.commitments.counts.toLowerCase()) differences.push("the counts commitment differs");
  if (rc.evidenceCommitment.toLowerCase() !== obs.commitments.evidence.toLowerCase()) differences.push("the evidence commitment differs");
  if (rc.resultsCommitment.toLowerCase() !== obs.commitments.results.toLowerCase()) differences.push("the results commitment differs");
  rc.values.forEach((v, i) => {
    const o = values[i];
    if (!o || BigInt(o.value) !== BigInt(v.value) || o.validity !== v.validity) differences.push(`metric ${i} (${descriptor.metrics[i]?.id ?? i}): recomputed ${String(v.value)}/${v.validity}, stored ${o ? `${String(o.value)}/${o.validity}` : "none"}`);
  });
  const outcome = differences.length ? "DIVERGENT" : "MATCH";
  const input: RecomputationInput = { observationId, methodHash: documentDigest(RECOMPUTE_METHOD), commitments: { counts: rc.countsCommitment, evidence: rc.evidenceCommitment, results: rc.resultsCommitment }, level: RecomputationLevel.FROM_COUNTS, outcome: outcome === "MATCH" ? RecomputationOutcome.MATCH : RecomputationOutcome.DIVERGENT, values: rc.values };
  return { recomputation: rc, outcome, differences, input, onChain: { counts: obs.commitments.counts, evidence: obs.commitments.evidence, results: obs.commitments.results, values: values.map((v) => ({ value: String(v.value), validity: v.validity })) } };
}

/** The series the registry has opened over a subject, from its SeriesOpened logs (a read bounded by the node's fromBlock). */
export async function seriesOver(node: Node, subjectId: string, fromBlock = 0): Promise<{ seriesId: string; controller: string; measureId: string }[]> {
  const c = node.kernel.entropy.registry();
  const logs = await c.queryFilter(c.filters.SeriesOpened(), fromBlock).catch(() => []);
  const out: { seriesId: string; controller: string; measureId: string }[] = [];
  for (const l of logs) {
    const a = (l as any).args;
    if (!a) continue;
    const subject = a.subject ?? a[2];
    const id: string | undefined = subject?.id ?? subject?.[3];
    if (id && id.toLowerCase() === subjectId.toLowerCase()) out.push({ seriesId: a.seriesId as string, controller: a.controller as string, measureId: a.measureId as string });
  }
  return out;
}

export const ENTROPY_MEANING = "An entropy reading is a number about how work was spread, recomputable from the tables its manifest publishes; it says nothing about whether the swarm did well. FOGA reads none as a score, feeds none into a decision, and compares two only under a declared policy and the same scope rule.";
