import { ZeroAddress, type Contract, type ContractRunner } from "ethers";
import { BASE_CHART_V1 } from "./atb-chart.js";
import { ATB } from "./atb.js";
import { AUTHORIZATION, BASIS, MEASUREMENT, PERIOD_ACTIVITY, REVIEW_CONCLUSION, REVIEW_KIND, ZERO32, closeInputOf, denominationId, loadChart, policyIdOf, resolveJournal, type CloseSpec, type AccountingPolicy, type Journal, type JournalPosting, type Resolution, type ResolvedClose } from "./atb-resolve.js";
import { resolveJournal as resolveJournalR0 } from "./atb-resolve-r0.js";
import { accountRef, dataUriJcs, keccakJcs } from "./canonical.js";
import { eventArgs, type World } from "./world.js";

/**
 * A FOGA cell's books (ERC-8548, 3.0.0; docs/ledger.md). The cell account is the issuer of a Self stream bound to the
 * cell's ERC-8454 unit (it is the unit's Definition Controller, so the registry verifies the authorization on chain);
 * the operator closes each period through the account, the owner having opened the one call that takes; the postings
 * come from what the cell's own records say happened, under FOGA's accounting policy below, and are published with every
 * close so that anyone can recompute it. On a public chain the stream is commit-only (Tier A): the registry keeps the
 * closes, the roots and the document hash; the journal itself is a document of the cell.
 */

/** The native currency of a chain, as the series and the unit of account name it (CAIP-19). */
export function nativeDenomination(chainId: number | bigint): string {
  return `eip155:${chainId}/slip44:60`;
}

/** The series alias FOGA's journals use for the native currency (quantities in wei). */
export const NATIVE = "native";

/** 30 days, the public cadence (D4); a genesis run closes short periods. */
export const PUBLIC_PERIOD_SECONDS = 30 * 86_400;

/**
 * FOGA's accounting policy of 3.0.x (D3), content-addressed: the policy id a stream names is keccak256 of this document's
 * JCS form, the same on every chain. The unit of account is the native currency of the stream's chain, in its smallest
 * unit, so no price is ever read; what the cell holds or uses in anything else is kept as a quantity with its own
 * identifier, and a measurement gap is disclosed where no amount can be established. Written for ERC-8548 before its
 * revision 1; a stream opened under it keeps it, and its closes are resolved by that revision's rules (3.1.0).
 */
