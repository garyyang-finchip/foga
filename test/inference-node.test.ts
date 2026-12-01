import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getAddress, parseEther } from "ethers";
import { OUTCOME, claimHashOf, recordIdOf } from "../src/core/aito.js";
import { cellCard, formatCard } from "../src/node/card.js";
import { authorizationFor, meterFor, meteredRequests, seriesFacts, type MeteredRequest } from "../src/node/inference.js";
import { AnthropicAdapter } from "../src/node/model/anthropic.js";
import { StubAdapter } from "../src/node/model/stub.js";
import { Node } from "../src/node/node.js";
import { Runner } from "../src/node/runner.js";
import { defaultCatalog, OPERATOR_CALLER } from "../src/tools/index.js";
import { anvilPath, bornCell, foga, ok, startAnvil } from "./helpers/anvil-cell.js";

/**
 * ERC-8506 in a node on anvil (docs/inference.md; the 5d acceptance): `foga cell extend --covenants 8506` issues the
 * runner's series through the account (the self-supply drill for the deterministic runner) and authorizes the operator; a
 * second run sends nothing. The meter then shows the signature roles — the account holds and authorized, the operator signs
 * as the consumer and holds and claims as the fulfiller — and the cases the acceptance names: a zero-usage request settled
 * (a receipt that deducts nothing), the same request refused a second time without anything sent, a usage not reported
 * released (never claimed as zero), a provider error claimed at zero by the terms, requests left open by a stopped node
 * resumed (released when the call's usage is unknown, claimed and settled when it is kept, finalized after the window when
 * only the acceptance was missing), the authorization's ceiling holding before anything is sent. A relayed series metered
 * by a stand-in supplier's usage report is priced at the declared price and reconciled against the ledger; a response
 * without a usage report is released. Skipped without anvil.
 */
const PORT = 8652;
const RPC = `http://127.0.0.1:${PORT}`;

function setConfig(path: string, f: (cfg: any) => void): void {
  const cfg = JSON.parse(readFileSync(path, "utf8"));
  f(cfg);
  writeFileSync(path, JSON.stringify(cfg, null, 2));
}

/** A stand-in for the Messages API: answers with a usage report, or without one. */
function supplier(port: number, usage: () => { input_tokens: number; output_tokens: number } | null): Promise<Server> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += String(d)));
    req.on("end", () => {
      const u = usage();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "msg_probe", type: "message", role: "assistant", model: JSON.parse(body).model, content: [{ type: "text", text: "ready" }], stop_reason: "end_turn", ...(u ? { usage: u } : {}) }));
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

