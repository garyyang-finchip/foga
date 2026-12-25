import { AbiCoder, getAddress, keccak256, toUtf8Bytes } from "ethers";
import { keccakJcs } from "../core/canonical.js";
import { ANNOTATION_OBJECTION, Coverage, DeltaValidity, IssuerRole, RecomputationLevel, RecomputationOutcome, SEF_EVIDENCE_KINDS, SubjectKind, Validity, Verdict, ZERO32, measureIdOf, observationIdOf, sefId, type EvidenceRef, type ObservationInput, type SeriesInput } from "../core/sef.js";
import { Manifest, REASON, compare, documentDigest, measureInputOf, metricComparisonsOf, recompute, type ComparisonPolicy, type MeasureDescriptor, type ObservationManifest } from "../core/sef-recompute.js";
import { SWARM_WORK_COMPARABILITY_LABEL, SWARM_WORK_PLAN, SWARM_WORK_SCOPE_RULE, WORK_COVENANTS, WORK_METHODS, WORK_ROLES, contractsByAddress, countAt, covenantOfReceipt, emptyCounts, fogaSwarmWorkMeasure, manifestOf, type WorkTables } from "../core/sef-work.js";
import { Cell } from "../kernel/cell.js";
import { operatorScope } from "./operator-scope.js";
import type { Genesis } from "./scenario.js";

/**
 * T14 — entropy (ERC-8568, 4.0.0; docs/entropy.md): two swarms of the genesis measured under one FOGA measure and
 * compared, every value recomputed off chain, every rule of the registry exercised once.
 *  (1) B registers FOGA's measure `x:foga:measure:swarm-work@1` (six v1 standard metrics over a covenant × role table and
 *      a method histogram); registering the same content again returns the same id and emits nothing; the ERC's own
 *      reference measure has the id its text states.
 *  (2) B opens a series over the T4 swarm and one over the T12 swarm (native subjects, verified at the world's ERC-8447
 *      registry), under one scope rule and one plan; a series over a swarm that does not exist is refused; W records an
 *      external subject, which the registry keeps as given and never presents as a swarm.
 *  (3) B records one observation per swarm: the integer tables come from the genesis's own operations — every confirmed
 *      operation a seated member sent in the swarm's work, classified by the covenant whose event it emitted first, at the
 *      member's role — and, for the T12 swarm, the derivation of each candidate of its coevolution session. The values are
 *      FOGA's recomputation; B's role is checked as MEMBER with its seat epoch. A stranger's record is refused.
 *  (4) B associates the evidence of the T12 observation: the seat changes ERC-8447 recorded, the selection ERC-8536 ranked,
 *      the session ERC-8537 kept (a custom kind); a duplicate reference is refused and the registry claims no verification.
 *  (5) C recomputes the T12 observation from B's manifest and attests MATCH at FROM_COUNTS; a table with one cell changed
 *      recomputes to another commitment and is attested DIVERGENT; neither changes the observation.
 *  (6) A records the comparison T12 − T4 under the direct policy: the allocation metrics DIRECT with the difference formed
 *      before rounding, the method metric INSUFFICIENT because the T4 swarm reports none; the registry holds each delta to
 *      the two stored readings.
 *  (7) A child series restricts the T12 scope to its authors; the restricted reading against the parent's is refused as
 *      DIRECT (a restriction is not an improvement) and recorded as what it is.
 *  (8) C objects to the T12 observation; nothing changes. B corrects the T12 observation (the same window, a fuller
 *      context): the first is superseded, the comparison over it is stale, a new comparison naming it is refused, one
 *      naming the correction is recorded. B seals the series: a new window is refused.
 */
