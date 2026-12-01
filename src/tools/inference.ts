import { z } from "zod";
import { getAddress } from "ethers";
import { OUTCOME, chargeOf, claimHashOf, termsFromJson } from "../core/aito.js";
import { jcs, sha256Hex } from "../core/canonical.js";
import { modelCost } from "../core/economics.js";
import { tallyModel, economicsWindow } from "../node/economics.js";
import {
  accountSteps,
  authorizationCalls,
  authorizationFor,
  authorizationFacts,
  authorizationPlan,
  bindPlan,
  freezeSeriesPlan,
  inferenceAvailable,
  inferenceScopeMissing,
  inferenceUrl,
  keyName,
  meterFor,
  meteredRequests,
  modelKey,
  outcomeOfStop,
  priceOf,
  recordAuthorization,
  recordRevocation,
  recordSeries,
  revocationPlan,
  scopeStep,
  seriesCalls,
  seriesFacts,
  seriesFor,
  seriesName,
  seriesPlan,
  seriesState,
  storeBoundSeries,
  weightsOf,
  type MeteredRequest,
} from "../node/inference.js";
import { modelAdapterFor } from "../node/model/adapters.js";
import { modelIdentity, publicModelName } from "../node/model/identity.js";
import { STUB_MODEL, StubAdapter } from "../node/model/stub.js";
import { MODEL_PROVIDERS, type ModelAdapter } from "../node/model/types.js";
import { ok, refused, type Gate } from "../node/policy.js";
import { derivedJobId, zJobId, zUint } from "./common.js";
import type { Node } from "../node/node.js";
import type { ActCapability, ActStep, ReadCapability } from "./types.js";

/**
 * ERC-8506 as capabilities (docs/inference.md). The reads are public: the cell's series, the owner's authorizations, the
 * requests its runner made and how each ended, and their reconciliation against the ledger. The owner issues a series and
 * authorizes the operator through the account; the operator binds a series the ledger holds for the account, and probes the
 * metering with one real request.
 */
const noWorld = (node: Parameters<typeof inferenceAvailable>[0]) => (inferenceAvailable(node) ? null : "this world has no ERC-8506 records registry and ledger (foga cell extend --covenants 8506 adds them where the chain has them)");

const zModel = {
  provider: z.enum(MODEL_PROVIDERS).optional().describe("the program's deterministic runner (stub) or the model the cell configured at an endpoint (endpoint); default: the runner's"),
  model: z.string().min(1).max(200).optional().describe("the model's public label (stub/foga-stub/1 for the drill, the configured model's label c-… for an endpoint); default: the configured one"),
};

/** The model an act is about, as the series name it: the drill by name, the configured endpoint model by its label (never its name). */
function modelOf(node: Parameters<typeof inferenceAvailable>[0] & { store: Node["store"] }, input: { provider?: string; model?: string }): { provider: string; model: string } {
  const provider = input.provider ?? node.config.runtime.model.provider;
  if (provider === "stub") return { provider, model: STUB_MODEL };
  const id = modelIdentity(node);
  if (!id.model) throw new Error("no model is configured at an endpoint for this cell: foga model --config <cfg>");
  if (input.model && input.model !== id.model) throw new Error(`the configured model's label is ${id.model}, not ${input.model}`);
  return { provider: "endpoint", model: id.model };
}

