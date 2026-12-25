import { z } from "zod";
import { keccakJcs } from "../core/canonical.js";
import { ZERO32, comparisonIdOf, observationIdOf, recomputationIdOf, seriesIdOf, type ObservationInput } from "../core/sef.js";
import { compare, documentDigest, metricComparisonsOf, type ObservationManifest } from "../core/sef-recompute.js";
import { DIRECT_POLICY, fogaSwarmWorkMeasure } from "../core/sef-work.js";
import { operatorScope } from "../genesis/operator-scope.js";
import { ENTROPY_FILES, ENTROPY_MEANING, MEMBER_SCOPE, RECOMPUTE_METHOD, comparisonFacts, descriptorFor, fogaMeasureId, fogaMeasureInput, keepEntropyDocument, keepMeasureDocuments, loadManifest, memberObservation, memberSeriesInput, observationFacts, recomputationFacts, recomputeObservation, recordComparison, recordObservation, recordRecomputation, recordSeries, seriesFacts, seriesOver, swarmsOf } from "../node/entropy.js";
import { ok, refused, safetyGate, type Gate } from "../node/policy.js";
import { derivedJobId, zBytes32, zJobId } from "./common.js";
import { missingOf } from "./meditation.js";
import type { ActCapability, ActStep, ReadCapability } from "./types.js";

/**
 * ERC-8568 as capabilities (4.0.0; docs/entropy.md): what a member of a swarm does with the world's entropy registries.
 * Reads for anyone (the status, any record decoded, a recomputation from a manifest); acts through the account for the
 * operator (a recomputation attested, an observation of the cell's own work, a comparison). No value read here is a
 * score, and nothing here enters a decision of the cell.
 */

const valueView = (v: { value: bigint | number | string; validity: number }) => ({ value: String(v.value), validity: v.validity });

/** The operator's pairs on the entropy registries, as a gate: refused with the way to open them when one is missing. */
async function entropyScopeGate(node: import("../node/node.js").Node, fns: string[]): Promise<Gate> {
  const scope = operatorScope(node.kernel, ["entropy"]);
  const wanted = scope.names.map((n, i) => ({ n, i })).filter((x) => fns.some((f) => x.n.includes(`.${f}(`)));
  const only = { targets: wanted.map((x) => scope.targets[x.i]), selectors: wanted.map((x) => scope.selectors[x.i]), names: wanted.map((x) => x.n) };
  const missing = await missingOf(node, only);
  return missing.length ? refused("wallet", `the operator's allow-list lacks ${missing.map((i) => only.names[i]).join(", ")} (foga cell owner scope_complete --groups entropy, or foga cell extend --covenants 8568)`) : ok("wallet", `the entropy pairs are allowed (${only.names.join(", ")})`);
}

export const entropy_status: ReadCapability = {
  name: "entropy_status",
  title: "The cell and the swarm entropy registries (ERC-8568)",
  description: "What the world carries (the measure registry and the observation registry), FOGA's measure over a swarm's work (its content-addressed id; whether it is registered), the swarms the cell holds seats in with the series anyone opened over each, the cell's own series and observations, and the recomputations and comparisons it recorded. A reading is never a score.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8568, 8447],
  input: z.object({}),
  output: z.object({ meaning: z.string(), world: z.object({ available: z.boolean(), measures: z.string().nullable(), registry: z.string().nullable() }), measure: z.object({ title: z.string(), measureId: z.string(), registered: z.boolean().nullable(), metrics: z.array(z.string()), scopeRuleHash: z.string(), planHash: z.string() }), swarms: z.array(z.record(z.string(), z.unknown())), own: z.object({ series: z.array(z.record(z.string(), z.unknown())), observations: z.array(z.record(z.string(), z.unknown())), recomputations: z.array(z.record(z.string(), z.unknown())), comparisons: z.array(z.record(z.string(), z.unknown())) }) }).passthrough(),
  async handler({ node }) {
    const k = node.kernel;
    await k.blockNumber();
    const d = fogaSwarmWorkMeasure();
    const measureId = fogaMeasureId();
    const world = { available: k.entropy.available, measures: k.entropy.available ? k.entropy.measuresAddress : null, registry: k.entropy.available ? k.entropy.registryAddress : null };
    const registered = k.entropy.available ? await k.entropy.measureExists(measureId).catch(() => null) : null;
    const seats = node.cell ? await swarmsOf(node) : [];
    const own = seriesFacts(node);
    const swarms = [];
    for (const s of seats) {
      const series = k.entropy.available ? await seriesOver(node, s.swarmId) : [];
      swarms.push({ swarmId: s.swarmId, status: s.status, role: s.role, placements: s.placements.length, sessions: s.sessions.length, series: series.map((x) => ({ seriesId: x.seriesId, controller: x.controller, measureId: x.measureId, mine: own[s.swarmId]?.seriesId.toLowerCase() === x.seriesId.toLowerCase(), foga: x.measureId.toLowerCase() === measureId })) });
    }
    return {
      meaning: ENTROPY_MEANING,
      world,
      measure: { title: d.title!, measureId, registered, metrics: d.metrics.map((m) => m.id), scopeRuleHash: MEMBER_SCOPE.scopeRuleHash, planHash: MEMBER_SCOPE.planHash },
      swarms,
      own: { series: Object.values(own), observations: observationFacts(node), recomputations: recomputationFacts(node), comparisons: comparisonFacts(node) },
    };
  },
};

