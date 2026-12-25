import { basename, dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { getAddress } from "ethers";
import type { CloseSpec, Journal, JournalPosting, ResolvedClose } from "../core/atb-resolve.js";
import { accountRef, dataUriJcs, keccakJcs } from "../core/canonical.js";
import { Contract, ZeroAddress } from "ethers";
import { FOGA_POLICY, FOGA_POLICY_ID, FOGA_POLICY_V1_ID, FOGA_POLICY_V2_ID, FOGA_POLICY_V3_ID, fogaPolicyOf, keepsNamedAssets, meteredPosting, meteredSettlementPosting, meteredClassAmount, namedAsset, policyIdOfJournal, postsMetered, authorizationDocument, assetAdjustPosting, assetCarryOverPosting, assetQuantityOf, assetTransferPosting, carryOverPosting, citationFor, closeReference, gasPosting, incomePosting, journalOf, nativeDenomination, ownerPosting, periodBounds, periodOf, recomputationReport, resolveCellJournal, reviewInputOf, streamDescriptor, streamInput, unattributedPosting, weiPerToken, type MeteredClass, type NamedAsset, type StreamContext, type UnitBinding } from "../core/ledger.js";
import { ERC20_ABI, RpcChainHistory, entriesOf } from "../core/income-chain.js";
import { chainOf } from "../core/income.js";
import { cellAgentId, readFrom } from "./income.js";
import type { Confirmed } from "../kernel/tx.js";
import type { OpRecord } from "../kernel/store.js";
import { ensureDir, readJson, writeJson } from "../util/fs.js";
import { configPath } from "./config.js";
import { replenishments } from "./economics.js";
import { meteredRequests, priceOf, seriesFacts as inferenceSeries } from "./inference.js";
import type { Node } from "./node.js";
import { ROLE } from "./node.js";

/**
 * A cell's books in the node (ERC-8548, 3.0.0; docs/ledger.md). The owner opens a Self stream through the account on the
 * cell's ERC-8454 unit (the account is the unit's Definition Controller, so the registry verifies the authorization on
 * chain); the operator closes each period through the account once it has ended (the `ledger` scope); the postings come
 * from the cell's own records — the account's balance carried in, the rewards that reached the account, the deposits it
 * made, the sweeps and replenishments to the owner's side, the gas its keys paid — and the cash account is reconciled to
 * the account's balance on chain at the period's end, a difference the records do not explain disclosed as a measurement
 * gap. The postings of a closed period are kept as they were closed, so the journal the node publishes recomputes every
 * close it made; the journal and the close documents are served under /documents/ledger/.
 */
export const LEDGER_FACTS = { stream: "ledger.stream", postings: "ledger.postings", closes: "ledger.closes", pending: (period: number) => `ledger.pending.${period}` } as const;

export const LEDGER_FILES = { descriptor: "descriptor.json", authorization: "authorization.json", journal: "journal.json", closes: "closes", reviews: "reviews" } as const;

export interface LedgerStream {
  streamId: string;
  registry: string;
  openedFrom: number;
  periodSeconds: number;
  unit: { unitRegistry: string; unitId: string; unitVersion: number; boundaryHash: string };
  authorizationHash: string;
  authorizationURI: string;
  descriptorURI: string;
  /** The policy the stream names (3.1.0); a record without it was opened by 3.0.x, under FOGA_POLICY_V1_ID. */
  policyId?: string;
  txHash: string | null;
  block: number | null;
  /** The account's native balance at the opening block, carried in by the first period. */
  openingBalanceWei: string | null;
  /** The ERC-20 assets the stream named at its opening (policy @4, 3.2.0) and the account's balance of each then. */
  assets?: (NamedAsset & { openingQuantity: string | null })[];
}

export interface LedgerClose {
  period: number;
  periodStart: number;
  periodEnd: number;
  closeHash: string;
  documentHash: string;
  closeURI: string;
  journalURI: string;
  postings: number;
  debitTotal: string;
  /** What the reconciliation left unexplained (positive in, negative out); "0" when the records explain the balance. */
  gapWei: string;
  balance: { wei: string; block: number; source: "period-end" | "after-end" };
  txHash: string | null;
  at: string;
  /**
   * ERC-8548 revision 2 (3.2.0): whether the account still held the stream's authorization (it was the unit's Definition
   * Controller) when the close was recorded, as the registry re-checks it at every close; absent: held. A registry of an
   * earlier revision checks it at opening only, and its closes are all recorded as held.
   */
  authorized?: boolean;
}

/** A period's postings and reconciliation, fixed the first time they are computed so that a retried close sends the same close. */
interface PendingClose {
  period: number;
  postings: JournalPosting[];
  gapWei: string;
  balance: LedgerClose["balance"];
}

export function ledgerDir(node: Node): string {
  return configPath(node.loaded, node.config.ledger.dir);
}

export function ledgerUrl(node: Node, rel: string): string | null {
  const base = node.config.runtime.http.publicUrl;
  return base ? `${base.replace(/\/+$/, "")}/documents/ledger/${rel}` : null;
}

/** The file behind `/documents/ledger/<rel>`: the descriptor, the authorization, the journal, a close document by period, a review by its hash. */
export function publicLedgerFile(node: Node, rel: string): string | null {
  const parts = rel.split("/").filter(Boolean);
  const singles: string[] = [LEDGER_FILES.descriptor, LEDGER_FILES.authorization, LEDGER_FILES.journal];
  if (parts.length === 1 && singles.includes(parts[0])) return join(ledgerDir(node), parts[0]);
  if (parts.length === 2 && parts[0] === LEDGER_FILES.closes && /^\d{1,6}\.json$/.test(basename(parts[1]))) return join(ledgerDir(node), LEDGER_FILES.closes, basename(parts[1]));
  if (parts.length === 2 && parts[0] === LEDGER_FILES.reviews && /^0x[0-9a-f]{64}\.json$/.test(basename(parts[1]))) return join(ledgerDir(node), LEDGER_FILES.reviews, basename(parts[1]));
  return null;
}

/** Keep a document where the node serves it; its locator (the public URL, or a data: URI when the node serves nothing). */
export function keepLedgerDocument(node: Node, rel: string, doc: unknown): string {
  const file = join(ledgerDir(node), rel);
  ensureDir(dirname(file));
  writeJson(file, doc);
  return ledgerUrl(node, rel) ?? dataUriJcs(doc);
}

export function readLedgerDocument<T>(node: Node, rel: string): T | null {
  const file = join(ledgerDir(node), rel);
  return existsSync(file) ? readJson<T>(file) : null;
}

export function streamFact(node: { store: Node["store"] }): LedgerStream | null {
  return node.store.getFact<LedgerStream>(LEDGER_FACTS.stream) ?? null;
}

export function closesOf(node: { store: Node["store"] }): LedgerClose[] {
  return node.store.getFact<LedgerClose[]>(LEDGER_FACTS.closes) ?? [];
}

export function postingsOf(node: { store: Node["store"] }): JournalPosting[] {
  return node.store.getFact<JournalPosting[]>(LEDGER_FACTS.postings) ?? [];
}

export function unitBindingOf(s: LedgerStream): UnitBinding {
  return { unitRegistry: s.unit.unitRegistry, unitId: BigInt(s.unit.unitId), unitVersion: s.unit.unitVersion, boundaryHash: s.unit.boundaryHash };
}

export function streamContext(node: Node, s: LedgerStream): StreamContext {
  return { chainId: node.chainId, issuer: getAddress(node.body.address), streamId: BigInt(s.streamId), unit: unitBindingOf(s), openedFrom: s.openedFrom, periodSeconds: s.periodSeconds, authorizationHash: s.authorizationHash, policyId: s.policyId ?? FOGA_POLICY_V1_ID, ...(s.assets?.length ? { assets: s.assets.map(({ openingQuantity: _, ...a }) => a) } : {}) };
}

/** The named assets of a stream as its descriptor lists them (`assets`: CAIP-19 identifier, series alias, decimals). */
export function assetsOfDescriptor(descriptor: Record<string, unknown>, chainId: number): NamedAsset[] {
  const list = (descriptor.assets ?? []) as { asset: string; decimals: number }[];
  return list.map((a) => {
    const m = /^eip155:(\d+)\/erc20:(0x[0-9a-fA-F]{40})$/.exec(a.asset);
    if (!m || Number(m[1]) !== chainId) throw new Error(`the stream descriptor names ${a.asset}, not an ERC-20 asset of chain ${chainId}`);
    return namedAsset(chainId, m[2], Number(a.decimals));
  });
}

/**
 * The close specs of every closed period and, when given, of the period about to close: consecutive periods, each with
 * its cutoff. ERC-8548 revision 2 (3.2.0): where the account stopped or started again holding the stream's authorization
 * between two closes (the unit's controller changed), the journal records the event before the close it affects, so each
 * close document states the authorization the registry records for it (`lapsed` while the account does not hold it).
 */
export function closeSpecsOf(s: LedgerStream, closes: { period: number; authorized?: boolean }[], next?: number, nextAuthorized = true): CloseSpec[] {
  const periods = [...closes.map((c) => ({ period: c.period, authorized: c.authorized !== false })), ...(next ? [{ period: next, authorized: nextAuthorized }] : [])].sort((a, b) => a.period - b.period);
  const out: CloseSpec[] = [];
  let held = true;
  for (const p of periods) {
    if (p.authorized !== held) {
      out.push({ authorizationEvent: p.authorized ? "controller-restored" : "controller-changed", authorized: p.authorized } as CloseSpec);
      held = p.authorized;
    }
    out.push({ period: p.period, periodEnd: periodBounds(p.period, s.openedFrom, s.periodSeconds).end, activity: "active" as const });
  }
  return out;
}

/** The journal the node publishes: every closed period's postings as they were closed, and their close specs. */
export function publishedJournal(node: Node): Journal | null {
  const s = streamFact(node);
  if (!s) return null;
  return journalOf(streamContext(node, s), postingsOf(node), closeSpecsOf(s, closesOf(node)));
}

// ------------------------------------------------------------------------------------------------ opening

export interface OpenPlan {
  /** Why the stream cannot be opened (none of the steps are sent), or null. */
  refusal: string | null;
  /** The policy the stream is opened under: the current one for a new plan, the one a fixed plan was made with when it is resumed. */
  policyId: string;
  unit: UnitBinding | null;
  openedFrom: number;
  periodSeconds: number;
  descriptor: Record<string, unknown> | null;
  authorization: Record<string, unknown> | null;
  input: unknown[] | null;
  /** The ERC-20 assets the stream names (policy @4): the configuration's `ledger.assets` when the plan was made. */
  assets: NamedAsset[];
}

/** The configuration's `ledger.assets`, each checked to answer decimals() on the world's chain (an ERC-20), as named assets. */
export async function configuredAssets(node: Node): Promise<{ assets: NamedAsset[]; refusal: string | null }> {
  const out: NamedAsset[] = [];
  for (const raw of node.config.ledger.assets) {
    const address = getAddress(raw);
    const decimals = await new Contract(address, ERC20_ABI, node.world.provider).decimals().catch(() => null);
    if (decimals === null) return { assets: [], refusal: `ledger.assets names ${address}, which answers no decimals() on chain ${node.chainId}: not an ERC-20 the books can keep` };
    if (!out.some((a) => a.address === address.toLowerCase())) out.push(namedAsset(node.chainId, address, Number(decimals)));
  }
  return { assets: out, refusal: null };
}

/** What opening the cell's stream would send: the unit's latest version, the policy, the authorization by the Definition Controller. */
export async function openPlan(node: Node, account?: string): Promise<OpenPlan> {
  const k = node.kernel;
  const cfg = node.config;
  const periodSeconds = cfg.ledger.periodSeconds;
  const none = (refusal: string): OpenPlan => ({ refusal, policyId: FOGA_POLICY_ID, unit: null, openedFrom: 0, periodSeconds, descriptor: null, authorization: null, input: null, assets: [] });
  if (!k.books.available) return none("this world has no ERC-8548 registry (foga cell extend --covenants 8548 adds it where the chain has it)");
  const issuer = account ? getAddress(account) : node.cell ? getAddress(node.cell.address) : null;
  if (!issuer) return none("the cell has not been born");
  const have = streamFact(node);
  if (have) return none(`the cell's stream ${have.streamId} is open already (since ${new Date(have.openedFrom * 1000).toISOString()})`);
  if (!cfg.identity.unitId) return none("the cell has no ERC-8454 unit (identity.unitId): the stream is bound to it");
  const unitId = BigInt(cfg.identity.unitId);
  const controller = await k.units.controllerOf(unitId);
  if (getAddress(controller) !== issuer) return none(`the unit ${unitId}'s Definition Controller is ${controller}, not the cell account ${issuer}: the account opens the stream as its controller`);
  const unitVersion = await k.units.latestVersion(unitId);
  const boundaryHash = (await k.units.versionOf(unitId, unitVersion)).boundaryHash;
  const unit: UnitBinding = { unitRegistry: k.units.registryAddress, unitId, unitVersion, boundaryHash };
  const named = await configuredAssets(node);
  if (named.refusal) return none(named.refusal);
  const openedFrom = await node.now();
  const descriptor = { ...streamDescriptor({ chainId: node.chainId, issuer, unit, openedFrom, periodSeconds, policyId: FOGA_POLICY_ID, assets: named.assets }), ...(ledgerUrl(node, LEDGER_FILES.journal) ? { journal: ledgerUrl(node, LEDGER_FILES.journal) } : {}) };
  const authorization = authorizationDocument({ chainId: node.chainId, issuer, unit, validFrom: openedFrom });
  return { refusal: null, policyId: FOGA_POLICY_ID, unit, openedFrom, periodSeconds, descriptor, authorization, input: null, assets: named.assets };
}

/** What an opening fixed in the store (the birth's `init.atb.plan`, `ledger.opening`) keeps of its plan. */
export interface FixedOpening {
  openedFrom: number;
  periodSeconds: number;
  unit: { unitRegistry: string; unitId: string; unitVersion: number; boundaryHash: string };
  descriptor: Record<string, unknown>;
  authorization: Record<string, unknown>;
  /** The policy (3.1.1); an opening fixed by 3.0.x or 3.1.0 names it in its descriptor, which every release wrote with it. */
  policyId?: string;
}

/**
 * A fixed opening as a plan (3.1.1): a resumed opening is sent as it was first planned, under the policy it was planned
 * with — a plan 3.0.x fixed opens the stream under 3.0.x's policy, as its descriptor says — never under the release's
 * current policy, which would open a stream its own descriptor contradicts.
 */
export function planOfFixed(fixed: FixedOpening, chainId?: number): OpenPlan {
  const policyId = fixed.policyId ?? String(fixed.descriptor.policyId ?? "");
  if (!fogaPolicyOf(policyId)) throw new Error(`the opening fixed in the store names the policy ${policyId || "(none)"}, which is not one of FOGA's`);
  // the assets are the descriptor's (3.2.0): a plan fixed by an earlier release names none
  const assets = keepsNamedAssets(policyId) && chainId !== undefined ? assetsOfDescriptor(fixed.descriptor, chainId) : [];
  return { refusal: null, policyId, unit: { unitRegistry: fixed.unit.unitRegistry, unitId: BigInt(fixed.unit.unitId), unitVersion: fixed.unit.unitVersion, boundaryHash: fixed.unit.boundaryHash }, openedFrom: fixed.openedFrom, periodSeconds: fixed.periodSeconds, descriptor: fixed.descriptor, authorization: fixed.authorization, input: null, assets };
}

/** The opening to fix in the store, from a plan: its policy is kept with it. */
export function fixedOf(plan: OpenPlan): FixedOpening {
  return { openedFrom: plan.openedFrom, periodSeconds: plan.periodSeconds, unit: { unitRegistry: plan.unit!.unitRegistry, unitId: plan.unit!.unitId.toString(), unitVersion: plan.unit!.unitVersion, boundaryHash: plan.unit!.boundaryHash }, descriptor: plan.descriptor!, authorization: plan.authorization!, policyId: plan.policyId };
}

/** The locators of the two documents the stream commits to, kept where the node serves them, and the StreamInput. */
export function openInput(node: Node, plan: OpenPlan, account?: string): { input: unknown[]; descriptorURI: string; authorizationURI: string } {
  const descriptorURI = keepLedgerDocument(node, LEDGER_FILES.descriptor, plan.descriptor);
  const authorizationURI = keepLedgerDocument(node, LEDGER_FILES.authorization, plan.authorization);
  const input = streamInput({ chainId: node.chainId, issuer: getAddress(account ?? node.body.address), unit: plan.unit!, openedFrom: plan.openedFrom, periodSeconds: plan.periodSeconds, authorizationURI, descriptorURI, policyId: plan.policyId });
  return { input, descriptorURI, authorizationURI };
}

/**
 * Record the stream once the registry opened it; the opening balance is read at the opening block. The policy recorded is
 * the one the stream names on chain (3.1.1): an opening another release sent and this one resumed is recorded as it was
 * opened, whatever this release would open now.
 */
export async function recordStream(node: Node, plan: OpenPlan, uris: { descriptorURI: string; authorizationURI: string }, confirmed: Confirmed, account?: string): Promise<LedgerStream> {
  const k = node.kernel;
  const streamId = k.books.streamIdFromReceipt(confirmed.receipt);
  const onChain = (await k.books.stream(streamId)).policyId;
  if (!fogaPolicyOf(onChain)) throw new Error(`stream ${streamId} names the policy ${onChain} on chain, which is not one of FOGA's`);
  if (onChain.toLowerCase() !== plan.policyId.toLowerCase()) node.store.journal("ledger-policy-from-chain", { streamId: streamId.toString(), planned: plan.policyId, onChain });
  const block = confirmed.receipt?.blockNumber ?? null;
  const opening = block !== null ? await node.world.provider.getBalance(account ?? node.body.address, block).catch(() => null) : null;
  // the named assets (@4): the account's balance of each at the opening block, carried in by the first period
  const holder = getAddress(account ?? node.body.address);
  const assets = keepsNamedAssets(onChain)
    ? await Promise.all(
        plan.assets.map(async (a) => {
          const q = block !== null ? await new Contract(a.address, ERC20_ABI, node.world.provider).balanceOf(holder, { blockTag: block }).catch(() => null) : null;
          return { ...a, openingQuantity: q === null ? null : BigInt(q).toString() };
        }),
      )
    : [];
  const fact: LedgerStream = {
    streamId: streamId.toString(),
    registry: getAddress(k.books.registryAddress),
    openedFrom: plan.openedFrom,
    periodSeconds: plan.periodSeconds,
    unit: { unitRegistry: getAddress(plan.unit!.unitRegistry), unitId: plan.unit!.unitId.toString(), unitVersion: plan.unit!.unitVersion, boundaryHash: plan.unit!.boundaryHash },
    authorizationHash: keccakJcs(plan.authorization),
    authorizationURI: uris.authorizationURI,
    descriptorURI: uris.descriptorURI,
    policyId: onChain,
    txHash: confirmed.txHash,
    block,
    openingBalanceWei: opening === null ? null : opening.toString(),
    ...(assets.length ? { assets } : {}),
  };
  node.store.setFact(LEDGER_FACTS.stream, fact);
  node.store.journal("ledger-opened", { streamId: fact.streamId, openedFrom: fact.openedFrom, periodSeconds: fact.periodSeconds, txHash: fact.txHash });
  return fact;
}

// ------------------------------------------------------------------------------------------------ periods

/** The first period that has ended and has no close yet, when one has; periods close in order. */
export function duePeriod(node: { store: Node["store"] }, now: number): number | null {
  const s = streamFact(node);
  if (!s) return null;
  const closed = closesOf(node).map((c) => c.period);
  const next = (closed.length ? Math.max(...closed) : 0) + 1;
  return periodBounds(next, s.openedFrom, s.periodSeconds).end <= now ? next : null;
}

/** Block timestamps, read once per block within one computation. */
function blockTimes(node: Node): (block: number) => Promise<number> {
  const cache = new Map<number, number>();
  return async (block: number) => {
    const have = cache.get(block);
    if (have !== undefined) return have;
    const b = await node.world.provider.getBlock(block);
    if (!b) throw new Error(`block ${block} is not available from the RPC`);
    cache.set(block, Number(b.timestamp));
    return Number(b.timestamp);
  };
}

/** The confirmed operation a job ended with (its last confirmed step). */
function lastConfirmed(node: Node, jobId: string): OpRecord | null {
  const ops = node.store.all().filter((op) => op.key.startsWith(`job:${jobId}:`) && op.status === "confirmed" && op.block !== null);
  return ops.length ? ops.reduce((a, b) => (b.block! >= a.block! ? b : a)) : null;
}

/** The capabilities whose value stays the cell's asset where it goes (1500): a tender's vault, a declaration's bond. */
const DEPOSIT_CAPABILITIES: Record<string, string> = {
  tender_mint: "A deposit into a tender's vault: the reward the cell posts as a demander, its asset until the tender pays it out or refunds it",
  tender_fund: "A deposit into a tender's vault: the reward the cell posts as a demander, its asset until the tender pays it out or refunds it",
  str_assent: "The bond of the cell's ERC-8447 declaration for a swarm it applies to: pledged, still the cell's until it is returned or forfeited",
};

/**
 * The postings of one period from the cell's records, before the reconciliation: the carry-in when the stream opened in
 * it, the rewards that reached the account, the deposits into a tender's vault, the sweeps and replenishments to the
 * owner's side, any other value the account sent (disclosed), and the gas the cell's keys paid, per key.
 */
export async function periodPostings(node: Node, s: LedgerStream, period: number): Promise<JournalPosting[]> {
  const chainId = node.chainId;
  const account = getAddress(node.body.address);
  const cfg = node.config;
  const { start, end } = periodBounds(period, s.openedFrom, s.periodSeconds);
  const timeOf = blockTimes(node);
  const inPeriod = async (block: number | null): Promise<number | null> => {
    if (block === null) return null;
    const at = await timeOf(block);
    return at >= start && at < end ? at : null;
  };
  const out: JournalPosting[] = [];

  // the carry-in: the account's balance when the stream opened
  if (s.block !== null && s.openingBalanceWei !== null && periodOf(Math.max(await timeOf(s.block), s.openedFrom), s.openedFrom, s.periodSeconds) === period) {
    out.push(carryOverPosting({ chainId, at: Math.max(await timeOf(s.block), s.openedFrom), period, amountWei: BigInt(s.openingBalanceWei), block: s.block, account }));
  }

  // the rewards that reached the account: a settlement that paid it, a credit it withdrew (recognized when received)
  const tasks = node.kernel.tenders.address;
  const jobs = node.store.jobs(null, 100_000).filter((j) => j.status === "done" && (j.kind === "tender-settle" || j.kind === "withdraw"));
  for (const j of jobs) {
    const r = (j.result ?? {}) as { tokenId?: string; paidWei?: string; withdrawnWei?: string };
    const amount = BigInt((j.kind === "tender-settle" ? r.paidWei : r.withdrawnWei) ?? "0");
    if (amount === 0n) continue;
    const op = lastConfirmed(node, j.id);
    const at = op ? await inPeriod(op.block) : null;
    if (!op || at === null) continue;
    out.push({
      ...incomePosting({ chainId, ref: `${j.kind === "tender-settle" ? "settle" : "withdraw"}-${r.tokenId}-${op.txHash!.slice(2, 10)}`, at, period, amountWei: amount, tx: op.txHash!, taskRef: `erc8414:eip155:${chainId}:${tasks.toLowerCase()}:${r.tokenId}`, counterparty: accountRef(chainId, tasks) }),
      ...(j.kind === "withdraw" ? { memo: "Task income: a reward credited at settlement, withdrawn into the account (recognized when it reached the account)" } : {}),
    });
  }

  // value the account sent through its own acts: a deposit into a tender's vault stays its asset; anything else is disclosed
  const seenTx = new Set<string>();
  for (const op of node.store.all()) {
    if (op.status !== "confirmed" || op.valueWei === 0n || op.block === null || !op.txHash || op.capability === "economics_replenish") continue;
    if (op.signer !== ROLE.operator && op.signer !== ROLE.owner) continue;
    const at = await inPeriod(op.block);
    if (at === null || seenTx.has(op.txHash)) continue;
    seenTx.add(op.txHash);
    const deposit = Boolean(DEPOSIT_CAPABILITIES[op.capability ?? ""]);
    out.push({
      ref: `${deposit ? "deposit" : "payment"}-${op.txHash.slice(2, 10)}`,
      period,
      occurredAt: new Date(at * 1000).toISOString(),
      kind: "normal",
      cashActivity: "operating",
      memo: deposit ? DEPOSIT_CAPABILITIES[op.capability!] : `A payment the account made in ${op.capability ?? "an act"} that FOGA's policy does not classify`,
      amounts: deposit ? [{ account: "1500", amount: `@${op.valueWei}` }, { account: "1000", amount: `@${-op.valueWei}` }] : [{ account: "5900", amount: `@${op.valueWei}` }, { account: "1000", amount: `@${-op.valueWei}` }],
      quantities: [{ account: "1000", series: "native", quantity: (-op.valueWei).toString(), crossing: deposit ? "internal" : "out" }, ...(deposit ? [{ account: "1500", series: "native", quantity: op.valueWei.toString(), crossing: "internal" as const }] : [])],
      dimensions: { ...(op.capability ? { capability: op.capability } : {}), operation: op.key },
      ...(deposit ? {} : { measurement: { status: "gap", reason: "an outflow the policy does not classify", affects: ["result"] } }),
      evidence: [{ claim: "occurrence", source: "onchain", ref: `eip155:${chainId} transaction ${op.txHash}` }],
    });
  }

  // metered inference (policy @5, 4.0.0): every request settled in the period with a reported usage, under a declared price
  // and a declared rate, is an expense owed to the model's supplier, its amount recomputable from the metered entries
  const metered = postsMetered(s.policyId);
  let payable = 0n; // what is owed for the metered receipts: carried from earlier periods, grown by this period's postings, settled by the path
  if (metered) {
    const series = inferenceSeries(node);
    const rates = cfg.economics.rates;
    const ops = node.store.all();
    const receipts: { at: number; amount: bigint; posting: JournalPosting | null }[] = [];
    for (const r of meteredRequests(node.store)) {
      if (r.phase !== "settled" || !r.settlement?.txHash || !r.usage || r.reportedBy === null || r.provider === "stub") continue;
      const sf = series.find((x) => x.key === r.seriesKey);
      const price = priceOf(node, r.provider, r.model);
      const rate = price ? (rates[price.currency] ?? rates[price.currency.toUpperCase()]) : undefined;
      if (!price || !rate) continue; // no amount can be established: not posted, never zero
      const op = ops.find((o) => o.txHash === r.settlement!.txHash && o.block !== null);
      if (!op) continue;
      const settledAt = await timeOf(op.block!);
      if (settledAt >= end) continue;
      const classes: MeteredClass[] = [
        { class: "input", tokens: BigInt(r.usage[0]), rateWei: weiPerToken(price.perMillion.input, rate.eth) },
        { class: "output", tokens: BigInt(r.usage[1]), rateWei: weiPerToken(price.perMillion.output, rate.eth) },
      ];
      const amount = classes.reduce((a, c) => a + meteredClassAmount(c), 0n);
      const from = Math.floor(Date.parse(r.openedAt) / 1000);
      const to = r.closedAt ? Math.floor(Date.parse(r.closedAt) / 1000) : settledAt;
      const posting = settledAt < start ? null : meteredPosting({ chainId, ref: `metered-${r.requestId.slice(2, 10)}`, at: settledAt, period, from, to, classes, settlementTx: r.settlement.txHash, requestId: r.requestId, seriesId: sf?.seriesId ?? r.seriesId, currency: price.currency, priceSource: price.source, rateSource: rate.source });
      receipts.push({ at: settledAt, amount, posting });
    }
    // the payable carried in: earlier periods' receipts less what the path settled of them before this period
    const earlier: { at: number; amount: bigint }[] = receipts.filter((x) => x.at < start).map((x) => ({ at: x.at, amount: x.amount }));
    for (const x of replenishments(node)) {
      if (x.resource !== "inference") continue;
      const op = ops.find((o) => o.txHash === x.txHash && o.block !== null);
      if (!op) continue;
      const at = await timeOf(op.block!);
      if (at < start) earlier.push({ at, amount: -BigInt(x.amountWei) });
    }
    for (const e of earlier.sort((a, b) => a.at - b.at)) payable = e.amount >= 0n ? payable + e.amount : BigInt(-e.amount) < payable ? payable + e.amount : 0n;
    for (const x of receipts.filter((r) => r.posting)) {
      out.push(x.posting!);
      payable += x.amount;
    }
  }

  // the replenishment path: a sweep to the owner, or the operator's gas paid from the account — both to the owner's side;
  // under @5 a replenishment for inference settles the payable for the metered receipts first
  const oneKey = getAddress(cfg.identity.owner) === getAddress(cfg.identity.operator);
  for (const x of replenishments(node)) {
    const op = node.store.all().find((o) => o.txHash === x.txHash && o.block !== null);
    const at = op ? await inPeriod(op.block) : null;
    if (!op || at === null) continue;
    if (metered && x.resource === "inference") {
      const amountWei = BigInt(x.amountWei);
      out.push(meteredSettlementPosting({ chainId, ref: `replenish-inference-${x.txHash.slice(2, 10)}`, at, period, amountWei, payableWei: payable, tx: x.txHash, operator: accountRef(chainId, oneKey ? cfg.identity.owner : cfg.identity.operator) }));
      payable = amountWei < payable ? payable - amountWei : 0n;
      continue;
    }
    const toOperator = x.resource === "gas" && !oneKey;
    const p = ownerPosting({ chainId, ref: `replenish-${x.resource}-${x.txHash.slice(2, 10)}`, at, period, amountWei: BigInt(x.amountWei), tx: x.txHash, owner: accountRef(chainId, toOperator ? cfg.identity.operator : cfg.identity.owner), direction: "out" });
    out.push({ ...p, memo: toOperator ? "The operator's gas replenished from the account by the declared path: paid to the owner's operator key, a distribution" : `A sweep to the owner by the declared path (${x.resource})` });
  }

  // gas: every transaction the cell's keys sent for it, once, per paying key — the roles a key fills (a one-key cell's
  // owner, operator and guardian are one key) make one posting; settled by the owner
  const payers = new Map<string, { roles: string[]; payer: string; txs: { tx: string; wei: bigint }[] }>();
  const seen = new Set<string>();
  for (const role of [ROLE.operator, ROLE.owner, ROLE.guardian] as const) {
    const payer = role === ROLE.guardian ? cfg.identity.guardian : cfg.identity[role];
    const key = payer.toLowerCase();
    const entry = payers.get(key) ?? { roles: [], payer, txs: [] };
    entry.roles.push(role);
    payers.set(key, entry);
    for (const op of node.store.all()) {
      if (op.signer !== role || op.gasCostWei === null || !op.txHash || op.block === null || (op.status !== "confirmed" && op.status !== "failed")) continue;
      if (seen.has(op.txHash) || (await inPeriod(op.block)) === null) continue;
      seen.add(op.txHash);
      entry.txs.push({ tx: op.txHash, wei: op.gasCostWei });
    }
  }
  for (const { roles, payer, txs } of payers.values()) {
    if (!txs.length && roles.every((r) => r === ROLE.guardian)) continue;
    const gp = gasPosting({ chainId, ref: `gas-${period}-${roles.join("+")}`, at: end - 1, period, txs, payer: accountRef(chainId, payer) });
    if (gp) out.push(gp);
  }
  // the named ERC-20 assets of a stream under @4 (3.2.0): carried in, every transfer once, statements cited
  if (s.assets?.length) out.push(...(await namedAssetPostings(node, s, period, out)));
  return out;
}

/** The blocks a period's transfers are read from: after the opening block (its balance is carried in) through the last block before the period's end. */
async function periodBlocks(node: Node, s: LedgerStream, period: number): Promise<{ from: number; to: number }> {
  const { start, end } = periodBounds(period, s.openedFrom, s.periodSeconds);
  const opened = s.block ?? 0;
  const from = period === 1 ? opened + 1 : Math.max(opened + 1, (await lastBlockBefore(node, start, opened)) + 1);
  return { from, to: await lastBlockBefore(node, end, opened) };
}

/** The log reads of the books (one request per range on a local chain, ranges of 2000 blocks on a public one). */
function logReader(node: Node): RpcChainHistory {
  return new RpcChainHistory(node.world.provider, { logWindow: node.world.network === "anvil" ? 0 : 2000 });
}

/**
 * The statements of the writer the cell's agent names (incomeWriter), read once per close: what a receipt posting cites.
 * Nothing is cited where the world has no Reputation Registry, the agent names no writer, or the read fails (a citation is
 * evidence, never a condition of the close).
 */
async function namedWriterStatements(node: Node): Promise<{ writer: string; agentId: bigint; list: { s: import("../core/income.js").IncomeStatement; feedbackIndex: bigint }[] } | null> {
  const k = node.kernel;
  const agentId = cellAgentId(node);
  if (!k.income.available || agentId === null) return null;
  try {
    const head = BigInt(await node.world.provider.getBlockNumber());
    const writer = await k.income.namedWriter(agentId, head);
    if (writer === ZeroAddress) return null;
    const entries = await entriesOf(k.income.history(head), k.income.reputationAddress, agentId, writer, readFrom(node), head);
    const c = chainOf(agentId, writer, entries);
    const list = c.statements.map((st, i) => (st && !c.entries[i].revoked ? { s: st, feedbackIndex: c.entries[i].feedbackIndex } : null)).filter((x): x is NonNullable<typeof x> => x !== null);
    return { writer: getAddress(writer), agentId, list };
  } catch (e) {
    node.log(`  ledger: the statements of the agent's named writer could not be read (${String((e as Error)?.message ?? e).slice(0, 120)}); nothing is cited`);
    return null;
  }
}

async function namedAssetPostings(node: Node, s: LedgerStream, period: number, own: JournalPosting[]): Promise<JournalPosting[]> {
  const chainId = node.chainId;
  const account = getAddress(node.body.address);
  const timeOf = blockTimes(node);
  const out: JournalPosting[] = [];
  const kept = postingsOf(node);
  // what the books recorded already, by transaction and log; the transactions of the task settlements they record
  const recorded = new Set([...kept, ...own].map((p) => String((p.dimensions as { transfer?: string } | undefined)?.transfer ?? "")).filter(Boolean));
  const settlements = new Map<string, string>();
  for (const p of [...kept, ...own]) {
    if (!(p.dimensions as { taskRef?: string } | undefined)?.taskRef) continue;
    for (const e of (Array.isArray(p.evidence) ? p.evidence : []) as unknown[]) {
      const m = /transaction (0x[0-9a-fA-F]{64})/.exec(String((e as { ref?: string }).ref ?? ""));
      if (m) settlements.set(m[1].toLowerCase(), p.ref);
    }
  }
  const opened = s.block ?? 0;
  if (s.block !== null && periodOf(Math.max(await timeOf(opened), s.openedFrom), s.openedFrom, s.periodSeconds) === period) {
    for (const a of s.assets ?? []) {
      const cp = a.openingQuantity === null ? null : assetCarryOverPosting({ chainId, asset: a, at: Math.max(await timeOf(opened), s.openedFrom), period, quantity: BigInt(a.openingQuantity), block: opened, account });
      if (cp) out.push(cp);
    }
  }
  const { from, to } = await periodBlocks(node, s, period);
  if (to < from) return out;
  const logs = logReader(node);
  const statements = await namedWriterStatements(node);
  for (const a of s.assets ?? []) {
    const moves = [
      ...(await logs.transferLogs(a.address, account, BigInt(from), BigInt(to))).map((t) => ({ t, direction: "in" as const })),
      ...(await logs.transferLogsFrom(a.address, account, BigInt(from), BigInt(to))).map((t) => ({ t, direction: "out" as const })),
    ].sort((x, y) => (x.t.block === y.t.block ? x.t.log - y.t.log : x.t.block < y.t.block ? -1 : 1));
    for (const { t, direction } of moves) {
      const key = `${t.tx.toLowerCase()}:${t.log}`;
      if (t.value === 0n || getAddress(t.from) === getAddress(t.to) || recorded.has(key)) continue;
      recorded.add(key);
      const counterparty = accountRef(chainId, direction === "in" ? t.from : t.to);
      const statement = direction === "in" && statements ? citationFor({ reputation: node.kernel.income.reputationAddress, agentId: statements.agentId, writer: statements.writer, statements: statements.list }, a, account, t) : undefined;
      out.push(assetTransferPosting({ chainId, asset: a, at: await timeOf(Number(t.block)), period, direction, quantity: t.value, tx: t.tx, log: t.log, counterparty, settlement: settlements.get(t.tx.toLowerCase()), statement }));
    }
  }
  return out;
}

/** The account's balance of a named asset at a block (the period's end, or the block the native balance was read at). */
async function assetBalanceAt(node: Node, a: NamedAsset, block: number): Promise<bigint> {
  return BigInt(await new Contract(a.address, ERC20_ABI, node.world.provider).balanceOf(node.body.address, { blockTag: block }));
}

/** The last block mined before `end`, found by bisection from the stream's opening block. */
async function lastBlockBefore(node: Node, end: number, from: number): Promise<number> {
  const timeOf = blockTimes(node);
  let lo = from;
  let hi = await node.kernel.blockNumber();
  if ((await timeOf(hi)) < end) return hi;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((await timeOf(mid)) < end) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The account's balance at the period's end (the last block before it); an RPC without that state gives the current balance, and says so. */
export async function balanceAtEnd(node: Node, s: LedgerStream, end: number): Promise<LedgerClose["balance"]> {
  const block = await lastBlockBefore(node, end, s.block ?? 0);
  try {
    const wei = await node.world.provider.getBalance(node.body.address, block);
    return { wei: wei.toString(), block, source: "period-end" };
  } catch {
    const now = await node.kernel.blockNumber();
    return { wei: (await node.kernel.balance(node.body.address)).toString(), block: now, source: "after-end" };
  }
}

export interface ClosePlan {
  period: number;
  periodStart: number;
  periodEnd: number;
  postings: JournalPosting[];
  journal: Journal;
  close: ResolvedClose;
  gapWei: bigint;
  balance: LedgerClose["balance"];
  violations: unknown[];
  /** Revision 2: whether the account holds the stream's authorization now, as the registry will record for this close. */
  authorized: boolean;
}

/**
 * The close of a period: the postings of the closed periods as they were closed, this period's from the records, the
 * reconciliation (fixed once computed), resolved under FOGA's policy. A violation of the ERC's posting rules is returned,
 * never sent.
 */
export async function closePlan(node: Node, period: number): Promise<ClosePlan> {
  const s = await confirmedStream(node);
  if (!s) throw new Error("the cell has no stream (foga cell extend --covenants 8548 opens it)");
  const { start, end } = periodBounds(period, s.openedFrom, s.periodSeconds);
  let pending = node.store.getFact<PendingClose>(LEDGER_FACTS.pending(period));
  const earlier = postingsOf(node);
  if (!pending) {
    const own = await periodPostings(node, s, period);
    const balance = await balanceAtEnd(node, s, end);
    const book = [...earlier, ...own].reduce((a, p) => a + (p.amounts ?? []).filter((l) => l.account === "1000").reduce((x, l) => x + BigInt(String(l.amount).slice(1)), 0n), 0n);
    const gap = BigInt(balance.wei) - book;
    const gp = unattributedPosting({ chainId: node.chainId, ref: `unattributed-${period}`, at: end - 1, period, differenceWei: gap, account: node.body.address, block: balance.block });
    if (gp && balance.source === "after-end") gp.memo = `${gp.memo} (the balance was read at block ${balance.block}, after the period's end: the RPC keeps no state for the end block, so movements since the end are part of this difference)`;
    // @4 (3.2.0): each named asset's quantity reconciled to the account's balance of it at the same block
    const adjust: JournalPosting[] = [];
    for (const a of s.assets ?? []) {
      const held = await assetBalanceAt(node, a, balance.block);
      const ap = assetAdjustPosting({ chainId: node.chainId, asset: a, ref: `unattributed-${a.address.slice(2, 10)}-${period}`, at: end - 1, period, difference: held - assetQuantityOf([...earlier, ...own], a), account: node.body.address, block: balance.block });
      if (ap) adjust.push(ap);
    }
    pending = { period, postings: [...own, ...(gp ? [gp] : []), ...adjust], gapWei: gap.toString(), balance };
    node.store.setFact(LEDGER_FACTS.pending(period), pending);
  }
  const postings = [...earlier, ...pending.postings];
  // revision 2: the registry re-checks a Definition Controller's authorization at every close, so the document states
  // what it will record (a registry of an earlier revision records every close of the stream as held)
  const authorized = node.kernel.books.checksAuthorizationAtClose ? (await node.kernel.units.controllerOf(BigInt(s.unit.unitId))).toLowerCase() === node.body.address.toLowerCase() : true;
  const journal = journalOf(streamContext(node, s), postings, closeSpecsOf(s, closesOf(node), period, authorized));
  const res = resolveCellJournal(journal);
  return { period, periodStart: start, periodEnd: end, postings: pending.postings, journal, close: res.closes[res.closes.length - 1], gapWei: BigInt(pending.gapWei), balance: pending.balance, violations: res.violations, authorized };
}

/**
 * The stream as the node keeps it, its policy checked against the registry before a close (3.1.1): a record that names
 * another policy than the stream does on chain — 3.1.0 recorded its own policy for an opening 3.0.x had sent and it
 * resumed — is corrected to the chain's, so the close is resolved by the rules the stream was opened under.
 */
export async function confirmedStream(node: Node): Promise<LedgerStream | null> {
  const s = streamFact(node);
  if (!s) return null;
  const onChain = (await node.kernel.books.stream(BigInt(s.streamId))).policyId;
  const recorded = s.policyId ?? FOGA_POLICY_V1_ID;
  if (onChain.toLowerCase() === recorded.toLowerCase() || !fogaPolicyOf(onChain)) return s;
  const fixed: LedgerStream = { ...s, policyId: onChain };
  node.store.setFact(LEDGER_FACTS.stream, fixed);
  node.store.journal("ledger-policy-corrected", { streamId: s.streamId, recorded, onChain });
  node.log(`  ledger: stream ${s.streamId} names the policy ${onChain} on chain, not ${recorded} as recorded; the record follows the chain`);
  return fixed;
}

/** Keep the close document where the node serves it; its locator (closeURI). */
export function keepCloseDocument(node: Node, plan: ClosePlan): string {
  return keepLedgerDocument(node, `${LEDGER_FILES.closes}/${plan.period}.json`, plan.close.document);
}

/** Record a close the registry confirmed: the period's postings join the kept ones, the journal is published anew. */
export function recordClose(node: Node, plan: ClosePlan, closeURI: string, closeHash: string, confirmed: Confirmed | null): LedgerClose {
  node.store.setFact(LEDGER_FACTS.postings, [...postingsOf(node), ...plan.postings]);
  const fact: LedgerClose = {
    period: plan.period,
    periodStart: plan.periodStart,
    periodEnd: plan.periodEnd,
    closeHash,
    documentHash: plan.close.documentHash,
    closeURI,
    journalURI: "",
    postings: plan.close.tables.postingCount,
    debitTotal: plan.close.tables.debitTotal.toString(),
    gapWei: plan.gapWei.toString(),
    balance: plan.balance,
    txHash: confirmed?.txHash ?? null,
    at: new Date().toISOString(),
    ...(plan.authorized ? {} : { authorized: false }),
  };
  node.store.setFact(LEDGER_FACTS.closes, [...closesOf(node).filter((c) => c.period !== plan.period), fact]);
  fact.journalURI = keepLedgerDocument(node, LEDGER_FILES.journal, publishedJournal(node));
  node.store.setFact(LEDGER_FACTS.closes, [...closesOf(node).filter((c) => c.period !== plan.period), fact]);
  node.store.journal("ledger-closed", { period: fact.period, closeHash, postings: fact.postings, gapWei: fact.gapWei, txHash: fact.txHash });
  return fact;
}

/** How the cell's latest close is cited (D5): the economics report and the card name it with what makes it unambiguous. */
export function latestCloseReference(node: Node): Record<string, unknown> | null {
  const s = streamFact(node);
  const closes = closesOf(node);
  if (!s || !closes.length) return null;
  const last = closes.reduce((a, b) => (b.period > a.period ? b : a));
  return closeReference({ chainId: node.chainId, registry: s.registry, ctx: streamContext(node, s), close: { closeHash: last.closeHash, periodIndex: last.period, version: 1, periodStart: last.periodStart, periodEnd: last.periodEnd }, registryRevision: node.kernel.books.registryRevision });
}

// ------------------------------------------------------------------------------------------------ reviews

export interface ReviewPlan {
  streamId: bigint;
  period: number;
  onchainCloseHash: string;
  recomputed: string | null;
  report: Record<string, unknown> | null;
  refusal: string | null;
}

/**
 * A Recomputation review of another cell's close (D2): its published journal replayed under FOGA's policy in its own
 * stream's context, the close rebuilt and compared with the close the registry keeps for that period.
 */
export async function reviewPlan(node: Node, o: { journal: Journal; journalURI: string; period: number }): Promise<ReviewPlan> {
  const k = node.kernel;
  const streamId = BigInt(o.journal.stream.streamId ?? 0);
  const none = (refusal: string, onchain = "0x" + "00".repeat(32)): ReviewPlan => ({ streamId, period: o.period, onchainCloseHash: onchain, recomputed: null, report: null, refusal });
  const stream = await k.books.stream(streamId).catch(() => null);
  if (!stream || stream.issuer === "0x0000000000000000000000000000000000000000") return none(`stream ${streamId} does not exist in the world's registry`);
  if (getAddress(stream.issuer) === getAddress(node.body.address)) return none(`stream ${streamId} is this cell's own: a cell does not review its own close — a review is a third party's`);
  if (!fogaPolicyOf(stream.policyId)) return none(`stream ${streamId} is kept under policy ${stream.policyId}, not one of FOGA's (${FOGA_POLICY_ID}; ${FOGA_POLICY_V2_ID} of 3.1.0, ${FOGA_POLICY_V1_ID} of 3.0.x): this node recomputes FOGA's policies alone`);
  const named = policyIdOfJournal(o.journal);
  if (!named) return none(`the journal at ${o.journalURI} names the policy ${String(o.journal.stream.policy)}, which is not one of FOGA's`);
  if (named.toLowerCase() !== stream.policyId.toLowerCase()) return none(`the journal at ${o.journalURI} is resolved under policy ${named}, while stream ${streamId} names ${stream.policyId}`);
  const onchain = await k.books.latestClose(streamId, o.period);
  if (/^0x0+$/.test(onchain)) return none(`period ${o.period} of stream ${streamId} has no close`);
  const res = resolveCellJournal(o.journal);
  const close = res.closes.find((c) => c.periodIndex === o.period);
  if (!close) return none(`the journal at ${o.journalURI} has no close of period ${o.period}`, onchain);
  // revision 2: the authorization of the close as the registry records it (null on a registry of an earlier revision)
  const recordedAuthorization = (await k.books.closeOf(onchain)).authorizationVerified;
  const report = recomputationReport({ chainId: node.chainId, reviewer: node.body.address, close, onchainCloseHash: onchain, journalURI: o.journalURI, recordedAuthorization });
  return { streamId, period: o.period, onchainCloseHash: onchain, recomputed: close.closeHash, report, refusal: res.violations.length ? `the journal breaks the ERC's posting rules: ${JSON.stringify(res.violations).slice(0, 300)}` : null };
}

export function reviewInput(node: Node, report: Record<string, unknown>): { input: unknown[]; uri: string } {
  const hash = keccakJcs(report);
  const uri = keepLedgerDocument(node, `${LEDGER_FILES.reviews}/${hash}.json`, report);
  return { input: reviewInputOf(report, uri), uri };
}

export { FOGA_POLICY, FOGA_POLICY_ID, FOGA_POLICY_V1_ID, nativeDenomination };
