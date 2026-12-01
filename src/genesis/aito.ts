import { ZeroHash, getAddress } from "ethers";
import { AITO_TYPES, authorizationIdOf, cellRequestIdOf, requestValue, seriesIdOf, seriesRecords, seriesTermsOf, termsToJson, type Authorization, type ConsumptionRequest, type SeriesDesign } from "../core/aito.js";
import type { Cell } from "../kernel/cell.js";
import { Meter, authorizationJson, seriesCalls, seriesState, type AuthorizationFact, type MeterContext, type MeteredRequest, type SeriesFact } from "../node/inference.js";
import { STUB_MODEL } from "../node/model/stub.js";
import { PACKAGE_NAME } from "../util/version.js";
import type { Genesis } from "./scenario.js";

/**
 * ERC-8506 in the genesis (2.0.5, docs/genesis.md): at the end of T3, A meters the model requests of its deterministic runner
 * as every metering cell does. A's owner issues the series through A's account — the Unit, Grade, Source and Terms anchored,
 * the series created (the account issues it and owes the supply), the account registered as its fulfiller, the units issued
 * to it — and authorizes A's operator as the consumer. Then three logical requests: one at zero usage, settled with a
 * receipt that deducts nothing (the drill: a positive hold, a zero claim — it proves the pipeline, not a model); the same
 * request again, refused with nothing sent (its key is used once); one whose usage is not reported, released and never
 * claimed as zero; and one left open by a stopped node, released when the next run resumes it. The meter is the node's own
 * (src/node/inference.ts), over the genesis kernel and A's roles.
 */
const P = "T3.A.aito";
const LABELS = { zero: "genesis:T3:zero", unreported: "genesis:T3:unreported", stopped: "genesis:T3:stopped" } as const;