export const entropy_read: ReadCapability = {
  name: "entropy_read",
  title: "Read an entropy record (ERC-8568)",
  description: "A series, an observation (with its stored values and whether it is current), a comparison or a recomputation of the world's registry, decoded, by its id; or a measure with its metrics. Values are reported as stored (MICROBIT or PPM integers with their validity) and never interpreted.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8568],
  input: z.object({ seriesId: zBytes32.optional(), observationId: zBytes32.optional(), comparisonId: zBytes32.optional(), recomputationId: zBytes32.optional(), measureId: zBytes32.optional() }),
  output: z.object({ kind: z.string(), record: z.record(z.string(), z.unknown()), meaning: z.string() }),
  async handler({ node }, input) {
    const k = node.kernel;
    if (!k.entropy.available) throw new Error("this world has no ERC-8568 registries");
    await k.blockNumber();
    if (input.seriesId) {
      const s = await k.entropy.series(input.seriesId);
      const observations: string[] = [];
      for (let i = 0; i < s.observationCount; i++) observations.push(await k.entropy.observationAt(input.seriesId, i));
      return { kind: "series", record: { ...s, subject: { ...s.subject, chainId: s.subject.chainId.toString() }, observations }, meaning: ENTROPY_MEANING };
    }
    if (input.observationId) {
      const [o, values, current] = await Promise.all([k.entropy.observation(input.observationId), k.entropy.observationValues(input.observationId), k.entropy.isCurrent(input.observationId)]);
      const series = await k.entropy.series(o.seriesId);
      const measure = await k.entropy.measure(series.measureId).catch(() => null);
      return { kind: "observation", record: { ...o, issuerSeatEpoch: o.issuerSeatEpoch.toString(), source: { blockNumber: o.source.blockNumber.toString(), blockHash: o.source.blockHash }, registeredBlock: o.registeredBlock.toString(), values: values.map((v, i) => ({ metricId: measure?.metrics[i]?.metricId ?? null, ...valueView(v) })), current, measureId: series.measureId }, meaning: ENTROPY_MEANING };
    }
    if (input.comparisonId) {
      const c = await k.entropy.comparison(input.comparisonId);
      return { kind: "comparison", record: { ...c, metrics: c.metrics.map((m) => ({ ...m, delta: String(m.delta) })) }, meaning: ENTROPY_MEANING };
    }
    if (input.recomputationId) {
      const r = await k.entropy.recomputation(input.recomputationId);
      return { kind: "recomputation", record: { ...r, values: r.values.map(valueView) }, meaning: ENTROPY_MEANING };
    }
    if (input.measureId) {
      const m = await k.entropy.measure(input.measureId);
      return { kind: "measure", record: { ...m, foga: input.measureId.toLowerCase() === fogaMeasureId() }, meaning: ENTROPY_MEANING };
    }
    throw new Error("name a seriesId, an observationId, a comparisonId, a recomputationId or a measureId");
  },
};

const manifestInput = { manifest: z.record(z.string(), z.unknown()).optional().describe("the observation manifest, inline"), manifestUrl: z.string().optional().describe("where the controller serves the manifest (http, https or data:)") };

