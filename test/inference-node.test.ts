import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getAddress, parseEther } from "ethers";
import { OUTCOME, claimHashOf, recordIdOf } from "../src/core/aito.js";
import { cellCard, formatCard } from "../src/node/card.js";
import { INFERENCE_FACTS, authorizationFacts, authorizationFor, meterFor, meteredRequests, publicInferenceFile, readInference, seriesFacts, seriesFor, withheldNames, type MeteredRequest } from "../src/node/inference.js";
import { cellPictureOf, gatherFacts, keepByCommitment } from "../src/node/completeness.js";
import { cellManifest } from "../src/core/completeness.js";
import { createHttpServer } from "../src/http/server.js";
import { ChatCompletionsAdapter } from "../src/node/model/chat-completions.js";
import { StubAdapter } from "../src/node/model/stub.js";
import { Node } from "../src/node/node.js";
import { Runner } from "../src/node/runner.js";
import { defaultCatalog, OPERATOR_CALLER, PUBLIC_CALLER } from "../src/tools/index.js";
import { ROOT, anvilPath, bornCell, cleanEnv, foga, ok, startAnvil } from "./helpers/anvil-cell.js";

/**
 * ERC-8506 in a node on anvil (docs/inference.md; the 5d acceptance): `foga cell extend --covenants 8506` issues the
 * runner's series through the account (the self-supply drill for the deterministic runner) and authorizes the operator; a
 * second run sends nothing. The meter then shows the signature roles — the account holds and authorized, the operator signs
 * as the consumer and holds and claims as the fulfiller — and the cases the acceptance names: a zero-usage request settled
 * (a receipt that deducts nothing), the same request refused a second time without anything sent, a usage not reported
 * released (never claimed as zero), a provider error claimed at zero by the terms, requests left open by a stopped node
 * resumed (released when the call's usage is unknown, claimed and settled when it is kept, finalized after the window when
 * only the acceptance was missing), the authorization's ceiling holding before anything is sent. The cell's own model at an
 * endpoint (2.1.1): entered with `foga model set` (the key on standard input into its 0600 file, the header it travels in,
 * another header), its price declared; its series names it by its opaque label, metered by a stand-in endpoint's usage
 * report, costed at the declared price and reconciled against the ledger, and no record, evidence, receipt or public read
 * names the model, the endpoint or the price; a response without a usage report is released. The owner revokes the
 * operator's authorization by the model and by a series id; a series an earlier version named after its model is shown
 * withheld and its records are not served. Skipped without anvil.
 */
const PORT = 8652;
const RPC = `http://127.0.0.1:${PORT}`;

function setConfig(path: string, f: (cfg: any) => void): void {
  const cfg = JSON.parse(readFileSync(path, "utf8"));
  f(cfg);
  writeFileSync(path, JSON.stringify(cfg, null, 2));
}

