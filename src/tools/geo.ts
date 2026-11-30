import { z } from "zod";
import { GEOF } from "../core/geof.js";
import { declareStep, freezeObject, geoFact, geoUrl, keepObject, objectPlan, recordDeclaration } from "../node/geo.js";
import { ok, refused, safetyGate, type Gate } from "../node/policy.js";
import { derivedJobId, zJobId } from "./common.js";
import type { ActCapability, ReadCapability } from "./types.js";

/**
 * ERC-8501 as capabilities (docs/geo.md). The status is a public read: the cell's Object record as declared, whether it is
 * the one the cell would declare now, and how often engines observing the chain cited it (processes opened over it). The
 * declaration is the operator's act through the account (the `discovery` scope): sent only when the record changed.
 */
export const geo_status: ReadCapability = {
  name: "geo_status",
  title: "Discovery status (ERC-8501)",
  description: "The cell's Object record in the world's GEOF registry: the version declared (id, content hash, declared at, what it supersedes), whether it is the record the cell would declare now, the record itself, and — as a live read — the observation processes that cite it (engines that took the cell up). Declared and cited are kept apart: a declaration proves only that the cell submitted it.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8501],
  input: z.object({ cited: z.coerce.boolean().default(true).describe("scan the registry's ProcessOpened events for processes citing the declaration") }),
  output: z
    .object({
      available: z.boolean(),
      meaning: z.string(),
      declared: z.object({ declarationId: z.string(), contentHash: z.string(), subjectId: z.string(), declaredAt: z.number(), supersedes: z.string(), uri: z.string(), version: z.number() }).nullable(),
      current: z.boolean().nullable(),
      reason: z.string().nullable(),
      record: z.unknown().nullable(),
      cited: z.array(z.string()).nullable(),
      documents: z.string().nullable(),
    })
    .passthrough(),
  async handler({ node }, input) {
    const meaning = "The record says what the cell is, where it is reached and which records back it (its ERC-8004 agent, its ERC-8434 anchor, its ERC-8444 record, its ERC-8468 binding, the skill tokens it offers). It is declared again, superseding the last, only when that changes. Being declared is not being cited: a process an engine opens over the record is.";
    const k = node.kernel;
    if (!k.geo.available || !node.cell) return { available: false, meaning: k.geo.available ? "the cell has not been born" : "this world has no ERC-8501 registry (foga cell extend --covenants 8501 adds it where the chain has it)", declared: null, current: null, reason: null, record: null, cited: null, documents: null };
    const fact = geoFact(node);
    const plan = await objectPlan(node);
    const cited = fact && input.cited ? await k.geo.processesCiting(fact.declarationId) : null;
    return {
      available: true,
      meaning,
      declared: fact ? { declarationId: fact.declarationId, contentHash: fact.contentHash, subjectId: fact.subjectId, declaredAt: fact.declaredAt, supersedes: fact.supersedes, uri: fact.uri, version: fact.version } : null,
      current: fact ? !plan.due && fact.declarationId === plan.declarationId : false,
      reason: plan.reason,
      record: plan.record,
      cited,
      documents: geoUrl(node, "object.json"),
    };
  },
};

export const geo_declare: ActCapability = {
  name: "geo_declare",
  title: "Declare the cell's object record (ERC-8501)",
  description: "The operator declares the cell's Object record through the account (the account is the declarant): kind agent, fixed fields only, checked against the GEOF object schema, superseding the version declared last. Refused when the registry holds the record the cell would declare now — nothing changed, nothing is sent.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8501],
  input: z.object({ jobId: zJobId }),
  output: z.object({ declarationId: z.string(), contentHash: z.string(), supersedes: z.string(), declaredAt: z.number(), uri: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.geo.available) throw new Error("this world has no ERC-8501 registry: foga cell extend --covenants 8501 adds it to the cell's world file when the chain has it");
    const cell = node.body;
    const gates: Gate[] = [];
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "plain"));
    const plan = await objectPlan(node);
    if (plan.problems.length) gates.push(refused("input", `the record does not pass the GEOF object schema: ${plan.problems.join("; ")}`));
    if (!plan.due) gates.push(refused("policy", `the registry holds the record already (${plan.declarationId.slice(0, 10)}…): ${plan.reason}`));
    const sel = k.geo.registry().interface.getFunction("declareObject")!.selector;
    if (plan.due && !(await cell.contract().operatorAllowed(k.geo.address, sel))) gates.push(refused("wallet", `the operator's allow-list lacks ${GEOF.registry}.declareObject (foga cell owner scope_complete --groups discovery)`));
    if (plan.due && !gates.some((g) => !g.ok)) gates.push(ok("policy", `${plan.reason}: ${plan.contentHash.slice(0, 10)}…${plan.supersedes !== "0x" + "00".repeat(32) ? ` supersedes ${plan.supersedes.slice(0, 10)}…` : ""}`));
    const jobId = input.jobId ?? derivedJobId("geo-declare", { account: cell.address, contentHash: plan.contentHash });
    let uri = "";
    if (plan.due && !gates.some((g) => !g.ok)) {
      freezeObject(node, plan);
      uri = keepObject(node, plan);
    }
    return {
      job: { id: jobId, kind: "geo", input: { declare: plan.contentHash } },
      gates,
      valueWei: 0n,
      gasPerStep: 400_000n,
      steps: plan.due && uri ? [declareStep(node, plan, uri, "operator")] : [],
      output: (confirmed) => {
        const f = recordDeclaration(node, plan, uri, confirmed[0] ?? null);
        return { declarationId: f.declarationId, contentHash: f.contentHash, supersedes: f.supersedes, declaredAt: f.declaredAt, uri: f.uri, txHash: confirmed[0]?.txHash ?? "", jobId };
      },
    };
  },
};

export const GEO_CAPABILITIES = [geo_status, geo_declare];

/**
 * The follow-up of the acts that change what the record says (a skill minted, the specification adopted, the documents
 * published with a new public URL): when the node holds the operator's key, the new version is declared at once.
 */
export const GEO_AFTER = ["skill_mint", "spec_adopt", "docs_publish"];

export function geoFollowUp(): import("./catalog.js").AfterAct {
  return async (node, caller, catalog) => {
    if (!node.kernel.geo.available || !node.config.geo.auto || !node.hasKey("operator") || !geoFact(node)) return;
    if (!(await objectPlan(node)).due) return;
    const r = await catalog.invoke(node, "geo_declare", {}, caller, { mode: "act" });
    node.store.journal("geo-follow-up", { ok: r.ok, ...(r.ok ? { output: r.output } : { gate: r.gate, reason: r.reason }) });
  };
}
