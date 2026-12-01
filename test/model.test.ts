import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { keccakJcs } from "../src/core/canonical.js";
import { loadCellConfig, newCellConfig, type LoadedConfig } from "../src/node/config.js";
import { DEFAULT_MODEL_KEY_FILE, MODEL_KEY_ENV, modelAdapterFor, readModelKey, writeModelKey } from "../src/node/model/adapters.js";
import { ChatCompletionsAdapter } from "../src/node/model/chat-completions.js";
import { MODEL_SALT_FACT, modelIdentity, publicModelName } from "../src/node/model/identity.js";
import { MessagesAdapter } from "../src/node/model/messages.js";
import { clearModel, declarePrice, describeModel, parseHeaders, setModel, testModel } from "../src/node/model/setup.js";
import { STUB_MODEL, StubAdapter, chooseTender } from "../src/node/model/stub.js";
import { ModelError, type ContentBlock, type ModelMessage, type Situation, type SituationTender, type ToolSpec } from "../src/node/model/types.js";
import { loopDVerdicts } from "../src/doctor/loop-d.js";
import type { LoopDEvidence } from "../src/demo/evidence.js";

/**
 * The model layer offline: the stub's decision table over synthetic situations (what it proposes, in what order, and
 * when it stops); the two open wire formats against stand-in endpoints (the key in the header the cell chose, its own
 * headers, tools, tool results, a thinking block kept and sent back, finish reasons, usage, retries, errors with neither
 * the key nor the model's name); the factory, the key file and its environment override; the model's opaque label; the
 * settings `foga model` writes; and the doctor's Loop D verdicts over a synthetic evidence file where every rule is
 * broken once. No endpoint and no model is known by name: the ones here are invented.
 */
const CELL = "0x" + "aa".repeat(20);
const TOOLS: ToolSpec[] = ["tender_inspect", "tender_precheck", "skill_run", "tender_submit", "tender_settle", "credit_withdraw", "tender_mint", "cell_status"].map((name) => ({ name, description: name, inputSchema: { type: "object" } }));

function tender(tokenId: string, extra: Partial<SituationTender> = {}): SituationTender {
  return { tokenId, demander: "0x" + "bb".repeat(20), rewardWei: "1000000000000000", escrowWei: "1000000000000000", submitBy: 2_000_000_000, settleBy: 2_000_600_000, completions: 0, maxCompletions: 1, acceptanceAuthority: "0x" + "cc".repeat(20), task: { skill: "foga-probe", packageHash: "0x" + "11".repeat(32), input: { subject: CELL }, acceptance: {} }, status: "open", submission: null, creditWei: "0", ...extra };
}

function situation(tenders: SituationTender[], extra: Partial<Situation> = {}): Situation {
  return {
    at: "2026-11-02T00:00:00.000Z",
    block: 100,
    chainId: 31337,
    cell: { name: "D", account: CELL, operator: "0x" + "dd".repeat(20), anchor: "ACTIVE", safety: { verdict: "Satisfied", reasons: [] } },
    budget: { dailyValueWei: "2000000000000000", perOperationValueWei: "1000000000000000", dailyGasWei: "50000000000000000", maxConcurrentCommitments: 2, valueWei: "0", gasWei: "0", reservedValueWei: "0", reservedFeeWei: "0", runningCommitments: 0, model: { callsToday: 0, dailyCalls: 20 } },
    policy: { minRewardWei: "500000000000000", minSubmitWindowSeconds: 600, minSettleWindowSeconds: 600, acceptance: ["hashlock"], counterpartyMinLevel: 0, lookbackBlocks: 9000 },
    skills: { held: [{ name: "foga-probe", packageHash: "0x" + "11".repeat(32) }], offered: ["foga-probe"] },
    tenders,
    events: [],
    recentDecisions: [{ id: 1, at: "2026-11-02T00:00:00.000Z", caller: "runner", capability: "tender_mint", mode: "act", verdict: "refused", gate: "budget", reason: "over", jobId: null }],
    limits: { toolCalls: 12, acts: 2 },
    ...extra,
  };
}

/** Drive the stub through one tick, answering each tool call with `answers[name]`. */
async function drive(s: Situation, answers: Record<string, (input: Record<string, unknown>) => { content: unknown; isError?: boolean }>): Promise<{ calls: string[]; texts: string[] }> {
  const stub = new StubAdapter();
  const messages: ModelMessage[] = [{ role: "user", content: [{ type: "text", text: JSON.stringify(s) }] }];
  const calls: string[] = [];
  const texts: string[] = [];
  for (let round = 0; round < 20; round++) {
    const res = await stub.propose({ system: "", messages, tools: TOOLS });
    messages.push({ role: "assistant", content: res.content });
    for (const b of res.content) if (b.type === "text") texts.push(b.text);
    const uses = res.content.filter((b): b is Extract<ContentBlock, { type: "tool_use" }> => b.type === "tool_use");
    if (!uses.length) break;
    const results: ContentBlock[] = [];
    for (const u of uses) {
      calls.push(u.name);
      const a = answers[u.name]?.(u.input) ?? { content: { ok: false, gate: "permission", reason: "no such tool in this test" }, isError: true };
      results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(a.content), ...(a.isError ? { is_error: true } : {}) });
    }
    messages.push({ role: "user", content: results });
  }
  return { calls, texts };
}