export const inference_status: ReadCapability = {
  name: "inference_status",
  title: "Inference metering status (ERC-8506)",
  description: "The series the cell meters its inference under (one per model: the account issues, owes the supply, holds the units and is the fulfiller of record, its operator acting through it), the owner's authorizations of the operator as the consumer with what is used under each, whether the runner's model is metered, and the requests so far by how they ended. A receipt of the deterministic runner deducts nothing: it proves the metering, not a model.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8506],
  input: z.object({}),
  output: z.object({ available: z.boolean(), meaning: z.string() }).passthrough(),
  async handler({ node }) {
    const meaning = "Each model request of the runner is one request on the home ledger: held before the call, its reported usage claimed and settled under the series' rule, or released when the usage was not reported (an unknown usage is never claimed as zero). Units the cell issued to itself measure what it consumed; they are no revenue.";
    const missing = noWorld(node);
    if (missing || !node.cell) return { available: false, meaning: missing ?? "the cell has not been born" };
    const k = node.kernel;
    const account = node.body.address;
    // the runner's model as the world may read it: the drill by name, an endpoint's model by its label
    const identity = modelIdentity(node);
    const runner = { provider: identity.provider, model: identity.model };
    const choice = runner.model ? meterFor(node, runner.provider, runner.model) : { meter: null, refuse: false, reason: "no model is configured at the cell's endpoint (foga model)" };
    const series = [];
    for (const s of seriesFacts(node)) {
      const id = BigInt(s.seriesId);
      const [available, held, consumed, issued] = await Promise.all([k.aito.availableOf(id, account), k.aito.heldBy(id, account), k.aito.consumedOf(id), k.aito.issuedOf(id)]);
      const a = authorizationFor(node, s.key);
      const used = a ? await k.aito.usedOf(a.authorizationId) : 0n;
      const revoked = a ? await k.aito.isRevoked(a.authorizationId) : false;
      // a public read names no model and shows no price (only whether one is declared); a series whose records an earlier
      // version wrote with a model's name in them has its records withheld
      const disclosed = s.provider === "stub" || s.provider === "endpoint";
      series.push({ model: publicModelName(s.provider, s.model, s.seriesId), seriesId: s.seriesId, supply: s.supply, acceptance: s.acceptance, weights: weightsOf(s), validUntil: s.terms.validUntil, issued: issued.toString(), available: available.toString(), held: held.toString(), consumed: consumed.toString(), priced: s.supply === "self" || priceOf(node, s.provider, s.model) !== null, authorization: a ? { authorizationId: a.authorizationId, consumer: a.authorization.consumer, cap: a.authorization.cap, used: used.toString(), validUntil: a.authorization.validUntil, revoked } : null, records: disclosed ? s.uris : null });
    }
    const requests = meteredRequests(node.store);
    const by = (phase: string) => requests.filter((r) => r.phase === phase).length;
    return {
      available: true,
      meaning,
      ledger: k.aito.ledgerAddress,
      records: k.aito.recordsAddress,
      // whether the cell's runner is metered is a fact about the cell (a series, an authorization of its operator), not about
      // the process that reads it: a read without the operator's key says so apart (2.1.0)
      runner: (() => {
        const keyless = !choice.meter && choice.refuse && /does not hold/.test(choice.reason);
        return { ...runner, metered: Boolean(choice.meter) || keyless, refused: choice.refuse && !keyless, reason: keyless ? `metered under the series of ${runner.provider}/${runner.model} with the operator's authorization; this read holds no operator key, so it cannot meter a request itself` : choice.reason, thisProcessCanMeter: Boolean(choice.meter) };
      })(),
      series,
      requests: { total: requests.length, settled: by("settled"), released: by("released"), open: requests.filter((r) => ["opened", "held", "called", "claimed"].includes(r.phase)).length, abandoned: by("abandoned"), last: requests.slice(-5).map(requestView) },
      documents: inferenceUrl(node, "receipts/"),
    };
  },
};

function requestView(r: MeteredRequest): Record<string, unknown> {
  return { requestId: r.requestId, label: r.label, model: publicModelName(r.provider, r.model, r.seriesId), phase: r.phase, outcome: r.outcome, usage: r.usage, reportedBy: r.reportedBy, held: r.maxAmount, deducted: r.settlement?.deducted ?? null, released: r.settlement?.released ?? r.release?.amount ?? null, receiptHash: r.settlement?.receiptHash ?? null, receipt: r.receipt?.uri ?? null, reason: r.release?.reason ?? r.error ?? null, openedAt: r.openedAt };
}

