import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { CellConfigSchema, loadCellConfig, type LoadedConfig } from "../config.js";
import { MODEL_KEY_ENV, modelAdapterFor, modelKeyFile, readModelKey } from "./adapters.js";
import { CHAT_COMPLETIONS_PATH } from "./chat-completions.js";
import { MESSAGES_PATH } from "./messages.js";
import { modelIdentity, type ModelIdentity } from "./identity.js";
import { MODEL_PROTOCOLS, type ModelProtocol, type ProposeResult } from "./types.js";

/**
 * What `foga model` does to a configuration (2.1.1): the model the cell thinks with is entered by the one who runs it —
 * the wire format its endpoint speaks, the endpoint, the model's name, the header the key travels in and any other header
 * the endpoint asks for — and the key is kept apart, in a file only its owner reads. Nothing here knows an endpoint or a
 * model by name; any model works whose endpoint speaks one of the two open formats and whose key matches it.
 */
export interface ModelChoice {
  protocol: ModelProtocol;
  /** The base URL the format's request path is appended to. */
  endpoint: string;
  /** The model's name, as the endpoint knows it. */
  model: string;
  /** The header the key goes in (default authorization, as Bearer). */
  keyHeader?: string;
  /** The endpoint takes no key (a model server of the operator's own). */
  keyless?: boolean;
  /** Other headers the endpoint asks for (not secret). */
  headers?: Record<string, string>;
  maxTokens?: number;
}

/** A price the owner declares for the configured model, per million tokens (kept in the configuration, shown nowhere). */
export interface ModelPrice {
  currency: string;
  perMillion: { input: string; output: string };
  source: string;
  asOf: string;
}

/** Each format's request path, as the endpoint's base URL is completed with it. */
export const FORMAT_PATHS: Record<ModelProtocol, string> = { "chat-completions": CHAT_COMPLETIONS_PATH, messages: MESSAGES_PATH };

/** The limits of the runner, kept whatever model the cell has. */
const KEPT = ["dailyCalls", "maxToolCallsPerTick", "maxActsPerTick", "keyFile"] as const;