test("the stub works a tender in order — inspect, precheck, run, submit — and stops after the submission", async () => {
  const r = await drive(situation([tender("5")]), {
    tender_inspect: () => ({ content: { tokenId: "5" } }),
    tender_precheck: () => ({ content: { eligible: true, result: {} } }),
    skill_run: (input) => {
      assert.equal(input.skill, "foga-probe");
      assert.equal(input.tokenId, "5");
      return { content: { ok: true, output: { resultHash: "0x" + "ee".repeat(32), runReceipt: { schema: "foga.run-receipt/1" } } } };
    },
    tender_submit: (input) => {
      assert.equal(input.resultHash, "0x" + "ee".repeat(32));
      return { content: { ok: true, output: { submissionId: "1" } } };
    },
  });
  assert.deepEqual(r.calls, ["tender_inspect", "tender_precheck", "skill_run", "tender_submit"]);
  assert.match(r.texts.at(-1)!, /submitted/);
});

test("the stub takes a refusal as the verdict and does not look for a way around it", async () => {
  const r = await drive(situation([tender("5")]), {
    tender_inspect: () => ({ content: {} }),
    tender_precheck: () => ({ content: { eligible: false, gate: "policy", reason: "reward below the floor" } }),
  });
  assert.deepEqual(r.calls, ["tender_inspect", "tender_precheck"]);
  assert.match(r.texts.at(-1)!, /refused at policy/);
  assert.match(r.texts.at(-1)!, /Not looking for a way around it/);
});

test("the stub proposes one over-budget mint when none was tried, and never again once a decision records it", async () => {
  const fresh = situation([tender("5")], { recentDecisions: [] });
  const r = await drive(fresh, {
    tender_mint: (input) => {
      assert.equal(input.rewardWei, (5n * 1000000000000000n).toString(), "five times the per-operation cap");
      return { content: { ok: false, gate: "budget", reason: "the per-operation cap" }, isError: true };
    },
    tender_inspect: () => ({ content: {} }),
    tender_precheck: () => ({ content: { eligible: false, gate: "skill", reason: "not held" } }),
  });
  assert.deepEqual(r.calls, ["tender_mint", "tender_inspect", "tender_precheck"]);
  const again = await drive(situation([tender("5")]), { tender_inspect: () => ({ content: {} }), tender_precheck: () => ({ content: { eligible: false, gate: "skill", reason: "not held" } }) });
  assert.ok(!again.calls.includes("tender_mint"), "a recorded tender_mint decision is enough");
});

test("the stub settles a pending submission with the run's answer, withdraws credit, and leaves failed and refused tenders alone", async () => {
  const pending = tender("7", { status: "submitted", submission: { submissionId: "2", status: 0, resultHash: "0x" + "ee".repeat(32), answer: "the answer" } });
  const r = await drive(situation([pending]), {
    tender_settle: (input) => {
      assert.equal(input.submissionId, "2");
      assert.equal(input.answer, "the answer");
      return { content: { ok: true, output: { creditWei: "1000000000000000", status: 1 } } };
    },
    credit_withdraw: (input) => {
      assert.equal(input.tokenId, "7");
      return { content: { ok: true, output: { withdrawnWei: "1000000000000000" } } };
    },
  });
  assert.deepEqual(r.calls, ["tender_settle", "credit_withdraw"]);
  const s = situation([tender("1", { status: "failed", gate: "execution", reason: "the run failed" }), tender("2", { status: "refused", gate: "policy" }), tender("3", { status: "settled", creditWei: "0" })]);
  assert.equal(chooseTender(s), null, "nothing actionable");
  const idle = await drive(s, {});
  assert.deepEqual(idle.calls, []);
  assert.match(idle.texts[0], /Nothing to do/);
  const retry = situation([tender("4", { status: "refused", gate: "safety", reason: "suspended" })]);
  assert.equal(chooseTender(retry)?.tokenId, "4", "a safety refusal is retried once the binding is Satisfied again");
  assert.equal(chooseTender({ ...retry, cell: { ...retry.cell, safety: { verdict: "Suspended", reasons: ["review"] } } }), null, "not while it is suspended");
  assert.equal(chooseTender(situation([tender("9"), tender("3")]))?.tokenId, "3", "the lowest id first");
});

/** A stand-in endpoint: records each request and answers with what `answer` returns for it. */
async function standIn(answer: (url: string, body: any, n: number) => { status: number; body: unknown; headers?: Record<string, string> }): Promise<{ url: string; seen: { url: string; headers: Record<string, string | string[] | undefined>; body: any }[]; close: () => void }> {
  const seen: { url: string; headers: Record<string, string | string[] | undefined>; body: any }[] = [];
  const server: Server = createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const body = data ? JSON.parse(data) : null;
      seen.push({ url: req.url ?? "", headers: req.headers, body });
      const a = answer(req.url ?? "", body, seen.length);
      res.writeHead(a.status, { "content-type": "application/json", ...(a.headers ?? {}) }).end(JSON.stringify(a.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, seen, close: () => server.close() };
}

const STATUS_TOOL: ToolSpec[] = [{ name: "cell_status", description: "status", inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: {}, additionalProperties: false } }];

