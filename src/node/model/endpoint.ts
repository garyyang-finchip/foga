import { ModelError } from "./types.js";

/**
 * What a model at an endpoint needs, whatever wire format it speaks: where it is (the base URL the format's request path
 * is appended to), the model's name, the key and the header it travels in, any other header the endpoint asks for, and
 * the bounds of a request. All of it is the cell's own and stays on its machine; the key appears in no error, log or
 * record. Nothing here knows any endpoint by name: the cell enters its own (`foga model`).
 */
export interface EndpointOptions {
  /** The base URL, without the format's request path. */
  endpoint: string;
  /** The model's name, as the endpoint knows it. */
  model: string;
  key: string;
  /** The header the key goes in: `authorization` (as `Bearer <key>`, the default) or another header, which takes the key as it is. */
  keyHeader?: string;
  /** The endpoint takes no key (a model server of the operator's own): none is required and none is sent. */
  keyless?: boolean;
  /** Other headers the endpoint asks for (not secret: a format version, an organization). */
  headers?: Record<string, string>;
  /** The output budget of a request (a thinking model's thinking counts within it). */
  maxTokens?: number;
  timeoutMs?: number;
  /** Retries on 429 and 5xx and on a failed connection (each after a short, growing pause). */
  retries?: number;
  fetch?: typeof fetch;
}

export const DEFAULT_MAX_TOKENS = 8192;

/** The options checked and normalized: a base URL without a trailing slash, a model's name, a key. */
export function checkEndpoint(o: EndpointOptions): Required<Omit<EndpointOptions, "fetch">> & { fetch: typeof fetch } {
  if (!o.endpoint) throw new ModelError("no model endpoint is configured (runtime.model.endpoint): foga model --config <cfg>");
  try {
    const u = new URL(o.endpoint);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
  } catch {
    throw new ModelError("the model endpoint is not an http(s) URL (runtime.model.endpoint): foga model --config <cfg>");
  }
  if (!o.model) throw new ModelError("no model name is configured (runtime.model.model): foga model --config <cfg>");
  if (!o.key && !o.keyless) throw new ModelError("the model's key is not set (FOGA_MODEL_API_KEY, or the key file foga model writes): foga model --config <cfg>");
  return { endpoint: o.endpoint.replace(/\/+$/, ""), model: o.model, key: o.key ?? "", keyHeader: (o.keyHeader ?? "authorization").toLowerCase(), keyless: Boolean(o.keyless) && !o.key, headers: o.headers ?? {}, maxTokens: o.maxTokens ?? DEFAULT_MAX_TOKENS, timeoutMs: o.timeoutMs ?? 120_000, retries: o.retries ?? 2, fetch: o.fetch ?? fetch };
}

/** The headers of a request: the configured ones, then the key in its header (as Bearer in authorization, as it is elsewhere). */
export function requestHeaders(o: { key: string; keyHeader: string; keyless: boolean; headers: Record<string, string> }): Record<string, string> {
  if (o.keyless) return { ...o.headers };
  return { ...o.headers, [o.keyHeader]: o.keyHeader === "authorization" ? `Bearer ${o.key}` : o.key };
}

/**
 * An error's text with the endpoint and the model's name taken out: errors travel into the journal, a request's evidence
 * and a run's transcript, and none of those names the cell's model.
 */
export function scrub(text: string, o: { endpoint: string; model: string }): string {
  let host = "";
  try {
    host = new URL(o.endpoint).host;
  } catch {
    // not a URL: nothing more to take out
  }
  let t = text;
  for (const [s, r] of [
    [o.endpoint, "<endpoint>"],
    [host, "<endpoint>"],
    [o.model, "<model>"],
  ] as const)
    if (s && s.length >= 3) t = t.split(s).join(r);
  return t;
}

/** One JSON request to the endpoint, retried on 429, 5xx and a failed connection; any other failure is final. */
export async function postJson(url: string, headers: Record<string, string>, body: unknown, o: { endpoint: string; model: string; timeoutMs: number; retries: number; fetch: typeof fetch }): Promise<unknown> {
  let attempt = 0;
  for (;;) {
    let res: Response;
    try {
      res = await o.fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(o.timeoutMs) });
    } catch (e) {
      if (attempt++ < o.retries) {
        await pause(attempt);
        continue;
      }
      throw new ModelError(scrub(`the model endpoint could not be reached: ${(e as Error).message}`, o));
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt++ < o.retries) {
        const after = Number(res.headers.get("retry-after"));
        await pause(attempt, Number.isFinite(after) && after > 0 ? after * 1000 : undefined);
        continue;
      }
      throw new ModelError(`the model endpoint answered ${res.status} after ${attempt} attempts`, res.status);
    }
    if (!res.ok) throw new ModelError(scrub(`the model endpoint answered ${res.status}${await errorDetail(res)}`, o), res.status);
    try {
      return await res.json();
    } catch {
      throw new ModelError("the model endpoint answered with something that is not JSON");
    }
  }
}

/** The error an endpoint states, in either format's shape (`{error: {type, message}}` or `{error: {message}}`), never the request. */
async function errorDetail(res: Response): Promise<string> {
  try {
    const e = (await res.json()) as { error?: { type?: string; code?: string; message?: string } | string; message?: string };
    if (typeof e.error === "string") return ` (${e.error.slice(0, 200)})`;
    if (e.error) return ` (${e.error.type ?? e.error.code ?? "error"}: ${(e.error.message ?? "").slice(0, 200)})`;
    if (e.message) return ` (${e.message.slice(0, 200)})`;
  } catch {
    // no body worth naming
  }
  return "";
}

/** The catalog's JSON Schema as a format wants it: a plain object schema without the `$schema` marker. */
export function plainSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _s, ...rest } = schema as Record<string, unknown> & { $schema?: string };
  return rest.type ? rest : { type: "object", ...rest };
}

/** A usage report counted only when both numbers are there: a missing or partial report is never read as zero. */
export function reportedUsage(input: unknown, output: unknown): { inputTokens: number; outputTokens: number } | undefined {
  const ok = Number.isSafeInteger(input) && Number.isSafeInteger(output) && (input as number) >= 0 && (output as number) >= 0;
  return ok ? { inputTokens: input as number, outputTokens: output as number } : undefined;
}

function pause(attempt: number, ms?: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms ?? 500 * 2 ** (attempt - 1)));
}