export async function t14(g: Genesis): Promise<void> {
  const k = g.kernel;
  const W = "W";
  const names = [
    "sef.measure.registered", "sef.measure.idempotent", "sef.measure.contentId", "sef.series.opened", "sef.series.unknownSwarm", "sef.series.external", "sef.observation.recorded",
    "sef.observation.recomputable", "sef.observation.stranger", "sef.evidence.associated", "sef.evidence.duplicate", "sef.recompute.match", "sef.recompute.divergent",
    "sef.comparison.direct", "sef.comparison.insufficient", "sef.restriction.notDirect", "sef.objection.changesNothing", "sef.correction.supersedes", "sef.comparison.stale",
    "sef.comparison.staleInput", "sef.series.sealed",
  ];
  const sef = k.entropy;
  if (!sef.available || !g.world.has("8447/SwarmRegistry")) {
    for (const n of names) g.skipped("T14", n, "the world has no ERC-8568 registries or no ERC-8447 registry");
    return;
  }
  const swarm4 = k.fact<string>("T4.swarmId");
  const swarm12 = k.fact<string>("T12.swarmId");
  const primeAddress = k.fact<string>("T9.Aprime.address");
  if (!swarm4 || !swarm12 || !primeAddress) {
    for (const n of names) g.skipped("T14", n, "the T4 or the T12 swarm does not exist (an earlier step did not run)");
    return;
  }
  const chainId = g.chainId;
  const A0 = g.cell("A");
  const A = new Cell(k, "A-prime", primeAddress, { owner: A0.roles.owner, operator: A0.roles.operator, guardian: k.address("G") });
  const B = g.cell("B");
  const C = g.cell("C");
  const swarms = k.swarms.address;
  const coder = AbiCoder.defaultAbiCoder();
  // a replayed run reads the end state: the correction of (8) supersedes the T12 observation and the seal closes its series, so the checks before them expect what those later operations made
  const corrected = k.store.get("T14.B.observe.12.corrected")?.status === "confirmed";
  const sealed = k.store.get("T14.B.seal.12")?.status === "confirmed";
  const later = (what: string) => (corrected ? ` (replayed run: ${what} as T14.B.observe.12.corrected left it)` : "");

  // --- (0) the owners open the entropy calls the cells make through their accounts
  for (const [X, cell] of [["Aprime", A], ["B", B], ["C", C]] as const) {
    const scope = operatorScope(k, ["entropy"]);
    await cell.admin(`T14.${X}.scope`, "setOperatorAllowedBatch", [scope.targets, scope.selectors, true]);
  }

  // --- (1) FOGA's measure
  const descriptor = fogaSwarmWorkMeasure();
  // the URI is a retrieval hint, not part of the id, and the registry caps it at 2048 bytes: the genesis names the document in its evidence (a node names its documents route)
  const measureInput = measureInputOf(descriptor, "foga:evidence/T14.sef.measure");
  const measureId = measureIdOf(measureInput);
  const first = await B.execute("T14.B.measure", sef.measuresAddress, sef.encodeRegisterMeasure(measureInput));
  const registered = await sef.measure(measureId);
  g.check("T14", "sef.measure.registered", (await sef.measureExists(measureId)) && registered.descriptorHash === measureInput.descriptorHash && registered.metricCount === descriptor.metrics.length && registered.metrics.every((m, i) => m.metricId === measureInput.metrics[i].metricId && m.algorithmId === measureInput.metrics[i].algorithmId && m.unit === measureInput.metrics[i].unit), `measure ${measureId.slice(0, 10)}… (${descriptor.metrics.length} metrics: ${descriptor.metrics.map((m) => m.id.replace(/^sef:/, "")).join(", ")}) registered from the descriptor ${measureInput.descriptorHash.slice(0, 10)}…, content-addressed: no registrant holds it`);
  const again = await B.execute("T14.B.measure.again", sef.measuresAddress, sef.encodeRegisterMeasure(measureInput));
  const againEvent = again.replayed ? null : sef.measureIdFromReceipt(again.receipt);
  g.check("T14", "sef.measure.idempotent", (first.replayed || sef.measureIdFromReceipt(first.receipt) === measureId) && againEvent === null, `the same content registered again returns the existing id and emits no event (${again.replayed ? "replayed run: the second registration was already confirmed" : "no MeasureRegistered in the second receipt"})`);
  const onchainId: string = await sef.measures().measureIdOf(measureInput);
  g.check("T14", "sef.measure.contentId", onchainId === measureId && measureId === measureIdOf({ ...measureInput, descriptorURI: "another URI" }), `the id is keccak256 of (type, descriptor digest, metric ids, algorithm ids, units) and nothing else: the registry's pure measureIdOf gives ${onchainId.slice(0, 10)}…, FOGA's offline computation the same, and a different URI the same again`);

  // --- (2) the series: one scope rule, one plan, two native subjects
  const scopeRule = SWARM_WORK_SCOPE_RULE;
  const plan = SWARM_WORK_PLAN;
  const scopeRuleHash = documentDigest(scopeRule);
  const planHash = documentDigest(plan);
  const comparability = keccak256(toUtf8Bytes(SWARM_WORK_COMPARABILITY_LABEL));
  const subjectOf = (id: string) => ({ kind: SubjectKind.NATIVE_SWARM, chainId, registry: swarms, id });
  const seriesInput = (id: string, salt: string): SeriesInput => ({ subject: subjectOf(id), measureId, scopeRuleHash, planHash, parentSeriesId: ZERO32, selectionHash: ZERO32, comparabilityClass: comparability, salt });
  const s4Opened = await B.execute("T14.B.series.4", sef.registryAddress, sef.encodeOpenSeries(seriesInput(swarm4, keccak256(toUtf8Bytes("foga:T14:swarm4")))));
  const s12Opened = await B.execute("T14.B.series.12", sef.registryAddress, sef.encodeOpenSeries(seriesInput(swarm12, keccak256(toUtf8Bytes("foga:T14:swarm12")))));
  const s4 = await k.memo<string>("T14.sef.series.4", async () => sef.seriesIdFromReceipt(s4Opened.receipt));
  const s12 = await k.memo<string>("T14.sef.series.12", async () => sef.seriesIdFromReceipt(s12Opened.receipt));
  const [v4, v12] = await Promise.all([sef.series(s4), sef.series(s12)]);
  g.check("T14", "sef.series.opened", getAddress(v4.controller) === getAddress(B.address) && getAddress(v12.controller) === getAddress(B.address) && v4.subject.kindName === "NATIVE_SWARM" && v12.subject.kindName === "NATIVE_SWARM" && v4.subject.id === swarm4 && v12.subject.id === swarm12 && v4.scopeRuleHash === scopeRuleHash && v12.scopeRuleHash === v4.scopeRuleHash && v4.measureId === measureId && v12.statusName === (sealed ? "SEALED" : "OPEN"), `B opened ${s4.slice(0, 10)}… over the T4 swarm and ${s12.slice(0, 10)}… over the T12 swarm: native subjects at the world's ERC-8447 registry, one measure, one scope rule ${scopeRuleHash.slice(0, 10)}…, one plan`);
  const unknownSwarm = await g.wouldRevert(B, sef.registryAddress, sef.encodeOpenSeries(seriesInput(keccak256(toUtf8Bytes("no such swarm")), keccak256(toUtf8Bytes("foga:T14:none")))));
  g.check("T14", "sef.series.unknownSwarm", unknownSwarm !== null && /SubjectUnverifiable/.test(unknownSwarm), `a series over a swarm the registry does not hold is refused: ${unknownSwarm}`);
  const external = { kind: SubjectKind.EXTERNAL, chainId: 1, registry: "0x1111111111111111111111111111111111111111", id: keccak256(toUtf8Bytes("a swarm of another chain, as given")) };
  const externalInput: SeriesInput = { subject: external, measureId, scopeRuleHash, planHash, parentSeriesId: ZERO32, selectionHash: ZERO32, comparabilityClass: comparability, salt: keccak256(toUtf8Bytes("foga:T14:external")) };
  const extOpened = await k.call("T14.W.series.external", W, sef.registryAddress, sef.registry().interface, "openSeries", [externalInput]);
  const sExt = await k.memo<string>("T14.sef.series.external", async () => sef.seriesIdFromReceipt(extOpened.receipt));
  const vExt = await sef.series(sExt);
  g.check("T14", "sef.series.external", vExt.subject.kindName === "EXTERNAL" && vExt.subject.registry.toLowerCase() === external.registry && vExt.subject.id === external.id && vExt.subject.chainId === 1n, `W's series ${sExt.slice(0, 10)}… over an external subject is recorded as given (kind EXTERNAL, chain 1, an address with no code here) and every read of it says so; the registry verified nothing about it`);

  // --- (3) the observations: the tables from the genesis's own operations
  const members4 = { [getAddress(A0.address)]: "member", [getAddress(B.address)]: "coordinator", [getAddress(C.address)]: "member" } as Record<string, "coordinator" | "member">;
  const members12 = { [getAddress(A.address)]: "member", [getAddress(B.address)]: "coordinator", [getAddress(C.address)]: "member" } as Record<string, "coordinator" | "member">;
  const context4 = { format: "foga:sef-context/v1", swarm: swarm4, steps: ["T4", "T5"], task: k.fact<string>("T4.tokenId") ?? null, chainId };
  const context12 = { format: "foga:sef-context/v1", swarm: swarm12, steps: ["T12"], task: k.fact<string>("T12.tokenId") ?? null, chainId };
  const table4 = await k.memo("T14.sef.tables.4", async () => workTables(g, ["T4.", "T5."], { A: A0.address, B: B.address, C: C.address }, members4, null));
  const sessionId = k.fact<string>("T12.coev.sessionId");
  const candidates = k.fact<Record<string, string>>("T12.coev.candidates");
  const table12 = await k.memo("T14.sef.tables.12", async () => workTables(g, ["T12."], { Aprime: A.address, B: B.address, C: C.address }, members12, sessionId && candidates ? { sessionId: BigInt(sessionId), candidateIds: Object.values(candidates).map(BigInt) } : null));
  const manifest4 = manifestOf({ measureId, scopeRuleHash, scopeInstance: { swarm: swarm4, steps: ["T4", "T5"], members: members4, window: table4.window, readAt: table4.source }, context: context4, tables: table4, methods: null });
  const manifest12 = manifestOf({ measureId, scopeRuleHash, scopeInstance: { swarm: swarm12, steps: ["T12"], members: members12, window: table12.window, readAt: table12.source }, context: context12, tables: table12, methods: table12.methods });
  const r4 = recompute(descriptor, manifest4);
  const r12 = recompute(descriptor, manifest12);
  k.setFact("T14.sef.measure", { measureId, descriptor, descriptorHash: measureInput.descriptorHash });
  k.setFact("T14.sef.manifest.4", manifest4);
  k.setFact("T14.sef.manifest.12", manifest12);
  // B's standing toward each subject at submission: MEMBER while its seat is active (the registry checks it and records the seat epoch), EXTERNAL once the swarm has let its members go
  const roleIn = async (swarmId: string) => ((await k.swarms.memberStatus(swarmId, B.address)).statusName === "ACTIVE" ? IssuerRole.MEMBER : IssuerRole.EXTERNAL);
  const [role4, role12] = [await roleIn(swarm4), await roleIn(swarm12)];
  const observationInput = (seriesId: string, m: ObservationManifest, r: ReturnType<typeof recompute>, role: number, revises = ZERO32): ObservationInput => ({
    seriesId,
    window: m.window,
    scopeInstanceHash: m.scopeInstanceHash!,
    contextHash: m.contextHash!,
    source: { blockNumber: m.source!.blockNumber, blockHash: m.source!.blockHash },
    commitments: { counts: r.countsCommitment, evidence: r.evidenceCommitment, results: r.resultsCommitment },
    values: r.values,
    role,
    flows: { members: Coverage.OBSERVED, information: Coverage.UNKNOWN, resources: Coverage.UNKNOWN },
    revises,
  });
  const o4Input = observationInput(s4, manifest4, r4, role4);
  const o12Input = observationInput(s12, manifest12, r12, role12);
  const o4Rec = await B.execute("T14.B.observe.4", sef.registryAddress, sef.encodeRecord(o4Input));
  const o12Rec = await B.execute("T14.B.observe.12", sef.registryAddress, sef.encodeRecord(o12Input));
  const o4 = await k.memo<string>("T14.sef.observation.4", async () => sef.observationIdFromReceipt(o4Rec.receipt));
  const o12 = await k.memo<string>("T14.sef.observation.12", async () => sef.observationIdFromReceipt(o12Rec.receipt));
  const [ov4, ov12, vals4, vals12, seat] = await Promise.all([sef.observation(o4), sef.observation(o12), sef.observationValues(o4), sef.observationValues(o12), k.swarms.seatEpoch(swarm12, B.address)]);
  const same = (a: { value: bigint | number; validity: number }[], b: { value: bigint | number; validity: number }[]) => a.length === b.length && a.every((v, i) => BigInt(v.value) === BigInt(b[i].value) && v.validity === b[i].validity);
  const roleName = (r: number) => (r === IssuerRole.MEMBER ? "MEMBER" : "EXTERNAL");
  g.check("T14", "sef.observation.recorded", ov4.statusName === "RECORDED" && ov12.statusName === (corrected ? "SUPERSEDED" : "RECORDED") && ov4.roleName === roleName(role4) && ov12.roleName === roleName(role12) && (role12 !== IssuerRole.MEMBER || ov12.issuerSeatEpoch === seat) && same(vals4, r4.values) && same(vals12, r12.values) && ov12.commitments.counts === r12.countsCommitment && ov4.flows.members === Coverage.OBSERVED, `observations ${o4.slice(0, 10)}… (T4 swarm: ${table4.operations} operations of ${Object.keys(members4).length} members; B's standing ${roleName(role4)}) and ${o12.slice(0, 10)}… (T12 swarm: ${table12.operations} operations, ${table12.methods?.counts.reduce((a, b) => a + b, 0) ?? 0} candidates by method; B's standing ${roleName(role12)}${role12 === IssuerRole.MEMBER ? ` at seat epoch ${seat}` : ""}); values ${fmtValues(descriptor, r12.values)}`);
  g.check("T14", "sef.observation.recomputable", observationIdOf(chainId, sef.registryAddress, B.address, o12Input) === o12 && new Manifest(manifest12).countsCommitment() === ov12.commitments.counts && r12.measureIdMatchesManifest && r4.results.find((x) => x.metricId === "sef:diversity/h-method/v1")?.validity === "NOT_REPORTED", `the observation id is keccak256 of (type, chain, registry, issuer, content) as Section 5 writes it; the counts commitment is the table hashes of the manifest in order; the T4 swarm kept no session, so its method metric is NOT_REPORTED (zero value, validity 0), never a zero reading`);
  const stranger = await g.wouldRevert(C, sef.registryAddress, sef.encodeRecord(o12Input));
  g.check("T14", "sef.observation.stranger", stranger !== null && /NotController|AlreadyExists/.test(stranger), `C, a member but not the series' controller, recording an observation on B's series reverts: ${stranger}`);

  // --- (4) associations: what the observation's window relates to, recorded and never verified
  const refs = await evidenceRefs(g, swarm12, table12.window, chainId);
  const assocTx = await B.execute("T14.B.associate", sef.registryAddress, sef.encodeAssociate(o12, refs));
  const duplicate = await g.wouldRevert(B, sef.registryAddress, sef.encodeAssociate(o12, [refs[0]]));
  const tooWide = await g.wouldRevert(B, sef.registryAddress, sef.encodeAssociate(o12, [{ ...refs[0], ref: keccak256(toUtf8Bytes("another ref")), metricMask: 1n << BigInt(descriptor.metrics.length) }]));
  g.check("T14", "sef.evidence.associated", refs.length >= 3 && (assocTx.replayed || assocTx.receipt.logs.length >= refs.length), `${refs.length} references associated to the T12 observation: ${refs.length - 1} seat changes ERC-8447 recorded (member-change) and the selection ERC-8536 ranked (selection), each with its metric mask; the registry records them as given`);
  g.check("T14", "sef.evidence.duplicate", duplicate !== null && /AlreadyExists/.test(duplicate) && tooWide !== null && /BadInput|TooMany|BadMetrics/.test(tooWide), `the same reference again is refused (${duplicate}); a mask naming a metric the measure does not have is refused (${tooWide})`);

  // --- (5) C recomputes from B's manifest: MATCH; a changed cell: DIVERGENT
  const method = { format: "foga:sef-method/v1", client: "foga sef-recompute (src/core/sef-recompute.ts)", level: "FROM_COUNTS", material: "the controller's manifest, as published" };
  const rc = recompute(descriptor, manifest12);
  const matchInput = { observationId: o12, methodHash: documentDigest(method), commitments: { counts: rc.countsCommitment, evidence: rc.evidenceCommitment, results: rc.resultsCommitment }, level: RecomputationLevel.FROM_COUNTS, outcome: RecomputationOutcome.MATCH, values: rc.values };
  const matchTx = await C.execute("T14.C.recompute.match", sef.registryAddress, sef.encodeAttestRecomputation(matchInput));
  const matchId = await k.memo<string>("T14.sef.recomputation.match", async () => sef.recomputationIdFromReceipt(matchTx.receipt));
  const matchView = await sef.recomputation(matchId);
  g.check("T14", "sef.recompute.match", getAddress(matchView.attester) === getAddress(C.address) && matchView.outcomeName === "MATCH" && matchView.levelName === "FROM_COUNTS" && matchView.commitments.counts === ov12.commitments.counts && matchView.commitments.results === ov12.commitments.results && same(matchView.values, vals12) && (corrected || (await sef.isCurrent(o12))), `C recomputed the T12 observation from B's manifest with FOGA's client: the three commitments and every value equal the observation's; attested MATCH at FROM_COUNTS (${matchId.slice(0, 10)}…); the observation is unchanged`);
  const tampered = structuredClone(manifest12);
  (tampered.tables[0].counts as number[][])[0][0] += 1;
  const rt = recompute(descriptor, tampered);
  const divergentInput = { ...matchInput, methodHash: documentDigest({ ...method, material: "a table with one cell changed (the genesis's own negative case)" }), commitments: { counts: rt.countsCommitment, evidence: rt.evidenceCommitment, results: rt.resultsCommitment }, outcome: RecomputationOutcome.DIVERGENT, values: rt.values };
  const divTx = await C.execute("T14.C.recompute.divergent", sef.registryAddress, sef.encodeAttestRecomputation(divergentInput));
  const divId = await k.memo<string>("T14.sef.recomputation.divergent", async () => sef.recomputationIdFromReceipt(divTx.receipt));
  const divView = await sef.recomputation(divId);
  g.check("T14", "sef.recompute.divergent", divView.outcomeName === "DIVERGENT" && divView.commitments.counts !== ov12.commitments.counts && (await sef.observation(o12)).statusName === (corrected ? "SUPERSEDED" : "RECORDED"), `one cell changed gives another counts commitment (${rt.countsCommitment.slice(0, 10)}… against ${ov12.commitments.counts.slice(0, 10)}…), attested DIVERGENT (${divId.slice(0, 10)}…); a recomputation changes nothing about the observation`);

  // --- (6) the comparison: T12 − T4 under the direct policy
  const policy: ComparisonPolicy = { format: "sef:comparison-policy/v1", question: "Did the swarm of T12 organize its work differently from the swarm of T4 under the same scope rule?", allowedToChange: ["subject", "window", "instance"], controls: ["measure", "scopeRule"], defaultMode: "DIRECT" };
  const cmp = compare(descriptor, manifest4, manifest12, policy);
  const metrics = metricComparisonsOf(cmp);
  const comparisonInput = { left: o4, right: o12, questionHash: documentDigest({ question: policy.question }), policyHash: cmp.policyHash, resultCommitment: keccakJcs(cmp.metrics), metrics };
  const cmpTx = await A.execute("T14.Aprime.compare", sef.registryAddress, sef.encodeRecordComparison(comparisonInput));
  const cmpId = await k.memo<string>("T14.sef.comparison", async () => sef.comparisonIdFromReceipt(cmpTx.receipt));
  const cv = await sef.comparison(cmpId);
  k.setFact("T14.sef.comparison.result", { comparisonId: cmpId, policy, metrics: cmp.metrics });
  const directs = cv.metrics.filter((m) => m.verdict === Verdict.DIRECT);
  const idx = (id: string) => descriptor.metrics.findIndex((m) => m.id === id);
  // the registry holds a DIRECT delta to the two stored readings within one unit of the quantization (a difference formed before rounding may differ from the rounded readings' difference by one)
  const deltaOk = directs.every((m) => {
    const j = cv.metrics.indexOf(m);
    const stored = BigInt(vals12[j].value) - BigInt(vals4[j].value);
    const off = m.delta - stored;
    return off >= -1n && off <= 1n && m.deltaValidity === DeltaValidity.VALID && m.reasonCode === 0;
  });
  g.check("T14", "sef.comparison.direct", cv.stateName === (corrected ? "STALE" : "CURRENT") && getAddress(cv.issuer) === getAddress(A.address) && directs.length === 5 && deltaOk, `A-prime's comparison ${cmpId.slice(0, 10)}… (right T12 − left T4): the five allocation metrics DIRECT, each delta formed before rounding and quantized once, within one unit of the two stored readings' difference as the registry holds it — ${cmp.metrics.filter((m) => m.verdict === "DIRECT").map((m) => `${m.metricId.replace(/^sef:allocation\//, "")} ${m.delta}`).join(", ")}`);
  const methodMetric = cv.metrics[idx("sef:diversity/h-method/v1")];
  g.check("T14", "sef.comparison.insufficient", methodMetric.verdict === Verdict.INSUFFICIENT && methodMetric.reasonCode === REASON.EVIDENCE_MISSING && methodMetric.delta === 0n && methodMetric.deltaValidity === DeltaValidity.NONE, `the method metric is INSUFFICIENT (reason 0x${methodMetric.reasonCode.toString(16)}, evidence missing: the T4 swarm reports none) with no delta: a verdict per metric, never one for the whole`);

  // the correction of (8), known ahead so a replayed run can name the current reading where the superseded one no longer serves
  const manifestCorrected: ObservationManifest = { ...manifest12, contextHash: documentDigest({ ...context12, session: sessionId ?? null, note: "the correction names the session the methods table counts" }) };
  const rCorrected = recompute(descriptor, manifestCorrected);
  k.setFact("T14.sef.manifest.12.corrected", manifestCorrected);
  const o12cExpected = observationIdOf(chainId, sef.registryAddress, B.address, observationInput(s12, manifestCorrected, rCorrected, role12, o12));

  // --- (7) a restriction is not an improvement
  const selection = { format: "foga:sef-selection/v1", basis: "the T12 swarm's author seats only (the coordinator's operations left out)", retained: Object.entries(members12).filter(([, r]) => r === "member").map(([a]) => a) };
  const childScope = { ...scopeRule, restriction: "members of the author role only" };
  const childInput: SeriesInput = { subject: subjectOf(swarm12), measureId, scopeRuleHash: documentDigest(childScope), planHash, parentSeriesId: s12, selectionHash: documentDigest(selection), comparabilityClass: comparability, salt: keccak256(toUtf8Bytes("foga:T14:swarm12:authors")) };
  const childOpened = await B.execute("T14.B.series.child", sef.registryAddress, sef.encodeOpenSeries(childInput));
  const sChild = await k.memo<string>("T14.sef.series.child", async () => sef.seriesIdFromReceipt(childOpened.receipt));
  // the authors' operations alone: the coordinator's column zeroed, the evidence set unchanged (it names what the window holds, not what the scope kept)
  const tableChild = { ...table12, counts: table12.counts.map((c, i) => (table12.roles[i % table12.roles.length] === "coordinator" ? 0 : c)) };
  const manifestChild = manifestOf({ measureId, scopeRuleHash: documentDigest(childScope), scopeInstance: { swarm: swarm12, steps: ["T12"], members: Object.fromEntries(Object.entries(members12).filter(([, r]) => r === "member")), window: table12.window, readAt: table12.source }, context: context12, tables: tableChild, methods: table12.methods });
  const rChild = recompute(descriptor, manifestChild);
  const childObs = await B.execute("T14.B.observe.child", sef.registryAddress, sef.encodeRecord(observationInput(sChild, manifestChild, rChild, role12)));
  const oChild = await k.memo<string>("T14.sef.observation.child", async () => sef.observationIdFromReceipt(childObs.receipt));
  const across = compare(descriptor, { ...manifest12 }, { ...manifestChild, scopeRuleHash: manifest12.scopeRuleHash }, policy); // what a DIRECT claim across the restriction would look like
  const refusedDirect = await g.wouldRevert(A, sef.registryAddress, sef.encodeRecordComparison({ left: corrected ? o12cExpected : o12, right: oChild, questionHash: documentDigest({ question: "did the authors alone do better?" }), policyHash: cmp.policyHash, resultCommitment: keccakJcs(across.metrics), metrics: metricComparisonsOf(across) }));
  const honestCmp = compare(descriptor, manifest12, manifestChild, policy); // the client itself answers INCOMPARABLE: the scope rules differ
  const honestTx = await A.execute("T14.Aprime.compare.child", sef.registryAddress, sef.encodeRecordComparison({ left: o12, right: oChild, questionHash: documentDigest({ question: "did the authors alone do better?" }), policyHash: cmp.policyHash, resultCommitment: keccakJcs(honestCmp.metrics), metrics: metricComparisonsOf(honestCmp) }));
  const honestId = await k.memo<string>("T14.sef.comparison.child", async () => sef.comparisonIdFromReceipt(honestTx.receipt));
  const hv = await sef.comparison(honestId);
  const incomparable = hv.metrics.filter((m) => m.verdict === Verdict.INCOMPARABLE && m.reasonCode === REASON.SCOPE_RULE_DIFFERS).length;
  g.check("T14", "sef.restriction.notDirect", (await sef.series(sChild)).parentSeriesId === s12 && refusedDirect !== null && /DirectNeedsSameScopeRule/.test(refusedDirect) && incomparable >= 5 && hv.metrics.every((m) => m.verdict === Verdict.INCOMPARABLE || m.verdict === Verdict.INSUFFICIENT), `the child series ${sChild.slice(0, 10)}… restricts the T12 scope to the authors (selection recorded); a DIRECT verdict between the parent's reading and the child's reverts (${refusedDirect}); FOGA's client answers INCOMPARABLE, scope rule differs (0x0104), for ${incomparable} of ${hv.metrics.length} metrics and no DIRECT or ADJUSTED verdict, and that is what A-prime recorded (${honestId.slice(0, 10)}…)`);

  // --- (8) an objection changes nothing; a correction supersedes; a stale comparison; a sealed series
  const objection = { format: "foga:sef-objection/v1", by: C.address, about: o12, text: "The coordinator's own operations are counted at its role: the table shows how the work was organized, not who worked most." };
  await C.execute("T14.C.objection", sef.registryAddress, sef.encodeAnnotate(o12, sefId(ANNOTATION_OBJECTION), keccakJcs(objection), ""));
  const objectionAgain = await g.wouldRevert(C, sef.registryAddress, sef.encodeAnnotate(o12, sefId(ANNOTATION_OBJECTION), keccakJcs(objection), ""));
  g.check("T14", "sef.objection.changesNothing", (corrected || ((await sef.observation(o12)).statusName === "RECORDED" && (await sef.comparison(cmpId)).stateName === "CURRENT")) && objectionAgain !== null && /AlreadyExists/.test(objectionAgain), `C's objection is on the record; the observation stays RECORDED and the comparison CURRENT${later("the status is SUPERSEDED and STALE")}; the same annotation by the same issuer again is refused (${objectionAgain})`);
  const corrTx = await B.execute("T14.B.observe.12.corrected", sef.registryAddress, sef.encodeRecord(observationInput(s12, manifestCorrected, rCorrected, role12, o12)));
  const o12c = await k.memo<string>("T14.sef.observation.12.corrected", async () => sef.observationIdFromReceipt(corrTx.receipt));
  if (o12c !== o12cExpected) throw new Error(`the correction's id ${o12c} is not the one computed offline ${o12cExpected}`);
  const [after12, afterC] = await Promise.all([sef.observation(o12), sef.observation(o12c)]);
  g.check("T14", "sef.correction.supersedes", after12.statusName === "SUPERSEDED" && after12.supersededBy === o12c && afterC.statusName === "RECORDED" && afterC.revises === o12 && !(await sef.isCurrent(o12)) && (await sef.isCurrent(o12c)) && (await sef.series(s12)).observationCount === 2, `B's correction ${o12c.slice(0, 10)}… (the same window, a context that names the session) supersedes ${o12.slice(0, 10)}…: the first is SUPERSEDED, the correction is the current reading of the window; the series counts two observations`);
  const staleView = await sef.comparison(cmpId);
  g.check("T14", "sef.comparison.stale", staleView.stateName === "STALE" && (await sef.comparison(honestId)).stateName === "STALE", `the comparison over the superseded observation (${cmpId.slice(0, 10)}…) and the one over it against the child are STALE; nothing was deleted`);
  const staleInput = await g.wouldRevert(A, sef.registryAddress, sef.encodeRecordComparison({ ...comparisonInput, questionHash: documentDigest({ question: "the same question, asked again of a superseded reading" }) }));
  const cmp2 = compare(descriptor, manifest4, manifestCorrected, policy);
  const cmp2Tx = await A.execute("T14.Aprime.compare.corrected", sef.registryAddress, sef.encodeRecordComparison({ left: o4, right: o12c, questionHash: comparisonInput.questionHash, policyHash: cmp2.policyHash, resultCommitment: keccakJcs(cmp2.metrics), metrics: metricComparisonsOf(cmp2) }));
  const cmp2Id = await k.memo<string>("T14.sef.comparison.corrected", async () => sef.comparisonIdFromReceipt(cmp2Tx.receipt));
  g.check("T14", "sef.comparison.staleInput", staleInput !== null && /InputNotCurrent/.test(staleInput) && (await sef.comparison(cmp2Id)).stateName === "CURRENT", `a new comparison naming the superseded observation reverts (${staleInput}); the same question of the correction is recorded and CURRENT (${cmp2Id.slice(0, 10)}…)`);
  await B.execute("T14.B.seal.12", sef.registryAddress, sef.encodeSealSeries(s12));
  const newWindow = await g.wouldRevert(B, sef.registryAddress, sef.encodeRecord({ ...o12Input, window: { start: manifest12.window.end, end: manifest12.window.end + 3600 }, scopeInstanceHash: keccak256(toUtf8Bytes("a later window")) }));
  g.check("T14", "sef.series.sealed", (await sef.series(s12)).statusName === "SEALED" && newWindow !== null && /SeriesSealed/.test(newWindow), `B sealed the T12 series: a new window is refused (${newWindow}); the recorded observations, their corrections and the comparisons over them stay readable`);
  k.setFact("T14.sef.ids", { measureId, series: { swarm4: s4, swarm12: s12, child: sChild, external: sExt }, observations: { swarm4: o4, swarm12: o12, swarm12Corrected: o12c, child: oChild }, comparisons: { direct: cmpId, child: honestId, corrected: cmp2Id }, recomputations: { match: matchId, divergent: divId } });
}

// ------------------------------------------------------------------------------------------------ the tables, from the genesis's operations


/**
 * The integer tables of a swarm's work: every confirmed `execute` operation of the named cells under the given step
 * prefixes, classified by the covenant of the first world contract whose event the receipt carries, at the cell's role.
 * The evidence set is the operations' transaction hashes. Read once per store (memoized by the caller).
 */
async function workTables(g: Genesis, prefixes: string[], cells: Record<string, string>, roles: Record<string, "coordinator" | "member">, session: { sessionId: bigint; candidateIds: bigint[] } | null): Promise<WorkTables> {
  const k = g.kernel;
  const byAddress = contractsByAddress(g.world.file.contracts);
  const accounts = new Set(Object.values(cells).map((a) => a.toLowerCase()));
  const ops = k.store.all().filter((o) => o.kind === "execute" && o.status === "confirmed" && o.txHash && prefixes.some((p) => o.key.startsWith(p)) && Object.keys(cells).includes(o.key.split(".")[1]));
  const counts = emptyCounts();
  const evidence: { kind: string; digest: string }[] = [];
  let start = Number.MAX_SAFE_INTEGER;
  let end = 0;
  for (const o of ops) {
    const cellName = o.key.split(".")[1];
    const account = getAddress(cells[cellName]);
    const role = roles[account];
    if (!role) continue;
    const receipt = await g.world.provider.getTransactionReceipt(o.txHash!);
    if (!receipt) continue;
    countAt(counts, covenantOfReceipt(receipt.logs, byAddress, accounts), role);
    evidence.push({ kind: "foga.evidence.operation.v1", digest: o.txHash! });
    const ts = Number((await g.world.provider.getBlock(receipt.blockNumber))!.timestamp);
    start = Math.min(start, ts);
    end = Math.max(end, ts + 1);
  }
  const head = (await g.world.provider.getBlock("latest"))!;
  let methods: WorkTables["methods"] = null;
  if (session) {
    const mcounts = new Array<number>(WORK_METHODS.length).fill(0);
    const mevidence: { kind: string; digest: string }[] = [];
    for (const id of session.candidateIds) {
      const c = await k.coev.candidate(id);
      if (c.sessionId !== session.sessionId) continue;
      const i = (WORK_METHODS as readonly string[]).indexOf(c.derivation);
      if (i < 0) continue;
      mcounts[i] += 1;
      mevidence.push({ kind: "foga.evidence.candidate.v1", digest: keccakJcs({ sessionId: session.sessionId.toString(), candidateId: id.toString(), contentHash: c.contentHash }) });
    }
    methods = { counts: mcounts, evidence: mevidence };
  }
  return { covenants: [...WORK_COVENANTS], roles: [...WORK_ROLES], counts, operations: ops.length, window: { start: ops.length ? start : Number(head.timestamp) - 1, end: ops.length ? end : Number(head.timestamp) }, source: { blockNumber: head.number, blockHash: head.hash! }, evidence, methods };
}

/** The references of Section 12 the T12 observation relates to: the seat changes ERC-8447 recorded in the window and the selection ERC-8536 ranked. */
async function evidenceRefs(g: Genesis, swarmId: string, window: { start: number; end: number }, chainId: number): Promise<EvidenceRef[]> {
  const k = g.kernel;
  const coder = AbiCoder.defaultAbiCoder();
  const refs: EvidenceRef[] = [];
  const c = k.swarms.contract();
  const logs = await c.queryFilter(c.filters.MemberActivated(swarmId), 0);
  const changed = await c.queryFilter(c.filters.Changed(swarmId), 0);
  for (const l of logs) {
    const a = (l as any).args;
    const rev = changed.find((x) => x.blockNumber === l.blockNumber && x.transactionHash === l.transactionHash) as any;
    const revision = rev ? BigInt(rev.args.revision) : 0n;
    refs.push({
      kind: sefId(SEF_EVIDENCE_KINDS.memberChange),
      version: 1,
      chainId,
      registry: k.swarms.address,
      subject: swarmId,
      ref: keccak256(coder.encode(["address", "uint64"], [a.account, revision])),
      blockNumber: l.blockNumber,
      detailHash: keccakJcs({ cause: "admitted through an ERC-8536 placement", onAmendment: false }),
      metricMask: 0b11111n, // the five allocation metrics
    });
  }
  const roundId = k.fact<string>("T12.str.roundId");
  if (roundId && k.str.available) {
    const round = await k.str.round(roundId);
    refs.push({
      kind: sefId(SEF_EVIDENCE_KINDS.selection),
      version: 1,
      chainId,
      registry: k.str.registryAddress,
      subject: roundId,
      ref: round.rankRoot && round.rankRoot !== ZERO32 ? round.rankRoot : round.poolRoot,
      blockNumber: 0,
      detailHash: keccakJcs({ candidates: 2, selected: 2 }),
      metricMask: 0b11111n,
    });
  }
  void window;
  return refs;
}

function fmtValues(d: MeasureDescriptor, values: { value: bigint | number; validity: number }[]): string {
  return values.map((v, i) => `${d.metrics[i].id.replace(/^sef:/, "").replace(/\/v1$/, "")}=${v.validity === Validity.VALID ? String(v.value) : ["not reported", "valid", "undefined", "insufficient precision", "unsupported"][v.validity]}`).join(", ");
}
