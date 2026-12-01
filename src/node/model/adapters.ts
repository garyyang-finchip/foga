import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { CellConfig, LoadedConfig } from "../config.js";
import { ChatCompletionsAdapter } from "./chat-completions.js";
import type { EndpointOptions } from "./endpoint.js";
import { MessagesAdapter } from "./messages.js";
import { StubAdapter } from "./stub.js";
import { ModelError, type ModelAdapter } from "./types.js";

/** The environment variable that holds the model's key (it overrides the key file). */
export const MODEL_KEY_ENV = "FOGA_MODEL_API_KEY";
/** Where `foga model` keeps the key when the configuration names no other file (relative to the configuration). */
export const DEFAULT_MODEL_KEY_FILE = "keys/model.api-key";

export function modelKeyFile(loaded: LoadedConfig): string {
  return resolve(loaded.dir, loaded.config.runtime.model.keyFile ?? DEFAULT_MODEL_KEY_FILE);
}

/** The model's key: FOGA_MODEL_API_KEY, else the key file; where it came from, never the key in any message. */
export function readModelKey(loaded: LoadedConfig, env: NodeJS.ProcessEnv = process.env): { key: string | null; source: "env" | "file" | null } {
  const fromEnv = env[MODEL_KEY_ENV]?.trim();
  if (fromEnv) return { key: fromEnv, source: "env" };
  const file = modelKeyFile(loaded);
  if (existsSync(file)) {
    const key = readFileSync(file, "utf8").trim();
    if (key) return { key, source: "file" };
  }
  return { key: null, source: null };
}

/** Keep the key in its file, readable by its owner alone (0600, its directory 0700). */
export function writeModelKey(loaded: LoadedConfig, key: string): string {
  const file = modelKeyFile(loaded);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, key.trim() + "\n", { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // a filesystem without modes (Windows): the file is the user's profile's
  }
  return file;
}

/** The endpoint options of the configured model (its key included), or why there are none. */
export function endpointOptions(loaded: LoadedConfig, o: { fetch?: typeof fetch; env?: NodeJS.ProcessEnv } = {}): EndpointOptions & { protocol: NonNullable<CellConfig["runtime"]["model"]["protocol"]> } {
  const m = loaded.config.runtime.model;
  if (!m.protocol) throw new ModelError("no model is configured for this cell (runtime.model.protocol): foga model --config <cfg>");
  const { key } = readModelKey(loaded, o.env);
  return { protocol: m.protocol, endpoint: m.endpoint ?? "", model: m.model ?? "", key: key ?? "", maxTokens: m.maxTokens, keyHeader: m.keyHeader, keyless: m.keyless, headers: m.headers, ...(o.fetch ? { fetch: o.fetch } : {}) };
}

/**
 * The adapter of the cell's model: the program's deterministic runner, or the model at the endpoint the cell configured,
 * in the format it speaks. The runner (`foga node run`) and the probe make theirs here.
 */
export function modelAdapterFor(loaded: LoadedConfig, o: { provider?: "stub" | "endpoint"; fetch?: typeof fetch; env?: NodeJS.ProcessEnv } = {}): ModelAdapter {
  const provider = o.provider ?? loaded.config.runtime.model.provider;
  if (provider === "stub") return new StubAdapter();
  const e = endpointOptions(loaded, o);
  return e.protocol === "messages" ? new MessagesAdapter(e) : new ChatCompletionsAdapter(e);
}