export const FOGA_POLICY_V1 = {
  atb: "1.0",
  kind: "accounting-policy",
  id: "foga:policy:native-accrual@1",
  summary: "Accounting policy of FOGA cells: accrual recognition in the native currency of the chain the stream is on, amounts in its smallest unit (wei), Base Chart v1, the cash scope limited to the cell account's native balance.",
  unitOfAccount: "the native currency of the stream's chain, in its smallest unit (the stream names it as eip155:<chainId>/slip44:60)",
  amountDecimals: 0,
  recognitionBasis: "accrual",
  chart: "atb:chart:base@1",
  cashScope: {
    accounts: ["1000"],
    note: "The cell account's native balance. A deposit into an escrow or a tender's vault (1500), receivables (1100, 1120) and anything held in another asset (1400) are outside it.",
  },
  measurement: {
    nativeCurrency: "At its amount: the unit of account is the currency itself, so no price is read and no conversion is made.",
    otherAssets: "Tokens and capacity other than the native currency are kept as quantities under their own identifiers (CAIP-19, or the ERC-8506 series); where no amount in the unit of account can be established they carry zero amount and the posting discloses a measurement gap.",
    inferenceCapacity: "ERC-8506 units are quantities. A hold before a model call is a commitment (memorandum 9000/9900), released when the request settles; the reported usage is an expense (5000) at the price the cell's configuration declares, owed to the provider (2000) until paid; the payment settles that payable, once.",
  },
  recognition: {
    taskIncome: "When the acceptance of a fulfillment becomes unconditional and the reward reaches the cell account (an ERC-8414 acceptance or settlement whose fulfiller is the account).",
    swarmDistribution: "A distribution a swarm account pays the cell for its part in the swarm's work is task income of the cell when it is received; the swarm's own books are the swarm's.",
    serviceIncome: "When the service has been delivered and the consideration is released to the cell.",
    gas: "The gas of every transaction the cell's keys send for it is an expense when the transaction is mined (5030), recognized once per transaction. Paid from the operator's or the owner's key, outside the account, it is an obligation of the cell settled by its owner without a repayment obligation: a non-cash contribution (3000).",
    ownerFunding: "Native currency the owner sends into the cell account is a cash contribution (3000); a sweep to the owner is a distribution (3100).",
    escrow: "A deposit into an escrow or a tender's vault stays an asset of the cell (1500) until it is charged, refunded or released.",
  },
  cashFlows: {
    operating: "Task, service and swarm settlements received, escrow deposits and releases, payments to providers.",
    investing: "Acquisition or disposal of rights, skill tokens and assets other than the native currency.",
    financing: "The owner's contributions and the sweeps to the owner.",
    carryOver: "The account's balance when the stream opens is carried in, not a flow.",
  },
  periods: {
    clock: "UTC",
    convention: "[start, end)",
    cadence: "P30D",
    note: "Periods are consecutive and do not overlap: each starts where the previous one ended, the first at the stream's openedFrom. A genesis run on a local chain closes periods of minutes.",
  },
  reconciliation: "At every close the cash account is reconciled to the account's native balance on chain at the period's end: a difference the cell's records do not explain is posted as an unattributed movement (into 3000, or out to 5900) and disclosed as a measurement gap.",
  corrections: {
    priorPeriodAdjustment: "An estimate change from new information is recognized in the current period (posting kind 2 with a correctionRef).",
    restatement: "A material error of a closed period is corrected by a revision of that period (posting kind 5 with a correctionRef); later closed periods are re-issued from the revised opening.",
  },
  rounding: "Amounts are integers in wei; no conversion is made.",
} as const;

export const FOGA_POLICY_V1_ID = policyIdOf(FOGA_POLICY_V1);

/**
 * FOGA's accounting policy of 3.1.0 under ERC-8548 revision 1, kept byte for byte: the policy of 3.0.x with what revision 1
 * asks every policy to state — the flags it applies (cash scope, restricted, custody and capacity, so the split of rights
 * and the capacity note are determinable), its lot-measured accounts (none: the unit of account is the native currency,
 * and anything else is a quantity without a cost basis), its profile (custom: no base profile counts in the native
 * currency) and the grace for re-issuing a close after a revision. A stream opened by 3.1.0 names it and keeps it. Its id
 * is outside the policy-id namespace of the ERC's schema and it keeps the top-level reconciliation statement the schema
 * does not allow, so a stream opened from 3.1.1 on is kept under FOGA_POLICY instead.
 */
export const FOGA_POLICY_V2 = {
  ...FOGA_POLICY_V1,
  id: "foga:policy:native-accrual@2",
  flagsApplied: ["cash-scope", "restricted", "custody", "capacity"],
  lots: {
    method: "fifo",
    accounts: [],
    note: "No account is measured by cost lots: the unit of account is the native currency, kept at its amount, and tokens or capacity in anything else are quantities under their own identifiers, a measurement gap where no amount can be established.",
  },
  profile: { kind: "custom", name: "FOGA cells: accrual in the native currency of the stream's chain" },
  revisions: {
    reissueGraceDays: 30,
    note: "A close that carries from an affected or superseded close is provisional for 30 days from the supersession, then overdue until re-issued from the revised opening.",
  },
} as const;

export const FOGA_POLICY_V2_ID = policyIdOf(FOGA_POLICY_V2);

const { reconciliation: RECONCILIATION, ...V1_STATEMENTS } = FOGA_POLICY_V1;

/**
 * FOGA's accounting policy from 3.1.1 (ERC-8548 revision 1), the policy of every stream opened from that release on: the
 * statements of 3.1.0's policy in the form the ERC's accounting-policy schema takes — the id in the extension namespace
 * (`x:foga`), the reconciliation among the measurement statements — so a reader that holds FOGA's documents to the ERC's
 * schemas reads them (test/ledger.test.ts validates the policy, the journal, the close, the authorization and the review).
 */