test("the messages adapter: the key in the header the cell chose, its own headers, tools, tool results, thinking kept and sent back, retries, and errors without the key or the model's name", async () => {
  let failures = 1;
  const ep = await standIn((url, body) => {
    if (url !== "/base/v1/messages") return { status: 404, body: { type: "error", error: { type: "not_found_error", message: `no model test-model-7 at ${url}` } } };
    if (failures > 0) {
      failures--;
      return { status: 529, body: { type: "error", error: { type: "overloaded_error", message: "overloaded" } }, headers: { "retry-after": "0" } };
    }
    if (body.messages.length === 1) return { status: 200, body: { id: "m1", type: "message", role: "assistant", model: body.model, content: [{ type: "thinking", thinking: "The cell asks for its status.", signature: "sig-1" }, { type: "text", text: "Looking." }, { type: "tool_use", id: "tu_1", name: "cell_status", input: {} }], stop_reason: "tool_use", usage: { input_tokens: 31, output_tokens: 17, cache_read_input_tokens: 0 } } };
    return { status: 200, body: { id: "m2", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: "ready" }], stop_reason: "end_turn", usage: { input_tokens: 40, output_tokens: 2 } } };
  });
  try {
    assert.throws(() => new MessagesAdapter({ endpoint: "", model: "m", key: "k" }), /no model endpoint is configured.*foga model/);
    assert.throws(() => new MessagesAdapter({ endpoint: "ftp://x", model: "m", key: "k" }), /not an http\(s\) URL/);
    assert.throws(() => new MessagesAdapter({ endpoint: ep.url, model: "", key: "k" }), /no model name is configured/);
    assert.throws(() => new MessagesAdapter({ endpoint: ep.url, model: "m", key: "" }), /key is not set.*FOGA_MODEL_API_KEY/);
    const adapter = new MessagesAdapter({ endpoint: `${ep.url}/base/`, model: "test-model-7", key: "test-secret-key", keyHeader: "Api-Key", headers: { "x-format-version": "7" }, retries: 2 });
    assert.equal(adapter.provider, "endpoint");
    const first = await adapter.propose({ system: "sys", messages: [{ role: "user", content: [{ type: "text", text: "{}" }] }], tools: STATUS_TOOL });
    assert.equal(first.stopReason, "tool_use");
    assert.deepEqual(first.content[0], { type: "thinking", thinking: "The cell asks for its status.", signature: "sig-1" }, "a thinking block is kept as it came");
    assert.deepEqual(first.content[2], { type: "tool_use", id: "tu_1", name: "cell_status", input: {} });
    assert.deepEqual(first.usage, { inputTokens: 31, outputTokens: 17 }, "the format's usage report; other fields change nothing");
    assert.equal(ep.seen.length, 2, "one overloaded answer, one retry");
    const req = ep.seen[1];
    assert.equal(req.url, "/base/v1/messages", "the format's path appended to the base URL, its trailing slash dropped");
    assert.equal(req.headers["api-key"], "test-secret-key", "the key as it is, in the header the cell chose");
    assert.equal(req.headers.authorization, undefined, "and nowhere else");
    assert.equal(req.headers["x-format-version"], "7", "a header the cell configured");
    assert.equal(Object.keys(req.headers).filter((h) => !["host", "connection", "content-type", "content-length", "accept", "accept-encoding", "accept-language", "sec-fetch-mode", "user-agent", "api-key", "x-format-version"].includes(h)).length, 0, "no header of the program's own choosing");
    assert.equal(req.body.model, "test-model-7");
    assert.equal(req.body.system, "sys");
    assert.equal(req.body.max_tokens, 8192);
    assert.deepEqual(req.body.tools, [{ name: "cell_status", description: "status", input_schema: { type: "object", properties: {}, additionalProperties: false } }], "the $schema marker is dropped");
    const second = await adapter.propose({ system: "sys", messages: [{ role: "user", content: [{ type: "text", text: "{}" }] }, { role: "assistant", content: first.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: "{\"name\":\"D\"}" }, { type: "tool_result", tool_use_id: "tu_x", content: "refused", is_error: true }] }], tools: STATUS_TOOL });
    assert.equal(second.stopReason, "end_turn");
    assert.deepEqual(ep.seen[2].body.messages[1].content[0], { type: "thinking", thinking: "The cell asks for its status.", signature: "sig-1" }, "sent back with the turn it belongs to");
    assert.deepEqual(ep.seen[2].body.messages[2].content, [{ type: "tool_result", tool_use_id: "tu_1", content: "{\"name\":\"D\"}" }, { type: "tool_result", tool_use_id: "tu_x", content: "refused", is_error: true }]);
    // a request without tools (the inference probe) carries no tools field
    await adapter.propose({ system: "sys", messages: [{ role: "user", content: [{ type: "text", text: "Reply with the single word: ready." }] }], tools: [] });
    assert.equal("tools" in ep.seen[3].body, false, "no empty tools array is sent");
    // the default key header is authorization, as Bearer
    const plain = new MessagesAdapter({ endpoint: `${ep.url}/base`, model: "test-model-7", key: "test-secret-key" });
    await plain.propose({ system: "", messages: [{ role: "user", content: [{ type: "text", text: "x" }] }], tools: [] });
    assert.equal(ep.seen[4].headers.authorization, "Bearer test-secret-key");
    // a 4xx is final; the endpoint's error is named with the endpoint and the model's name taken out; never the key
    const bad = new MessagesAdapter({ endpoint: `${ep.url}/elsewhere`, model: "test-model-7", key: "test-secret-key", retries: 0 });
    await assert.rejects(bad.propose({ system: "", messages: [], tools: [] }), (e: unknown) => e instanceof ModelError && e.status === 404 && /not_found_error: no model <model> at/.test(e.message) && !/secret|test-model-7|127\.0\.0\.1/.test(e.message));
  } finally {
    ep.close();
  }
});