export const inference_series_issue: ActCapability = {
  name: "inference_series_issue",
  title: "Issue the cell's inference series (ERC-8506)",
  description: "The owner, through the account, issues the series a model's requests are metered under: the Unit, Grade, Source and Terms records anchored (the account stands behind them), the series created (the account issues it and owes the supply), the account registered as its fulfiller of record (its operator acts through it), the units issued to the account, and — when there is none — the operator authorized as the consumer. The program's deterministic runner (provider stub) gets the self-supply drill; another provider a relayed supply metered by the supplier's own report. What the chain holds is not sent again.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8506],
  input: z.object({ ...zModel, jobId: zJobId }),
  output: z.object({ model: z.string(), seriesId: z.string(), supply: z.string(), acceptance: z.string(), records: z.record(z.string(), z.string()), issued: z.string(), authorizationId: z.string().nullable(), steps: z.array(z.string()), scopeOpened: z.array(z.string()), txHashes: z.array(z.string()), jobId: z.string() }),
  async plan({ node }, input) {
    const missing = noWorld(node);
    if (missing) throw new Error(missing);
    const { provider, model } = modelOf(node, input);
    const k = node.kernel;
    const account = getAddress(node.body.address);
    const plan = await seriesPlan(node, provider, model);
    const state = await seriesState(k, account, plan);
    const calls = seriesCalls(k, account, plan, state);
    const known = seriesFor(node, provider, model);
    const fact = known && known.seriesId === plan.seriesId.toString() ? known : null;
    // the authorization in the same act when the series has none (it is the series of the plan, known once recorded)
    const auth = await authorizationPlan(node, fact ?? { key: plan.key, seriesId: plan.seriesId.toString(), terms: plan.terms });
    const authCalls = authorizationFor(node, plan.key) ? [] : authorizationCalls(k, auth);
    const all = [...calls, ...authCalls];
    const scope = all.length ? await inferenceScopeMissing(node) : { targets: [], selectors: [], names: [] };
    const gates: Gate[] = [];
    if (!all.length) gates.push(refused("policy", `the series for ${plan.key} is in place: ${plan.seriesId.toString().slice(0, 12)}…, ${state.issued} units issued, the account its fulfiller; ${auth.reason}`));
    else gates.push(ok("policy", `${all.map((c) => c.name).join(", ")} for ${plan.key} (${plan.design.supply === "self" ? "the cell's own supply" : "relayed from the cell's model endpoint"}, ${plan.design.acceptance})`));
    if (all.length) freezeSeriesPlan(node, plan);
    const steps: ActStep[] = [...(scope.targets.length ? [scopeStep(node, scope)] : []), ...accountSteps(all)];
    const names = steps.map((s) => s.name);
    const jobId = input.jobId ?? derivedJobId("inference-series", { account, key: plan.key, seriesId: plan.seriesId.toString(), steps: names });
    return {
      job: { id: jobId, kind: "inference-admin", input: { account, model: plan.key, seriesId: plan.seriesId.toString(), steps: names } },
      gates,
      valueWei: 0n,
      gasPerStep: 600_000n,
      steps,
      output: async (confirmed) => {
        const after = await seriesState(k, account, plan);
        const txs = confirmed.map((c) => c.txHash);
        const s = recordSeries(node, plan, after.issued, txs.filter((_, i) => steps[i]?.name.startsWith("aito.") && steps[i]?.name !== "aito.authorize" && steps[i]?.name !== "aito.revoke"));
        let authorizationId: string | null = authorizationFor(node, s.key)?.authorizationId ?? null;
        const ai = steps.findIndex((x) => x.name === "aito.authorize");
        if (ai >= 0) authorizationId = recordAuthorization(node, { ...auth, series: s }, confirmed[ai]?.txHash ?? null).authorizationId;
        return { model: s.key, seriesId: s.seriesId, supply: s.supply, acceptance: s.acceptance, records: s.uris, issued: s.issued, authorizationId, steps: names, scopeOpened: steps[0]?.name === "scope" ? scope.names : [], txHashes: txs, jobId };
      },
    };
  },
};