/** Check an endpoint's base URL as the adapters will use it: http(s), no query, no fragment, no trailing slash. */
export function checkEndpointUrl(endpoint: string, protocol: ModelProtocol): string {
  let u: URL;
  try {
    u = new URL(endpoint.trim());
  } catch {
    throw new Error(`not a URL: ${endpoint}`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("the endpoint is reached over https:// (or http:// on a machine of your own)");
  if (u.search || u.hash) throw new Error("the endpoint's base URL carries no query and no fragment");
  const base = u.toString().replace(/\/+$/, "");
  if (base.endsWith(FORMAT_PATHS[protocol])) throw new Error(`the base URL without the format's path: ${base.slice(0, -FORMAT_PATHS[protocol].length) || base} (the program appends ${FORMAT_PATHS[protocol]})`);
  return base;
}

/** Parse `name: value` header lines (or a JSON object) into a header map; an empty input is no headers. */
export function parseHeaders(text: string): Record<string, string> {
  const t = text.trim();
  if (!t || t === "none") return {};
  if (t.startsWith("{")) {
    const v = JSON.parse(t) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v) || Object.values(v).some((x) => typeof x !== "string")) throw new Error("headers as a JSON object of strings");
    return v as Record<string, string>;
  }
  const out: Record<string, string> = {};
  for (const line of t.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const i = line.indexOf(":");
    if (i <= 0) throw new Error(`a header as name: value, not ${line}`);
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** Change runtime.model in the configuration file as written: only that block, checked against the schema before it is written. */
function editModel(configPath: string, edit: (m: Record<string, unknown>) => Record<string, unknown>): LoadedConfig {
  const abs = resolve(configPath);
  const raw = JSON.parse(readFileSync(abs, "utf8")) as Record<string, unknown> & { runtime?: Record<string, unknown> };
  const runtime = (raw.runtime ?? {}) as Record<string, unknown>;
  runtime.model = edit({ ...((runtime.model ?? {}) as Record<string, unknown>) });
  raw.runtime = runtime;
  const parsed = CellConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  writeFileSync(abs, JSON.stringify(raw, null, 2) + "\n");
  return loadCellConfig(abs);
}

/** The cell's model set to a model at an endpoint; a price declared for the same model is kept, any other dropped. */
export function setModel(configPath: string, choice: ModelChoice): LoadedConfig {
  if (!MODEL_PROTOCOLS.includes(choice.protocol)) throw new Error(`the format is one of ${MODEL_PROTOCOLS.join(", ")}`);
  const endpoint = checkEndpointUrl(choice.endpoint, choice.protocol);
  const model = choice.model.trim();
  if (!model || model.length > 200 || /[\r\n]/.test(model)) throw new Error("the model's name, on one line, as the endpoint knows it");
  const keyHeader = (choice.keyHeader ?? "authorization").trim().toLowerCase();
  return editModel(configPath, (m) => {
    const same = m.protocol === choice.protocol && m.endpoint === endpoint && m.model === model;
    const kept = Object.fromEntries(KEPT.filter((k) => m[k] !== undefined).map((k) => [k, m[k]]));
    return {
      ...kept,
      provider: "endpoint",
      protocol: choice.protocol,
      endpoint,
      model,
      ...(choice.keyless ? { keyless: true } : keyHeader !== "authorization" ? { keyHeader } : {}),
      ...(choice.headers && Object.keys(choice.headers).length ? { headers: choice.headers } : {}),
      ...(choice.maxTokens ? { maxTokens: choice.maxTokens } : m.maxTokens !== undefined && same ? { maxTokens: m.maxTokens } : {}),
      ...(same && m.price ? { price: m.price } : {}),
    };
  });
}

/** Back to the program's deterministic runner: the endpoint, the model and its price leave the configuration (the key file stays where it is). */
export function clearModel(configPath: string): LoadedConfig {
  return editModel(configPath, (m) => ({ ...Object.fromEntries(KEPT.filter((k) => m[k] !== undefined).map((k) => [k, m[k]])), provider: "stub" }));
}

/** The owner's price for the configured model: what the cell's economics price its tokens at, never shown itself. */
export function declarePrice(configPath: string, price: { input: string; output: string; currency?: string; source?: string; asOf?: string }): LoadedConfig {
  const decimal = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;
  for (const [k, v] of [["input", price.input], ["output", price.output]] as const) if (!decimal.test(v)) throw new Error(`the ${k} price per million tokens as a decimal (0.5, 2, 15), not ${v}`);
  return editModel(configPath, (m) => {
    if (m.provider === undefined || m.provider === "stub") throw new Error("the deterministic runner buys nothing: a price is declared for a model at an endpoint (foga model first)");
    const declared: ModelPrice = { currency: (price.currency ?? "USD").toUpperCase(), perMillion: { input: price.input, output: price.output }, source: price.source?.trim() || "declared by the owner", asOf: price.asOf ?? new Date().toISOString().slice(0, 10) };
    return { ...m, price: declared };
  });
}

/** What the configuration says of the cell's model, for the one who runs it (the key never: only whether there is one, and where). */
export interface ModelView {
  provider: "stub" | "endpoint";
  /** The label everything the cell shows the world uses (stub/foga-stub/1, or endpoint/c-… once configured). */
  shown: string | null;
  protocol: ModelProtocol | null;
  endpoint: string | null;
  url: string | null;
  model: string | null;
  keyHeader: string;
  keyless: boolean;
  headers: string[];
  key: { set: boolean; source: "env" | "file" | null; file: string; env: string };
  maxTokens: number | null;
  price: ModelPrice | null;
  identity: ModelIdentity;
}

export function describeModel(loaded: LoadedConfig, node: { store: { getFact<T = unknown>(key: string): T | undefined; setFact(key: string, value: unknown): void } }, env: NodeJS.ProcessEnv = process.env): ModelView {
  const m = loaded.config.runtime.model;
  const identity = modelIdentity({ config: loaded.config, store: node.store });
  const key = readModelKey(loaded, env);
  return {
    provider: m.provider,
    shown: identity.model ? `${identity.provider}/${identity.model}` : null,
    protocol: m.protocol ?? null,
    endpoint: m.endpoint ?? null,
    url: m.protocol && m.endpoint ? `${m.endpoint.replace(/\/+$/, "")}${FORMAT_PATHS[m.protocol]}` : null,
    model: m.model ?? null,
    keyHeader: m.keyHeader ?? "authorization",
    keyless: Boolean(m.keyless),
    headers: Object.keys(m.headers ?? {}),
    key: { set: key.key !== null, source: key.source, file: modelKeyFile(loaded), env: MODEL_KEY_ENV },
    maxTokens: m.maxTokens ?? null,
    price: (m.price as ModelPrice | undefined) ?? null,
    identity,
  };
}

/** The request a configuration test sends: one line, no tools, the same one the metered probe sends. */
export const TEST_PROMPT = { system: "You are the inference probe of a FOGA cell: the cell meters this request on chain. Answer in one word.", text: "Reply with the single word: ready." };

export interface ModelTest {
  ok: boolean;
  answer: string | null;
  stopReason: string | null;
  usage: ProposeResult["usage"] | null;
  ms: number;
  error: string | null;
}

/**
 * One short request to the configured model, not metered: the operator's own check that the endpoint, the model and the
 * key go together (a few tokens on the operator's account). The metered request is `foga inference probe`.
 */
export async function testModel(loaded: LoadedConfig, o: { fetch?: typeof fetch; env?: NodeJS.ProcessEnv } = {}): Promise<ModelTest> {
  const started = Date.now();
  try {
    const adapter = modelAdapterFor(loaded, { provider: "endpoint", ...o });
    const res = await adapter.propose({ system: TEST_PROMPT.system, messages: [{ role: "user", content: [{ type: "text", text: TEST_PROMPT.text }] }], tools: [] });
    const answer = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join(" ").trim().slice(0, 200) || null;
    return { ok: true, answer, stopReason: res.stopReason, usage: res.usage ?? null, ms: Date.now() - started, error: null };
  } catch (e) {
    return { ok: false, answer: null, stopReason: null, usage: null, ms: Date.now() - started, error: (e as Error).message };
  }
}