export const FOGA_POLICY = {
  ...V1_STATEMENTS,
  id: "x:foga:policy:native-accrual@3",
  measurement: { ...FOGA_POLICY_V1.measurement, reconciliation: RECONCILIATION },
  flagsApplied: FOGA_POLICY_V2.flagsApplied,
  lots: FOGA_POLICY_V2.lots,
  profile: FOGA_POLICY_V2.profile,
  revisions: FOGA_POLICY_V2.revisions,
} as const;

export const FOGA_POLICY_ID = policyIdOf(FOGA_POLICY);

export type FogaPolicy = typeof FOGA_POLICY | typeof FOGA_POLICY_V2 | typeof FOGA_POLICY_V1;

/**
 * The policies a FOGA stream may name — a stream keeps the policy it was opened under — with the revision of ERC-8548
 * its closes are resolved by and the form of the journal it publishes: `3.0` (no policy named, the stream id a string),
 * `3.1.0` (the policy named, the stream id a string) or `atb` (the journal schema's form: `atb`, `kind`, the stream id an
 * integer, the policy named).
 */
export interface FogaPolicyEntry {
  policy: FogaPolicy;
  policyId: string;
  revision: 0 | 1;
  journal: "3.0" | "3.1.0" | "atb";
}

export const FOGA_POLICIES: readonly FogaPolicyEntry[] = [
  { policy: FOGA_POLICY, policyId: FOGA_POLICY_ID, revision: 1, journal: "atb" },
  { policy: FOGA_POLICY_V2, policyId: FOGA_POLICY_V2_ID, revision: 1, journal: "3.1.0" },
  { policy: FOGA_POLICY_V1, policyId: FOGA_POLICY_V1_ID, revision: 0, journal: "3.0" },
];

/** A FOGA policy by the policy id a stream names on chain. */
export function fogaPolicyOf(policyId: string): FogaPolicyEntry | undefined {
  const id = policyId.toLowerCase();
  return FOGA_POLICIES.find((e) => e.policyId.toLowerCase() === id);
}

/** A FOGA policy by the id a journal names (`stream.policy`); a journal that names none was published under 3.0.x's. */
export function fogaPolicyNamed(id: string | undefined): FogaPolicyEntry | undefined {
  return FOGA_POLICIES.find((e) => e.policy.id === (id ?? FOGA_POLICY_V1.id));
}

function fogaPolicyFor(policyId: string | undefined, what: string): FogaPolicyEntry {
  const entry = fogaPolicyOf(policyId ?? FOGA_POLICY_ID);
  if (!entry) throw new Error(`${what} names the policy ${policyId}, which is not one of FOGA's`);
  return entry;
}

export const FOGA_CHART = loadChart(BASE_CHART_V1);

/** What a stream is bound to: one version of the cell's ERC-8454 unit. */
export interface UnitBinding {
  unitRegistry: string;
  unitId: bigint;
  unitVersion: number;
  boundaryHash: string;
}

export interface StreamContext {
  chainId: number;
  issuer: string;
  streamId: bigint;
  unit: UnitBinding;
  openedFrom: number;
  periodSeconds: number;
  authorizationHash: string;
  /** The policy id the stream names on chain (3.1.0); absent for a stream under the current policy (FOGA_POLICY_ID). */
  policyId?: string;
}

/** The reporting authorization of a Self stream whose issuer is the unit's Definition Controller (Section 4.2). */
export function authorizationDocument(p: { chainId: number; issuer: string; unit: UnitBinding; validFrom: number }): Record<string, unknown> {
  return {
    atb: "1.0",
    kind: "reporting-authorization",
    unit: { registry: p.unit.unitRegistry, unitId: Number(p.unit.unitId), version: p.unit.unitVersion, boundaryHash: p.unit.boundaryHash },
    authorizationKind: "definition-controller",
    issuer: accountRef(p.chainId, p.issuer),
    grantedBy: "The unit definition names the cell account as its Definition Controller; the account issues the unit's books, and its operator closes them through the account under the one call its owner opened.",
    scope: "Everything the unit definition lists: the cell account, its native balance, the tenders it fulfils and posts, the escrows it deposits into, the gas its keys spend for it and the model requests it meters.",
    validFrom: new Date(p.validFrom * 1000).toISOString(),
    evidence: ["the unit definition of the cell's ERC-8454 unit, authorities section"],
  };
}