export const inference_authorize: ActCapability = {
  name: "inference_authorize",
  title: "Authorize the operator to consume (ERC-8506)",
  description: "The owner, through the account (the holder), authorizes the operator as the consumer of a series up to a ceiling for a period (inference.authorization): due when there is none, when the last one ended or was revoked, when what is left under its ceiling would not hold another request, or when the operator changed; a running one that is replaced is revoked in the same act. An authorization is a ceiling, not a reservation.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8506],
  input: z.object({ ...zModel, force: z.coerce.boolean().default(false).describe("renew even when the authorization in force has room"), jobId: zJobId }),
  output: z.object({ model: z.string(), authorizationId: z.string(), consumer: z.string(), cap: z.string(), validUntil: z.number(), revoked: z.string().nullable(), txHashes: z.array(z.string()), jobId: z.string() }),
  async plan({ node }, input) {
    const missing = noWorld(node);
    if (missing) throw new Error(missing);
    const { provider, model } = modelOf(node, input);
    const series = seriesFor(node, provider, model);
    if (!series) throw new Error(`the cell holds no series for ${modelKey(provider, model)} (foga inference issue)`);
    const plan = await authorizationPlan(node, series, { force: input.force });
    const calls = authorizationCalls(node.kernel, plan);
    const scope = calls.length ? await inferenceScopeMissing(node) : { targets: [], selectors: [], names: [] };
    const gates: Gate[] = [plan.due ? ok("policy", `${plan.reason}: authorize ${plan.authorization.cap} units until ${plan.authorization.validUntil}${plan.replaces ? `, revoking ${plan.replaces.authorizationId.slice(0, 10)}…` : ""}`) : refused("policy", plan.reason)];
    const steps: ActStep[] = [...(scope.targets.length ? [scopeStep(node, scope)] : []), ...accountSteps(calls)];
    const jobId = input.jobId ?? derivedJobId("inference-authorize", { key: series.key, authorizationId: plan.authorizationId });
    return {
      job: { id: jobId, kind: "inference-admin", input: { model: series.key, authorizationId: plan.authorizationId } },
      gates,
      valueWei: 0n,
      gasPerStep: 300_000n,
      steps,
      output: (confirmed) => {
        const ai = steps.findIndex((x) => x.name === "aito.authorize");
        const f = recordAuthorization(node, plan, ai >= 0 ? (confirmed[ai]?.txHash ?? null) : null);
        return { model: series.key, authorizationId: f.authorizationId, consumer: f.authorization.consumer, cap: f.authorization.cap, validUntil: f.authorization.validUntil, revoked: f.replaces, txHashes: confirmed.map((c) => c.txHash), jobId };
      },
    };
  },
};