export async function aitoDrill(g: Genesis, A: Cell): Promise<void> {
  const k = g.kernel;
  if (!k.aito.available) {
    for (const n of ["series", "zero", "once", "unreported", "recovered"]) g.skipped("T3", `A.aito.${n}`, "the world has no ERC-8506 records registry and ledger");
    return;
  }
  const account = getAddress(A.address);
  const operator = getAddress(A.operatorAddress);
  // the series of A's deterministic runner: its design fixed the first time (the chain's clock then), so a resumed run issues the same series
  const validFrom = await k.memo(`${P}.validFrom`, () => k.blockTimestamp());
  const design: SeriesDesign = { chainId: g.chainId, account, fulfiller: account, provider: "stub", model: STUB_MODEL, supply: "self", acceptance: "optimistic", objectionWindow: 600, maxHoldDuration: 3600, validFrom, validUntil: validFrom + 365 * 86_400, cap: 1_000_000_000n, weights: { input: 200_000n, output: 1_000_000n }, program: PACKAGE_NAME };
  const records = seriesRecords(design);
  const terms = seriesTermsOf(design, records);
  const seriesId = seriesIdOf(terms);
  const uris = { unit: `urn:foga:aito:records:${records.ids.unit}`, grade: `urn:foga:aito:records:${records.ids.grade}`, source: `urn:foga:aito:records:${records.ids.source}`, terms: `urn:foga:aito:records:${records.ids.terms}` };
  const issue = 100_000_000n;
  const state = await seriesState(k, account, { records, seriesId });
  const calls = seriesCalls(k, account, { records, seriesId, terms: termsToJson(terms), uris, issue }, state);
  for (const c of calls) await A.execute(`T3.A.${c.name}`, c.target, c.data, { by: "owner" });
  const a: Authorization = { holder: account, consumer: operator, seriesId, cap: 10_000_000n, validAfter: validFrom, validUntil: validFrom + 90 * 86_400, scope: ZeroHash, nonce: 0n };
  const authorizationId = authorizationIdOf(k.aito.domain(), a);
  const authorized = await A.execute(`${P}.authorize`, k.aito.ledgerAddress, k.aito.encodeAuthorize(a), { by: "owner" });
  const series: SeriesFact = { key: `stub/${STUB_MODEL}`, provider: "stub", model: STUB_MODEL, supply: "self", seriesId: seriesId.toString(), terms: termsToJson(terms), acceptance: "optimistic", records: records.ids, uris, basisRef: records.basisRef, fulfiller: account, issued: issue.toString(), createdAt: validFrom, txHashes: [], origin: "issued" };
  const authorization: AuthorizationFact = { seriesKey: series.key, authorization: authorizationJson(a), authorizationId, txHash: authorized.txHash, replaces: null };
  const [onChain, accepted, fulfiller, notOperator, available] = await Promise.all([k.aito.seriesOf(seriesId), k.aito.responsibilityAccepted(seriesId), k.aito.isFulfiller(seriesId, account), k.aito.isFulfiller(seriesId, operator), k.aito.availableOf(seriesId, account)]);
  g.check("T3", "A.aito.series", onChain !== null && onChain.issuer === account && onChain.responsibleParty === account && accepted && fulfiller && !notOperator && !onChain.transferable, `series ${seriesId.toString().slice(0, 16)}… of A's deterministic runner: issued by A's account, which owes its supply (accepted), holds ${available} units and is its fulfiller of record; A's operator ${operator} is not a fulfiller, it is the authorized consumer (authorization ${authorizationId.slice(0, 10)}…, cap ${a.cap}); not transferable`);

  const ctx: MeterContext = { k, account, signer: A.roles.operator, execute: (key, target, data) => A.execute(key, target, data), series, authorization, maxUnits: 50_000n, holdSeconds: 1800, log: (l) => g.log(l) };
  const meter = new Meter(ctx);
  const kept = (label: string) => k.store.getFact<MeteredRequest>(`aito.request.${cellRequestIdOf(account, label)}`);
  // a resumed run finishes what a stopped one left open first (the node does the same at every runner tick)
  await meter.recover();

  // 1. zero usage: a positive hold, a claim of zero, the consumer's acceptance, a receipt that deducts nothing
  let r1 = kept(LABELS.zero);
  if (!r1) {
    const o = await meter.open(LABELS.zero, { promptHash: ZeroHash });
    if (!o.ok) throw new Error(`the drill's request was not held: ${o.reason}`);
    r1 = await meter.close(o.request, { usage: { inputTokens: 0, outputTokens: 0 }, reportedBy: "self", outcome: "completed" });
  }
  const q1 = await k.aito.requestOf(r1.requestKey);
  const receipt1 = r1.settlement ? await k.aito.isReceipt(r1.settlement.receiptHash) : false;
  g.check("T3", "A.aito.zero", q1.stateName === "Settled" && q1.held === 50_000n && q1.deducted === 0n && receipt1 && q1.consumer === operator && q1.fulfiller === account && q1.holder === account, `request ${r1.requestId.slice(0, 10)}…: held ${q1.held} units by A's account (the fulfiller) for A's operator (the consumer), claimed at zero usage, accepted by the consumer's signature: deducted ${q1.deducted}, ${r1.settlement?.released ?? "?"} released; the ledger recorded receipt ${r1.settlement?.receiptHash.slice(0, 10) ?? "?"}… (${receipt1}) — the drill proves the metering, not a model`);

  // 2. the same logical request again: refused before anything is sent; the ledger would refuse its key as well — the
  // request signed again by the consumer with a hold that ends in the future (a resumed run comes later on the chain's
  // clock than the first hold's end), so the ledger's answer is about the key alone
  const nonce = await k.world.provider.getTransactionCount(operator);
  const again = await meter.open(LABELS.zero);
  const resigned: ConsumptionRequest = { authorizationId, requestId: r1.requestId, fulfiller: account, maxAmount: 50_000n, holdUntil: Math.min((await k.blockTimestamp()) + 1800, terms.validUntil), scope: ZeroHash };
  const resignedSig = await k.signer(A.roles.operator).signTypedData(k.aito.domain(), { ConsumptionRequest: AITO_TYPES.ConsumptionRequest.map((f) => ({ ...f })) }, requestValue(resigned));
  const replay = await g.wouldRevertCall(account, k.aito.ledgerAddress, k.aito.encodeHold(a, "0x", resigned, resignedSig));
  const sent = (await k.world.provider.getTransactionCount(operator)) - nonce;
  g.check("T3", "A.aito.once", !again.ok && replay !== null && /RequestExists/.test(replay) && sent === 0, `opening the same request again: ${again.ok ? "opened" : again.reason}; a hold under its key by the account reverts (${replay}); the operator sent ${sent} transaction(s)`);

  // 3. a usage not reported: released, nothing claimed, nothing deducted
  let r2 = kept(LABELS.unreported);
  if (!r2) {
    const o = await meter.open(LABELS.unreported);
    if (!o.ok) throw new Error(`the drill's second request was not held: ${o.reason}`);
    r2 = await meter.close(o.request, { usage: null, reportedBy: "supplier", outcome: "completed" });
  }
  const q2 = await k.aito.requestOf(r2.requestKey);
  g.check("T3", "A.aito.unreported", r2.phase === "released" && r2.claim === null && q2.stateName === "Released" && q2.deducted === 0n, `a response without a usage report: request ${r2.requestId.slice(0, 10)}… ${q2.stateName}, no claim made, deducted ${q2.deducted} — an unknown usage is never claimed as zero`);

  // 4. a request left open by a stopped node (held, the call's outcome lost): the next run releases it
  let r3 = kept(LABELS.stopped);
  if (!r3) {
    const o = await meter.open(LABELS.stopped);
    if (!o.ok) throw new Error(`the drill's third request was not held: ${o.reason}`);
    await new Meter(ctx).recover(); // another meter over the same store: what a restarted node does first
    r3 = kept(LABELS.stopped)!;
  }
  const q3 = await k.aito.requestOf(r3.requestKey);
  const used = await k.aito.usedOf(authorizationId);
  g.check("T3", "A.aito.recovered", r3.phase === "released" && q3.stateName === "Released" && used === 0n, `request ${r3.requestId.slice(0, 10)}… held when the node "stopped": the resumed meter released it (${r3.release?.reason ?? "?"}); the authorization's units in use back to ${used}`);
  k.evidence("T3", "aito", { seriesId: seriesId.toString(), records: records.ids, authorizationId, requests: [r1, r2, r3].map((r) => ({ requestId: r.requestId, phase: r.phase, usage: r.usage, deducted: r.settlement?.deducted ?? "0", receiptHash: r.settlement?.receiptHash ?? null, release: r.release?.reason ?? null })) });
}