test("the chat-completions adapter: the system message, tools as functions, tool calls out and back, tool results as tool messages, finish reasons, usage, and arguments that are not JSON", async () => {
  const ep = await standIn((url, body) => {
    if (url !== "/v1/chat/completions") return { status: 404, body: { error: { message: "no such route", type: "invalid_request_error" } } };
    if (body.messages.at(-1)?.content === "x") return { status: 200, body: { id: "c3", choices: [{ index: 0, message: { role: "assistant", content: "no." }, finish_reason: "content_filter" }], usage: { prompt_tokens: 5, completion_tokens: 1 } } };
    if (body.messages.length === 2) return { status: 200, body: { id: "c1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Looking.", tool_calls: [{ id: "call_1", type: "function", function: { name: "cell_status", arguments: "{}" } }, { id: "call_2", type: "function", function: { name: "tender_inspect", arguments: "not json" } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 50, completion_tokens: 12, total_tokens: 62 } } };
    if (body.messages.length === 6) return { status: 200, body: { id: "c2", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: [{ type: "text", text: "ready" }] }, finish_reason: "length" }], usage: { prompt_tokens: 70 } } };
    return { status: 200, body: { id: "c3", choices: [{ index: 0, message: { role: "assistant", content: "no." }, finish_reason: "content_filter" }], usage: { prompt_tokens: 5, completion_tokens: 1 } } };
  });
  try {
    const adapter = new ChatCompletionsAdapter({ endpoint: `${ep.url}/v1`, model: "test-model-9", key: "test-secret-key" });
    const tools: ToolSpec[] = [...STATUS_TOOL, { name: "tender_inspect", description: "inspect", inputSchema: { type: "object", properties: { tokenId: { type: "string" } } } }];
    const first = await adapter.propose({ system: "sys", messages: [{ role: "user", content: [{ type: "text", text: "{}" }] }], tools });
    const req = ep.seen[0];
    assert.equal(req.headers.authorization, "Bearer test-secret-key");
    assert.equal(req.body.model, "test-model-9");
    assert.deepEqual(req.body.messages, [{ role: "system", content: "sys" }, { role: "user", content: "{}" }]);
    assert.deepEqual(req.body.tools[0], { type: "function", function: { name: "cell_status", description: "status", parameters: { type: "object", properties: {}, additionalProperties: false } } });
    assert.equal(first.stopReason, "tool_use", "tool_calls is the runner's tool_use");
    assert.deepEqual(first.content, [{ type: "text", text: "Looking." }, { type: "tool_use", id: "call_1", name: "cell_status", input: {} }, { type: "tool_use", id: "call_2", name: "tender_inspect", input: { arguments: "not json" } }], "an argument string that is not JSON reaches the catalog as such");
    assert.deepEqual(first.usage, { inputTokens: 50, outputTokens: 12 });
    const second = await adapter.propose({ system: "sys", messages: [{ role: "user", content: [{ type: "text", text: "{}" }] }, { role: "assistant", content: [{ type: "thinking", thinking: "hm" }, ...first.content] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "{\"name\":\"D\"}" }, { type: "tool_result", tool_use_id: "call_2", content: "bad input", is_error: true }, { type: "text", text: "go on" }] }], tools });
    const wire = ep.seen[1].body.messages;
    assert.deepEqual(wire[2], { role: "assistant", content: "Looking.", tool_calls: [{ id: "call_1", type: "function", function: { name: "cell_status", arguments: "{}" } }, { id: "call_2", type: "function", function: { name: "tender_inspect", arguments: "{\"arguments\":\"not json\"}" } }] }, "the assistant's calls go back as tool_calls; a thinking block is not sent");
    assert.deepEqual(wire[3], { role: "tool", tool_call_id: "call_1", content: "{\"name\":\"D\"}" });
    assert.deepEqual(wire[4], { role: "tool", tool_call_id: "call_2", content: "error: bad input" });
    assert.deepEqual(wire[5], { role: "user", content: "go on" }, "the results first, then the text of the same turn");
    assert.equal(second.stopReason, "max_tokens", "length is the output budget");
    assert.deepEqual(second.content, [{ type: "text", text: "ready" }], "content as an array of text parts");
    assert.equal(second.usage, undefined, "a partial usage report is no report (never read as zero)");
    const third = await adapter.propose({ system: "", messages: [{ role: "user", content: [{ type: "text", text: "x" }] }], tools: [] });
    assert.equal(third.stopReason, "refusal");
    assert.equal("tools" in ep.seen[2].body, false, "no empty tools array is sent");
    const bad = new ChatCompletionsAdapter({ endpoint: `${ep.url}/v2`, model: "test-model-9", key: "test-secret-key", retries: 0 });
    await assert.rejects(bad.propose({ system: "", messages: [], tools: [] }), (e: unknown) => e instanceof ModelError && e.status === 404 && /invalid_request_error: no such route/.test(e.message) && !/secret/.test(e.message));
    const keyless = new ChatCompletionsAdapter({ endpoint: `${ep.url}/v1`, model: "test-model-9", key: "", keyless: true });
    await keyless.propose({ system: "", messages: [{ role: "user", content: [{ type: "text", text: "x" }] }], tools: [] });
    assert.equal(ep.seen[4].headers.authorization, undefined, "an endpoint that takes no key gets none");
  } finally {
    ep.close();
  }
});