export const entropy_recompute: ReadCapability = {
  name: "entropy_recompute",
  title: "Recompute an observation from its manifest (ERC-8568)",
  description: "FOGA's own recomputation client over the manifest an observation's controller publishes (inline, by URL, or this node's own): the integer tables hashed and committed as Section 6 writes them, every metric computed again, and the outcome against what the registry stores — MATCH when the commitments and every value agree, DIVERGENT with each difference named. Nothing is recorded; entropy_attest records it.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8568],
  input: z.object({ observationId: zBytes32, ...manifestInput }),
  output: z.object({ observationId: z.string(), manifestFrom: z.string(), outcome: z.string(), differences: z.array(z.string()), recomputed: z.object({ counts: z.string(), evidence: z.string(), results: z.string(), values: z.array(z.record(z.string(), z.unknown())) }), stored: z.object({ counts: z.string(), evidence: z.string(), results: z.string(), values: z.array(z.record(z.string(), z.unknown())) }), method: z.record(z.string(), z.unknown()), meaning: z.string() }).passthrough(),
  async handler({ node }, input) {
    if (!node.kernel.entropy.available) throw new Error("this world has no ERC-8568 registries");
    await node.kernel.blockNumber();
    const { manifest, from } = await loadManifest(node, { observationId: input.observationId, manifest: input.manifest, manifestUrl: input.manifestUrl });
    const r = await recomputeObservation(node, input.observationId, manifest);
    return {
      observationId: input.observationId,
      manifestFrom: from,
      outcome: r.outcome,
      differences: r.differences,
      recomputed: { counts: r.recomputation.countsCommitment, evidence: r.recomputation.evidenceCommitment, results: r.recomputation.resultsCommitment, values: r.recomputation.results.map((x) => ({ metricId: x.metricId, value: x.value === null ? null : String(x.value), validity: x.validity })) },
      stored: r.onChain,
      method: RECOMPUTE_METHOD,
      meaning: `${r.outcome === "MATCH" ? "The observation recomputes from its manifest: the tables commit to what the registry holds and every value agrees." : `The observation does not recompute from this manifest: ${r.differences.join("; ")}.`} ${ENTROPY_MEANING}`,
    };
  },
};

export const entropy_attest: ActCapability = {
  name: "entropy_attest",
  title: "Attest a recomputation (ERC-8568)",
  description: "The operator records, through the account, FOGA's recomputation of an observation from its manifest — at level FROM_COUNTS, MATCH or DIVERGENT as the client found — with the method's digest and the recomputed commitments and values. The observation does not change; the record stands beside it. The manifest and the method are kept where the node serves them.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8568],
  input: z.object({ observationId: zBytes32, ...manifestInput, jobId: zJobId }),
  output: z.object({ observationId: z.string(), recomputationId: z.string(), outcome: z.string(), differences: z.array(z.string()), manifest: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.entropy.available) throw new Error("this world has no ERC-8568 registries");
    const cell = node.body;
    const gates: Gate[] = [await entropyScopeGate(node, ["attestRecomputation"])];
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "plain"));
    let r: Awaited<ReturnType<typeof recomputeObservation>> | null = null;
    let manifest: ObservationManifest | null = null;
    if (!gates.some((g) => !g.ok)) {
      try {
        const loaded = await loadManifest(node, { observationId: input.observationId, manifest: input.manifest, manifestUrl: input.manifestUrl });
        manifest = loaded.manifest;
        r = await recomputeObservation(node, input.observationId, manifest);
        gates.push(ok("policy", `recomputed from ${loaded.from}: ${r.outcome}${r.differences.length ? ` (${r.differences.join("; ")})` : ""}`));
      } catch (e) {
        gates.push(refused("input", (e as Error).message));
      }
    }
    const jobId = input.jobId ?? derivedJobId("entropy-attest", { attester: cell.address, observationId: input.observationId, counts: r?.recomputation.countsCommitment ?? null, outcome: r?.outcome ?? null });
    const expectedId = r ? recomputationIdOf(node.chainId, k.entropy.registryAddress, cell.address, r.input) : ZERO32;
    return {
      job: { id: jobId, kind: "entropy", input: { observationId: input.observationId, outcome: r?.outcome ?? null } },
      gates,
      valueWei: 0n,
      gasPerStep: 350_000n,
      steps: r && !gates.some((g) => !g.ok) ? [{ name: "attest", kind: "plain", build: () => ({ target: k.entropy.registryAddress, value: 0n, data: k.entropy.encodeAttestRecomputation(r!.input), label: `attestRecomputation(${input.observationId.slice(0, 10)}…, FROM_COUNTS, ${r!.outcome})` }) }] : [],
      output: (confirmed) => {
        if (!r || !manifest) return { observationId: input.observationId, recomputationId: "", outcome: "", differences: [], manifest: "", txHash: "", jobId };
        const txHash = confirmed[0]?.txHash ?? "";
        const kept = keepEntropyDocument(node, `${ENTROPY_FILES.manifests}/${input.observationId.toLowerCase()}.json`, manifest);
        keepEntropyDocument(node, `${ENTROPY_FILES.recomputations}/${expectedId.toLowerCase()}.json`, { format: "foga:sef-recomputation/v1", recomputationId: expectedId, observationId: input.observationId, method: RECOMPUTE_METHOD, outcome: r.outcome, differences: r.differences, commitments: r.input.commitments, values: r.input.values.map(valueView), manifest: kept, txHash });
        if (confirmed[0]) recordRecomputation(node, { recomputationId: expectedId, observationId: input.observationId, outcome: r.outcome, txHash, at: new Date().toISOString() });
        return { observationId: input.observationId, recomputationId: expectedId, outcome: r.outcome, differences: r.differences, manifest: kept, txHash, jobId };
      },
    };
  },
};

