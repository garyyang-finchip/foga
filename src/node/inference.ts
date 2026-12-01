import { basename, dirname, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { ZeroHash, getAddress } from "ethers";
import {
  ACCEPTANCE_NAMES,
  AITO_TYPES,
  OUTCOME,
  authorizationIdOf,
  cellRequestIdOf,
  recordIdOf,
  receiptRecord,
  requestKeyOf,
  requestValue,
  seriesIdOf,
  seriesRecords,
  seriesTermsOf,
  termsFromJson,
  termsToJson,
  weightOf,
  weightText,
  type AcceptanceName,
  type Authorization,
  type ConsumptionRequest,
  type OutcomeName,
  type RecordKindName,
  type SeriesDesign,
  type SeriesRecords,
  type SeriesTermsJson,
  type SupplyMode,
} from "../core/aito.js";
import { jcs, keccakUtf8, sha256Hex } from "../core/canonical.js";
import { mergeScope, operatorScope, ownerExecuteScope } from "../genesis/operator-scope.js";
import type { Kernel } from "../kernel/kernel.js";
import { OperationPending, type Confirmed } from "../kernel/tx.js";
import type { ActStep } from "../tools/types.js";
import { ensureDir, writeJson } from "../util/fs.js";
import { PACKAGE_NAME } from "../util/version.js";
import { configPath } from "./config.js";
import { modelIdentity, publicModelName } from "./model/identity.js";
import type { Node } from "./node.js";
import { ROLE } from "./node.js";
import { budgetGate } from "./policy.js";

/**
 * ERC-8506 in the node (docs/inference.md): the cell meters the inference its runner consumes. The owner issues a series
 * through the account for each model the runner calls — the account is the issuer, the party responsible for the supply, the
 * holder and the fulfiller of record — and authorizes the operator's key, as the consumer, up to a ceiling for a period.
 * Each logical model request of the runner is then one request on the home ledger: its id and the authorization are kept
 * before anything is sent, the consumer signs the request (an externally owned account's signature: the account's own
 * ERC-1271 is not involved), the account places the hold (its operator, through it, inside its allow-list: the operator's
 * key sends nothing anywhere but to the account), the model is called only once the hold is mined, the usage is claimed
 * with a commitment to its evidence, and the claim is settled
 * as the series' acceptance rule says (the consumer accepts by signature; anyone finalizes after the window; a
 * provider-metered claim settles as it is made). A request whose usage was not reported is released, nothing deducted —
 * an unknown usage is never claimed as zero. A node that stopped in the middle resumes every request from its store:
 * held and never called, or called and not reported, is released; called and reported is claimed and settled; claimed is
 * settled. A request is settled once: its key is used once on the ledger and its operations once in the store.
 *
 * The deterministic runner (provider stub) is the self-supply drill: a hold of a positive amount, a claim of zero usage,
 * a settlement deducting nothing — a receipt that proves the pipeline and nothing about a model. A model the cell reaches
 * at an endpoint (provider endpoint) is a relayed supply, metered by the endpoint's own usage report; its price, declared
 * by the owner, turns the usage into the cost the economics report carries. Which model it is stays the cell's own: the
 * series, its records and its receipts name it by an opaque label and a commitment (`model/identity.ts`).
 */
export const INFERENCE_FACTS = { series: "aito.series", authorizations: "aito.authorizations", plan: "aito.plan" } as const;
export const INFERENCE_JOB = "inference";
const requestFact = (requestId: string) => `aito.request.${requestId}`;

export interface SeriesFact {
  /** `<provider>/<model>`: the model the series is for. */
  key: string;
  provider: string;
  model: string;
  supply: SupplyMode;
  seriesId: string;
  terms: SeriesTermsJson;
  acceptance: AcceptanceName;
  records: { unit: string; grade: string; source: string; terms: string };
  uris: { unit: string; grade: string; source: string; terms: string };
  basisRef: string;
  fulfiller: string;
  issued: string;
  createdAt: number;
  txHashes: string[];
  /** How the node came to know it: issued by this node, or bound (inference_bind) from the ledger. */
  origin: "issued" | "bound";
}

export interface AuthorizationJson {
  holder: string;
  consumer: string;
  seriesId: string;
  cap: string;
  validAfter: number;
  validUntil: number;
  scope: string;
  nonce: string;
}

export interface AuthorizationFact {
  seriesKey: string;
  authorization: AuthorizationJson;
  authorizationId: string;
  txHash: string | null;
  /** The authorization this one replaced (revoked in the same act, when it was still running). */
  replaces: string | null;
  /** Revoked by the owner on its own (`inference_revoke`, 2.1.1): the transaction and when; the ledger is the authority. */
  revoked?: { txHash: string | null; at: string };
}

export const authorizationOf = (a: AuthorizationJson): Authorization => ({ holder: a.holder, consumer: a.consumer, seriesId: BigInt(a.seriesId), cap: BigInt(a.cap), validAfter: a.validAfter, validUntil: a.validUntil, scope: a.scope, nonce: BigInt(a.nonce) });
export const authorizationJson = (a: Authorization): AuthorizationJson => ({ holder: getAddress(a.holder), consumer: getAddress(a.consumer), seriesId: a.seriesId.toString(), cap: a.cap.toString(), validAfter: a.validAfter, validUntil: a.validUntil, scope: a.scope, nonce: a.nonce.toString() });

export const modelKey = (provider: string, model: string) => `${provider}/${model}`;

/** Whether a provider's name may appear in a record: the drill and an endpoint (whose model goes by its label) only. */
const disclosed = (provider: string): boolean => provider === "stub" || provider === "endpoint";

/** A series as anything public names it: the drill and an endpoint's label as they are, a series of an earlier version's naming withheld. */
export const seriesName = (s: { provider: string; model: string; seriesId: string }): string => publicModelName(s.provider, s.model, s.seriesId);

/** The same from a series key (`provider/model`) and its id. */
export function keyName(key: string, seriesId: string): string {
  const i = key.indexOf("/");
  return publicModelName(i > 0 ? key.slice(0, i) : key, i > 0 ? key.slice(i + 1) : "", seriesId);
}
/** The program's deterministic runner is the cell's own supply; any other provider is a supplier the node relays. */
export const supplyOf = (provider: string): SupplyMode => (provider === "stub" ? "self" : "relay");
export const defaultAcceptance = (supply: SupplyMode): AcceptanceName => (supply === "self" ? "optimistic" : "provider-metered");

export function inferenceAvailable(node: Node): boolean {
  return node.kernel.aito.available;
}

export function seriesFacts(node: { store: Node["store"] }): SeriesFact[] {
  return node.store.getFact<SeriesFact[]>(INFERENCE_FACTS.series) ?? [];
}

export function seriesFor(node: { store: Node["store"] }, provider: string, model: string): SeriesFact | null {
  return seriesFacts(node).find((s) => s.key === modelKey(provider, model)) ?? null;
}

export function authorizationFacts(node: { store: Node["store"] }): AuthorizationFact[] {
  return node.store.getFact<AuthorizationFact[]>(INFERENCE_FACTS.authorizations) ?? [];
}

/** The latest authorization the owner gave for a series (the one the meter uses). */
export function authorizationFor(node: { store: Node["store"] }, seriesKey: string): AuthorizationFact | null {
  return authorizationFacts(node).filter((a) => a.seriesKey === seriesKey).at(-1) ?? null;
}

// ------------------------------------------------------------------------------------------------ documents

export function inferenceDir(node: Node): string {
  return configPath(node.loaded, node.config.inference.dir);
}

export function inferenceUrl(node: Node, rel: string): string | null {
  const base = node.config.runtime.http.publicUrl;
  return base ? `${base.replace(/\/+$/, "")}/documents/inference/${rel}` : null;
}

/** The file behind `/documents/inference/<rel>`: a record, an evidence document or a receipt, by its id. */
export function publicInferenceFile(node: Node, rel: string): string | null {
  const parts = rel.split("/").filter(Boolean);
  if (parts.length === 2 && ["records", "evidence", "receipts"].includes(parts[0]) && /^0x[0-9a-f]{64}\.json$/.test(basename(parts[1]))) {
    if (withheldInference(node, parts[0], basename(parts[1]).slice(0, -5))) return null;
    return join(inferenceDir(node), parts[0], basename(parts[1]));
  }
  return null;
}

/**
 * The names an earlier version wrote into documents for a series of a named model — its key, its provider and its model —
 * as the cell's own store keeps them (2.1.1). Nothing here knows a name: they come from the series the cell holds.
 */
export function withheldNames(node: { store: Node["store"] }): string[] {
  const names = seriesFacts(node)
    .filter((s) => !disclosed(s.provider))
    .flatMap((s) => [s.key, s.provider, s.model])
    .filter((n) => typeof n === "string" && n.length >= 3);
  return [...new Set(names)];
}

/** Whether a document's text carries one of those names: such a document is not served (it is kept on the node's disk). */
export function namesWithheld(node: { store: Node["store"] }, text: string): boolean {
  return withheldNames(node).some((n) => text.includes(n));
}

/**
 * Whether a document belongs to a series whose records an earlier version wrote with a model's name in them (2.1.1): its
 * records, and the evidence and receipts of requests under it, are not served. The ledger keeps their ids; their text
 * stays on the node's disk.
 */
export function withheldInference(node: { store: Node["store"] }, dir: string, id: string): boolean {
  const named = seriesFacts(node).filter((s) => !disclosed(s.provider));
  if (!named.length) return false;
  if (dir === "records") return named.some((s) => Object.values(s.records).includes(id));
  const keys = new Set(named.map((s) => s.key));
  return meteredRequests(node.store).some((r) => keys.has(r.seriesKey) && (r.evidenceRoot === id || r.settlement?.receiptHash === id));
}

/**
 * Keep a document where the node serves it; its locator. Without a public URL the locator is a URN naming the document by
 * its id: the ledger and the records registry keep the locator in storage, so a document is never put on chain whole.
 */
export function keepInference(node: Node, dir: "records" | "evidence" | "receipts", id: string, doc: unknown): string {
  const file = join(inferenceDir(node), dir, `${id}.json`);
  ensureDir(dirname(file));
  writeJson(file, doc);
  return inferenceUrl(node, `${dir}/${id}.json`) ?? `urn:foga:aito:${dir}:${id}`;
}

export function readInference<T = unknown>(node: Node, dir: "records" | "evidence" | "receipts", id: string): T | null {
  const file = join(inferenceDir(node), dir, `${id}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null;
}

// ------------------------------------------------------------------------------------------------ the series (the owner's acts)

export interface SeriesDesignJson extends Omit<SeriesDesign, "cap" | "weights"> {
  cap: string;
  weights: { input: string; output: string };
}

export interface SeriesPlan {
  key: string;
  design: SeriesDesignJson;
  records: SeriesRecords;
  terms: SeriesTermsJson;
  seriesId: bigint;
  uris: { unit: string; grade: string; source: string; terms: string };
  issue: bigint;
}

const designOf = (d: SeriesDesignJson): SeriesDesign => ({ ...d, cap: BigInt(d.cap), weights: { input: BigInt(d.weights.input), output: BigInt(d.weights.output) } });
/** The commitment a relayed series carries: the configured model's, when the series is for it (its label is the commitment's start). */
function identityFor(node: Node, provider: string, model: string): string {
  const id = modelIdentity(node);
  if (provider !== "endpoint" || id.model !== model || !id.commitment) throw new Error(`no configured model has the label ${model}: a relayed series is issued for the model this cell is configured with (foga model)`);
  return id.commitment;
}

/**
 * The series the cell would issue for a model: the design fixed the first time it is planned (its start is the chain's
 * clock then), so a resumed act issues the very series it began; the records kept where the node serves them.
 */
export async function seriesPlan(node: Node, provider: string, model: string): Promise<SeriesPlan> {
  const key = modelKey(provider, model);
  const cfg = node.config.inference;
  const frozen = node.store.getFact<Record<string, SeriesDesignJson>>(INFERENCE_FACTS.plan)?.[key];
  let design: SeriesDesignJson;
  if (frozen) design = frozen;
  else {
    const supply = supplyOf(provider);
    const validFrom = await node.now();
    design = {
      chainId: node.chainId,
      account: getAddress(node.body.address),
      fulfiller: getAddress(node.body.address),
      provider,
      model,
      supply,
      acceptance: cfg.series.acceptance ?? defaultAcceptance(supply),
      objectionWindow: cfg.series.objectionWindowSeconds,
      maxHoldDuration: cfg.series.maxHoldSeconds,
      validFrom,
      validUntil: validFrom + cfg.series.validityDays * 86_400,
      cap: cfg.series.cap,
      weights: { input: weightOf(cfg.series.weights.input).toString(), output: weightOf(cfg.series.weights.output).toString() },
      program: PACKAGE_NAME,
      // a relayed series carries the commitment to the model, never its name (the label in `model` is the commitment's start)
      ...(supply === "relay" ? { identity: identityFor(node, provider, model) } : {}),
    };
  }
  const records = seriesRecords(designOf(design));
  const terms = seriesTermsOf(designOf(design), records);
  const uris = {
    unit: keepInference(node, "records", records.ids.unit, records.unit),
    grade: keepInference(node, "records", records.ids.grade, records.grade),
    source: keepInference(node, "records", records.ids.source, records.source),
    terms: keepInference(node, "records", records.ids.terms, records.terms),
  };
  const issue = BigInt(cfg.series.issue) > BigInt(design.cap) ? BigInt(design.cap) : BigInt(cfg.series.issue);
  return { key, design, records, terms: termsToJson(terms), seriesId: seriesIdOf(terms), uris, issue };
}

export function freezeSeriesPlan(node: { store: Node["store"] }, plan: SeriesPlan): void {
  const all = node.store.getFact<Record<string, SeriesDesignJson>>(INFERENCE_FACTS.plan) ?? {};
  if (!all[plan.key]) node.store.setFact(INFERENCE_FACTS.plan, { ...all, [plan.key]: plan.design });
}

export interface SeriesState {
  anchored: Record<"unit" | "grade" | "source" | "terms", boolean>;
  created: boolean;
  fulfiller: boolean;
  issued: bigint;
  available: bigint;
}

export async function seriesState(k: Kernel, account: string, plan: Pick<SeriesPlan, "records" | "seriesId">): Promise<SeriesState> {
  const a = k.aito;
  const [unit, grade, source, terms, series] = await Promise.all([a.recordOf(account, plan.records.ids.unit), a.recordOf(account, plan.records.ids.grade), a.recordOf(account, plan.records.ids.source), a.recordOf(account, plan.records.ids.terms), a.seriesOf(plan.seriesId)]);
  const created = series !== null;
  // the account is the fulfiller of record: its operator places the holds and the claims through it
  const [fulfiller, issued, available] = created ? await Promise.all([a.isFulfiller(plan.seriesId, account), a.issuedOf(plan.seriesId), a.availableOf(plan.seriesId, account)]) : [false, 0n, 0n];
  return { anchored: { unit: unit.anchoredAt > 0, grade: grade.anchoredAt > 0, source: source.anchoredAt > 0, terms: terms.anchoredAt > 0 }, created, fulfiller, issued, available };
}

/** One call through the account: what the owner's act sends (the catalog's steps and the genesis use the same list). */
export interface AccountCall {
  name: string;
  target: string;
  data: string;
  label: string;
}

/** The owner's calls through the account that bring the series to where the plan says, skipping what the chain holds. */
export function seriesCalls(k: Kernel, account: string, plan: Pick<SeriesPlan, "records" | "seriesId" | "terms" | "uris" | "issue">, state: SeriesState): AccountCall[] {
  const a = k.aito;
  const calls: AccountCall[] = [];
  for (const kind of ["unit", "grade", "source", "terms"] as const) {
    if (!state.anchored[kind]) calls.push({ name: `aito.anchor.${kind}`, target: a.recordsAddress, data: a.encodeAnchor(plan.records.ids[kind], kind as RecordKindName, plan.uris[kind]), label: `anchor(${kind} ${plan.records.ids[kind].slice(0, 10)}…)` });
  }
  if (!state.created) calls.push({ name: "aito.series", target: a.ledgerAddress, data: a.encodeCreateSeries(termsFromJson(plan.terms), plan.uris.terms), label: `createSeries(${plan.seriesId.toString().slice(0, 12)}…)` });
  if (!state.fulfiller) calls.push({ name: "aito.fulfiller", target: a.ledgerAddress, data: a.encodeSetFulfiller(plan.seriesId, account, true), label: "setFulfiller(the account, true)" });
  if (state.issued === 0n && plan.issue > 0n) calls.push({ name: "aito.issue", target: a.ledgerAddress, data: a.encodeIssue(plan.seriesId, account, plan.issue, plan.records.basisRef), label: `issue(${plan.issue} units to the account)` });
  return calls;
}

export function recordSeries(node: { store: Node["store"] }, plan: SeriesPlan, issued: bigint, txHashes: string[], origin: SeriesFact["origin"] = "issued"): SeriesFact {
  const facts = seriesFacts(node).filter((s) => s.key !== plan.key);
  const before = seriesFacts(node).find((s) => s.key === plan.key);
  const fact: SeriesFact = {
    key: plan.key,
    provider: plan.design.provider,
    model: plan.design.model,
    supply: plan.design.supply,
    seriesId: plan.seriesId.toString(),
    terms: plan.terms,
    acceptance: plan.design.acceptance,
    records: plan.records.ids,
    uris: plan.uris,
    basisRef: plan.records.basisRef,
    fulfiller: getAddress(plan.design.fulfiller),
    issued: issued.toString(),
    createdAt: plan.design.validFrom,
    txHashes: [...(before?.seriesId === plan.seriesId.toString() ? before.txHashes : []), ...txHashes],
    origin,
  };
  node.store.setFact(INFERENCE_FACTS.series, [...facts, fact]);
  return fact;
}

/**
 * The pairs the owner opens with the series: the operator's `inference` group (the hold, the claim, the acceptance, the
 * finalization and the release through the account), and for a one-key cell of an account before revision 3 the owner's own
 * calls through the account (the records, the series, the fulfiller, the issue, the authorization).
 */
export async function inferenceScopeMissing(node: Node): Promise<{ targets: string[]; selectors: string[]; names: string[] }> {
  const out = { targets: [] as string[], selectors: [] as string[], names: [] as string[] };
  const oneKeyBefore3 = getAddress(node.config.identity.owner) === getAddress(node.config.identity.operator) && (await node.accountVersion()) < 3;
  const scope = mergeScope(operatorScope(node.kernel, ["inference"]), oneKeyBefore3 ? ownerExecuteScope(node.kernel) : { targets: [], selectors: [], names: [] });
  for (let i = 0; i < scope.targets.length; i++) {
    if (!scope.names[i].startsWith("8506/")) continue;
    if (await node.body.contract().operatorAllowed(scope.targets[i], scope.selectors[i])) continue;
    out.targets.push(scope.targets[i]);
    out.selectors.push(scope.selectors[i]);
    out.names.push(scope.names[i]);
  }
  return out;
}

export function scopeStep(node: Node, scope: { targets: string[]; selectors: string[]; names: string[] }): ActStep {
  const cell = node.body;
  return { name: "scope", kind: "plain", by: "owner", route: "direct", build: () => ({ target: cell.address, value: 0n, data: cell.iface.encodeFunctionData("setOperatorAllowedBatch", [scope.targets, scope.selectors, true]), label: `setOperatorAllowedBatch(${scope.names.join(", ")})` }) };
}

export const accountSteps = (calls: AccountCall[]): ActStep[] => calls.map((c) => ({ name: c.name, kind: "plain", by: "owner", route: "execute", build: () => ({ target: c.target, value: 0n, data: c.data, label: c.label }) }));

// ------------------------------------------------------------------------------------------------ the authorization (the owner's act)

/** What an authorization needs to know of its series. */
export type SeriesRef = Pick<SeriesFact, "key" | "seriesId" | "terms">;

export interface AuthorizationPlan {
  series: SeriesRef;
  authorization: Authorization;
  authorizationId: string;
  /** The running authorization this one replaces (revoked first), or null. */
  replaces: { authorization: Authorization; authorizationId: string } | null;
  /** Why an authorization is due, or why none is. */
  due: boolean;
  reason: string;
}

/**
 * The authorization the owner gives the operator for a series: the holder the account, the consumer the operator, the
 * ceiling and the period from the configuration (never past the series' end), the nonce one past the last one given. Due
 * when there is none, when the last one ended or was revoked, or when what is left under its ceiling would not hold one
 * more request; a running one that is replaced is revoked in the same act.
 */
export async function authorizationPlan(node: Node, series: SeriesRef, o: { force?: boolean } = {}): Promise<AuthorizationPlan> {
  const k = node.kernel;
  const cfg = node.config.inference;
  const last = authorizationFor(node, series.key);
  const now = await node.now();
  const domain = k.aito.domain();
  const validUntil = Math.min(now + cfg.authorization.validityDays * 86_400, series.terms.validUntil);
  const fresh = (nonce: bigint): Authorization => ({ holder: getAddress(node.body.address), consumer: getAddress(node.config.identity.operator), seriesId: BigInt(series.seriesId), cap: BigInt(cfg.authorization.cap), validAfter: now, validUntil, scope: ZeroHash, nonce });
  if (!last) {
    const a = fresh(0n);
    return { series, authorization: a, authorizationId: authorizationIdOf(domain, a), replaces: null, due: true, reason: "no authorization yet" };
  }
  const prev = authorizationOf(last.authorization);
  const [revoked, used] = await Promise.all([k.aito.isRevoked(last.authorizationId), k.aito.usedOf(last.authorizationId)]);
  const operatorChanged = getAddress(prev.consumer) !== getAddress(node.config.identity.operator);
  const ended = now > prev.validUntil;
  const exhausted = used + BigInt(cfg.maxUnitsPerRequest) > prev.cap;
  const running = !revoked && !ended;
  let reason = "";
  if (revoked) reason = `the authorization ${last.authorizationId.slice(0, 10)}… was revoked`;
  else if (ended) reason = `the authorization ${last.authorizationId.slice(0, 10)}… ended at ${prev.validUntil}`;
  else if (operatorChanged) reason = `the authorization names ${prev.consumer} as the consumer; the operator is ${node.config.identity.operator}`;
  else if (exhausted) reason = `${used} of the authorization's ${prev.cap} units are used: one more request would pass its ceiling`;
  else if (o.force) reason = "renewed on request";
  if (!reason) return { series, authorization: prev, authorizationId: last.authorizationId, replaces: null, due: false, reason: `the authorization ${last.authorizationId.slice(0, 10)}… is in force: ${used} of ${prev.cap} units used, until ${prev.validUntil}` };
  const a = fresh(prev.nonce + 1n);
  return { series, authorization: a, authorizationId: authorizationIdOf(domain, a), replaces: running ? { authorization: prev, authorizationId: last.authorizationId } : null, due: true, reason };
}

export function authorizationCalls(k: Kernel, plan: AuthorizationPlan): AccountCall[] {
  if (!plan.due) return [];
  const calls: AccountCall[] = [];
  if (plan.replaces) calls.push({ name: "aito.revoke", target: k.aito.ledgerAddress, data: k.aito.encodeRevoke(plan.replaces.authorization), label: `revoke(${plan.replaces.authorizationId.slice(0, 10)}…)` });
  calls.push({ name: "aito.authorize", target: k.aito.ledgerAddress, data: k.aito.encodeAuthorize(plan.authorization), label: `authorize(the operator, ${plan.authorization.cap} units until ${plan.authorization.validUntil})` });
  return calls;
}

/** The revocation the owner can make of the authorization in force under a series, or why there is none to make. */
export interface RevocationPlan {
  series: SeriesRef;
  authorizationId: string | null;
  authorization: Authorization | null;
  due: boolean;
  reason: string;
}

/**
 * Revoking the operator's authorization under a series (2.1.1): due when one is in force — not revoked, not ended — and no
 * request under the series is open (an open request is settled or released first: the node resumes it). The series, its
 * records and its units stay as they are; a revoked authorization holds no further request, and the runner and the probe
 * refuse the model until the owner authorizes again.
 */
export async function revocationPlan(node: Node, series: SeriesRef): Promise<RevocationPlan> {
  const k = node.kernel;
  const last = authorizationFor(node, series.key);
  if (!last) return { series, authorizationId: null, authorization: null, due: false, reason: `no authorization under ${keyName(series.key, series.seriesId)}: nothing to revoke` };
  const a = authorizationOf(last.authorization);
  const [revoked, used, now] = await Promise.all([k.aito.isRevoked(last.authorizationId), k.aito.usedOf(last.authorizationId), node.now()]);
  const base = { series, authorizationId: last.authorizationId, authorization: a };
  if (revoked) return { ...base, due: false, reason: `the authorization ${last.authorizationId.slice(0, 10)}… is revoked already` };
  if (now > a.validUntil) return { ...base, due: false, reason: `the authorization ${last.authorizationId.slice(0, 10)}… ended at ${a.validUntil}: nothing to revoke` };
  const open = meteredRequests(node.store).filter((r) => r.seriesKey === series.key && ["opened", "held", "called", "claimed"].includes(r.phase));
  if (open.length) return { ...base, due: false, reason: `${open.length} request(s) under ${keyName(series.key, series.seriesId)} are open (${open.map((r) => r.requestId.slice(0, 10) + "…").join(", ")}): the node settles or releases them first` };
  return { ...base, due: true, reason: `the authorization ${last.authorizationId.slice(0, 10)}… is in force (${used} of ${a.cap} units used, until ${a.validUntil}): revoke it` };
}

export function recordRevocation(node: { store: Node["store"] }, authorizationId: string, txHash: string | null): AuthorizationFact | null {
  const all = authorizationFacts(node);
  const i = all.findIndex((a) => a.authorizationId === authorizationId);
  if (i < 0) return null;
  const fact: AuthorizationFact = { ...all[i], revoked: { txHash, at: new Date().toISOString() } };
  node.store.setFact(INFERENCE_FACTS.authorizations, [...all.slice(0, i), fact, ...all.slice(i + 1)]);
  return fact;
}

export function recordAuthorization(node: { store: Node["store"] }, plan: AuthorizationPlan, txHash: string | null): AuthorizationFact {
  const fact: AuthorizationFact = { seriesKey: plan.series.key, authorization: authorizationJson(plan.authorization), authorizationId: plan.authorizationId, txHash, replaces: plan.replaces?.authorizationId ?? null };
  const others = authorizationFacts(node).filter((a) => a.authorizationId !== plan.authorizationId);
  node.store.setFact(INFERENCE_FACTS.authorizations, [...others, fact]);
  return fact;
}

// ------------------------------------------------------------------------------------------------ what the runner may do

export interface MeterChoice {
  /** The meter of the model, or null when the cell meters nothing (no series at all, metering off, or no AITO world). */
  meter: Meter | null;
  /** When there is no meter: whether a model call must be refused (the cell meters, but not this model, or cannot now). */
  refuse: boolean;
  reason: string;
}

/**
 * The meter for a model the runner (or a probe) calls. A cell that holds no series meters nothing and calls as before; a
 * cell that meters calls a model only under its series and the owner's authorization — a model without one is refused,
 * so every model request of a metering cell has its request on the ledger.
 */
export function meterFor(node: Node, provider: string, model: string): MeterChoice {
  const cfg = node.config.inference;
  if (!inferenceAvailable(node)) return { meter: null, refuse: false, reason: "this world has no ERC-8506 records registry and ledger: nothing is metered" };
  const all = seriesFacts(node);
  if (!cfg.meter) return { meter: null, refuse: false, reason: "inference.meter is off: the cell's model requests are not metered" };
  if (!all.length) return { meter: null, refuse: false, reason: "the cell holds no series: nothing is metered (foga cell extend --covenants 8506)" };
  const series = seriesFor(node, provider, model);
  if (!series) return { meter: null, refuse: true, reason: `the cell meters its inference but holds no series for ${publicModelName(provider, model)} (it holds ${all.map(seriesName).join(", ")}): foga inference issue --provider ${provider} (the owner), then foga inference authorize` };
  const auth = authorizationFor(node, series.key);
  if (!auth) return { meter: null, refuse: true, reason: `the series for ${seriesName(series)} has no authorization of the operator: foga inference authorize (the owner)` };
  if (auth.revoked) return { meter: null, refuse: true, reason: `the owner revoked the operator's authorization under ${seriesName(series)} (${auth.authorizationId.slice(0, 10)}…): no request is held under it until a new one (foga inference authorize)` };
  if (getAddress(auth.authorization.consumer) !== getAddress(node.config.identity.operator)) return { meter: null, refuse: true, reason: `the authorization names ${auth.authorization.consumer} as the consumer, not the operator ${node.config.identity.operator}: foga inference authorize (the owner)` };
  if (!node.hasKey("operator")) return { meter: null, refuse: true, reason: "the meter signs with the operator's key, which this process does not hold" };
  return { meter: new Meter(nodeMeterContext(node, series, auth)), refuse: false, reason: `metered under series ${series.seriesId.slice(0, 12)}… (${seriesName(series)})` };
}

export function nodeMeterContext(node: Node, series: SeriesFact, authorization: AuthorizationFact): MeterContext {
  const k = node.kernel;
  return {
    k,
    account: node.body.address,
    signer: ROLE.operator,
    execute: (key, target, data) => node.body.execute(key, target, data, { by: "operator" }),
    series,
    authorization,
    maxUnits: BigInt(node.config.inference.maxUnitsPerRequest),
    holdSeconds: node.config.inference.holdSeconds,
    keep: (dir, id, doc) => keepInference(node, dir, id, doc),
    log: node.log,
    gate: async () => {
      const fee = await k.world.provider.getFeeData();
      const price = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
      const g = budgetGate(node.config, node.budgetUse(), { valueWei: 0n, feeReserveWei: 3n * 300_000n * price, commitment: false });
      return g.ok ? null : g.reason;
    },
    lookup: (key) => seriesFacts(node).find((s) => s.key === key) ?? null,
    authorizationById: (id) => authorizationFacts(node).find((a) => a.authorizationId === id) ?? null,
  };
}

// ------------------------------------------------------------------------------------------------ the meter

export interface MeterContext {
  k: Kernel;
  account: string;
  /** The operator's signer in the kernel: the consumer who signs the request and the acceptance (an EOA's signature). */
  signer: string;
  /** A call through the account by its operator: the account is the fulfiller of record (the hold, the claim, the acceptance, the release). */
  execute: (key: string, target: string, data: string) => Promise<Confirmed>;
  series: SeriesFact;
  authorization: AuthorizationFact;
  maxUnits: bigint;
  holdSeconds: number;
  /** Keep a document (an evidence document, a receipt) and return its locator; absent: kept nowhere (the genesis keeps its evidence itself). */
  keep?: (dir: "evidence" | "receipts", id: string, doc: unknown) => string;
  log: (line: string) => void;
  /** A gate before each hold (the node's fee budget): a reason to refuse, or null. */
  gate?: () => Promise<string | null>;
  /** Other series and authorizations of the cell, for the recovery of requests made under them. */
  lookup?: (seriesKey: string) => SeriesFact | null;
  authorizationById?: (id: string) => AuthorizationFact | null;
}

export type RequestPhase = "opened" | "held" | "called" | "claimed" | "settled" | "released" | "abandoned";

/** A logical request as the store keeps it, from before its hold to its settlement or release. */
export interface MeteredRequest {
  requestId: string;
  requestKey: string;
  label: string;
  jobId: string;
  seriesKey: string;
  seriesId: string;
  authorizationId: string;
  provider: string;
  model: string;
  maxAmount: string;
  holdUntil: number;
  consumerSig: string;
  phase: RequestPhase;
  promptHash: string | null;
  usage: [string, string] | null;
  reportedBy: "supplier" | "self" | null;
  outcome: OutcomeName | null;
  evidenceRoot: string | null;
  responseHash: string | null;
  error: string | null;
  hold: { txHash: string } | null;
  claim: { computed: string; claimed: string; claimHash: string; txHash: string } | null;
  settlement: { deducted: string; released: string; receiptHash: string; txHash: string; by: "accept" | "finalize" | "claim" } | null;
  release: { amount: string; txHash: string; reason: string } | null;
  receipt: { id: string; uri: string } | null;
  openedAt: string;
  closedAt: string | null;
}

export interface CallResult {
  /** The usage the model's supplier (or the program's own runner) reported; null or absent: not reported. */
  usage?: { inputTokens: number; outputTokens: number } | null;
  reportedBy: "supplier" | "self";
  outcome: OutcomeName;
  responseHash?: string | null;
  stopReason?: string;
  error?: string;
}

export type OpenResult = { ok: true; request: MeteredRequest } | { ok: false; reason: string; pending?: boolean };

/** The outcome class of a model's answer: a truncated answer is partial, a refusal refused, anything else completed. */
export function outcomeOfStop(stopReason: string | undefined): OutcomeName {
  if (stopReason === "max_tokens") return "partial";
  if (stopReason === "refusal") return "refused";
  return "completed";
}

/** A usage report is a report only when both components are whole numbers; anything less is not reported. */
export function reportedUsage(u: CallResult["usage"]): [bigint, bigint] | null {
  if (!u || !Number.isSafeInteger(u.inputTokens) || !Number.isSafeInteger(u.outputTokens) || u.inputTokens < 0 || u.outputTokens < 0) return null;
  return [BigInt(u.inputTokens), BigInt(u.outputTokens)];
}

export class Meter {
  constructor(readonly ctx: MeterContext) {}

  get series(): SeriesFact {
    return this.ctx.series;
  }

  private get k(): Kernel {
    return this.ctx.k;
  }

  private get operator(): string {
    return this.k.address(this.ctx.signer);
  }

  private save(r: MeteredRequest): void {
    this.k.store.setFact(requestFact(r.requestId), r);
  }

  /**
   * Open a logical request: the checks a hold must pass read first (the series consumable, the authorization in force with
   * room under its ceiling, the account's units, the fulfiller registered, the node's fee budget), then the request kept,
   * signed by the consumer and held by the fulfiller. The model may be called once this returns ok; a refusal means the
   * call must not be made.
   */
  async open(label: string, info: { promptHash?: string | null } = {}): Promise<OpenResult> {
    const k = this.k;
    const s = this.ctx.series;
    const auth = this.ctx.authorization;
    const a = authorizationOf(auth.authorization);
    const requestId = cellRequestIdOf(this.ctx.account, label);
    const jobId = `aito:${requestId}`;
    const existing = k.store.getFact<MeteredRequest>(requestFact(requestId));
    if (existing) return { ok: false, reason: `request ${requestId.slice(0, 10)}… (${label}) exists already (${existing.phase}): a logical request is opened once` };
    const gate = this.ctx.gate ? await this.ctx.gate() : null;
    if (gate) return { ok: false, reason: `budget: ${gate}` };
    const now = await k.blockTimestamp();
    const terms = s.terms;
    if (now < terms.validFrom || now > terms.validUntil) return { ok: false, reason: `the series ${s.seriesId.slice(0, 12)}… is consumable from ${terms.validFrom} to ${terms.validUntil}; the chain's clock is ${now}` };
    if (now < a.validAfter || now > a.validUntil) return { ok: false, reason: `the authorization ${auth.authorizationId.slice(0, 10)}… runs from ${a.validAfter} to ${a.validUntil}; the chain's clock is ${now} (foga inference authorize)` };
    const seriesId = BigInt(s.seriesId);
    const [revoked, used, consumable, fulfiller] = await Promise.all([k.aito.isRevoked(auth.authorizationId), k.aito.usedOf(auth.authorizationId), k.aito.consumableOf(seriesId, this.ctx.account), k.aito.isFulfiller(seriesId, this.ctx.account)]);
    const maxAmount = this.ctx.maxUnits;
    if (revoked) return { ok: false, reason: `the authorization ${auth.authorizationId.slice(0, 10)}… is revoked (foga inference authorize)` };
    if (used + maxAmount > a.cap) return { ok: false, reason: `the authorization's ceiling: ${used} of ${a.cap} units in use; a hold of ${maxAmount} would pass it (foga inference authorize)` };
    if (consumable < maxAmount) return { ok: false, reason: `the account holds ${consumable} consumable units of the series; a hold needs ${maxAmount}` };
    if (!fulfiller) return { ok: false, reason: `the account ${this.ctx.account} is not a registered fulfiller of the series` };
    const holdUntil = Math.min(now + this.ctx.holdSeconds, now + terms.maxHoldDuration, terms.validUntil);
    const request: ConsumptionRequest = { authorizationId: auth.authorizationId, requestId, fulfiller: getAddress(this.ctx.account), maxAmount, holdUntil, scope: a.scope };
    const consumerSig = await k.signer(this.ctx.signer).signTypedData(k.aito.domain(), { ConsumptionRequest: AITO_TYPES.ConsumptionRequest.map((f) => ({ ...f })) }, requestValue(request));
    const r: MeteredRequest = {
      requestId,
      requestKey: requestKeyOf(a.consumer, requestId),
      label,
      jobId,
      seriesKey: s.key,
      seriesId: s.seriesId,
      authorizationId: auth.authorizationId,
      provider: s.provider,
      model: s.model,
      maxAmount: maxAmount.toString(),
      holdUntil,
      consumerSig,
      phase: "opened",
      promptHash: info.promptHash ?? null,
      usage: null,
      reportedBy: null,
      outcome: null,
      evidenceRoot: null,
      responseHash: null,
      error: null,
      hold: null,
      claim: null,
      settlement: null,
      release: null,
      receipt: null,
      openedAt: new Date().toISOString(),
      closedAt: null,
    };
    const input = { requestId, label, seriesKey: s.key, seriesId: s.seriesId, authorizationId: auth.authorizationId, maxAmount: r.maxAmount, holdUntil };
    k.store.createJob({ id: jobId, kind: INFERENCE_JOB, caller: "meter", cell: this.ctx.account, inputHash: sha256Hex(jcs(input)), input });
    k.store.updateJob(jobId, { status: "running" });
    this.save(r);
    k.store.journal("aito-opened", { requestId, label, seriesKey: s.key, maxAmount: r.maxAmount, holdUntil });
    try {
      const c = await this.sendHold(r);
      r.hold = { txHash: c.txHash };
      r.phase = "held";
      this.save(r);
      k.store.updateJob(jobId, { addOperation: `${jobId}:hold` });
      this.ctx.log(`  inference: request ${requestId.slice(0, 10)}… held (${r.maxAmount} units until ${holdUntil}) under series ${s.seriesId.slice(0, 12)}…`);
      return { ok: true, request: r };
    } catch (e) {
      if (e instanceof OperationPending) return { ok: false, pending: true, reason: `the hold of request ${requestId.slice(0, 10)}… is pending (${e.message}); the next run resolves it` };
      r.phase = "abandoned";
      r.error = (e as Error).message.slice(0, 300);
      r.closedAt = new Date().toISOString();
      this.save(r);
      k.store.updateJob(jobId, { status: "failed", error: `the hold was not placed: ${r.error}` });
      k.store.journal("aito-abandoned", { requestId, reason: r.error });
      return { ok: false, reason: `the hold was not placed: ${r.error}` };
    }
  }

  /**
   * Close a request once its model call returned: the usage reported is claimed (with the commitment to its evidence) and
   * settled under the series' rule; a usage not reported is not claimed — the hold is released and nothing deducted; a call
   * that failed is claimed as a provider error, which the terms charge nothing for.
   */
  async close(r: MeteredRequest, result: CallResult): Promise<MeteredRequest> {
    const usage = reportedUsage(result.usage);
    if (result.outcome !== "provider-error" && !usage) {
      r.reportedBy = null;
      r.outcome = result.outcome;
      r.responseHash = result.responseHash ?? null;
      r.error = "usage not reported";
      this.save(r);
      return this.releaseRequest(r, "the usage was not reported: nothing is claimed, the request is released and nothing deducted; its cost is unknown");
    }
    const vector: [bigint, bigint] = result.outcome === "provider-error" ? [0n, 0n] : usage!;
    const evidence = {
      foga: "aito-evidence/1",
      requestId: r.requestId,
      requestKey: r.requestKey,
      series: r.seriesId,
      // the drill by name, an endpoint's model by its label; a name an earlier version kept is withheld
      provider: disclosed(r.provider) ? r.provider : "withheld",
      model: disclosed(r.provider) ? r.model : "withheld",
      supply: this.lookup(r.seriesKey)?.supply ?? null,
      usage: result.outcome === "provider-error" ? null : { input: vector[0].toString(), output: vector[1].toString() },
      reportedBy: result.outcome === "provider-error" ? null : result.reportedBy,
      outcome: result.outcome,
      stopReason: result.stopReason ?? null,
      promptHash: r.promptHash,
      responseHash: result.responseHash ?? null,
      error: result.error ? result.error.slice(0, 300) : null,
    };
    const evidenceRoot = keccakUtf8(jcs(evidence));
    this.ctx.keep?.("evidence", evidenceRoot, evidence);
    r.usage = [vector[0].toString(), vector[1].toString()];
    r.reportedBy = result.outcome === "provider-error" ? null : result.reportedBy;
    r.outcome = result.outcome;
    r.evidenceRoot = evidenceRoot;
    r.responseHash = result.responseHash ?? null;
    r.error = result.error ? result.error.slice(0, 300) : null;
    r.phase = "called";
    this.save(r);
    return this.settle(r);
  }

  private lookup(key: string): SeriesFact | null {
    return key === this.ctx.series.key ? this.ctx.series : (this.ctx.lookup?.(key) ?? null);
  }

  private authorizationOfRequest(r: MeteredRequest): Authorization {
    if (r.authorizationId === this.ctx.authorization.authorizationId) return authorizationOf(this.ctx.authorization.authorization);
    const found = this.ctx.authorizationById?.(r.authorizationId);
    if (!found) throw new Error(`request ${r.requestId.slice(0, 10)}… was made under authorization ${r.authorizationId}, which this node does not know`);
    return authorizationOf(found.authorization);
  }

  private async sendHold(r: MeteredRequest): Promise<Confirmed> {
    const a = this.authorizationOfRequest(r);
    const request: ConsumptionRequest = { authorizationId: r.authorizationId, requestId: r.requestId, fulfiller: getAddress(this.ctx.account), maxAmount: BigInt(r.maxAmount), holdUntil: r.holdUntil, scope: a.scope };
    return this.ctx.execute(`${r.jobId}:hold`, this.k.aito.ledgerAddress, this.k.aito.encodeHold(a, "0x", request, r.consumerSig));
  }

  /** From `called` or `claimed` to settled: the claim, then the acceptance the series' rule asks for. */
  async settle(r: MeteredRequest): Promise<MeteredRequest> {
    const k = this.k;
    const series = this.lookup(r.seriesKey);
    const rule = series ? series.acceptance : ACCEPTANCE_NAMES[(await k.aito.seriesOf(BigInt(r.seriesId)))?.acceptanceRule ?? 0];
    if (r.phase === "called") {
      const usage = r.usage!.map((u) => BigInt(u));
      const outcome = OUTCOME[r.outcome!];
      const c = await this.ctx.execute(`${r.jobId}:claim`, k.aito.ledgerAddress, k.aito.encodeClaimUsage(r.requestKey, usage, outcome, r.evidenceRoot!));
      const claim = k.aito.claimFromReceipt(c.receipt);
      r.claim = { computed: claim.computed.toString(), claimed: claim.claimed.toString(), claimHash: claim.claimHash, txHash: c.txHash };
      k.store.updateJob(r.jobId, { addOperation: `${r.jobId}:claim` });
      const settled = k.aito.settlementFromReceipt(c.receipt);
      if (settled) {
        r.settlement = { deducted: settled.deducted.toString(), released: settled.released.toString(), receiptHash: settled.receiptHash, txHash: c.txHash, by: "claim" };
        return this.finish(r, rule);
      }
      r.phase = "claimed";
      this.save(r);
    }
    if (r.phase === "claimed") {
      const claimed = BigInt(r.claim!.claimed);
      const now = await k.blockTimestamp();
      const record = await k.aito.requestOf(r.requestKey);
      if (record.stateName === "Settled") {
        r.settlement = { deducted: record.deducted.toString(), released: (record.held - record.deducted).toString(), receiptHash: record.receiptHash, txHash: "", by: "finalize" };
        return this.finish(r, rule);
      }
      if (record.stateName === "Released") {
        r.release = { amount: record.held.toString(), txHash: "", reason: "released on the ledger before this node settled it" };
        return this.finishRelease(r);
      }
      const windowOver = rule === "optimistic" && series !== null && now > record.claimedAt + series.terms.objectionWindow;
      let c: Confirmed;
      if (windowOver && !k.store.get(`${r.jobId}:accept`)) {
        c = await this.ctx.execute(`${r.jobId}:finalize`, k.aito.ledgerAddress, k.aito.encodeFinalize(r.requestKey));
        k.store.updateJob(r.jobId, { addOperation: `${r.jobId}:finalize` });
      } else {
        const sig = await k.signer(this.ctx.signer).signTypedData(k.aito.domain(), { UsageAcceptance: AITO_TYPES.UsageAcceptance.map((f) => ({ ...f })) }, { requestKey: r.requestKey, claimHash: r.claim!.claimHash, amount: claimed });
        c = await this.ctx.execute(`${r.jobId}:accept`, k.aito.ledgerAddress, k.aito.encodeAccept(r.requestKey, sig));
        k.store.updateJob(r.jobId, { addOperation: `${r.jobId}:accept` });
      }
      const settled = k.aito.settlementFromReceipt(c.receipt);
      if (!settled) throw new Error(`the settlement of request ${r.requestId.slice(0, 10)}… emitted no Settled event (tx ${c.txHash})`);
      r.settlement = { deducted: settled.deducted.toString(), released: settled.released.toString(), receiptHash: settled.receiptHash, txHash: c.txHash, by: windowOver ? "finalize" : "accept" };
      return this.finish(r, rule);
    }
    return r;
  }

  private finish(r: MeteredRequest, rule: AcceptanceName): MeteredRequest {
    const k = this.k;
    const series = this.lookup(r.seriesKey);
    const a = this.authorizationOfRequest(r);
    // provider-metered: the fulfiller's claim is the acceptance; otherwise the consumer's signature, or anyone after the window
    const by = r.settlement!.by === "finalize" ? "anyone, after the objection window" : `eip155:${k.chainId}:${getAddress(r.settlement!.by === "claim" ? this.ctx.account : a.consumer).toLowerCase()}`;
    const ruleText = r.settlement!.by === "claim" ? "provider-metered: accepted as claimed, bounded by the hold" : r.settlement!.by === "accept" ? `${rule}, accepted by the consumer's signature` : `${rule}, finalized after the objection window without objection`;
    const record = receiptRecord({
      chainId: k.chainId,
      ledger: k.aito.ledgerAddress,
      requestId: r.requestId,
      requestKey: r.requestKey,
      seriesId: BigInt(r.seriesId),
      holder: a.holder,
      consumer: a.consumer,
      fulfiller: this.ctx.account,
      authorizationId: r.authorizationId,
      unit: series?.records.unit ?? ZeroHash,
      usage: r.usage!.map((u) => BigInt(u)),
      outcome: OUTCOME[r.outcome!],
      // a relayed model is the cell's own matter: the receipt says it is undisclosed (the series' Grade carries its commitment)
      executionObject: series && series.supply === "self" ? { provider: series.provider, model: series.model } : "undisclosed",
      claimHash: r.claim!.claimHash,
      evidenceRoot: r.evidenceRoot!,
      supply: series?.supply ?? "self",
      provider: disclosed(r.provider) ? r.provider : "withheld",
      reported: r.reportedBy !== null,
      acceptance: { rule: ruleText, by, amount: BigInt(r.settlement!.deducted) },
      effect: { deducted: BigInt(r.settlement!.deducted), released: BigInt(r.settlement!.released), receiptHash: r.settlement!.receiptHash, transaction: r.settlement!.txHash },
    });
    const id = recordIdOf(record);
    const uri = this.ctx.keep?.("receipts", r.settlement!.receiptHash, record) ?? `urn:foga:aito:receipts:${r.settlement!.receiptHash}`;
    r.receipt = { id, uri };
    r.phase = "settled";
    r.closedAt = new Date().toISOString();
    this.save(r);
    k.store.updateJob(r.jobId, { status: "done", result: summaryOf(r) });
    k.store.journal("aito-settled", { requestId: r.requestId, outcome: r.outcome, usage: r.usage, reportedBy: r.reportedBy, deducted: r.settlement!.deducted, released: r.settlement!.released, receiptHash: r.settlement!.receiptHash, by: r.settlement!.by });
    this.ctx.log(`  inference: request ${r.requestId.slice(0, 10)}… settled — usage ${r.usage!.join("/")} (${r.reportedBy ?? "not reported: " + r.outcome}), ${r.settlement!.deducted} units deducted, ${r.settlement!.released} released; receipt ${r.settlement!.receiptHash.slice(0, 10)}…`);
    return r;
  }

  /** Release a held (or claimed) request: everything held goes back to the holder, nothing is deducted. */
  async releaseRequest(r: MeteredRequest, reason: string): Promise<MeteredRequest> {
    const k = this.k;
    const record = await k.aito.requestOf(r.requestKey);
    if (record.stateName === "Released" || record.stateName === "Settled") {
      if (record.stateName === "Settled") {
        r.settlement = { deducted: record.deducted.toString(), released: (record.held - record.deducted).toString(), receiptHash: record.receiptHash, txHash: "", by: "finalize" };
        r.phase = "settled";
        r.closedAt = new Date().toISOString();
        this.save(r);
        k.store.updateJob(r.jobId, { status: "done", result: summaryOf(r) });
        return r;
      }
      r.release = { amount: record.held.toString(), txHash: "", reason };
      return this.finishRelease(r);
    }
    if (record.stateName === "None") {
      r.phase = "abandoned";
      r.error = `${reason}; the ledger holds no request under its key`;
      r.closedAt = new Date().toISOString();
      this.save(r);
      k.store.updateJob(r.jobId, { status: "failed", error: r.error });
      return r;
    }
    const c = await this.ctx.execute(`${r.jobId}:release`, k.aito.ledgerAddress, k.aito.encodeRelease(r.requestKey));
    k.store.updateJob(r.jobId, { addOperation: `${r.jobId}:release` });
    r.release = { amount: record.held.toString(), txHash: c.txHash, reason };
    return this.finishRelease(r);
  }

  private finishRelease(r: MeteredRequest): MeteredRequest {
    r.phase = "released";
    r.closedAt = new Date().toISOString();
    this.save(r);
    this.k.store.updateJob(r.jobId, { status: "done", result: summaryOf(r) });
    this.k.store.journal("aito-released", { requestId: r.requestId, amount: r.release!.amount, reason: r.release!.reason });
    this.ctx.log(`  inference: request ${r.requestId.slice(0, 10)}… released (${r.release!.amount} units back to the account): ${r.release!.reason}`);
    return r;
  }

  /**
   * Resume the requests an earlier run left open (every running inference job of the store): one whose hold was never
   * placed is abandoned (no model was called); held and never reported is released; reported and not claimed is claimed and
   * settled; claimed is settled. A hold that expired before the claim is released; what the ledger finished already is
   * recorded as it finished.
   */
  async recover(): Promise<{ resumed: number; settled: number; released: number; abandoned: number; pending: number }> {
    const k = this.k;
    const out = { resumed: 0, settled: 0, released: 0, abandoned: 0, pending: 0 };
    for (const job of k.store.jobsOfKind(INFERENCE_JOB, ["running", "accepted"])) {
      const r = k.store.getFact<MeteredRequest>(requestFact(String((job.input as { requestId?: string } | null)?.requestId ?? "")));
      if (!r) {
        k.store.updateJob(job.id, { status: "failed", error: "no request kept for this job" });
        out.abandoned++;
        continue;
      }
      out.resumed++;
      try {
        const done = await this.resume(r);
        if (done.phase === "settled") out.settled++;
        else if (done.phase === "released") out.released++;
        else if (done.phase === "abandoned") out.abandoned++;
      } catch (e) {
        if (e instanceof OperationPending) out.pending++;
        else {
          k.store.journal("aito-recovery-failed", { requestId: r.requestId, phase: r.phase, error: (e as Error).message.slice(0, 300) });
          this.ctx.log(`  inference: request ${r.requestId.slice(0, 10)}… (${r.phase}) could not be resumed: ${(e as Error).message.slice(0, 200)}`);
        }
      }
    }
    if (out.resumed) k.store.journal("aito-recovered", out);
    return out;
  }

  private async resume(r: MeteredRequest): Promise<MeteredRequest> {
    const k = this.k;
    if (r.phase === "opened") {
      const op = k.store.get(`${r.jobId}:hold`);
      if (!op || op.status === "prepared" || op.status === "failed") {
        r.phase = "abandoned";
        r.error = "the node stopped before the hold was placed: nothing was held and no model was called";
        r.closedAt = new Date().toISOString();
        this.save(r);
        k.store.updateJob(r.jobId, { status: "failed", error: r.error });
        k.store.journal("aito-abandoned", { requestId: r.requestId, reason: r.error });
        return r;
      }
      const c = await this.sendHold(r); // a sent hold is resolved from the chain, never sent twice
      r.hold = { txHash: c.txHash };
      r.phase = "held";
      this.save(r);
      return this.releaseRequest(r, "the node stopped before the model was called: nothing was called, nothing is deducted");
    }
    if (r.phase === "held") return this.releaseRequest(r, "the node stopped during the request: its usage was not reported, nothing is deducted");
    if (r.phase === "called") {
      const record = await k.aito.requestOf(r.requestKey);
      const now = await k.blockTimestamp();
      if (record.stateName === "Held" && now > record.holdUntil && !k.store.get(`${r.jobId}:claim`)) return this.releaseRequest(r, `the hold ended at ${record.holdUntil} before the usage was claimed: nothing is deducted (the usage is kept in the evidence document)`);
      if (record.stateName !== "Held" && !k.store.get(`${r.jobId}:claim`)) return this.releaseRequest(r, `the ledger holds the request as ${record.stateName}`);
      return this.settle(r);
    }
    if (r.phase === "claimed") return this.settle(r);
    return r;
  }
}

/** What a finished request's job keeps as its result. */
export function summaryOf(r: MeteredRequest): Record<string, unknown> {
  return {
    requestId: r.requestId,
    requestKey: r.requestKey,
    seriesId: r.seriesId,
    provider: r.provider,
    model: r.model,
    phase: r.phase,
    outcome: r.outcome,
    usage: r.usage,
    reportedBy: r.reportedBy,
    held: r.maxAmount,
    deducted: r.settlement?.deducted ?? "0",
    released: r.settlement?.released ?? r.release?.amount ?? "0",
    receiptHash: r.settlement?.receiptHash ?? null,
    receipt: r.receipt,
    release: r.release?.reason ?? null,
    txHashes: [r.hold?.txHash, r.claim?.txHash, r.settlement?.txHash, r.release?.txHash].filter((x): x is string => Boolean(x)),
  };
}

/** Every request the store keeps (any phase), oldest first. */
export function meteredRequests(store: Node["store"]): MeteredRequest[] {
  return Object.entries(store.facts("aito.request."))
    .map(([, v]) => v as MeteredRequest)
    .sort((a, b) => (a.openedAt < b.openedAt ? -1 : a.openedAt > b.openedAt ? 1 : 0));
}

// ------------------------------------------------------------------------------------------------ the binding of a series the node did not issue

/**
 * Bind a series the ledger holds for the account to a model (inference_bind): a series the account issued under another
 * store, or one another issuer gave the account, as long as the account is a registered fulfiller — the cell meters only
 * what it can hold and claim itself. The series' terms are read from the ledger; its records are what its ids name.
 */
export async function bindPlan(node: Node, o: { seriesId: bigint; provider: string; model: string }): Promise<{ problems: string[]; fact: SeriesFact | null }> {
  const k = node.kernel;
  const problems: string[] = [];
  const t = await k.aito.seriesOf(o.seriesId);
  if (!t) return { problems: [`the ledger holds no series ${o.seriesId}`], fact: null };
  const account = getAddress(node.body.address);
  const [fulfiller, accepted, available] = await Promise.all([k.aito.isFulfiller(o.seriesId, account), k.aito.responsibilityAccepted(o.seriesId), k.aito.availableOf(o.seriesId, account)]);
  if (!fulfiller) problems.push(`the account ${account} is not a registered fulfiller of the series: the cell meters only what it holds and claims itself`);
  if (!accepted) problems.push("no party has accepted the responsibility for the series' supply");
  if (available === 0n) problems.push("the account holds no units of the series");
  if (t.components.length !== 2) problems.push(`the series has ${t.components.length} usage component(s); the node reports input and output`);
  const now = await node.now();
  if (now > t.validUntil) problems.push(`the series ended at ${t.validUntil}`);
  const supply: SupplyMode = supplyOf(o.provider);
  const fact: SeriesFact = {
    key: modelKey(o.provider, o.model),
    provider: o.provider,
    model: o.model,
    supply,
    seriesId: o.seriesId.toString(),
    terms: termsToJson(t),
    acceptance: ACCEPTANCE_NAMES[t.acceptanceRule] ?? "cosign",
    records: { unit: t.unit, grade: t.grade, source: t.source, terms: t.termsHash },
    uris: { unit: "", grade: "", source: "", terms: await k.aito.ledger().termsURI(o.seriesId).then(String).catch(() => "") },
    basisRef: ZeroHash,
    fulfiller: account,
    issued: (await k.aito.issuedOf(o.seriesId)).toString(),
    createdAt: t.validFrom,
    txHashes: [],
    origin: getAddress(t.issuer) === account ? "issued" : "bound",
  };
  return { problems, fact };
}

export function storeBoundSeries(node: { store: Node["store"] }, fact: SeriesFact): void {
  node.store.setFact(INFERENCE_FACTS.series, [...seriesFacts(node).filter((s) => s.key !== fact.key), fact]);
}

// ------------------------------------------------------------------------------------------------ prices

export interface DeclaredPrice {
  currency: string;
  perMillion: { input: string; output: string };
  source: string;
  asOf: string;
}

export function priceOf(node: Node, provider: string, model: string): DeclaredPrice | null {
  // the configured model's price is declared beside it (runtime.model.price); a series of another label keeps the one under its key
  if (provider === "endpoint" && node.config.runtime.model.price && modelIdentity(node).model === model) return node.config.runtime.model.price as DeclaredPrice;
  return (node.config.inference.pricing[modelKey(provider, model)] as DeclaredPrice | undefined) ?? null;
}

/** The weights of a series as decimals, for reading (units per token of each component). */
export function weightsOf(s: SeriesFact): { input: string; output: string } {
  return { input: weightText(BigInt(s.terms.weights[0] ?? "0")), output: weightText(BigInt(s.terms.weights[1] ?? "0")) };
}