/** The stream descriptor the registry's descriptorURI points at. */
export function streamDescriptor(p: { chainId: number; issuer: string; unit: UnitBinding; openedFrom: number; periodSeconds: number; policyId?: string }): Record<string, unknown> {
  const policy = fogaPolicyFor(p.policyId, "the stream descriptor");
  return {
    atb: "1.0",
    kind: "stream-descriptor",
    issuer: accountRef(p.chainId, p.issuer),
    unit: { registry: p.unit.unitRegistry, unitId: Number(p.unit.unitId), version: p.unit.unitVersion, boundaryHash: p.unit.boundaryHash },
    basis: "self",
    measurement: "financial",
    tier: "A (commit-only: the journal is published with every close)",
    unitOfAccount: nativeDenomination(p.chainId),
    amountDecimals: 0,
    policy: policy.policy.id,
    policyId: policy.policyId,
    chart: BASE_CHART_V1.id,
    chartId: FOGA_CHART.chartId,
    openedFrom: new Date(p.openedFrom * 1000).toISOString(),
    periodSeconds: p.periodSeconds,
    closes: "the cell's operator, through the cell account (execute), once a period has ended",
  };
}

/** The StreamInput of ATBRegistry.openStream for a cell's Self stream (Tier A, D1), under the policy given (FOGA_POLICY by default). */
export function streamInput(p: { chainId: number; issuer: string; unit: UnitBinding; openedFrom: number; periodSeconds: number; authorizationURI: string; descriptorURI: string; policyId?: string }): unknown[] {
  const policy = fogaPolicyFor(p.policyId, "the stream input");
  const authorization = authorizationDocument({ chainId: p.chainId, issuer: p.issuer, unit: p.unit, validFrom: p.openedFrom });
  return [[p.unit.unitRegistry, p.unit.unitId, p.unit.unitVersion, p.unit.boundaryHash], BASIS.self, MEASUREMENT.financial, AUTHORIZATION["definition-controller"], policy.policyId, denominationId(nativeDenomination(p.chainId)), p.openedFrom, keccakJcs(authorization), p.authorizationURI, p.descriptorURI, ZeroAddress];
}

/** The period a moment falls in: [openedFrom + (i-1)·len, openedFrom + i·len), 1-based. */
export function periodOf(at: number, openedFrom: number, periodSeconds: number): number {
  if (at < openedFrom) throw new Error(`${at} is before the stream opened (${openedFrom})`);
  return Math.floor((at - openedFrom) / periodSeconds) + 1;
}

export function periodBounds(index: number, openedFrom: number, periodSeconds: number): { start: number; end: number } {
  return { start: openedFrom + (index - 1) * periodSeconds, end: openedFrom + index * periodSeconds };
}

// ------------------------------------------------------------------------------------------------ postings

const iso = (t: number): string => new Date(t * 1000).toISOString();
const evidenceOf = (chainId: number, claim: string, txs: string[], note?: string) => txs.map((tx) => ({ claim, source: "onchain", ref: `eip155:${chainId} transaction ${tx}`, ...(note ? { note } : {}) }));

/** The account's balance when the stream opened, carried in (the owner's earlier funding and income). */
export function carryOverPosting(p: { chainId: number; at: number; period: number; amountWei: bigint; block: number; account: string }): JournalPosting {
  return {
    ref: "open",
    period: p.period,
    occurredAt: iso(p.at),
    kind: "carry-over",
    memo: "The cell account's native balance when the stream opened",
    amounts: [{ account: "1000", amount: `@${p.amountWei}` }, { account: "3000", amount: `@${-p.amountWei}` }],
    quantities: [{ account: "1000", series: NATIVE, quantity: p.amountWei.toString(), crossing: "in" }],
    measurement: { basis: "carry-over", source: "the account's balance on chain at the opening block" },
    evidence: [{ claim: "amount", source: "onchain", ref: `eip155:${p.chainId} balance of ${p.account.toLowerCase()} at block ${p.block}` }],
  };
}