export const inference_bind: ActCapability = {
  name: "inference_bind",
  title: "Bind a series to a model (ERC-8506)",
  description: "Bind a series the ledger holds for the account to a model the runner calls, and find the owner's authorization of the operator for it from the ledger's records: a series the account issued under another store, or one another issuer gave the account. The node meters only what it can hold and claim itself, so the operator must be a registered fulfiller. Sends nothing.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8506],
  input: z.object({ seriesId: zUint.describe("the series id (decimal)"), ...zModel, jobId: zJobId }),
  output: z.object({ model: z.string(), seriesId: z.string(), origin: z.string(), authorizationId: z.string().nullable(), jobId: z.string() }),
  async plan({ node }, input) {
    const missing = noWorld(node);
    if (missing) throw new Error(missing);
    const { provider, model } = modelOf(node, input);
    const k = node.kernel;
    const { problems, fact } = await bindPlan(node, { seriesId: BigInt(input.seriesId), provider, model });
    const gates: Gate[] = problems.length || !fact ? [refused("input", problems.join("; "))] : [ok("policy", `series ${input.seriesId.slice(0, 12)}… for ${modelKey(provider, model)} (${fact.origin === "issued" ? "the account's own" : "another issuer's"})`)];
    const jobId = input.jobId ?? derivedJobId("inference-bind", { seriesId: input.seriesId, key: modelKey(provider, model) });
    return {
      job: { id: jobId, kind: "inference-admin", input: { bind: input.seriesId, model: modelKey(provider, model) } },
      gates,
      valueWei: 0n,
      steps: [],
      output: async () => {
        if (!fact) throw new Error("nothing to bind");
        storeBoundSeries(node, fact);
        // the owner's authorizations of the operator for this series, from the ledger's records (the latest in force wins)
        const account = getAddress(node.body.address);
        const operator = getAddress(node.config.identity.operator);
        const ledger = k.aito.ledger();
        const logs = await ledger.queryFilter(ledger.filters.Authorized(null, account, operator), 0);
        const now = await node.now();
        let found: string | null = null;
        for (const l of [...logs].reverse()) {
          const a = (l as unknown as { args: Record<string, unknown> }).args;
          if (BigInt(a.seriesId as bigint) !== BigInt(input.seriesId)) continue;
          const id = String(a.authorizationId);
          if (await k.aito.isRevoked(id)) continue;
          if (Number(a.validUntil) < now) continue;
          const authorization = { holder: account, consumer: operator, seriesId: BigInt(input.seriesId), cap: BigInt(a.cap as bigint), validAfter: Number(a.validAfter), validUntil: Number(a.validUntil), scope: String(a.scope), nonce: BigInt(a.nonce as bigint) };
          if (!authorizationFacts(node).some((x) => x.authorizationId === id)) recordAuthorization(node, { series: fact, authorization, authorizationId: id, replaces: null, due: false, reason: "found on the ledger" }, l.transactionHash);
          found = id;
          break;
        }
        node.store.journal("aito-bound", { seriesId: input.seriesId, model: fact.key, origin: fact.origin, authorizationId: found });
        return { model: fact.key, seriesId: fact.seriesId, origin: fact.origin, authorizationId: found, jobId };
      },
    };
  },
};