test("ERC-8506: the series through the account, the roles, per-request metering, zero, unreported, recovery, once, relayed and priced", { timeout: 1_500_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-aito-"));
  const catalog = defaultCatalog();
  let api: Server | null = null;
  try {
    const cell = await bornCell(RPC, dir);
    const k = cell.kernel;
    assert.ok(k.aito.available, "the local world deploys the AITO records registry and ledger");
    const owner = { FOGA_OWNER_KEY: cell.keys.owner.privateKey };
    const before = ok(foga(RPC, ["inference", "status", "--config", cell.configPath]), "inference status").output;
    assert.equal(before.series.length, 0, "no series before the extension");
    assert.equal(before.runner.metered, false);

    // --- the extension: the drill series for the runner's model, the account its fulfiller of record, the operator its authorized consumer
    const ext = ok(foga(RPC, ["cell", "extend", "--covenants", "8506", "--config", cell.configPath], owner), "extend 8506");
    const issued = ext["8506"].issued;
    assert.equal(issued.model, "stub/foga-stub/1");
    assert.equal(issued.supply, "self");
    assert.equal(issued.acceptance, "optimistic", "the drill: the consumer accepts by signature, anyone finalizes after the window");
    assert.deepEqual(issued.steps, ["scope", "aito.anchor.unit", "aito.anchor.grade", "aito.anchor.source", "aito.anchor.terms", "aito.series", "aito.fulfiller", "aito.issue", "aito.authorize"]);
    assert.deepEqual(issued.scopeOpened.map((n: string) => n.split("(")[0]), ["8506/AITOLedger.hold", "8506/AITOLedger.claimUsage", "8506/AITOLedger.accept", "8506/AITOLedger.finalize", "8506/AITOLedger.release"], "the operator's metering through the account; a separated cell's owner needs no pair");
    assert.ok(issued.authorizationId);
    const again = ok(foga(RPC, ["cell", "extend", "--covenants", "8506", "--config", cell.configPath], owner), "extend 8506 again");
    assert.match(again["8506"].issued.complete, /is in place/, "a second extension sends nothing");

    await k.blockNumber();
    const node = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: cell.keys.operator.privateKey } });
    try {
      // reads through the node's own kernel: its pinned reads follow the receipts of its own transactions
      const k = node.kernel;
      const [s] = seriesFacts(node);
      const seriesId = BigInt(s.seriesId);
      const account = getAddress(cell.account);
      const operator = getAddress(cell.keys.operator.address);
      // the roles on the ledger: the account issued the series, owes its supply, holds the units and is its fulfiller of record
      const terms = (await k.aito.seriesOf(seriesId))!;
      assert.equal(terms.issuer, account);
      assert.equal(terms.responsibleParty, account);
      assert.equal(terms.transferable, false);
      assert.ok(await k.aito.responsibilityAccepted(seriesId));
      assert.ok(await k.aito.isFulfiller(seriesId, account));
      assert.equal(await k.aito.isFulfiller(seriesId, operator), false, "the operator acts through the account, never as a fulfiller of its own");
      assert.equal(await k.aito.availableOf(seriesId, account), BigInt(node.config.inference.series.issue));
      for (const kind of ["unit", "grade", "source", "terms"] as const) assert.ok((await k.aito.recordOf(account, s.records[kind])).anchoredAt > 0, `the account anchored the ${kind}`);
      const auth = authorizationFor(node, s.key)!;
      assert.equal(getAddress(auth.authorization.holder), account, "the holder is the account");
      assert.equal(getAddress(auth.authorization.consumer), operator, "the consumer is the operator's key");

      // the card and the manifest say the cell meters its inference
      const card = cellCard(node, { version: "test" });
      assert.equal(card.inference?.series.length, 1);
      assert.match(formatCard(card), /inference ERC-8506: stub\/foga-stub\/1/);

      const choice = meterFor(node, "stub", "foga-stub/1");
      assert.ok(choice.meter, choice.reason);
      const meter = choice.meter!;
      const max = BigInt(node.config.inference.maxUnitsPerRequest);

      // --- a zero-usage request of the drill: held, claimed at zero, accepted by the consumer's signature, a receipt deducting nothing
      const o1 = await meter.open("test:1", { promptHash: "0x" + "11".repeat(32) });
      assert.ok(o1.ok, !o1.ok ? o1.reason : "");
      const r1 = (o1 as { request: MeteredRequest }).request;
      assert.equal(r1.phase, "held");
      let q = await k.aito.requestOf(r1.requestKey);
      assert.equal(q.stateName, "Held");
      assert.equal(q.consumer, operator, "the operator's key signed the request as the consumer");
      assert.equal(q.fulfiller, account, "the account placed the hold as the fulfiller (its operator, through it)");
      assert.equal(q.holder, account);
      assert.equal(q.held, max);
      assert.equal(await k.aito.usedOf(auth.authorizationId), max, "the hold counts against the authorization");
      const d1 = await meter.close(r1, { usage: { inputTokens: 0, outputTokens: 0 }, reportedBy: "self", outcome: "completed", responseHash: "0x" + "22".repeat(32) });
      assert.equal(d1.phase, "settled");
      assert.equal(d1.settlement!.deducted, "0");
      assert.equal(d1.settlement!.released, max.toString());
      assert.equal(d1.settlement!.by, "accept");
      q = await k.aito.requestOf(r1.requestKey);
      assert.equal(q.stateName, "Settled");
      assert.equal(q.claimHash, claimHashOf(r1.requestKey, [0n, 0n], OUTCOME.completed, d1.evidenceRoot!), "the claim commits to the kept usage and evidence");
      assert.ok(await k.aito.isReceipt(d1.settlement!.receiptHash), "the ledger recorded the receipt");
      assert.equal(await k.aito.usedOf(auth.authorizationId), 0n, "a deduction of zero leaves the ceiling whole");
      assert.equal(await k.aito.availableOf(seriesId, account), BigInt(node.config.inference.series.issue), "nothing was consumed");
      const receipt = JSON.parse(readFileSync(join(cell.dir, "inference", "receipts", `${d1.settlement!.receiptHash}.json`), "utf8"));
      assert.equal(recordIdOf(receipt), d1.receipt!.id);
      assert.equal(receipt.effect.deducted, "0");

      // --- the same logical request a second time: refused before anything is sent; the ledger would refuse its key too
      const o1b = await meter.open("test:1");
      assert.equal(o1b.ok, false);
      assert.match((o1b as { reason: string }).reason, /opened once/);
      const nonce = await k.world.provider.getTransactionCount(operator);
      const replay = await node.wouldRevert(account, k.aito.ledgerAddress, k.aito.encodeHold({ holder: account, consumer: operator, seriesId, cap: BigInt(auth.authorization.cap), validAfter: auth.authorization.validAfter, validUntil: auth.authorization.validUntil, scope: auth.authorization.scope, nonce: BigInt(auth.authorization.nonce) }, "0x", { authorizationId: auth.authorizationId, requestId: r1.requestId, fulfiller: account, maxAmount: max, holdUntil: r1.holdUntil, scope: auth.authorization.scope }, r1.consumerSig));
      assert.ok(replay !== null && /RequestExists/.test(replay), `a hold under a used request key reverts: ${replay}`);
      assert.equal(await k.world.provider.getTransactionCount(operator), nonce, "nothing was sent");

      // --- a usage not reported: never claimed as zero; released, nothing deducted
      const o2 = await meter.open("test:2");
      const d2 = await meter.close((o2 as { request: MeteredRequest }).request, { usage: null, reportedBy: "supplier", outcome: "completed" });
      assert.equal(d2.phase, "released");
      assert.equal(d2.error, "usage not reported");
      assert.equal(d2.claim, null, "no claim was made");
      assert.equal((await k.aito.requestOf(d2.requestKey)).stateName, "Released");
      // a partial report is no report either
      const o2b = await meter.open("test:2b");
      const d2b = await meter.close((o2b as { request: MeteredRequest }).request, { usage: { inputTokens: 10, outputTokens: Number.NaN }, reportedBy: "supplier", outcome: "completed" });
      assert.equal(d2b.phase, "released");

      // --- a provider error: claimed and settled at zero by the terms, so a receipt exists for it
      const o3 = await meter.open("test:3");
      const d3 = await meter.close((o3 as { request: MeteredRequest }).request, { usage: null, reportedBy: "supplier", outcome: "provider-error", error: "the Messages API answered 529" });
      assert.equal(d3.phase, "settled");
      assert.equal(d3.outcome, "provider-error");
      assert.equal(d3.settlement!.deducted, "0");

      // --- a positive deduction: the drill's schedule (0.2 per input token, 1 per output token, rounded up)
      const o4 = await meter.open("test:4");
      const d4 = await meter.close((o4 as { request: MeteredRequest }).request, { usage: { inputTokens: 101, outputTokens: 50 }, reportedBy: "self", outcome: "completed" });
      assert.equal(d4.settlement!.deducted, "71", "ceil(101 x 0.2 + 50)");
      assert.equal(await k.aito.usedOf(auth.authorizationId), 71n, "the deduction stays against the ceiling");
      assert.equal(await k.aito.availableOf(seriesId, account), BigInt(node.config.inference.series.issue) - 71n);

      // --- the ceiling holds before anything is sent
      const tight = meterFor(node, "stub", "foga-stub/1").meter!;
      (tight.ctx as { maxUnits: bigint }).maxUnits = BigInt(auth.authorization.cap);
      const sentBefore = await k.world.provider.getTransactionCount(operator);
      const o5 = await tight.open("test:5");
      assert.equal(o5.ok, false);
      assert.match((o5 as { reason: string }).reason, /authorization's ceiling/);
      assert.equal(await k.world.provider.getTransactionCount(operator), sentBefore, "a refused hold sends nothing");

      // --- a stopped node: held and never reported -> released; reported and kept -> claimed and settled
      const o6 = await meter.open("test:6");
      const o7 = await meter.open("test:7");
      const r7 = { ...(o7 as { request: MeteredRequest }).request, phase: "called" as const, usage: ["20", "5"] as [string, string], reportedBy: "self" as const, outcome: "completed" as const, evidenceRoot: "0x" + "77".repeat(32) };
      node.store.setFact(`aito.request.${r7.requestId}`, r7);
      // --- claimed and not accepted -> finalized once the objection window passed
      const o8 = await meter.open("test:8");
      const r8 = (o8 as { request: MeteredRequest }).request;
      const ev8 = "0x" + "88".repeat(32);
      const c8 = await node.body.execute(`${r8.jobId}:claim`, k.aito.ledgerAddress, k.aito.encodeClaimUsage(r8.requestKey, [0n, 1n], OUTCOME.completed, ev8));
      const claimed8 = k.aito.claimFromReceipt(c8.receipt);
      node.store.setFact(`aito.request.${r8.requestId}`, { ...r8, phase: "claimed", usage: ["0", "1"], reportedBy: "self", outcome: "completed", evidenceRoot: ev8, claim: { computed: claimed8.computed.toString(), claimed: claimed8.claimed.toString(), claimHash: claimed8.claimHash, txHash: c8.txHash } });
      await (k.world.provider as any).send("evm_increaseTime", [700]);
      await (k.world.provider as any).send("evm_mine", []);
      const resumed = await meterFor(node, "stub", "foga-stub/1").meter!.recover();
      assert.deepEqual({ resumed: resumed.resumed, settled: resumed.settled, released: resumed.released }, { resumed: 3, settled: 2, released: 1 });
      const after = Object.fromEntries(meteredRequests(node.store).map((r) => [r.label, r]));
      assert.equal(after["test:6"].phase, "released");
      assert.match(after["test:6"].release!.reason, /stopped during the request/);
      assert.equal(after["test:7"].phase, "settled");
      assert.equal(after["test:7"].settlement!.deducted, "9", "ceil(20 x 0.2 + 5)");
      assert.equal(after["test:8"].phase, "settled");
      assert.equal(after["test:8"].settlement!.by, "finalize", "the window passed: finalized, no signature needed");
      void o6;
      // nothing is left open, and a second recovery has nothing to do
      assert.equal((await meterFor(node, "stub", "foga-stub/1").meter!.recover()).resumed, 0);

      // --- the runner: each model call of a tick is one metered request, held before the call and settled after it; a model
      // the cell holds no series for is not called at all
      node.store.journal("tender-discovered", { tokenId: "0", note: "a test event: something to decide" });
      const runner = new Runner(node, catalog, new StubAdapter());
      const tick = await runner.tick();
      assert.equal(tick.inference.metered, true, tick.inference.reason);
      assert.ok(tick.modelCalls >= 1, "the event asks for a decision: the model is called");
      assert.equal(tick.inference.requests.length, tick.modelCalls, "one request per model call");
      assert.equal(tick.inference.settled, tick.modelCalls, "each settled: the drill's receipts");
      const lastTick = node.store.journalEntries().filter((e) => e.event === "runner-tick").at(-1)!;
      assert.equal(((lastTick.detail as any).inference.requests as string[]).length, tick.modelCalls, "the tick's journal names its requests");
      node.store.journal("tender-discovered", { tokenId: "0", note: "another test event" });
      process.env.ANTHROPIC_API_KEY = "unused";
      const other = await new Runner(node, catalog, new AnthropicAdapter("no-series-model", { baseUrl: "http://127.0.0.1:9" })).tick();
      delete process.env.ANTHROPIC_API_KEY;
      assert.equal(other.modelCalls, 0, "no series for the model: the model is not called");
      assert.match(other.skipped ?? "", /holds no series for anthropic\/no-series-model/);

      // --- the report reconciles every settled request against the ledger
      const rep = await catalog.invoke(node, "inference_report", { limit: 50 }, OPERATOR_CALLER);
      assert.ok(rep.ok);
      const report = rep.output as any;
      assert.equal(report.reconciledOk, true, JSON.stringify(report.reconciled.filter((x: any) => !x.ok)));
      assert.equal(report.oncePerRequest, true);
      assert.ok(report.authorizations.every((a: any) => a.withinCeiling));
      const drill = report.models.find((m: any) => m.key === "stub/foga-stub/1");
      assert.equal(drill.unreported, 2);
      assert.equal(drill.interrupted, 1);
      assert.equal(drill.cost.status, "zero", "the drill buys nothing");
    } finally {
      node.close();
    }

    // --- a relayed series, metered by a stand-in supplier's report, priced at the declared price
    setConfig(cell.configPath, (c) => {
      c.inference.pricing = { "anthropic/test-model": { currency: "USD", perMillion: { input: "1", output: "5" }, source: "the test's price list", asOf: "2026-12-01" } };
      c.economics.rates = { USD: { eth: "0.0004", source: "the test", asOf: "2026-12-01" } };
      // the meter holds every request to the day's fee budget like any act (a hold that would pass it is not placed)
      c.policy.budget.dailyGasWei = parseEther("1").toString();
    });
    const relay = ok(foga(RPC, ["inference", "issue", "--provider", "anthropic", "--model", "test-model", "--config", cell.configPath], owner), "inference issue relay").output;
    assert.equal(relay.supply, "relay");
    assert.equal(relay.acceptance, "provider-metered", "a relayed supplier's report is accepted as made, bounded by the hold");
    let reported = true;
    api = await supplier(8653, () => (reported ? { input_tokens: 1200, output_tokens: 340 } : null));
    process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:8653";
    process.env.ANTHROPIC_API_KEY = "test-key";
    await k.blockNumber();
    const node2 = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: cell.keys.operator.privateKey } });
    try {
      const k = node2.kernel;
      void k;
      const p = await catalog.invoke(node2, "inference_probe", { provider: "anthropic", model: "test-model" }, OPERATOR_CALLER, { mode: "act" });
      assert.ok(p.ok, !p.ok ? `${p.gate}: ${p.reason}` : "");
      const probe = p.output as any;
      assert.equal(probe.phase, "settled");
      assert.deepEqual(probe.usage, ["1200", "340"]);
      assert.equal(probe.reportedBy, "supplier");
      assert.equal(probe.deducted, "580", "ceil(1200 x 0.2 + 340)");
      assert.equal(probe.reconciliation.usageMatches, true, "the usage on chain is the supplier's report");
      assert.equal(probe.reconciliation.deductionMatches, true);
      assert.equal(probe.reconciliation.isReceipt, true);
      assert.equal(probe.cost.status, "priced");
      assert.equal(probe.cost.inCurrency, "0.0029", "1200 x 1 + 340 x 5 USD per million");
      assert.equal(probe.cost.amount, "0.00000116", "at 0.0004 ETH per USD");
      assert.equal(probe.answer, "ready");
      // a response without a usage report: released, its cost unknown
      reported = false;
      const p2 = await catalog.invoke(node2, "inference_probe", { provider: "anthropic", model: "test-model" }, OPERATOR_CALLER, { mode: "act" });
      assert.ok(p2.ok, !p2.ok ? `${p2.gate}: ${p2.reason}` : "");
      assert.equal((p2.output as any).phase, "released");
      const econ = await catalog.invoke(node2, "economics_report", {}, OPERATOR_CALLER);
      const e = econ.output as any;
      const inference = e.known.costs.find((l: any) => l.class === "inference");
      assert.equal(inference.status, "unknown", "a request without a usage report leaves the inference cost unknown");
      assert.equal(inference.knownPart, "0.00000116");
      assert.equal(e.coverage.complete, false);
      assert.equal(e.conclusion.surplusResult, "undetermined");
      assert.ok(e.coverage.unknown.some((u: any) => u.class === "compute-and-hosting"), "hosting not declared: unknown, never zero");
    } finally {
      node2.close();
      delete process.env.ANTHROPIC_BASE_URL;
      delete process.env.ANTHROPIC_API_KEY;
    }

    // --- the replenishment path: the owner pays the operator from the cell's own income, by the declared rule alone
    setConfig(cell.configPath, (c) => {
      c.economics.replenishment = { gas: { floorWei: parseEther("100000").toString(), targetWei: parseEther("100001").toString(), maxPerDayWei: parseEther("0.0005").toString() }, inference: false, hosting: false };
    });
    const none = foga(RPC, ["economics", "replenish", "--resource", "gas", "--config", cell.configPath], owner);
    assert.equal(none.code, 2, "no income yet");
    assert.match(none.json?.reason ?? "", /no income left in the window/);
    // income: a settlement the node recorded (a fixture: a done settlement job that paid the account)
    const n3 = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: {} });
    n3.store.createJob({ id: "tender:99:1:settle", kind: "tender-settle", inputHash: "0x" + "99".repeat(32), input: { tokenId: "99" } });
    n3.store.updateJob("tender:99:1:settle", { status: "done", result: { tokenId: "99", submissionId: "1", txHash: "0x", operationId: "", jobId: "tender:99:1:settle", paidWei: parseEther("0.001").toString(), creditWei: "0", status: 1 } });
    n3.close();
    const paid = ok(foga(RPC, ["economics", "replenish", "--resource", "gas", "--config", cell.configPath], owner), "replenish gas").output;
    assert.equal(paid.amountWei, parseEther("0.0005").toString(), "below the floor: up to the target, at most the day's maximum");
    assert.equal(paid.route, "execute", "a separated cell: through the account to the operator");
    assert.equal(getAddress(paid.to), getAddress(cell.keys.operator.address));
    const twice = foga(RPC, ["economics", "replenish", "--resource", "gas", "--config", cell.configPath], owner);
    assert.equal(twice.code, 2);
    assert.match(twice.json?.reason ?? "", /day's maximum/);
    const econ = ok(foga(RPC, ["economics", "report", "--keep", "--config", cell.configPath]), "economics report").output;
    assert.equal(econ.replenishment.executions.length, 1, "the execution is kept as evidence");
    assert.equal(econ.replenishment.incomeLeftWei, parseEther("0.0005").toString());
    assert.equal(econ.known.revenue.total, "0.001");
    assert.ok(readFileSync(join(cell.dir, "completeness", "economics.json"), "utf8").includes('"schema": "foga.economics/1"'), "kept where the node serves it");
  } finally {
    api?.close();
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