/** Task income received by the account: a tender's settlement, or a swarm account's distribution of the swarm's reward. */
export function incomePosting(p: { chainId: number; ref: string; at: number; period: number; amountWei: bigint; tx: string; taskRef: string; via?: string; counterparty: string }): JournalPosting {
  return {
    ref: p.ref,
    period: p.period,
    occurredAt: iso(p.at),
    kind: "normal",
    cashActivity: "operating",
    memo: p.via ? `Task income received through ${p.via}` : "Task income: the reward of an accepted fulfillment",
    amounts: [{ account: "1000", amount: `@${p.amountWei}` }, { account: "4000", amount: `@${-p.amountWei}` }],
    quantities: [{ account: "1000", series: NATIVE, quantity: p.amountWei.toString(), crossing: "in" }],
    dimensions: { taskRef: p.taskRef, counterparty: p.counterparty, ...(p.via ? { via: p.via } : {}) },
    evidence: evidenceOf(p.chainId, "occurrence", [p.tx]),
  };
}

/** The gas the cell's keys spent for it in a period, paid outside the account and settled by the owner (one posting per period). */
export function gasPosting(p: { chainId: number; ref: string; at: number; period: number; txs: { tx: string; wei: bigint }[]; payer: string }): JournalPosting | null {
  const total = p.txs.reduce((a, t) => a + t.wei, 0n);
  if (total === 0n) return null;
  return {
    ref: p.ref,
    period: p.period,
    occurredAt: iso(p.at),
    kind: "normal",
    support: "obligation-settled",
    memo: `Gas of ${p.txs.length} transaction(s) sent for the cell, paid by its keys and settled by its owner`,
    amounts: [{ account: "5030", amount: `@${total}` }, { account: "3000", amount: `@${-total}` }],
    dimensions: { payer: p.payer, transactions: p.txs.length },
    measurement: { basis: "contract", source: "gasUsed times effectiveGasPrice of each receipt" },
    evidence: p.txs.map((t) => ({ claim: "amount", source: "onchain", ref: `eip155:${p.chainId} transaction ${t.tx}`, amount: t.wei.toString() })),
  };
}

/** Native currency the owner sent into the account (a cash contribution), or a sweep to the owner (a distribution). */
export function ownerPosting(p: { chainId: number; ref: string; at: number; period: number; amountWei: bigint; tx: string; owner: string; direction: "in" | "out" }): JournalPosting {
  const inbound = p.direction === "in";
  return {
    ref: p.ref,
    period: p.period,
    occurredAt: iso(p.at),
    kind: "normal",
    cashActivity: "financing",
    ...(inbound ? { support: "cash-contribution" as const } : {}),
    memo: inbound ? "The owner funds the cell account" : "A sweep of the cell account to its owner",
    amounts: inbound ? [{ account: "1000", amount: `@${p.amountWei}` }, { account: "3000", amount: `@${-p.amountWei}` }] : [{ account: "3100", amount: `@${p.amountWei}` }, { account: "1000", amount: `@${-p.amountWei}` }],
    quantities: [{ account: "1000", series: NATIVE, quantity: (inbound ? p.amountWei : -p.amountWei).toString(), crossing: inbound ? "in" : "out" }],
    dimensions: { payer: inbound ? p.owner : undefined, counterparty: p.owner },
    evidence: evidenceOf(p.chainId, "occurrence", [p.tx]),
  };
}