export const inference_report: ReadCapability = {
  name: "inference_report",
  title: "Inference consumption and its reconciliation (ERC-8506)",
  description: "The requests of the window per model — receipts, units deducted, the usage reported, requests released because no usage was reported or the node stopped, provider errors — the cost at the declared price, and each settled request reconciled against the ledger: settled once, its claim hash recomputed from the kept usage and evidence, its deduction the series' schedule, its receipt hash one the ledger recorded; and each authorization's use within its ceiling.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8506],
  input: z.object({ limit: z.coerce.number().int().min(0).max(200).default(20).describe("how many of the latest settled requests to reconcile against the ledger") }),
  output: z.object({ available: z.boolean() }).passthrough(),
  async handler({ node }, input) {
    if (noWorld(node) || !node.cell) return { available: false, reason: noWorld(node) ?? "the cell has not been born" };
    const k = node.kernel;
    const window = await economicsWindow(node);
    const sinceIso = new Date(window.from * 1000).toISOString();
    const all = meteredRequests(node.store);
    const inWindow = all.filter((r) => r.openedAt >= sinceIso);
    const rates = node.config.economics.rates;
    // each series by its public name; the price stays the cell's own (what it cost is shown, never what it pays per token)
    const models = seriesFacts(node).map((s) => {
      const t = tallyModel(inWindow, s, priceOf(node, s.provider, s.model));
      const { price, key: _key, provider: _provider, model: _model, ...rest } = t;
      return { model: seriesName(s), ...rest, priced: price !== null || s.provider === "stub", weights: weightsOf(s), cost: modelCost(t, rates) };
    });
    // reconciliation of the latest settled requests against the ledger
    const settled = all.filter((r) => r.phase === "settled").slice(-input.limit);
    const reconciled = [];
    for (const r of settled) {
      const record = await k.aito.requestOf(r.requestKey);
      const s = seriesFacts(node).find((x) => x.key === r.seriesKey);
      const usage = (r.usage ?? ["0", "0"]).map((u) => BigInt(u));
      const outcome = OUTCOME[r.outcome ?? "completed"];
      const claimHash = r.evidenceRoot ? claimHashOf(r.requestKey, usage, outcome, r.evidenceRoot) : null;
      const schedule = s ? chargeOf(termsFromJson(s.terms), usage, outcome) : null;
      const isReceipt = r.settlement ? await k.aito.isReceipt(r.settlement.receiptHash) : false;
      const checks = {
        settledOnce: record.stateName === "Settled" && all.filter((x) => x.requestKey === r.requestKey).length === 1,
        claimHash: claimHash !== null && claimHash === record.claimHash,
        deduction: schedule !== null && BigInt(r.settlement?.deducted ?? "-1") === (schedule > record.held ? record.held : schedule) && record.deducted === BigInt(r.settlement?.deducted ?? "-1"),
        receipt: isReceipt && record.receiptHash === r.settlement?.receiptHash,
      };
      reconciled.push({ requestId: r.requestId, model: keyName(r.seriesKey, r.seriesId), usage: r.usage, reportedBy: r.reportedBy, outcome: r.outcome, held: record.held.toString(), deducted: record.deducted.toString(), receiptHash: record.receiptHash, ok: Object.values(checks).every(Boolean), checks });
    }
    const authorizations = [];
    for (const a of authorizationFacts(node)) {
      const used = await k.aito.usedOf(a.authorizationId);
      authorizations.push({ model: keyName(a.seriesKey, a.authorization.seriesId), authorizationId: a.authorizationId, cap: a.authorization.cap, used: used.toString(), withinCeiling: used <= BigInt(a.authorization.cap), validUntil: a.authorization.validUntil, revoked: await k.aito.isRevoked(a.authorizationId) });
    }
    const keys = all.map((r) => r.requestKey);
    return {
      available: true,
      window: { ...window, fromIso: sinceIso },
      models,
      unreported: inWindow.filter((r) => r.phase === "released").map((r) => ({ requestId: r.requestId, model: keyName(r.seriesKey, r.seriesId), reason: r.release?.reason ?? r.error })),
      reconciled,
      reconciledOk: reconciled.every((x) => x.ok),
      authorizations,
      oncePerRequest: new Set(keys).size === keys.length,
      note: "A usage not reported is released, never claimed as zero: its cost is unknown. A provider error is claimed and settled at zero by the terms. Units the cell issued to itself are no revenue. Which model a series stands for is the cell's own: an endpoint's model goes by its label, and its price is not shown.",
    };
  },
};

