import { randomBytes } from "node:crypto";
import { keccakJcs } from "../../core/canonical.js";
import type { CellConfig } from "../config.js";
import { STUB_MODEL } from "./stub.js";

/**
 * What a cell shows the world of the model it thinks with (2.1.1). Which model it is — the endpoint, the model's name,
 * its price — is the cell's own matter: whether its intelligence is costly or cheap, strong or weak, shows in what it
 * earns and spends, not in a name. So the world reads two things only: that the cell runs the program's deterministic
 * runner (by name — it is the program's own and calls no model), or that it reaches a model at an endpoint, named by an
 * opaque label. The label is the start of a commitment to the model's wire format, endpoint and name under a salt the
 * cell keeps in its own store: the same model keeps the same label, another model gets another, and nobody can tell
 * which model a label stands for — unless the cell reveals the salt to prove it.
 */
export interface ModelIdentity {
  provider: "stub" | "endpoint";
  /** The drill's name, the opaque label of the endpoint's model (`c-` and sixteen hex digits), or null while no endpoint is configured. */
  model: string | null;
  /** keccak256 of the canonical {kind, protocol, endpoint, model, salt}; null for the drill and for an endpoint not configured. */
  commitment: string | null;
}

/** The fact the salt is kept under, in the cell's own store (never in a record, a document or a log). */
export const MODEL_SALT_FACT = "model.salt";

interface FactStore {
  getFact<T = unknown>(key: string): T | undefined;
  setFact(key: string, value: unknown): void;
}

export function modelIdentity(node: { config: CellConfig; store: FactStore }): ModelIdentity {
  const m = node.config.runtime.model;
  if (m.provider === "stub") return { provider: "stub", model: STUB_MODEL, commitment: null };
  if (!m.protocol || !m.endpoint || !m.model) return { provider: "endpoint", model: null, commitment: null };
  let salt = node.store.getFact<string>(MODEL_SALT_FACT);
  if (!salt) {
    salt = "0x" + randomBytes(32).toString("hex");
    node.store.setFact(MODEL_SALT_FACT, salt);
  }
  const commitment = keccakJcs({ kind: "foga.model-identity/1", protocol: m.protocol, endpoint: m.endpoint.replace(/\/+$/, ""), model: m.model, salt });
  return { provider: "endpoint", model: `c-${commitment.slice(2, 18)}`, commitment };
}

/** The name of a model as anything public shows it: the drill and an endpoint's label as they are; any other name withheld. */
export function publicModelName(provider: string, model: string, seriesId?: string): string {
  if (provider === "stub" || provider === "endpoint") return `${provider}/${model}`;
  return `withheld/${seriesId ? seriesId.slice(0, 12) : "model"}`;
}