/** A movement of the account's balance the cell's records do not explain (D3, reconciliation): disclosed as a measurement gap. */
export function unattributedPosting(p: { chainId: number; ref: string; at: number; period: number; differenceWei: bigint; account: string; block: number }): JournalPosting | null {
  if (p.differenceWei === 0n) return null;
  const inbound = p.differenceWei > 0n;
  const abs = inbound ? p.differenceWei : -p.differenceWei;
  return {
    ref: p.ref,
    period: p.period,
    occurredAt: iso(p.at),
    kind: "normal",
    cashActivity: "operating",
    memo: inbound ? "An increase of the account's balance the cell's records do not explain" : "A decrease of the account's balance the cell's records do not explain",
    amounts: inbound ? [{ account: "1000", amount: `@${abs}` }, { account: "3000", amount: `@${-abs}` }] : [{ account: "5900", amount: `@${abs}` }, { account: "1000", amount: `@${-abs}` }],
    quantities: [{ account: "1000", series: NATIVE, quantity: (inbound ? abs : -abs).toString(), crossing: inbound ? "in" : "out" }],
    measurement: { status: "gap", reason: "unattributed movement of the cash account found at reconciliation", affects: ["position", "result"] },
    evidence: [{ claim: "amount", source: "onchain", ref: `eip155:${p.chainId} balance of ${p.account.toLowerCase()} at block ${p.block}` }],
  };
}

// ------------------------------------------------------------------------------------------------ journals and closes

/**
 * The journal of a cell's stream as it publishes it: the stream, the native series, the postings, the close specs. The
 * postings are kept in the order they were posted within each period and the periods in order, and each close takes
 * the postings of its period and the ones before (its cutoff): a posting of a later period is posted once the earlier
 * period has closed, as the journal contract requires.
 */
export function journalOf(ctx: StreamContext, postings: JournalPosting[], closes: CloseSpec[]): Journal {
  const ordered = postings.map((p, i) => ({ p, i })).sort((a, b) => a.p.period - b.p.period || a.i - b.i).map((x) => x.p);
  const specs = closes.map((c) => (c.cutoff !== undefined || c.openRevision ? c : { ...c, cutoff: ordered.filter((p) => p.period <= c.period).length }));
  postings = ordered;
  closes = specs;
  // the journal keeps the form it was first published in: 3.0.x's and 3.1.0's streams as they were, a stream opened from
  // 3.1.1 on in the form of the ERC's journal schema (its stream id an integer, which a JSON number carries exactly only
  // up to 2^53 - 1)
  const policy = fogaPolicyFor(ctx.policyId, `stream ${ctx.streamId}`);
  const atb = policy.journal === "atb";
  if (atb && !(ctx.streamId >= 1n && ctx.streamId <= BigInt(Number.MAX_SAFE_INTEGER))) throw new Error(`stream ${ctx.streamId} is not an id a journal can carry as a JSON integer`);
  return {
    ...(atb ? { atb: "1.0", kind: "journal" } : {}),
    case: `foga-cell ${accountRef(ctx.chainId, ctx.issuer)} stream ${ctx.streamId}`,
    stream: {
      streamId: atb ? Number(ctx.streamId) : ctx.streamId.toString(),
      unit: { registry: ctx.unit.unitRegistry, unitId: Number(ctx.unit.unitId), version: ctx.unit.unitVersion, boundaryHash: ctx.unit.boundaryHash },
      basis: "self",
      authorization: { kind: "definition-controller", document: ctx.authorizationHash },
      measurement: "financial",
      unitOfAccount: nativeDenomination(ctx.chainId),
      amountDecimals: 0,
      openedFrom: iso(ctx.openedFrom),
      coverage: { wallets: [accountRef(ctx.chainId, ctx.issuer)], keys: "the cell's operator and owner keys pay its gas", unknown: [] },
      // revision 1: a reader picks the policy from the journal (the default is a USD base profile), so a stream under a
      // revision-1 policy names it; a stream under the 3.0.x policy keeps the journal it always published
      ...(policy.revision === 0 ? {} : { policy: policy.policy.id }),
    },
    series: { [NATIVE]: nativeDenomination(ctx.chainId) },
    postings,
    closes,
  };
}

/**
 * A cell's journal resolved under the policy it names (3.1.0): a journal that names a revision-1 policy is resolved by
 * ERC-8548 revision 1 (lot table, flags, authorization as recorded); one that names none, as every journal 3.0.x
 * published, belongs to a stream under the 3.0.x policy and is resolved by the rules it was closed under, so a close
 * made then is recomputed to the same hash now.
 */