export const inference_revoke: ActCapability = {
  name: "inference_revoke",
  title: "Revoke the operator's authorization under a series (ERC-8506)",
  description: "The owner, through the account (the holder), revokes the authorization in force under a series (2.1.1): the operator can hold no further request under it, and the runner and the probe refuse that model until the owner authorizes again (inference_authorize). The series, its records and its units stay on the ledger as they are. The series is the cell's model's (provider), or any series the cell holds by its id (seriesId) — one for a model it no longer uses included. Refused when no authorization is in force, or while a request under the series is open (the node settles or releases it first).",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8506],
  input: z.object({ ...zModel, seriesId: zUint.optional().describe("a series the cell holds, by its id (decimal); instead of the model"), jobId: zJobId }),
  output: z.object({ model: z.string(), authorizationId: z.string(), revoked: z.boolean(), txHashes: z.array(z.string()), jobId: z.string() }),
  async plan({ node }, input) {
    const missing = noWorld(node);
    if (missing) throw new Error(missing);
    let series;
    if (input.seriesId !== undefined) {
      series = seriesFacts(node).find((s) => s.seriesId === input.seriesId) ?? null;
      if (!series) throw new Error(`the cell holds no series ${input.seriesId.slice(0, 12)}… (foga inference status lists the series it holds)`);
    } else {
      const { provider, model } = modelOf(node, input);
      series = seriesFor(node, provider, model);
      if (!series) throw new Error(`the cell holds no series for ${modelKey(provider, model)}`);
    }
    const shown = seriesName(series);
    const plan = await revocationPlan(node, series);
    const call = plan.due && plan.authorization ? { name: "aito.revoke", target: node.kernel.aito.ledgerAddress, data: node.kernel.aito.encodeRevoke(plan.authorization), label: `revoke(${plan.authorizationId!.slice(0, 10)}…)` } : null;
    const scope = call ? await inferenceScopeMissing(node) : { targets: [], selectors: [], names: [] };
    const gates: Gate[] = [plan.due ? ok("policy", plan.reason) : refused("policy", plan.reason)];
    const steps: ActStep[] = [...(scope.targets.length ? [scopeStep(node, scope)] : []), ...(call ? accountSteps([call]) : [])];
    const jobId = input.jobId ?? derivedJobId("inference-revoke", { key: series.key, authorizationId: plan.authorizationId });
    return {
      job: { id: jobId, kind: "inference-admin", input: { model: shown, revoke: plan.authorizationId } },
      gates,
      valueWei: 0n,
      gasPerStep: 200_000n,
      steps,
      output: (confirmed) => {
        if (!confirmed.length) return { model: shown, authorizationId: plan.authorizationId ?? "", revoked: false, txHashes: [], jobId };
        const ri = steps.findIndex((x) => x.name === "aito.revoke");
        recordRevocation(node, plan.authorizationId!, ri >= 0 ? (confirmed[ri]?.txHash ?? null) : null);
        return { model: shown, authorizationId: plan.authorizationId!, revoked: true, txHashes: confirmed.map((c) => c.txHash), jobId };
      },
    };
  },
};

/** The adapter a probe calls: the program's deterministic runner, or the model the cell configured at its endpoint (its key on this machine). */
export function probeAdapter(node: { loaded: Node["loaded"] }, provider: string): ModelAdapter {
  return provider === "stub" ? new StubAdapter() : modelAdapterFor(node.loaded, { provider: "endpoint" });
}

export const PROBE_PROMPT = { system: "You are the inference probe of a FOGA cell: the cell meters this request on chain. Answer in one word.", text: "Reply with the single word: ready." };