export const entropy_observe: ActCapability = {
  name: "entropy_observe",
  title: "Observe the cell's own work in a swarm (ERC-8568)",
  description: "The operator records, through the account, an observation of the cell's own work in a swarm it holds a seat in, under FOGA's measure and the member scope rule (the issuer's own confirmed operations in the swarm's work, classified by covenant at the cell's role; the candidates it contributed, by derivation). The first time: FOGA's measure registered (idempotent) and the cell's series over the swarm opened. The manifest is kept where the node serves it, so anyone can recompute. Refused for a swarm the cell holds no seat in, or when nothing was done in the swarm since the last observation.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8568, 8447, 8536, 8537],
  input: z.object({ swarmId: zBytes32, jobId: zJobId }),
  output: z.object({ swarmId: z.string(), seriesId: z.string(), observationId: z.string(), window: z.object({ start: z.number(), end: z.number() }), operations: z.number(), values: z.array(z.record(z.string(), z.unknown())), manifest: z.string(), txHashes: z.array(z.string()), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.entropy.available) throw new Error("this world has no ERC-8568 registries");
    const cell = node.body;
    const swarmId = input.swarmId.toLowerCase();
    const gates: Gate[] = [await entropyScopeGate(node, ["registerMeasure", "openSeries", "record"])];
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "plain"));
    const seat = (await swarmsOf(node)).find((s) => s.swarmId === swarmId) ?? null;
    if (!seat) gates.push(refused("policy", `the cell holds no seat in swarm ${swarmId.slice(0, 10)}… (str_status lists its placements): it observes its own work alone`));
    const measureId = fogaMeasureId();
    const registered = await k.entropy.measureExists(measureId);
    const have = seriesFacts(node)[swarmId] ?? null;
    const seriesInput = memberSeriesInput(node, swarmId);
    const seriesId = have?.seriesId ?? seriesIdOf(node.chainId, k.entropy.registryAddress, cell.address, seriesInput);
    const seriesOnChain = await k.entropy.series(seriesId).catch(() => null);
    const seriesExists = Boolean(seriesOnChain && seriesOnChain.openedAt > 0);
    if (seriesExists && seriesOnChain!.statusName === "SEALED") gates.push(refused("policy", `the cell's series ${seriesId.slice(0, 10)}… over the swarm is sealed`));
    let obs: Awaited<ReturnType<typeof memberObservation>> | null = null;
    if (seat && !gates.some((g) => !g.ok)) {
      obs = await memberObservation(node, seat, seriesId);
      const last = observationFacts(node).filter((o) => o.seriesId.toLowerCase() === seriesId.toLowerCase()).at(-1) ?? null;
      if (!obs.tables.operations) gates.push(refused("policy", `no confirmed operation of the cell concerns swarm ${swarmId.slice(0, 10)}… yet: nothing to observe`));
      else if (last && last.window.end === obs.manifest.window.end && last.window.start === obs.manifest.window.start) gates.push(refused("policy", `nothing was done in the swarm since observation ${last.observationId.slice(0, 10)}… (window ${last.window.start}–${last.window.end}): the same window is not recorded twice`));
      else gates.push(ok("policy", `${obs.tables.operations} operation(s) in the swarm's work over ${obs.manifest.window.start}–${obs.manifest.window.end}, at the ${seat.role} role; ${registered ? "FOGA's measure is registered" : "FOGA's measure will be registered"}; ${seriesExists ? `series ${seriesId.slice(0, 10)}… exists` : "the cell's series will be opened"}`));
    }
    const jobId = input.jobId ?? derivedJobId("entropy-observe", { issuer: cell.address, swarmId, window: obs?.manifest.window ?? null, counts: obs?.recomputation.countsCommitment ?? null });
    const steps: ActStep[] = [];
    if (obs && !gates.some((g) => !g.ok)) {
      keepMeasureDocuments(node);
      if (!registered) steps.push({ name: "measure", kind: "plain", build: () => ({ target: k.entropy.measuresAddress, value: 0n, data: k.entropy.encodeRegisterMeasure(fogaMeasureInput(node)), label: `registerMeasure(${fogaSwarmWorkMeasure().title})` }) });
      if (!seriesExists) steps.push({ name: "series", kind: "plain", build: () => ({ target: k.entropy.registryAddress, value: 0n, data: k.entropy.encodeOpenSeries(seriesInput), label: `openSeries(swarm ${swarmId.slice(0, 10)}…, member scope rule)` }) });
      const observation: ObservationInput = { ...obs.input, revises: ZERO32 };
      steps.push({ name: "observe", kind: "plain", build: () => ({ target: k.entropy.registryAddress, value: 0n, data: k.entropy.encodeRecord(observation), label: `record(series ${seriesId.slice(0, 10)}…, window ${observation.window.start}–${observation.window.end})` }) });
    }
    return {
      job: { id: jobId, kind: "entropy", input: { swarmId, window: obs?.manifest.window ?? null } },
      gates,
      valueWei: 0n,
      gasPerStep: 600_000n,
      steps,
      output: (confirmed) => {
        if (!obs) return { swarmId, seriesId, observationId: "", window: { start: 0, end: 0 }, operations: 0, values: [], manifest: "", txHashes: confirmed.map((c) => c.txHash), jobId };
        const observation: ObservationInput = { ...obs.input, revises: ZERO32 };
        const observationId = observationIdOf(node.chainId, k.entropy.registryAddress, cell.address, observation);
        const kept = keepEntropyDocument(node, `${ENTROPY_FILES.manifests}/${observationId.toLowerCase()}.json`, obs.manifest);
        const at = new Date().toISOString();
        const seriesTx = confirmed.find((c) => c.key.endsWith(":series"))?.txHash ?? have?.txHash ?? null;
        if (!have || confirmed.some((c) => c.key.endsWith(":series"))) recordSeries(node, { seriesId, swarmId, measureId, scopeRuleHash: seriesInput.scopeRuleHash, planHash: seriesInput.planHash, salt: seriesInput.salt, txHash: seriesTx, at });
        const observeTx = confirmed.find((c) => c.key.endsWith(":observe"))?.txHash ?? null;
        if (observeTx) recordObservation(node, { observationId, seriesId, swarmId, window: obs.manifest.window, manifest: kept, values: obs.recomputation.values.map(valueView), revises: null, txHash: observeTx, at });
        return { swarmId, seriesId, observationId, window: obs.manifest.window, operations: obs.tables.operations, values: obs.recomputation.results.map((x) => ({ metricId: x.metricId, value: x.value === null ? null : String(x.value), validity: x.validity })), manifest: kept, txHashes: confirmed.map((c) => c.txHash), jobId };
      },
    };
  },
};