export function resolveCellJournal(journal: Journal): Resolution {
  const named = journal.stream.policy as string | undefined;
  const policy = fogaPolicyNamed(named);
  if (!policy) throw new Error(`the journal names the policy ${named}, which is not FOGA's`);
  if (policy.revision === 0) return resolveJournalR0(journal as never, { chart: BASE_CHART_V1, policy: FOGA_POLICY_V1 as never }) as unknown as Resolution;
  return resolveJournal(journal, { chart: BASE_CHART_V1, policy: policy.policy as unknown as AccountingPolicy });
}

/** The policy id a cell journal resolves under (the one its stream must name on chain); null for a policy that is not FOGA's. */
export function policyIdOfJournal(journal: Journal): string | null {
  return fogaPolicyNamed(journal.stream.policy as string | undefined)?.policyId ?? null;
}

/** A Recomputation review (Section 7): the close rebuilt from the issuer's published journal, in its stream's context. */
export function recomputationReport(p: { chainId: number; reviewer: string; close: ResolvedClose; onchainCloseHash: string; journalURI: string }): Record<string, unknown> {
  const same = p.close.closeHash.toLowerCase() === p.onchainCloseHash.toLowerCase();
  return {
    atb: "1.0",
    kind: "review",
    closeHash: p.onchainCloseHash,
    closeVersion: p.close.version,
    reviewer: accountRef(p.chainId, p.reviewer),
    reviewKind: "recomputation",
    conclusion: same ? "consistent" : "inconsistent",
    scope: { claims: ["amount", "classification"], periods: [p.close.periodIndex], sources: [`the published journal (${p.close.tables.postingCount} postings in the period) at ${p.journalURI}`], notCovered: ["the off-chain evidence of each posting was not obtained from its counterparties"] },
    procedures: ["Replayed the journal under the stream's policy and chart, in the stream's own context (the posting hashes include the stream id); rebuilt the trial balance, the quantity register and the statements; compared the roots, the totals, the document hash and the close hash with the close the registry keeps."],
    findings: [{ claim: "amount", result: same ? "consistent" : "exception", note: same ? `close hash ${p.close.closeHash} recomputed` : `recomputed ${p.close.closeHash}, the registry keeps ${p.onchainCloseHash}` }],
  };
}

/** The ReviewInput of ATBRegistry.review for a recomputation report. */
export function reviewInputOf(report: Record<string, unknown>, reportURI: string): unknown[] {
  const conclusion = REVIEW_CONCLUSION[report.conclusion as keyof typeof REVIEW_CONCLUSION];
  return [report.closeHash, REVIEW_KIND.recomputation, conclusion, keccakJcs(report.scope), keccakJcs(report), reportURI];
}

/**
 * How a cell's close is cited elsewhere (D5): the ERC-8523 economics report and the card name a close by its hash
 * together with what makes it unambiguous — the chain, the registry, the unit, the stream, the period and its version,
 * the policy and the revision of the ERC the registry implements.
 */
export function closeReference(p: { chainId: number; registry: string; ctx: StreamContext; close: { closeHash: string; periodIndex: number; version: number; periodStart: number; periodEnd: number } }): Record<string, unknown> {
  const policy = fogaPolicyFor(p.ctx.policyId, `stream ${p.ctx.streamId}`);
  return {
    standard: "ERC-8548",
    revision: policy.revision === 0 ? "agent-trial-balance 1c21fca" : "agent-trial-balance de0c4d1 (revision 1)",
    chainId: p.chainId,
    registry: p.registry.toLowerCase(),
    unit: { registry: p.ctx.unit.unitRegistry.toLowerCase(), unitId: p.ctx.unit.unitId.toString(), version: p.ctx.unit.unitVersion },
    streamId: p.ctx.streamId.toString(),
    period: { index: p.close.periodIndex, version: p.close.version, start: iso(p.close.periodStart), end: iso(p.close.periodEnd) },
    policy: { id: policy.policy.id, policyId: policy.policyId },
    closeHash: p.close.closeHash,
  };
}

export const PERIOD_ACTIVITY_NAME = Object.fromEntries(Object.entries(PERIOD_ACTIVITY).map(([k, v]) => [v, k])) as Record<number, string>;

/** ERC-8548's two contracts as a cell uses them: the registry (streams, closes, reviews) and, for Tier B, the journal. */
export class Books {
  constructor(readonly world: World) {}