export const inference_probe: ActCapability = {
  name: "inference_probe",
  title: "Probe the metering with one model request (ERC-8506)",
  description: "One real request to a model, metered end to end: held under the model's series before the call, the model called with a fixed one-line prompt and no tools, the usage the supplier reported claimed and settled (or the request released when no usage was reported), the receipt kept, and the request reconciled against the ledger and priced at the declared price. With the deterministic runner it is the drill: a receipt that deducts nothing.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8506],
  input: z.object({ ...zModel, jobId: zJobId }),
  output: z.object({ model: z.string(), requestId: z.string(), phase: z.string(), outcome: z.string().nullable(), usage: z.array(z.string()).nullable(), reportedBy: z.string().nullable(), held: z.string(), deducted: z.string(), released: z.string(), receiptHash: z.string().nullable(), receipt: z.string().nullable(), reconciliation: z.unknown(), cost: z.unknown(), answer: z.string().nullable(), jobId: z.string() }),
  async plan({ node, mode }, input) {
    const missing = noWorld(node);
    if (missing) throw new Error(missing);
    const { provider, model } = modelOf(node, input);
    const choice = meterFor(node, provider, model);
    const gates: Gate[] = [];
    if (!choice.meter) gates.push(refused("policy", choice.refuse ? choice.reason : `${choice.reason}: a probe proves the metering of a cell that meters`));
    else gates.push(ok("policy", choice.reason));
    let adapter: ModelAdapter | null = null;
    if (choice.meter && mode === "act") {
      try {
        adapter = probeAdapter(node, provider);
      } catch (e) {
        gates.push(refused("input", (e as Error).message));
      }
    }
    const at = new Date().toISOString();
    const jobId = input.jobId ?? derivedJobId("inference-probe", { key: modelKey(provider, model), at });
    return {
      job: { id: jobId, kind: "inference-probe", input: { model: modelKey(provider, model), at } },
      gates,
      valueWei: 0n,
      steps: [],
      work: async () => {
        const meter = choice.meter!;
        const request = { system: PROBE_PROMPT.system, messages: [{ role: "user" as const, content: [{ type: "text" as const, text: PROBE_PROMPT.text }] }], tools: [] };
        const opened = await meter.open(`probe:${at}`, { promptHash: sha256Hex(jcs(request)) });
        if (!opened.ok) throw new Error(`the request was not held, so the model was not called: ${opened.reason}`);
        let res: Awaited<ReturnType<ModelAdapter["propose"]>>;
        try {
          res = await adapter!.propose(request);
        } catch (e) {
          // the call failed: claimed as a provider error, which the terms charge nothing for
          const closed = await meter.close(opened.request, { usage: null, reportedBy: provider === "stub" ? "self" : "supplier", outcome: "provider-error", error: (e as Error).message });
          return { closed, answer: null };
        }
        const answer = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join(" ").trim().slice(0, 200) || null;
        const closed = await meter.close(opened.request, { usage: res.usage ?? null, reportedBy: provider === "stub" ? "self" : "supplier", outcome: outcomeOfStop(res.stopReason), responseHash: sha256Hex(jcs(res.content)), stopReason: res.stopReason });
        return { closed, answer };
      },
      output: async (_confirmed, work) => {
        if (mode !== "act" || !work) return { model: modelKey(provider, model), requestId: "", phase: "simulated", outcome: null, usage: null, reportedBy: null, held: "0", deducted: "0", released: "0", receiptHash: null, receipt: null, reconciliation: null, cost: null, answer: null, jobId };
        const { closed: r, answer } = work as { closed: MeteredRequest; answer: string | null };
        const k = node.kernel;
        const record = await k.aito.requestOf(r.requestKey);
        const s = seriesFor(node, provider, model)!;
        const usage = (r.usage ?? ["0", "0"]).map((u) => BigInt(u));
        let reconciliation: Record<string, unknown> = { state: record.stateName };
        if (r.phase === "settled") {
          const receipt = r.claim ? await k.world.provider.getTransactionReceipt(r.claim.txHash) : null;
          const claimed = receipt ? k.aito.claimFromReceipt(receipt) : null;
          const schedule = chargeOf(termsFromJson(s.terms), usage, OUTCOME[r.outcome ?? "completed"]);
          reconciliation = {
            state: record.stateName,
            usageReported: r.reportedBy ? { input: r.usage![0], output: r.usage![1], by: r.reportedBy } : null,
            usageOnChain: claimed ? { input: claimed.usage[0]?.toString(), output: claimed.usage[1]?.toString() } : null,
            usageMatches: claimed ? claimed.usage.map(String).join("/") === (r.usage ?? []).join("/") : false,
            deductedOnChain: record.deducted.toString(),
            deductedBySchedule: (schedule > record.held ? record.held : schedule).toString(),
            deductionMatches: record.deducted === (schedule > record.held ? record.held : schedule),
            isReceipt: r.settlement ? await k.aito.isReceipt(r.settlement.receiptHash) : false,
          };
        }
        const t = tallyModel([r], s, priceOf(node, provider, model));
        const cost = modelCost(t, node.config.economics.rates);
        return { model: s.key, requestId: r.requestId, phase: r.phase, outcome: r.outcome, usage: r.usage, reportedBy: r.reportedBy, held: r.maxAmount, deducted: r.settlement?.deducted ?? "0", released: r.settlement?.released ?? r.release?.amount ?? "0", receiptHash: r.settlement?.receiptHash ?? null, receipt: r.receipt?.uri ?? null, reconciliation, cost, answer, jobId };
      },
    };
  },
};

export const INFERENCE_CAPABILITIES = [inference_status, inference_report, inference_series_issue, inference_authorize, inference_revoke, inference_bind, inference_probe];