export const entropy_compare: ActCapability = {
  name: "entropy_compare",
  title: "Record a comparison of two observations (ERC-8568)",
  description: "The operator records, through the account, FOGA's comparison of two observations (right minus left) under FOGA's direct policy: DIRECT per metric only with the same scope rule and VALID readings on both sides, the difference formed before rounding; INCOMPARABLE where the scope rules differ (a restricted scope is not an improvement); INSUFFICIENT where a side reports nothing. Both manifests are needed (inline, by URL, or this node's own). The verdicts are what the client computed; the registry checks each delta against the stored readings.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8568],
  input: z.object({ left: zBytes32, right: zBytes32, question: z.string().min(3).max(400), leftManifest: z.record(z.string(), z.unknown()).optional(), leftManifestUrl: z.string().optional(), rightManifest: z.record(z.string(), z.unknown()).optional(), rightManifestUrl: z.string().optional(), jobId: zJobId }),
  output: z.object({ comparisonId: z.string(), left: z.string(), right: z.string(), metrics: z.array(z.record(z.string(), z.unknown())), sameScopeRule: z.boolean(), document: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.entropy.available) throw new Error("this world has no ERC-8568 registries");
    const cell = node.body;
    const gates: Gate[] = [await entropyScopeGate(node, ["recordComparison"])];
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "plain"));
    let cmp: ReturnType<typeof compare> | null = null;
    let comparison: Parameters<typeof k.entropy.encodeRecordComparison>[0] | null = null;
    if (!gates.some((g) => !g.ok)) {
      try {
        const [lo, ro] = await Promise.all([k.entropy.observation(input.left), k.entropy.observation(input.right)]);
        const [ls, rs] = await Promise.all([k.entropy.series(lo.seriesId), k.entropy.series(ro.seriesId)]);
        if (ls.measureId.toLowerCase() !== rs.measureId.toLowerCase()) throw new Error(`the observations are under different measures (${ls.measureId.slice(0, 10)}… and ${rs.measureId.slice(0, 10)}…)`);
        const descriptor = await descriptorFor(node, ls.measureId);
        const [l, r] = await Promise.all([loadManifest(node, { observationId: input.left, manifest: input.leftManifest, manifestUrl: input.leftManifestUrl }), loadManifest(node, { observationId: input.right, manifest: input.rightManifest, manifestUrl: input.rightManifestUrl })]);
        const policy = DIRECT_POLICY(input.question);
        cmp = compare(descriptor, l.manifest, r.manifest, policy);
        comparison = { left: input.left, right: input.right, questionHash: documentDigest({ question: input.question }), policyHash: cmp.policyHash, resultCommitment: keccakJcs(cmp.metrics), metrics: metricComparisonsOf(cmp) };
        gates.push(ok("policy", `${cmp.metrics.map((m) => `${m.metricId.split("/")[1]}: ${m.verdict}`).join(", ")}; ${cmp.sameScopeRule ? "one scope rule" : "different scope rules: nothing DIRECT"}`));
      } catch (e) {
        gates.push(refused("input", (e as Error).message));
      }
    }
    const jobId = input.jobId ?? derivedJobId("entropy-compare", { issuer: cell.address, left: input.left, right: input.right, question: input.question });
    const expectedId = comparison ? comparisonIdOf(node.chainId, k.entropy.registryAddress, cell.address, comparison) : ZERO32;
    return {
      job: { id: jobId, kind: "entropy", input: { left: input.left, right: input.right, question: input.question } },
      gates,
      valueWei: 0n,
      gasPerStep: 400_000n,
      steps: comparison && !gates.some((g) => !g.ok) ? [{ name: "compare", kind: "plain", build: () => ({ target: k.entropy.registryAddress, value: 0n, data: k.entropy.encodeRecordComparison(comparison!), label: `recordComparison(${input.left.slice(0, 10)}… → ${input.right.slice(0, 10)}…)` }) }] : [],
      output: (confirmed) => {
        if (!cmp || !comparison) return { comparisonId: "", left: input.left, right: input.right, metrics: [], sameScopeRule: false, document: "", txHash: "", jobId };
        const txHash = confirmed[0]?.txHash ?? "";
        const document = keepEntropyDocument(node, `${ENTROPY_FILES.comparisons}/${expectedId.toLowerCase()}.json`, { format: "foga:sef-comparison/v1", comparisonId: expectedId, left: input.left, right: input.right, question: input.question, policy: DIRECT_POLICY(input.question), metrics: cmp.metrics, txHash });
        if (confirmed[0]) recordComparison(node, { comparisonId: expectedId, left: input.left, right: input.right, question: input.question, txHash, at: new Date().toISOString() });
        return { comparisonId: expectedId, left: input.left, right: input.right, metrics: cmp.metrics as unknown as Record<string, unknown>[], sameScopeRule: cmp.sameScopeRule, document, txHash, jobId };
      },
    };
  },
};

export const ENTROPY_CAPABILITIES = [entropy_status, entropy_read, entropy_recompute, entropy_attest, entropy_observe, entropy_compare];