  get available(): boolean {
    return this.world.has(ATB.registry);
  }
  get registryAddress(): string {
    return this.world.address(ATB.registry);
  }
  registry(runner?: ContractRunner): Contract {
    return this.world.contract(ATB.registry, runner);
  }
  journal(runner?: ContractRunner): Contract {
    return this.world.contract(ATB.journal, runner);
  }

  encodeOpenStream(input: unknown[]): string {
    return this.registry().interface.encodeFunctionData("openStream", [input]);
  }
  encodeClosePeriod(close: ResolvedClose, closeURI: string): string {
    return this.registry().interface.encodeFunctionData("closePeriod", [closeInputOf(close, closeURI)]);
  }
  encodeReview(input: unknown[]): string {
    return this.registry().interface.encodeFunctionData("review", [input]);
  }
  get closePeriodSelector(): string {
    return this.registry().interface.getFunction("closePeriod")!.selector;
  }

  streamIdFromReceipt(receipt: any): bigint {
    return BigInt(eventArgs(this.registry().interface, receipt, "StreamOpened", this.registryAddress).streamId);
  }
  closeHashFromReceipt(receipt: any): string {
    return eventArgs(this.registry().interface, receipt, "PeriodClosed", this.registryAddress).closeHash;
  }
  reviewIdFromReceipt(receipt: any): string {
    return eventArgs(this.registry().interface, receipt, "Reviewed", this.registryAddress).reviewId;
  }

  async stream(streamId: bigint): Promise<{ issuer: string; unit: UnitBinding; basis: number; measurement: number; authorizationKind: number; authorizationVerified: boolean; periodCount: number; openedFrom: number; policyId: string; unitOfAccount: string; authorizationHash: string; journal: string; descriptorURI: string }> {
    const s = await this.registry().streamOf(streamId);
    return { issuer: s.issuer, unit: { unitRegistry: s.unit.unitRegistry, unitId: BigInt(s.unit.unitId), unitVersion: Number(s.unit.unitVersion), boundaryHash: s.unit.boundaryHash }, basis: Number(s.basis), measurement: Number(s.measurement), authorizationKind: Number(s.authorizationKind), authorizationVerified: Boolean(s.authorizationVerified), periodCount: Number(s.periodCount), openedFrom: Number(s.openedFrom), policyId: s.policyId, unitOfAccount: s.unitOfAccount, authorizationHash: s.authorizationHash, journal: s.journal, descriptorURI: s.descriptorURI };
  }
  async latestClose(streamId: bigint, periodIndex: number): Promise<string> {
    return this.registry().latestClose(streamId, periodIndex);
  }
  async closeOf(closeHash: string): Promise<{ streamId: bigint; periodIndex: number; version: number; issuer: string; documentHash: string; closeURI: string; journalRoot: string; trialBalanceRoot: string; debitTotal: bigint; creditTotal: bigint }> {
    const c = await this.registry().closeOf(closeHash);
    return { streamId: BigInt(c.streamId), periodIndex: Number(c.periodIndex), version: Number(c.version), issuer: c.issuer, documentHash: c.documentHash, closeURI: c.closeURI, journalRoot: c.journalRoot, trialBalanceRoot: c.trialBalanceRoot, debitTotal: BigInt(c.debitTotal), creditTotal: BigInt(c.creditTotal) };
  }
  async computeCloseHash(close: ResolvedClose, closeURI: string): Promise<string> {
    return this.registry().computeCloseHash(closeInputOf(close, closeURI), close.version);
  }
  async reviews(closeHash: string): Promise<{ reviewId: string; reviewer: string; kind: number; conclusion: number; reportHash: string }[]> {
    const n = Number(await this.registry().reviewCount(closeHash));
    const out = [];
    for (let i = 0; i < n; i++) {
      const id = await this.registry().reviewAt(closeHash, i);
      const r = await this.registry().reviewOf(id);
      out.push({ reviewId: id, reviewer: r.reviewer, kind: Number(r.kind), conclusion: Number(r.conclusion), reportHash: r.reportHash });
    }
    return out;
  }
}

export { ZERO32, dataUriJcs };