/** A stand-in endpoint of the Messages format: answers with a usage report, or without one; the headers of each request kept. */
function supplier(port: number, usage: () => { input_tokens: number; output_tokens: number } | null, headers: Record<string, string | string[] | undefined>[] = []): Promise<Server> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += String(d)));
    req.on("end", () => {
      headers.push(req.headers);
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
    // the long flow below sends many transactions in one day; its fee budget is not what it tests (a gas price above
    // anvil's default would spend the usual cap before the runner's turn), so the day's cap is ample here and the budget's
    // refusal of a hold is asked on its own after the runner's tick
    const cell = await bornCell(RPC, dir, "D", (cfg) => (cfg.policy.budget.dailyGasWei = parseEther("1").toString()));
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
      const d3 = await meter.close((o3 as { request: MeteredRequest }).request, { usage: null, reportedBy: "supplier", outcome: "provider-error", error: "the model endpoint answered 529" });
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
      // the day's fee budget holds the meter like any act: a hold it could not reserve is not placed, the model is not called
      // and nothing is sent
      node.store.journal("tender-discovered", { tokenId: "0", note: "a test event under a spent budget" });
      const cap = node.config.policy.budget.dailyGasWei;
      const use = node.budgetUse();
      node.config.policy.budget.dailyGasWei = (use.gasWei + use.reservedFeeWei).toString();
      const sentBeforeCap = await k.world.provider.getTransactionCount(operator);
      const capped = await new Runner(node, catalog, new StubAdapter()).tick();
      node.config.policy.budget.dailyGasWei = cap;
      assert.equal(capped.modelCalls, 0, "no room for the hold: the model is not called");
      assert.match(capped.error ?? "", /^inference: budget: fees paid and reserved in the last 24 h would reach \d+ wei; the daily cap is \d+ wei$/);
      assert.equal(await k.world.provider.getTransactionCount(operator), sentBeforeCap, "nothing is sent");
      assert.ok(node.store.journalEntries().some((e) => e.event === "runner-not-metered" && /budget/.test(String((e.detail as any)?.reason))), "the refusal is journaled");
      node.store.journal("tender-discovered", { tokenId: "0", note: "another test event" });
      // a model the cell holds no series for is not called: an endpoint set in memory, never reached
      const runtimeModel = node.config.runtime.model;
      node.config.runtime.model = { ...runtimeModel, provider: "endpoint", protocol: "chat-completions", endpoint: "http://127.0.0.1:9/v1", model: "no-series-model" };
      const other = await new Runner(node, catalog, new ChatCompletionsAdapter({ endpoint: "http://127.0.0.1:9/v1", model: "no-series-model", key: "unused" })).tick();
      node.config.runtime.model = runtimeModel;
      assert.equal(other.modelCalls, 0, "no series for the model: the model is not called");
      assert.match(other.skipped ?? "", /holds no series for endpoint\/c-[0-9a-f]{16}/);
      assert.ok(!(other.skipped ?? "").includes("no-series-model"), "the refusal names the model by its label alone");

      // --- the report reconciles every settled request against the ledger
      const rep = await catalog.invoke(node, "inference_report", { limit: 50 }, OPERATOR_CALLER);
      assert.ok(rep.ok);
      const report = rep.output as any;
      assert.equal(report.reconciledOk, true, JSON.stringify(report.reconciled.filter((x: any) => !x.ok)));
      assert.equal(report.oncePerRequest, true);
      assert.ok(report.authorizations.every((a: any) => a.withinCeiling));
      const drill = report.models.find((m: any) => m.model === "stub/foga-stub/1");
      assert.equal(drill.unreported, 2);
      assert.equal(drill.interrupted, 1);
      assert.equal(drill.cost.status, "zero", "the drill buys nothing");
    } finally {
      node.close();
    }

    // --- the cell's own model at an endpoint (2.1.1): entered with foga model, the key on standard input into its 0600
    // file, the price declared; the series names the model by its label alone, metered by the endpoint's usage report
    setConfig(cell.configPath, (c) => {
      c.economics.rates = { USD: { eth: "0.0004", source: "the test", asOf: "2026-12-01" } };
      // the meter holds every request to the day's fee budget like any act (a hold that would pass it is not placed)
      c.policy.budget.dailyGasWei = parseEther("1").toString();
    });
    const modelSet = (model: string) => spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "model", "set", "--protocol", "messages", "--endpoint", "http://127.0.0.1:8653/", "--model", model, "--key-header", "api-key", "--headers", '{"x-format-version":"7"}', "--key-stdin", "--config", cell.configPath], { cwd: ROOT, env: cleanEnv(RPC), input: "test-endpoint-key\n", encoding: "utf8" });
    const set = modelSet("test-model-a");
    assert.equal(set.status, 0, set.stderr);
    const view = JSON.parse(set.stdout);
    assert.match(view.shown, /^endpoint\/c-[0-9a-f]{16}$/);
    const label = view.shown.slice("endpoint/".length) as string;
    assert.equal(view.key.source, "file");
    assert.equal(view.url, "http://127.0.0.1:8653/v1/messages");
    assert.ok(!readFileSync(cell.configPath, "utf8").includes("test-endpoint-key"), "the key is not in the configuration");
    assert.equal(readFileSync(join(cell.dir, "keys", "model.api-key"), "utf8").trim(), "test-endpoint-key");
    const priced = ok(foga(RPC, ["model", "price", "--input", "1", "--output", "5", "--source", "the test's price list", "--as-of", "2026-12-01", "--config", cell.configPath]), "model price");
    assert.deepEqual(priced.price.perMillion, { input: "1", output: "5" });
    const relay = ok(foga(RPC, ["inference", "issue", "--provider", "endpoint", "--config", cell.configPath], owner), "inference issue endpoint").output;
    assert.equal(relay.model, `endpoint/${label}`);
    assert.equal(relay.supply, "relay");
    assert.equal(relay.acceptance, "provider-metered", "the endpoint's report is accepted as made, bounded by the hold");
    let reported = true;
    const seenHeaders: Record<string, string | string[] | undefined>[] = [];
    api = await supplier(8653, () => (reported ? { input_tokens: 1200, output_tokens: 340 } : null), seenHeaders);
    await k.blockNumber();
    const hidden = ["test-model-a", "127.0.0.1:8653", "test-endpoint-key", "the test's price list", "perMillion"];
    const names = (v: unknown) => hidden.filter((h) => JSON.stringify(v).includes(h));
    const node2 = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: cell.keys.operator.privateKey } });
    try {
      const p = await catalog.invoke(node2, "inference_probe", { provider: "endpoint" }, OPERATOR_CALLER, { mode: "act" });
      assert.ok(p.ok, !p.ok ? `${p.gate}: ${p.reason}` : "");
      const probe = p.output as any;
      assert.equal(probe.model, `endpoint/${label}`);
      assert.equal(probe.phase, "settled");
      assert.deepEqual(probe.usage, ["1200", "340"]);
      assert.equal(probe.reportedBy, "supplier");
      assert.equal(probe.deducted, "580", "ceil(1200 x 0.2 + 340)");
      assert.equal(probe.reconciliation.usageMatches, true, "the usage on chain is the endpoint's report");
      assert.equal(probe.reconciliation.deductionMatches, true);
      assert.equal(probe.reconciliation.isReceipt, true);
      assert.equal(probe.cost.status, "priced");
      assert.equal(probe.cost.inCurrency, "0.0029", "1200 x 1 + 340 x 5 USD per million");
      assert.equal(probe.cost.amount, "0.00000116", "at 0.0004 ETH per USD");
      assert.ok(!probe.cost.basis.includes("1 USD") && !probe.cost.basis.includes("the test's price list"), "the cost says what it came to, not the price");
      assert.equal(probe.answer, "ready");
      assert.equal(seenHeaders[0]["api-key"], "test-endpoint-key", "the key in the header the cell chose");
      assert.equal(seenHeaders[0]["x-format-version"], "7", "the header the cell configured");
      assert.equal(seenHeaders[0].authorization, undefined);
      // the records, the evidence and the receipt: the label and the commitment, never the model, the endpoint or the price
      const series = seriesFor(node2, "endpoint", label)!;
      for (const kind of ["unit", "grade", "source", "terms"] as const) assert.deepEqual(names(readInference(node2, "records", series.records[kind])), [], `the ${kind} record names nothing`);
      const grade = readInference<any>(node2, "records", series.records.grade)!;
      assert.equal(grade.executionObject.kind, "service-version");
      assert.equal(grade.executionObject.identity.commitment, view.identity.commitment, "the Grade carries the commitment to the model");
      const source = readInference<any>(node2, "records", series.records.source)!;
      assert.deepEqual([source.upstream.supplier, source.upstream.model], ["undisclosed", "undisclosed"]);
      const settledReq = meteredRequests(node2.store).filter((r) => r.seriesKey === series.key && r.phase === "settled").at(-1)!;
      const ev = readInference<any>(node2, "evidence", settledReq.evidenceRoot!)!;
      assert.deepEqual([ev.provider, ev.model], ["endpoint", label]);
      const receipt = readInference<any>(node2, "receipts", settledReq.settlement!.receiptHash)!;
      assert.equal(receipt.claim.executionObject, "undisclosed", "the receipt says the model is undisclosed");
      assert.deepEqual(names([ev, receipt]), []);
      // a response without a usage report: released, its cost unknown
      reported = false;
      const p2 = await catalog.invoke(node2, "inference_probe", { provider: "endpoint" }, OPERATOR_CALLER, { mode: "act" });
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
      // what anyone reads: the label, whether a price is declared, what it cost; nothing that names the model
      const st = (await catalog.invoke(node2, "inference_status", {}, PUBLIC_CALLER)).output as any;
      const mine = st.series.find((s: any) => s.model === `endpoint/${label}`);
      assert.equal(mine.priced, true);
      assert.equal(st.runner.model, label);
      const rep = (await catalog.invoke(node2, "inference_report", { limit: 50 }, PUBLIC_CALLER)).output as any;
      assert.equal(rep.reconciledOk, true);
      assert.equal(rep.models.find((m: any) => m.model === `endpoint/${label}`).priced, true);
      assert.deepEqual(names([st, rep, e, cellCard(node2, { version: "test" })]), [], "no public read names the model, the endpoint or the price");
    } finally {
      node2.close();
    }

    // --- the owner revokes the operator's authorization under the series (2.1.1); the series stays
    const rv = ok(foga(RPC, ["inference", "revoke", "--provider", "endpoint", "--config", cell.configPath], owner), "inference revoke").output;
    assert.equal(rv.model, `endpoint/${label}`);
    assert.equal(rv.revoked, true);
    await k.blockNumber();
    assert.equal(await k.aito.isRevoked(rv.authorizationId), true, "the ledger says so");
    const revokedAgain = foga(RPC, ["inference", "revoke", "--provider", "endpoint", "--job-id", "revoke-again", "--config", cell.configPath], owner);
    assert.equal(revokedAgain.code, 2);
    assert.match(revokedAgain.json?.reason ?? "", /revoked already/);
    const node4 = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: cell.keys.operator.privateKey } });
    try {
      const refusedProbe = await catalog.invoke(node4, "inference_probe", { provider: "endpoint" }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(refusedProbe.ok, false, "no request is held under a revoked authorization");
      assert.match((refusedProbe as { reason: string }).reason, /revoked/);
      const st = (await catalog.invoke(node4, "inference_status", {}, OPERATOR_CALLER)).output as any;
      assert.equal(st.series.find((s: any) => s.model === `endpoint/${label}`).authorization.revoked, true);
      assert.equal(st.series.find((s: any) => s.model === "stub/foga-stub/1").authorization.revoked, false, "the other series untouched");
      assert.equal(cellCard(node4, { version: "test" }).inference!.series.find((s) => s.model === `endpoint/${label}`)!.authorization!.revoked, true);
    } finally {
      node4.close();
    }

    // --- another model, and a series an earlier version named after its model: shown withheld, its records not served,
    // revoked by its id
    const setB = modelSet("test-model-b");
    assert.equal(setB.status, 0, setB.stderr);
    const labelB = (JSON.parse(setB.stdout).shown as string).slice("endpoint/".length);
    assert.notEqual(labelB, label, "another model, another label");
    const seriesB = ok(foga(RPC, ["inference", "issue", "--provider", "endpoint", "--config", cell.configPath], owner), "inference issue B").output;
    const n5 = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: {} });
    try {
      // as 2.1.0 kept a series for a named model: its key and its fact carry the name
      const keyB = `endpoint/${labelB}`;
      n5.store.setFact(INFERENCE_FACTS.series, seriesFacts(n5).map((s) => (s.key === keyB ? { ...s, key: "someprovider/some-model", provider: "someprovider", model: "some-model" } : s)));
      n5.store.setFact(INFERENCE_FACTS.authorizations, authorizationFacts(n5).map((a) => (a.seriesKey === keyB ? { ...a, seriesKey: "someprovider/some-model" } : a)));
      const named = seriesFacts(n5).find((s) => s.seriesId === seriesB.seriesId)!;
      assert.equal(publicInferenceFile(n5, `records/${named.records.grade}.json`), null, "its records are not served");
      assert.ok(publicInferenceFile(n5, `records/${seriesFor(n5, "endpoint", label)!.records.grade}.json`), "the other series' are");
      const st = (await catalog.invoke(n5, "inference_status", {}, PUBLIC_CALLER)).output as any;
      const shownB = st.series.find((s: any) => s.seriesId === seriesB.seriesId);
      assert.equal(shownB.model, `withheld/${seriesB.seriesId.slice(0, 12)}`);
      assert.equal(shownB.records, null);
      assert.ok(!JSON.stringify(st).includes("some-model") && !JSON.stringify(cellCard(n5, { version: "test" })).includes("some-model"));
      // the completeness manifest and the self-assessment facts name it as the reads do (2.1.2)
      const picture = await cellPictureOf(n5);
      assert.ok(picture.inference!.series.some((x) => x.model === `withheld/${seriesB.seriesId.slice(0, 12)}`));
      assert.ok(!JSON.stringify(cellManifest(picture)).includes("some-model"), "the manifest names no model");
      const facts = await gatherFacts(n5);
      assert.ok(!JSON.stringify(facts).includes("some-model") && !JSON.stringify(facts).includes("someprovider"), "the facts name no model");
      // a document an earlier version wrote with the name in it is not served; any other is
      assert.deepEqual(withheldNames(n5).sort(), ["some-model", "someprovider", "someprovider/some-model"]);
      const leftover = keepByCommitment(n5, "facts", { schema: "foga.assessment-facts/1", economic: { inference: { series: ["someprovider/some-model"] } } });
      const clean = keepByCommitment(n5, "facts", { schema: "foga.assessment-facts/1", economic: { inference: { series: [`endpoint/${label}`] } } });
      const http = await createHttpServer({ node: n5, catalog, version: "test", log: () => {} }).listen("127.0.0.1:0");
      try {
        const get = (path: string) => fetch(`${http.url}${path}`);
        assert.equal((await get(`/documents/completeness/facts/${leftover.commitment}.json`)).status, 404, "withheld");
        assert.equal((await get(`/documents/completeness/facts/${clean.commitment}.json`)).status, 200);
        assert.equal((await get(`/documents/inference/records/${named.records.unit}.json`)).status, 404);
      } finally {
        await http.close();
      }
      // the configured model has no series now: the runner and the probe refuse it, and say so by labels alone
      const choice = meterFor(n5, "endpoint", labelB);
      assert.equal(choice.refuse, true);
      assert.match(choice.reason, new RegExp(`holds no series for endpoint/${labelB} \\(it holds stub/foga-stub/1, endpoint/${label}, withheld/`));
      assert.ok(!choice.reason.includes("some-model"));
    } finally {
      n5.close();
    }
    const rvB = ok(foga(RPC, ["inference", "revoke", "--series", seriesB.seriesId, "--config", cell.configPath], owner), "inference revoke --series").output;
    assert.equal(rvB.revoked, true);
    assert.equal(rvB.model, `withheld/${seriesB.seriesId.slice(0, 12)}`);
    const missing = foga(RPC, ["inference", "revoke", "--series", "123", "--config", cell.configPath], owner);
    assert.notEqual(missing.code, 0);
    assert.match(missing.stderr + missing.stdout, /holds no series 123/);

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