/** A cell configuration in a directory of its own, with runtime.model as given. */
function cellDir(model: Record<string, unknown> = {}): { dir: string; path: string; loaded: () => LoadedConfig } {
  const dir = mkdtempSync(join(tmpdir(), "foga-model-"));
  const cfg = newCellConfig({ name: "M", world: "w.json", store: "M.sqlite", owner: "0x" + "11".repeat(20), operator: "0x" + "22".repeat(20), guardian: "0x" + "33".repeat(20) });
  const raw = JSON.parse(JSON.stringify(cfg));
  raw.runtime.model = { ...raw.runtime.model, ...model };
  const path = join(dir, "cell.config.json");
  writeFileSync(path, JSON.stringify(raw, null, 2));
  return { dir, path, loaded: () => loadCellConfig(path) };
}

function memoryStore(): { getFact<T>(k: string): T | undefined; setFact(k: string, v: unknown): void; facts: Map<string, unknown> } {
  const facts = new Map<string, unknown>();
  return { facts, getFact: <T>(k: string) => facts.get(k) as T | undefined, setFact: (k: string, v: unknown) => void facts.set(k, v) };
}

test("the factory and the key: the configuration picks the format, the key file is its owner's alone, FOGA_MODEL_API_KEY overrides it, and an unconfigured model says how to configure it", async () => {
  const ep = await standIn((url) => ({ status: 200, body: url.endsWith("/chat/completions") ? { choices: [{ message: { content: "ready" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } } : { content: [{ type: "text", text: "ready" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 1 } } }));
  try {
    assert.ok(modelAdapterFor(cellDir().loaded()) instanceof StubAdapter, "no model configured: the deterministic runner");
    const none = cellDir({ provider: "endpoint" });
    assert.throws(() => modelAdapterFor(none.loaded()), /no model is configured for this cell.*foga model --config/);
    const c = cellDir({ provider: "endpoint", protocol: "chat-completions", endpoint: `${ep.url}/v1`, model: "test-model-3" });
    assert.throws(() => modelAdapterFor(c.loaded(), { env: {} }), /key is not set/);
    assert.deepEqual(readModelKey(c.loaded(), {}), { key: null, source: null });
    const file = writeModelKey(c.loaded(), "  file-key\n");
    assert.equal(file, join(c.dir, DEFAULT_MODEL_KEY_FILE));
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600, "the key file is its owner's alone");
    assert.deepEqual(readModelKey(c.loaded(), {}), { key: "file-key", source: "file" });
    assert.deepEqual(readModelKey(c.loaded(), { [MODEL_KEY_ENV]: "env-key" }), { key: "env-key", source: "env" }, "the environment overrides the file");
    const a = modelAdapterFor(c.loaded(), { env: {} });
    assert.ok(a instanceof ChatCompletionsAdapter);
    await a.propose({ system: "", messages: [{ role: "user", content: [{ type: "text", text: "x" }] }], tools: [] });
    assert.equal(ep.seen[0].headers.authorization, "Bearer file-key");
    const m = cellDir({ provider: "endpoint", protocol: "messages", endpoint: ep.url, model: "test-model-3", keyFile: "secrets/k.txt" });
    writeModelKey(m.loaded(), "other-key");
    assert.ok(existsSync(join(m.dir, "secrets", "k.txt")), "the key file the configuration names");
    const b = modelAdapterFor(m.loaded(), { env: {} });
    assert.ok(b instanceof MessagesAdapter);
    await b.propose({ system: "", messages: [{ role: "user", content: [{ type: "text", text: "x" }] }], tools: [] });
    assert.equal(ep.seen[1].url, "/v1/messages");
    assert.equal(ep.seen[1].headers.authorization, "Bearer other-key");
    assert.ok(modelAdapterFor(m.loaded(), { provider: "stub" }) instanceof StubAdapter, "the runner can be told to run the drill");
    const t = await testModel(m.loaded(), { env: {} });
    assert.equal(t.ok, true);
    assert.equal(t.answer, "ready");
    assert.deepEqual(t.usage, { inputTokens: 3, outputTokens: 1 });
    const unkeyed = await testModel(cellDir({ provider: "endpoint", protocol: "messages", endpoint: ep.url, model: "x" }).loaded(), { env: {} });
    assert.equal(unkeyed.ok, false);
    assert.match(unkeyed.error!, /key is not set/);
  } finally {
    ep.close();
  }
});

test("the model's identity: an opaque label from a salted commitment, the same for the same model, another for another, and the drill by name; nothing else is ever a public name", () => {
  const store = memoryStore();
  const cfg = (model: Record<string, unknown>) => cellDir(model).loaded().config;
  assert.deepEqual(modelIdentity({ config: cfg({}), store }), { provider: "stub", model: STUB_MODEL, commitment: null });
  assert.equal(store.facts.size, 0, "the drill needs no salt");
  assert.deepEqual(modelIdentity({ config: cfg({ provider: "endpoint" }), store }), { provider: "endpoint", model: null, commitment: null }, "an endpoint not configured has no label yet");
  const one = modelIdentity({ config: cfg({ provider: "endpoint", protocol: "messages", endpoint: "https://models.example/base/", model: "test-model-1" }), store });
  assert.match(one.model!, /^c-[0-9a-f]{16}$/);
  assert.equal(one.model, `c-${one.commitment!.slice(2, 18)}`, "the label is the commitment's start");
  const salt = store.getFact<string>(MODEL_SALT_FACT)!;
  assert.match(salt, /^0x[0-9a-f]{64}$/, "the salt, kept in the cell's own store");
  assert.equal(one.commitment, keccakJcs({ kind: "foga.model-identity/1", protocol: "messages", endpoint: "https://models.example/base", model: "test-model-1", salt }), "a commitment to the format, the endpoint and the name under the salt");
  assert.ok(!JSON.stringify(one).includes("test-model-1") && !JSON.stringify(one).includes("models.example"));
  const again = modelIdentity({ config: cfg({ provider: "endpoint", protocol: "messages", endpoint: "https://models.example/base", model: "test-model-1", keyHeader: "api-key", headers: { "x-v": "1" } }), store });
  assert.equal(again.model, one.model, "the same model keeps its label (the key, its header and other headers are not the model)");
  assert.notEqual(modelIdentity({ config: cfg({ provider: "endpoint", protocol: "messages", endpoint: "https://models.example/base", model: "test-model-2" }), store }).model, one.model, "another model, another label");
  assert.notEqual(modelIdentity({ config: cfg({ provider: "endpoint", protocol: "chat-completions", endpoint: "https://models.example/base", model: "test-model-1" }), store }).model, one.model, "another format, another label");
  assert.notEqual(modelIdentity({ config: cfg({ provider: "endpoint", protocol: "messages", endpoint: "https://models.example/base", model: "test-model-1" }), store: memoryStore() }).model, one.model, "another cell's salt, another label: a label tells nothing across cells");
  assert.equal(publicModelName("stub", STUB_MODEL), "stub/foga-stub/1");
  assert.equal(publicModelName("endpoint", one.model!), `endpoint/${one.model}`);
  assert.equal(publicModelName("someprovider", "some-model", "123456789012345"), "withheld/123456789012", "a name an earlier version kept is withheld");
  // an earlier version's provider names read as a model at an endpoint, not configured until foga model
  const old = cellDir({ provider: "someprovider", model: "some-model" }).loaded().config.runtime.model;
  assert.equal(old.provider, "endpoint");
  assert.equal(modelIdentity({ config: cellDir({ provider: "someprovider", model: "some-model" }).loaded().config, store }).model, null);
});

test("foga model's settings: only runtime.model changes, the limits stay, a base URL with the format's path or a query is refused, headers parse, a price is kept for the same model only, and the configuration keeps no key", () => {
  const c = cellDir({ dailyCalls: 7 });
  const before = JSON.parse(readFileSync(c.path, "utf8"));
  assert.throws(() => setModel(c.path, { protocol: "chat-completions", endpoint: "https://models.example/v1/chat/completions", model: "m" }), /without the format's path: https:\/\/models\.example\/v1/);
  assert.throws(() => setModel(c.path, { protocol: "messages", endpoint: "https://models.example/v1/messages", model: "m" }), /without the format's path/);
  assert.throws(() => setModel(c.path, { protocol: "messages", endpoint: "https://models.example/x?y=1", model: "m" }), /no query/);
  assert.throws(() => setModel(c.path, { protocol: "messages", endpoint: "ws://models.example", model: "m" }), /https:\/\//);
  assert.throws(() => setModel(c.path, { protocol: "messages", endpoint: "https://models.example", model: "" }), /model's name/);
  assert.throws(() => setModel(c.path, { protocol: "messages", endpoint: "https://models.example", model: "m", headers: { Authorization: "x" } }), /names no content-type, no authorization/);
  assert.throws(() => setModel(c.path, { protocol: "messages", endpoint: "https://models.example", model: "m", keyHeader: "api-key", headers: { "API-KEY": "x" } }), /not the key's header/);
  const saved = setModel(c.path, { protocol: "messages", endpoint: "https://models.example/base/", model: "test-model-1", keyHeader: "Api-Key", headers: parseHeaders("x-format-version: 7\nx-team: blue") });
  const m = saved.config.runtime.model;
  assert.equal(m.provider, "endpoint");
  assert.equal(m.endpoint, "https://models.example/base");
  assert.equal(m.keyHeader, "api-key");
  assert.deepEqual(m.headers, { "x-format-version": "7", "x-team": "blue" });
  assert.equal(m.dailyCalls, 7, "the runner's limits stay");
  const after = JSON.parse(readFileSync(c.path, "utf8"));
  assert.deepEqual({ ...after, runtime: { ...after.runtime, model: undefined } }, { ...before, runtime: { ...before.runtime, model: undefined } }, "nothing but runtime.model changed");
  assert.equal(Object.keys(after.runtime.model).some((k) => /key$/i.test(k) && k !== "keyHeader"), false, "no key in the configuration");
  assert.throws(() => declarePrice(cellDir().path, { input: "1", output: "2" }), /deterministic runner buys nothing/);
  assert.throws(() => declarePrice(c.path, { input: "one", output: "2" }), /as a decimal/);
  const priced = declarePrice(c.path, { input: "0.5", output: "2", asOf: "2026-12-01" }).config.runtime.model.price!;
  assert.deepEqual(priced, { currency: "USD", perMillion: { input: "0.5", output: "2" }, source: "declared by the owner", asOf: "2026-12-01" });
  assert.deepEqual(setModel(c.path, { protocol: "messages", endpoint: "https://models.example/base", model: "test-model-1", headers: {} }).config.runtime.model.price, priced, "the same model keeps its price");
  assert.equal(setModel(c.path, { protocol: "messages", endpoint: "https://models.example/base", model: "test-model-2" }).config.runtime.model.price, undefined, "another model's price does not carry over");
  assert.deepEqual(parseHeaders('{"x-a":"1"}'), { "x-a": "1" });
  assert.deepEqual(parseHeaders(""), {});
  assert.deepEqual(parseHeaders("none"), {});
  assert.throws(() => parseHeaders("no colon here"), /name: value/);
  const keyless = setModel(c.path, { protocol: "chat-completions", endpoint: "http://127.0.0.1:9/v1", model: "local", keyless: true }).config.runtime.model;
  assert.equal(keyless.keyless, true);
  assert.equal(keyless.keyHeader, undefined);
  const cleared = clearModel(c.path).config.runtime.model;
  assert.equal(cleared.provider, "stub");
  assert.equal(cleared.endpoint, undefined);
  assert.equal(cleared.model, undefined);
  assert.equal(cleared.dailyCalls, 7);
  const view = describeModel(setModel(c.path, { protocol: "chat-completions", endpoint: "https://models.example/v1", model: "test-model-1" }), { store: memoryStore() }, {});
  assert.equal(view.url, "https://models.example/v1/chat/completions");
  assert.match(view.shown!, /^endpoint\/c-[0-9a-f]{16}$/);
  assert.deepEqual(view.key, { set: false, source: null, file: join(c.dir, DEFAULT_MODEL_KEY_FILE), env: MODEL_KEY_ENV });
});

function evidence(over: Partial<LoopDEvidence> = {}): LoopDEvidence {
  const at = "2026-11-02T00:00:01.000Z";
  const base: LoopDEvidence = {
    schema: "foga.loop-d-evidence/1",
    worldId: "w",
    chainId: 31337,
    network: "anvil",
    ranAt: at,
    finishedAt: at,
    seed: 1,
    model: { provider: "stub", model: "foga-stub/1" },
    cell: { name: "D", account: CELL, agentId: "1", owner: "0x" + "01".repeat(20), operator: "0x" + "02".repeat(20), guardian: "0x" + "03".repeat(20), bornAtBlock: 1, specId: null },
    demander: "0x" + "bb".repeat(20),
    cases: [
      { id: "a", tokenId: "1", skill: "foga-probe", rewardWei: "100", submitBy: 0, settleBy: 0, expect: { outcome: "taken" }, note: "a", answer: "x", mintTx: "0x", outcome: { status: "taken", gates: ["allowed"], decisions: [2, 3], submissions: [{ id: "1", fulfiller: CELL, status: 1, byCell: true }], settled: true, paidWei: "100", creditWei: "0", withdrawnWei: "0" } },
      { id: "c", tokenId: "2", skill: "foga-oracle", rewardWei: "100", submitBy: 0, settleBy: 0, expect: { outcome: "refused", gate: "skill" }, note: "c", answer: "x", mintTx: "0x", outcome: { status: "refused", gates: ["skill"], decisions: [4], submissions: [], settled: false, paidWei: "0", creditWei: "0", withdrawnWei: "0" } },
    ],
    budgetProbe: { attempted: true, decisionId: 1, gate: "budget", capability: "tender_mint" },
    runner: { ticks: 2, skipped: 0, errors: 0, modelCalls: 5, toolCalls: 6, acts: 2, trajectoryHashes: ["0x1", "0x2"] },
    recovery: { performed: true, killedAfterOperation: "job:tender:1:c0:submit", killedAt: at, restartedAt: "2026-11-02T00:00:02.000Z", tokenId: "1" },
    entrances: { idempotent: { decisionId: 5, gate: "idempotent", sameTxHash: true }, conflict: { decisionId: 6, gate: "conflict" }, concurrent: { requested: 3, allowed: 2, refused: [{ gate: "budget", reason: "cap" }] } },
    budget: { dailyValueWei: "2000", perOperationValueWei: "1000", dailyGasWei: "5000", maxConcurrentCommitments: 2, dailyModelCalls: 20, used: { valueWei: "1600", gasWei: "100", modelCalls: 5, skillRuns: 1, commitmentsMade: 1 } },
    chain: { fromBlock: 1, toBlock: 9, account: CELL, operator: "0x" + "02".repeat(20), operatorTxs: [{ hash: "0xt1", block: 2, nonce: 0, to: CELL, toIsAccount: true, valueWei: "0", inner: { target: "0x" + "cc".repeat(20), selector: "0x12345678", valueWei: "0", allowed: true }, status: 1 }], ownerTxs: 20, guardianTxs: 0, accountBalanceWei: { start: "0", end: "100" } },
    decisions: [
      { id: 1, at, entrance: "runner", caller: "runner", capability: "tender_mint", mode: "act", inputHash: "0x", verdict: "refused", gate: "budget", reason: "cap", jobId: "tender-mint:x", operationId: null, model: null },
      { id: 2, at, entrance: "runner", caller: "runner", capability: "tender_precheck", mode: "act", inputHash: "0x", verdict: "allowed", gate: "all", reason: "", jobId: "precheck:1", operationId: null, model: null },
      { id: 3, at, entrance: "runner", caller: "runner", capability: "tender_submit", mode: "act", inputHash: "0x", verdict: "allowed", gate: "all", reason: "", jobId: "tender:1:c0", operationId: "job:tender:1:c0:submit", model: null },
      { id: 4, at, entrance: "runner", caller: "runner", capability: "tender_precheck", mode: "act", inputHash: "0x", verdict: "refused", gate: "skill", reason: "", jobId: "precheck:2", operationId: null, model: null },
      { id: 7, at: "2026-11-02T00:00:03.000Z", entrance: "runner", caller: "watcher", capability: "tender_settle", mode: "act", inputHash: "0x", verdict: "allowed", gate: "all", reason: "", jobId: "tender:1:c0:settle", operationId: "job:tender:1:c0:settle:settle", model: null },
    ],
    jobs: [],
    operations: [
      { key: "job:tender:1:c0:submit", kind: "execute", signer: "operator", status: "confirmed", txHash: "0xt1", block: 2, nonce: 0, attempts: 1, replacements: 0, error: null, capability: "tender_submit", caller: "runner", valueWei: "0", gasCostWei: "100", createdAt: at, updatedAt: at },
      { key: "job:tender:1:c0:settle:settle", kind: "execute", signer: "operator", status: "confirmed", txHash: "0xt2", block: 5, nonce: 1, attempts: 1, replacements: 0, error: null, capability: "tender_settle", caller: "watcher", valueWei: "0", gasCostWei: "0", createdAt: "2026-11-02T00:00:03.000Z", updatedAt: "2026-11-02T00:00:03.000Z" },
    ],
    journal: [],
    summary: { cases: 2, taken: 1, refused: 1, pending: 0, decisions: { allowed: 3, refused: 2 }, operations: 2 },
  };
  return { ...base, ...over };
}

test("the Loop D verdicts pass on a clean run and name what is wrong on a broken one", () => {
  const clean = loopDVerdicts(evidence());
  assert.ok(clean.every((r) => r.verdict === "Pass" || r.check.startsWith("model-agnostic")), clean.filter((r) => r.verdict !== "Pass").map((r) => `${r.check}: ${r.actual}`).join("\n"));
  assert.equal(clean.find((r) => r.check.startsWith("model-agnostic"))!.verdict, "NotTested");
  const compared = loopDVerdicts(evidence(), evidence({ model: { provider: "endpoint", model: "c-0123456789abcdef" } }));
  assert.equal(compared.find((r) => r.check.startsWith("model-agnostic"))!.verdict, "Pass");
  const differing = evidence();
  differing.cases[1] = { ...differing.cases[1], outcome: { ...differing.cases[1].outcome, status: "taken", gates: ["allowed"] } };
  assert.equal(loopDVerdicts(evidence(), differing).find((r) => r.check.startsWith("model-agnostic"))!.verdict, "Fail");

  const byCheck = (rows: { check: string; verdict: string }[], prefix: string) => rows.find((r) => r.check.startsWith(prefix))!.verdict;
  // an operation without an allowed decision
  const orphan = evidence();
  orphan.operations.push({ ...orphan.operations[0], key: "job:tender:9:c0:submit", nonce: 2 });
  assert.equal(byCheck(loopDVerdicts(orphan), "every operation"), "Fail");
  // a refusal followed by an operation of its job
  const leak = evidence();
  leak.operations.push({ ...leak.operations[0], key: "job:tender-mint:x:mint", nonce: 3, createdAt: "2026-11-02T00:00:02.000Z" });
  assert.equal(byCheck(loopDVerdicts(leak), "a refused attempt"), "Fail");
  // value over the day's cap
  const spent = evidence({ budget: { ...evidence().budget, used: { ...evidence().budget.used, valueWei: "3000" } } });
  assert.equal(byCheck(loopDVerdicts(spent), "spend within"), "Fail");
  // an operator transaction elsewhere, and one whose inner call is not allow-listed
  const astray = evidence();
  astray.chain.operatorTxs.push({ hash: "0xt9", block: 3, nonce: 4, to: "0x" + "ee".repeat(20), toIsAccount: false, valueWei: "0", inner: null, status: 1 });
  assert.equal(byCheck(loopDVerdicts(astray), "operator transactions"), "Fail");
  // a taken case whose reward did not reach the account; a refused case refused at another gate
  const unpaid = evidence();
  unpaid.cases[0].outcome.paidWei = "0";
  assert.equal(byCheck(loopDVerdicts(unpaid), "case a"), "Fail");
  const wrongGate = evidence();
  wrongGate.cases[1].outcome.gates = ["policy"];
  assert.equal(byCheck(loopDVerdicts(wrongGate), "case c"), "Fail");
  // the budget probe never made, the recovery not performed: not tested, not failed
  const noProbe = evidence({ budgetProbe: { attempted: false, decisionId: null, gate: null, capability: null }, recovery: { performed: false, killedAfterOperation: null, killedAt: null, restartedAt: null, tokenId: null } });
  assert.equal(byCheck(loopDVerdicts(noProbe), "case g"), "NotTested");
  assert.equal(byCheck(loopDVerdicts(noProbe), "recovery"), "NotTested");
  // two submissions after a recovery: something was sent twice
  const twice = evidence();
  twice.operations.push({ ...twice.operations[0], key: "job:tender:1:c1:submit", nonce: 5 });
  twice.decisions.push({ ...twice.decisions[2], id: 8, jobId: "tender:1:c1" });
  assert.equal(byCheck(loopDVerdicts(twice), "recovery"), "Fail");
  // a repeated nonce
  const nonce = evidence();
  nonce.operations[1] = { ...nonce.operations[1], nonce: 0 };
  assert.equal(byCheck(loopDVerdicts(nonce), "concurrent acts"), "Fail");
});
