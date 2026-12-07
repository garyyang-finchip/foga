import { AbiCoder, concat, keccak256, toUtf8Bytes } from "ethers";
import { jcs } from "./canonical.js";

/**
 * ERC-8548's period close, computed off chain (3.0.0): a journal (an ordered list of postings) replayed under a chart
 * and a policy gives, for each close, the quantity register, the trial balance, the three roots, the totals, the four
 * statements with their notes and indicators, the canonical period-close document, its documentHash and the close
 * hash the registry computes. A TypeScript port of the reference resolver of the ERC's repository (tools/lib/atb.js,
 * CC0), held to the ERC's acceptance vectors byte for byte (test/atb.test.ts). A cell's node uses it to close its own
 * periods on Tier A; another cell uses it to recompute a close from the published postings (a Recomputation review).
 */

export const ZERO32 = "0x" + "0".repeat(64);
const abi = AbiCoder.defaultAbiCoder();

export const NATURE = { debit: 1, credit: 2 } as const;
export const CLASS = { asset: 1, liability: 2, "net-assets": 3, income: 4, expense: 5, memorandum: 6 } as const;
export const FLAG = { "cash-scope": 1, restricted: 2, custody: 4, capacity: 8 } as const;
export const KIND = { normal: 1, "prior-period-adjustment": 2, elimination: 3, "carry-over": 4, restatement: 5 } as const;
export const CASH_ACTIVITY = { none: 0, operating: 1, investing: 2, financing: 3 } as const;
export const SUPPORT = { none: 0, "cash-contribution": 1, "obligation-settled": 2, "free-resource": 3 } as const;
export const CROSSING = { internal: 0, in: 1, out: 2, mint: 3, burn: 4, adjust: 5 } as const;
export const BASIS = { self: 1, observer: 2 } as const;
export const MEASUREMENT = { "quantity-only": 1, financial: 2 } as const;
export const AUTHORIZATION = { none: 0, "definition-controller": 1, "delegated-by-controller": 2, "unit-definition-authority": 3, "external-document": 4 } as const;
export const PERIOD_ACTIVITY = { active: 1, "no-activity": 2, "data-missing": 3 } as const;
export const REVIEW_KIND = { "commitment-check": 1, recomputation: 2, "source-check": 3, assurance: 4, dissent: 5 } as const;
export const REVIEW_CONCLUSION = { consistent: 1, "exceptions-noted": 2, inconsistent: 3, "unable-to-conclude": 4 } as const;

export const POSTING_TUPLE =
  "tuple(bytes32 postingRef,uint32 periodIndex,uint64 occurredAt,uint8 kind,uint8 cashActivity,uint8 support," +
  "bytes32 correctionRef,bytes32 measurementHash,bytes32 evidenceHash,bytes32 dimensionsHash,bytes32 memoHash," +
  "tuple(bytes32 accountId,int256 amount)[] amounts,tuple(bytes32 accountId,bytes32 seriesId,int256 quantity,uint8 crossing)[] quantities)";

// ------------------------------------------------------------------------------------------------ identifiers, hashes

export const utf8Hash = (s: string): string => keccak256(toUtf8Bytes(s));
export const accountIdOf = (code: string): string => utf8Hash(code);
export const seriesIdOf = (identifier: string): string => utf8Hash(identifier);
export const denominationId = (d: string): string => utf8Hash(d);
/** keccak256 of the canonical JSON of a document; the zero hash for none. */
export const canonicalHash = (obj: unknown): string => (obj === undefined || obj === null ? ZERO32 : keccak256(toUtf8Bytes(jcs(obj))));
const refHash = (s: string | undefined | null): string => (s ? utf8Hash(s) : ZERO32);

const big = (h: string): bigint => BigInt(h);

function pair(a: string, b: string): string {
  const [x, y] = big(a) < big(b) ? [a, b] : [b, a];
  return keccak256(concat([x, y]));
}

/** The ATB Merkle root (Section 5.5): sorted pairs, an odd node carried up, the zero hash for no leaves. */
export function merkleRoot(leaves: string[]): string {
  let level = leaves.slice();
  if (level.length === 0) return ZERO32;
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? pair(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0];
}

export function merkleProof(leaves: string[], index: number): string[] {
  const proof: string[] = [];
  let level = leaves.slice();
  let i = index;
  while (level.length > 1) {
    const next: string[] = [];
    for (let j = 0; j < level.length; j += 2) {
      if (j + 1 < level.length) {
        if (j === i || j + 1 === i) proof.push(level[j === i ? j + 1 : j]);
        next.push(pair(level[j], level[j + 1]));
      } else next.push(level[j]);
    }
    i = Math.floor(i / 2);
    level = next;
  }
  return proof;
}

export const toUnix = (iso: string | number): number => (typeof iso === "number" ? iso : Math.floor(Date.parse(iso) / 1000));

/** "50.00" -> 5000n under two decimals; "@5000" is already in minor units. */
export function parseAmount(str: string | number | bigint, decimals: number): bigint {
  if (typeof str === "bigint") return str;
  let s = typeof str === "number" ? String(str) : str;
  if (s.startsWith("@")) return BigInt(s.slice(1));
  const neg = s.startsWith("-");
  s = neg ? s.slice(1) : s;
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) throw new Error(`amount ${str} has more than ${decimals} decimals`);
  const minor = BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
  return neg ? -minor : minor;
}

export function formatAmount(minor: bigint, decimals: number): string {
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const s = abs.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals);
  return (neg ? "-" : "") + whole + (decimals ? "." + frac : "");
}

// ------------------------------------------------------------------------------------------------ chart, policy

export interface ChartDocument {
  atb?: string;
  kind?: string;
  id: string;
  accounts: { code: string; name: string; nature: keyof typeof NATURE; class: keyof typeof CLASS; flags?: (keyof typeof FLAG)[]; roles?: string[]; line?: string }[];
  [k: string]: unknown;
}

export interface ChartAccount {
  code: string;
  name: string;
  accountId: string;
  nature: number;
  class: number;
  flags: number;
  flagNames: string[];
  roles: string[];
  line?: string;
}

export interface Chart {
  id: string;
  chartId: string;
  accounts: ChartAccount[];
  byId: Map<string, ChartAccount>;
  byCode: Map<string, ChartAccount>;
  raw: ChartDocument;
}

function flagsOf(list: string[] | undefined): number {
  return (list ?? []).reduce((acc, f) => {
    if (!(f in FLAG)) throw new Error(`unknown flag ${f}`);
    return acc | FLAG[f as keyof typeof FLAG];
  }, 0);
}

/** A chart as the journal contract registers it: accounts sorted by id; chartId = keccak256 of their encoding. */
export function loadChart(chart: ChartDocument): Chart {
  const accounts: ChartAccount[] = chart.accounts.map((a) => ({
    code: a.code,
    name: a.name,
    accountId: accountIdOf(a.code),
    nature: NATURE[a.nature],
    class: CLASS[a.class],
    flags: flagsOf(a.flags as string[] | undefined),
    flagNames: (a.flags as string[] | undefined) ?? [],
    roles: a.roles ?? [],
    line: a.line,
  }));
  for (const a of accounts) if (!a.nature || !a.class) throw new Error(`invalid account ${a.code}`);
  accounts.sort((x, y) => (big(x.accountId) < big(y.accountId) ? -1 : 1));
  const chartId = keccak256(abi.encode(["tuple(bytes32 accountId,uint8 nature,uint8 class,uint16 flags)[]"], [accounts.map((a) => [a.accountId, a.nature, a.class, a.flags])]));
  return { id: chart.id, chartId, accounts, byId: new Map(accounts.map((a) => [a.accountId, a])), byCode: new Map(accounts.map((a) => [a.code, a])), raw: chart };
}

/** The chart in the shape ATBJournal.registerChart takes. */
export function chartAccountsInput(chart: Chart): [string, number, number, number][] {
  return chart.accounts.map((a) => [a.accountId, a.nature, a.class, a.flags]);
}

export const policyIdOf = (policy: unknown): string => canonicalHash(policy);

// ------------------------------------------------------------------------------------------------ postings

/** A posting as a journal file writes it (Section 5.3; schemas/journal.schema.json). */
export interface JournalPosting {
  ref: string;
  period: number;
  occurredAt: string | number;
  kind?: keyof typeof KIND;
  cashActivity?: keyof typeof CASH_ACTIVITY;
  support?: keyof typeof SUPPORT;
  correctionRef?: string;
  memo?: string;
  amounts?: { account: string; amount: string }[];
  quantities?: { account: string; series: string; quantity: string; crossing?: keyof typeof CROSSING }[];
  measurement?: Record<string, unknown> & { status?: string; reason?: string; affects?: string[] };
  evidence?: unknown;
  dimensions?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface PostingStruct {
  postingRef: string;
  periodIndex: number;
  occurredAt: number;
  kind: number;
  cashActivity: number;
  support: number;
  correctionRef: string;
  measurementHash: string;
  evidenceHash: string;
  dimensionsHash: string;
  memoHash: string;
  amounts: [string, bigint][];
  quantities: [string, string, bigint, number][];
}

export interface Posting {
  ref: string;
  raw: JournalPosting;
  struct: PostingStruct;
  hash?: string;
}

interface Ctx {
  chart: Chart;
  decimals: number;
  series: Record<string, string>;
  measurement: number;
}

export function normalizePosting(p: JournalPosting, ctx: Ctx): Posting {
  const { chart, decimals, series } = ctx;
  const code = (c: string): string => {
    const a = chart.byCode.get(c);
    if (!a) throw new Error(`posting ${p.ref}: unknown account ${c}`);
    return a.accountId;
  };
  const seriesOf = (alias: string): string => seriesIdOf(series[alias] || alias);
  const amounts = (p.amounts ?? []).map((l) => [code(l.account), parseAmount(l.amount, decimals)] as [string, bigint]);
  const quantities = (p.quantities ?? []).map((l) => [code(l.account), seriesOf(l.series), BigInt(l.quantity), CROSSING[l.crossing ?? "internal"]] as [string, string, bigint, number]);
  const struct: PostingStruct = {
    postingRef: utf8Hash(p.ref),
    periodIndex: p.period,
    occurredAt: toUnix(p.occurredAt),
    kind: KIND[p.kind ?? "normal"],
    cashActivity: CASH_ACTIVITY[p.cashActivity ?? "none"],
    support: SUPPORT[p.support ?? "none"],
    correctionRef: refHash(p.correctionRef),
    measurementHash: canonicalHash(p.measurement),
    evidenceHash: canonicalHash(p.evidence),
    dimensionsHash: canonicalHash(p.dimensions),
    memoHash: p.memo ? utf8Hash(p.memo) : ZERO32,
    amounts,
    quantities,
  };
  if (struct.kind === undefined || struct.cashActivity === undefined || struct.support === undefined) throw new Error(`posting ${p.ref}: unknown kind, cashActivity or support`);
  for (const q of quantities) if (q[3] === undefined) throw new Error(`posting ${p.ref}: unknown crossing`);
  return { ref: p.ref, raw: p, struct };
}

/** The posting in the shape ATBJournal.post takes. */
export function structToAbi(s: PostingStruct): unknown[] {
  return [s.postingRef, s.periodIndex, s.occurredAt, s.kind, s.cashActivity, s.support, s.correctionRef, s.measurementHash, s.evidenceHash, s.dimensionsHash, s.memoHash, s.amounts.map((l) => [l[0], l[1]]), s.quantities.map((l) => [l[0], l[1], l[2], l[3]])];
}

/** postingHash = keccak256(abi.encode(streamId, posting)): the stream is part of every posting's identity. */
export const postingHash = (streamId: bigint | number, struct: PostingStruct): string => keccak256(abi.encode(["uint256", POSTING_TUPLE], [BigInt(streamId), structToAbi(struct)]));

interface PostState {
  periodCount: number;
  revision: number;
  postingRefs: Set<string>;
  corrections: Set<string>;
}

/** The rules the journal contract enforces on a posting (Sections 5.3 and 6.3), as error names. */
export function checkPosting(struct: PostingStruct, ctx: Ctx, state: PostState): string[] {
  const { chart, measurement } = ctx;
  const errors: string[] = [];
  if (struct.postingRef === ZERO32) errors.push("PostingRefRequired");
  if (state.postingRefs.has(struct.postingRef)) errors.push("DuplicatePostingRef");
  if (struct.kind < 1 || struct.kind > 5) errors.push("InvalidPostingKind");
  const current = state.periodCount + 1;
  const rev = state.revision;
  if (rev && struct.periodIndex === rev) {
    if (struct.kind !== KIND.restatement) errors.push("InvalidPostingKind:revision-requires-restatement");
  } else if (struct.periodIndex === current) {
    if (struct.kind === KIND.restatement) errors.push("InvalidPostingKind:restatement-outside-revision");
  } else errors.push(`PeriodNotOpen:${struct.periodIndex}`);
  if (struct.kind === KIND["prior-period-adjustment"] || struct.kind === KIND.restatement) {
    if (struct.correctionRef === ZERO32) errors.push("CorrectionRefRequired");
    else if (state.corrections.has(struct.correctionRef)) errors.push("CorrectionAlreadyUsed");
  } else if (struct.correctionRef !== ZERO32) errors.push("CorrectionRefNotAllowed");
  if (struct.amounts.length === 0 && struct.quantities.length === 0) errors.push("EmptyPosting");
  if (measurement === MEASUREMENT["quantity-only"] && struct.amounts.length) errors.push("AmountsNotPermitted");
  let sum = 0n;
  let cashMoved = false;
  for (const [acc, amt] of struct.amounts) {
    const a = chart.byId.get(acc);
    if (!a) errors.push("UnknownAccount");
    else if (a.flags & FLAG["cash-scope"]) cashMoved = true;
    if (amt === 0n) errors.push("ZeroLeg");
    sum += amt;
  }
  if (sum !== 0n) errors.push(`AmountsUnbalanced:${sum}`);
  if (cashMoved && struct.kind !== KIND["carry-over"] && struct.cashActivity === 0) errors.push("CashActivityRequired");
  const internal = new Map<string, bigint>();
  for (const [acc, ser, q, crossing] of struct.quantities) {
    if (!chart.byId.get(acc)) errors.push("UnknownAccount");
    if (q === 0n) errors.push("ZeroLeg");
    if ((crossing === CROSSING.in || crossing === CROSSING.mint) && q < 0n) errors.push("CrossingSign");
    if ((crossing === CROSSING.out || crossing === CROSSING.burn) && q > 0n) errors.push("CrossingSign");
    if (crossing === CROSSING.internal) internal.set(ser, (internal.get(ser) ?? 0n) + q);
  }
  for (const [ser, net] of internal) if (net !== 0n) errors.push(`InternalLegsUnbalanced:${ser}`);
  return errors;
}

// ------------------------------------------------------------------------------------------------ replay

const holdingKey = (acc: string, ser: string): string => keccak256(abi.encode(["bytes32", "bytes32"], [acc, ser]));

function balancesThrough(postings: Posting[], cutoff: number, period: number): { bal: Map<string, bigint>; qbal: Map<string, bigint> } {
  const bal = new Map<string, bigint>();
  const qbal = new Map<string, bigint>();
  for (let i = 0; i < cutoff; i++) {
    const s = postings[i].struct;
    if (s.periodIndex > period) continue;
    for (const [acc, amt] of s.amounts) bal.set(acc, (bal.get(acc) ?? 0n) + amt);
    for (const [acc, ser, q] of s.quantities) {
      const k = holdingKey(acc, ser);
      qbal.set(k, (qbal.get(k) ?? 0n) + q);
    }
  }
  return { bal, qbal };
}

interface QMov {
  inQty: bigint;
  outQty: bigint;
  mintQty: bigint;
  burnQty: bigint;
  adjustQty: bigint;
  internalNet: bigint;
}
const zeroQ = (): QMov => ({ inQty: 0n, outQty: 0n, mintQty: 0n, burnQty: 0n, adjustQty: 0n, internalNet: 0n });

function movementsOf(postings: Posting[], cutoff: number, period: number): { mov: Map<string, { debit: bigint; credit: bigint }>; qmov: Map<string, QMov>; hashes: string[] } {
  const mov = new Map<string, { debit: bigint; credit: bigint }>();
  const qmov = new Map<string, QMov>();
  const hashes: string[] = [];
  for (let i = 0; i < cutoff; i++) {
    const s = postings[i].struct;
    if (s.periodIndex !== period) continue;
    hashes.push(postings[i].hash!);
    for (const [acc, amt] of s.amounts) {
      const m = mov.get(acc) ?? { debit: 0n, credit: 0n };
      if (amt > 0n) m.debit += amt;
      else m.credit += -amt;
      mov.set(acc, m);
    }
    for (const [acc, ser, q, crossing] of s.quantities) {
      const k = holdingKey(acc, ser);
      const m = qmov.get(k) ?? zeroQ();
      if (crossing === CROSSING.in) m.inQty += q;
      else if (crossing === CROSSING.out) m.outQty += -q;
      else if (crossing === CROSSING.mint) m.mintQty += q;
      else if (crossing === CROSSING.burn) m.burnQty += -q;
      else if (crossing === CROSSING.adjust) m.adjustQty += q;
      else m.internalNet += q;
      qmov.set(k, m);
    }
  }
  return { mov, qmov, hashes };
}

function holdingsKnown(postings: Posting[], cutoff: number): { key: string; accountId: string; seriesId: string }[] {
  const map = new Map<string, { key: string; accountId: string; seriesId: string }>();
  for (let i = 0; i < cutoff; i++) {
    for (const [acc, ser] of postings[i].struct.quantities) {
      const k = holdingKey(acc, ser);
      if (!map.has(k)) map.set(k, { key: k, accountId: acc, seriesId: ser });
    }
  }
  const list = [...map.values()];
  list.sort((a, b) => (a.accountId !== b.accountId ? (big(a.accountId) < big(b.accountId) ? -1 : 1) : big(a.seriesId) < big(b.seriesId) ? -1 : 1));
  return list;
}

export interface TrialRow {
  code: string;
  accountId: string;
  opening: bigint;
  debit: bigint;
  credit: bigint;
  closing: bigint;
}

export interface QuantityRow extends QMov {
  accountId: string;
  seriesId: string;
  opening: bigint;
  closing: bigint;
}

export interface Tables {
  rows: TrialRow[];
  qrows: QuantityRow[];
  journalRoot: string;
  postingCount: number;
  trialBalanceRoot: string;
  quantityRoot: string;
  debitTotal: bigint;
  creditTotal: bigint;
  tbLeaves: string[];
  qLeaves: string[];
  hashes: string[];
}

/** Trial balance rows, quantity rows and roots of `period` as of posting cutoff `cutoff` (Sections 5.1, 5.2, 5.5). */
export function tablesOf(postings: Posting[], cutoff: number, period: number, chart: Chart, measurement: number): Tables {
  const opening = period === 1 ? { bal: new Map<string, bigint>(), qbal: new Map<string, bigint>() } : balancesThrough(postings, cutoff, period - 1);
  const closing = balancesThrough(postings, cutoff, period);
  const { mov, qmov, hashes } = movementsOf(postings, cutoff, period);
  const rows: TrialRow[] = [];
  let debitTotal = 0n;
  let creditTotal = 0n;
  const tbLeaves: string[] = [];
  if (measurement === MEASUREMENT.financial) {
    for (const a of chart.accounts) {
      const m = mov.get(a.accountId) ?? { debit: 0n, credit: 0n };
      const row: TrialRow = { code: a.code, accountId: a.accountId, opening: opening.bal.get(a.accountId) ?? 0n, debit: m.debit, credit: m.credit, closing: closing.bal.get(a.accountId) ?? 0n };
      if (row.opening + row.debit - row.credit !== row.closing) throw new Error(`roll-forward broken for ${a.code}`);
      debitTotal += m.debit;
      creditTotal += m.credit;
      tbLeaves.push(keccak256(abi.encode(["bytes32", "int256", "uint256", "uint256", "int256"], [row.accountId, row.opening, row.debit, row.credit, row.closing])));
      rows.push(row);
    }
  }
  const qrows: QuantityRow[] = [];
  const qLeaves: string[] = [];
  for (const h of holdingsKnown(postings, cutoff)) {
    const m = qmov.get(h.key) ?? zeroQ();
    const row: QuantityRow = { accountId: h.accountId, seriesId: h.seriesId, opening: opening.qbal.get(h.key) ?? 0n, ...m, closing: closing.qbal.get(h.key) ?? 0n };
    const check = row.opening + row.inQty - row.outQty + row.mintQty - row.burnQty + row.adjustQty + row.internalNet;
    if (check !== row.closing) throw new Error(`quantity roll-forward broken for holding ${h.key}`);
    qLeaves.push(keccak256(abi.encode(["bytes32", "bytes32", "int256", "uint256", "uint256", "uint256", "uint256", "int256", "int256", "int256"], [row.accountId, row.seriesId, row.opening, row.inQty, row.outQty, row.mintQty, row.burnQty, row.adjustQty, row.internalNet, row.closing])));
    qrows.push(row);
  }
  return { rows, qrows, journalRoot: merkleRoot(hashes), postingCount: hashes.length, trialBalanceRoot: merkleRoot(tbLeaves), quantityRoot: merkleRoot(qLeaves), debitTotal, creditTotal, tbLeaves, qLeaves, hashes };
}

export interface CloseFields {
  streamId: bigint;
  periodIndex: number;
  version: number;
  periodStart: number;
  periodEnd: number;
  prevCloseHash: string;
  revises: string;
  unitVersion: number;
  boundaryHash: string;
  policyId: string;
  journalRoot: string;
  postingCount: number;
  trialBalanceRoot: string;
  quantityRoot: string;
  debitTotal: bigint;
  creditTotal: bigint;
  activity: number;
  documentHash: string;
}

/** The close hash the registry computes (Section 5.5): keccak256(head ‖ body), both ABI-encoded. */
export function closeHashOf(f: CloseFields): string {
  const head = keccak256(abi.encode(["uint256", "uint32", "uint32", "uint64", "uint64", "bytes32", "bytes32", "uint32", "bytes32", "bytes32"], [f.streamId, f.periodIndex, f.version, f.periodStart, f.periodEnd, f.prevCloseHash, f.revises, f.unitVersion, f.boundaryHash, f.policyId]));
  const body = keccak256(abi.encode(["bytes32", "uint32", "bytes32", "bytes32", "uint256", "uint256", "uint8", "bytes32"], [f.journalRoot, f.postingCount, f.trialBalanceRoot, f.quantityRoot, f.debitTotal, f.creditTotal, f.activity, f.documentHash]));
  return keccak256(abi.encode(["bytes32", "bytes32"], [head, body]));
}

// ------------------------------------------------------------------------------------------------ statements (5.4)

type Fmt = Record<string, unknown>;

function statementsOf(ctx: Ctx, tables: Tables, postings: Posting[], cutoff: number, period: number): Fmt {
  const { chart, decimals } = ctx;
  const fmt = (v: bigint): string => formatAmount(v, decimals);
  const byCode = new Map(tables.rows.map((r) => [r.code, r]));
  const acct = (code: string): ChartAccount => chart.byCode.get(code)!;
  const natural = (row: TrialRow): bigint => (acct(row.code).nature === NATURE.credit ? -row.closing : row.closing);
  const naturalOpening = (row: TrialRow): bigint => (acct(row.code).nature === NATURE.credit ? -row.opening : row.opening);
  const periodNet = (row: TrialRow): bigint => (acct(row.code).nature === NATURE.credit ? row.credit - row.debit : row.debit - row.credit);

  const position: { assets: Fmt; liabilities: Fmt; netAssets: Fmt; totals: Fmt } = { assets: {}, liabilities: {}, netAssets: {}, totals: {} };
  let totalAssets = 0n;
  let totalLiabilities = 0n;
  let netAssetsOther = 0n;
  let accumulatedResults = 0n;
  let openingAccumulatedResults = 0n;
  let openingNetAssetsOther = 0n;
  const rights = { ownedFree: 0n, ownedRestricted: 0n, heldForOthers: 0n, owedForFundsHeld: 0n, futureDelivery: 0n };
  for (const row of tables.rows) {
    const a = acct(row.code);
    const v = natural(row);
    if (a.class === CLASS.asset) {
      if (v !== 0n) position.assets[row.code] = { name: a.name, line: a.line, amount: fmt(v) };
      totalAssets += v;
      if (a.flags & FLAG.custody) rights.heldForOthers += v;
      else if (a.flags & FLAG.restricted) rights.ownedRestricted += v;
      else rights.ownedFree += v;
    } else if (a.class === CLASS.liability) {
      if (v !== 0n) position.liabilities[row.code] = { name: a.name, line: a.line, amount: fmt(v) };
      totalLiabilities += v;
      if (a.flags & FLAG.custody) rights.owedForFundsHeld += v;
    } else if (a.class === CLASS["net-assets"]) {
      if (v !== 0n) position.netAssets[row.code] = { name: a.name, line: a.line, amount: fmt(v) };
      netAssetsOther += a.nature === NATURE.debit ? -v : v;
      openingNetAssetsOther += a.nature === NATURE.debit ? -naturalOpening(row) : naturalOpening(row);
    } else if (a.class === CLASS.income) {
      accumulatedResults += v;
      openingAccumulatedResults += naturalOpening(row);
    } else if (a.class === CLASS.expense) {
      accumulatedResults -= v;
      openingAccumulatedResults -= naturalOpening(row);
    } else if (a.class === CLASS.memorandum && a.nature === NATURE.debit) {
      rights.futureDelivery += v;
    }
  }
  position.netAssets.accumulatedResults = { name: "Accumulated results (result accounts kept open)", amount: fmt(accumulatedResults) };
  const netAssets = netAssetsOther + accumulatedResults;
  position.totals = { assets: fmt(totalAssets), liabilities: fmt(totalLiabilities), netAssets: fmt(netAssets) };
  if (totalAssets - totalLiabilities !== netAssets) throw new Error("position does not balance");

  const result: { income: Fmt; expenses: Fmt; totals: Fmt } = { income: {}, expenses: {}, totals: {} };
  let income = 0n;
  let expenses = 0n;
  for (const row of tables.rows) {
    const a = acct(row.code);
    const v = periodNet(row);
    if (a.class === CLASS.income) {
      if (v !== 0n) result.income[row.code] = { name: a.name, line: a.line, amount: fmt(v) };
      income += v;
    } else if (a.class === CLASS.expense) {
      if (v !== 0n) result.expenses[row.code] = { name: a.name, line: a.line, amount: fmt(v) };
      expenses += v;
    }
  }
  const netResult = income - expenses;
  result.totals = { income: fmt(income), expenses: fmt(expenses), netResult: fmt(netResult) };

  const cashAccounts = new Set(chart.accounts.filter((a) => a.flags & FLAG["cash-scope"]).map((a) => a.accountId));
  const flows: Record<string, bigint> = { operating: 0n, investing: 0n, financing: 0n, carriedIn: 0n };
  const flowLines: Record<string, { posting: string; amount: string }[]> = { operating: [], investing: [], financing: [], carriedIn: [] };
  const support: { cashContributions: Fmt[]; obligationsSettled: Fmt[]; freeResources: Fmt[] } = { cashContributions: [], obligationsSettled: [], freeResources: [] };
  const naChange = { contributionsCash: 0n, contributionsNonCash: 0n, contributionsOther: 0n, distributions: 0n, carriedIn: 0n, boundary: 0n, other: 0n };
  const gaps: Fmt[] = [];
  const intra: Posting[] = [];
  const eliminations: Posting[] = [];
  for (let i = 0; i < cutoff; i++) {
    const p = postings[i];
    const s = p.struct;
    if (s.periodIndex !== period) continue;
    let cashDelta = 0n;
    let debitSum = 0n;
    let netAssetsCredit = 0n;
    for (const [acc, amt] of s.amounts) {
      if (cashAccounts.has(acc)) cashDelta += amt;
      if (amt > 0n) debitSum += amt;
      if (chart.byId.get(acc)!.class === CLASS["net-assets"]) netAssetsCredit += -amt;
    }
    if (cashDelta !== 0n) {
      const bucket = s.kind === KIND["carry-over"] ? "carriedIn" : ["none", "operating", "investing", "financing"][s.cashActivity];
      flows[bucket] += cashDelta;
      flowLines[bucket].push({ posting: p.ref, amount: fmt(cashDelta) });
    }
    const dims = p.raw.dimensions as Record<string, unknown> | undefined;
    if (s.support === SUPPORT["cash-contribution"]) support.cashContributions.push({ posting: p.ref, amount: fmt(debitSum), payer: dims && dims.payer });
    if (s.support === SUPPORT["obligation-settled"]) support.obligationsSettled.push({ posting: p.ref, amount: fmt(debitSum), payer: dims && dims.payer });
    if (s.support === SUPPORT["free-resource"]) {
      support.freeResources.push({ posting: p.ref, quantities: s.quantities.map((q) => ({ account: chart.byId.get(q[0])!.code, seriesId: q[1], quantity: q[2].toString() })), provider: dims && dims.provider, terms: dims && dims.terms });
    }
    if (netAssetsCredit !== 0n) {
      if (s.kind === KIND["carry-over"]) naChange.carriedIn += netAssetsCredit;
      else if (s.support === SUPPORT["cash-contribution"]) naChange.contributionsCash += netAssetsCredit;
      else if (s.support === SUPPORT["obligation-settled"]) naChange.contributionsNonCash += netAssetsCredit;
      else if (netAssetsCredit < 0n && s.amounts.some(([acc]) => chart.byId.get(acc)!.code === "3100")) naChange.distributions += -netAssetsCredit;
      else if (s.amounts.some(([acc]) => chart.byId.get(acc)!.code === "3900")) naChange.boundary += netAssetsCredit;
      else naChange.contributionsOther += netAssetsCredit;
    }
    if (p.raw.measurement && p.raw.measurement.status === "gap") gaps.push({ posting: p.ref, reason: p.raw.measurement.reason, affects: p.raw.measurement.affects ?? ["position", "result"] });
    if (dims && dims.intraGroup) intra.push(p);
    if (s.kind === KIND.elimination) eliminations.push(p);
  }
  const openingCash = tables.rows.filter((r) => cashAccounts.has(r.accountId)).reduce((x, r) => x + r.opening, 0n);
  const closingCash = tables.rows.filter((r) => cashAccounts.has(r.accountId)).reduce((x, r) => x + r.closing, 0n);
  if (openingCash + flows.carriedIn + flows.operating + flows.investing + flows.financing !== closingCash) throw new Error("flows do not reconcile");
  const sumOf = (xs: Fmt[]): bigint => xs.reduce((x, s) => x + parseAmount(s.amount as string, decimals), 0n);
  const flowsStatement = {
    cashScope: chart.accounts.filter((a) => a.flags & FLAG["cash-scope"]).map((a) => a.code).sort(),
    opening: fmt(openingCash),
    carriedIn: fmt(flows.carriedIn),
    operating: fmt(flows.operating),
    investing: fmt(flows.investing),
    financing: fmt(flows.financing),
    closing: fmt(closingCash),
    lines: Object.fromEntries(Object.entries(flowLines).filter(([, v]) => v.length)),
    nonCashSupport: fmt(sumOf(support.obligationsSettled)),
  };
  const openingNetAssets = openingNetAssetsOther + openingAccumulatedResults;
  const netAssetsChange = {
    opening: fmt(openingNetAssets),
    carriedIn: fmt(naChange.carriedIn),
    contributionsCash: fmt(naChange.contributionsCash),
    contributionsNonCash: fmt(naChange.contributionsNonCash),
    contributionsOther: fmt(naChange.contributionsOther),
    distributions: fmt(naChange.distributions),
    boundaryAdjustments: fmt(naChange.boundary),
    netResult: fmt(netResult),
    closing: fmt(netAssets),
  };
  const naCheck = openingNetAssets + naChange.carriedIn + naChange.contributionsCash + naChange.contributionsNonCash + naChange.contributionsOther - naChange.distributions + naChange.boundary + netResult;
  if (naCheck !== netAssets) throw new Error(`net assets change does not reconcile (${naCheck} vs ${netAssets})`);

  const capacity: Fmt[] = [];
  for (const q of tables.qrows) {
    const a = chart.byId.get(q.accountId)!;
    if (!(a.flags & FLAG.capacity)) continue;
    const row = byCode.get(a.code);
    capacity.push({ account: a.code, seriesId: q.seriesId, opening: q.opening.toString(), acquired: (q.inQty + q.mintQty).toString(), consumed: q.burnQty.toString(), released: q.outQty.toString(), adjusted: (q.adjustQty + q.internalNet).toString(), closing: q.closing.toString(), carryingAmountOfAccount: fmt(row ? natural(row) : 0n) });
  }

  let consolidation: Fmt | null = null;
  if (intra.length || eliminations.length) {
    const pairs = new Map<string, { members: string[]; income: bigint; expense: bigint }>();
    for (const p of intra) {
      const d = p.raw.dimensions as Record<string, string>;
      const key = [d.member, d.counterparty].sort().join("|");
      const e = pairs.get(key) ?? { members: key.split("|"), income: 0n, expense: 0n };
      for (const [acc, amt] of p.struct.amounts) {
        const a = chart.byId.get(acc)!;
        if (a.class === CLASS.income) e.income += -amt;
        if (a.class === CLASS.expense) e.expense += amt;
      }
      pairs.set(key, e);
    }
    let eliminated = 0n;
    for (const p of eliminations) for (const [acc, amt] of p.struct.amounts) if (chart.byId.get(acc)!.class === CLASS.income && amt > 0n) eliminated += amt;
    const unmatched = [...pairs.values()].filter((e) => e.income !== e.expense).map((e) => ({ members: e.members, incomeBooked: fmt(e.income), expenseBooked: fmt(e.expense), difference: fmt(e.income - e.expense) }));
    consolidation = { intraGroupPairs: [...pairs.values()].map((e) => ({ members: e.members, incomeBooked: fmt(e.income), expenseBooked: fmt(e.expense) })), eliminatedIncome: fmt(eliminated), unmatched };
  }

  const freeLiquidFunds = tables.rows.filter((r) => cashAccounts.has(r.accountId) && !(acct(r.code).flags & FLAG.restricted)).reduce((x, r) => x + r.closing, 0n);
  const burn = flows.operating < 0n ? -flows.operating : 0n;
  const indicators = {
    freeLiquidFunds: fmt(freeLiquidFunds),
    operatingNetCash: fmt(flows.operating),
    runwayPeriods: burn > 0n ? (Number(freeLiquidFunds) / Number(burn)).toFixed(2) : null,
    externalSupport: { cash: fmt(sumOf(support.cashContributions)), nonCash: flowsStatement.nonCashSupport, freeResources: support.freeResources.length },
    coverage: gaps.length || expenses === 0n ? null : (Number(income) / Number(expenses)).toFixed(4),
    note: "Ratios are omitted when a denominator is zero or a measurement gap affects the period.",
  };
  return {
    position,
    result,
    flows: flowsStatement,
    netAssetsChange,
    notes: { rightsRestrictionsCommitments: Object.fromEntries(Object.entries(rights).map(([k, v]) => [k, fmt(v)])), externalSupport: support, capacity, measurementGaps: gaps },
    consolidation,
    indicators,
  };
}

function emptyStatements(): Fmt {
  return { position: { assets: {}, liabilities: {}, netAssets: {}, totals: {} }, result: { income: {}, expenses: {}, totals: {} }, flows: {}, netAssetsChange: {}, notes: { rightsRestrictionsCommitments: {}, externalSupport: {}, capacity: [], measurementGaps: [] }, consolidation: null, indicators: null };
}

// ------------------------------------------------------------------------------------------------ journal resolution

/** A journal as a file holds it (schemas/journal.schema.json): the stream, its series aliases, postings and close specs. */
export interface Journal {
  case?: string;
  stream: {
    streamId?: number | string;
    unit: { registry: string; unitId: number | string; version: number; boundaryHash: string };
    basis: keyof typeof BASIS;
    authorization?: unknown;
    measurement: keyof typeof MEASUREMENT;
    unitOfAccount?: string;
    amountDecimals?: number;
    openedFrom: string | number;
    coverage?: unknown;
    journal?: boolean;
    [k: string]: unknown;
  };
  series?: Record<string, string>;
  postings: JournalPosting[];
  closes?: CloseSpec[];
  [k: string]: unknown;
}

export interface CloseSpec {
  period: number;
  periodStart?: string | number;
  periodEnd?: string | number;
  cutoff?: number;
  activity?: keyof typeof PERIOD_ACTIVITY;
  revises?: boolean | string;
  openRevision?: number;
  unitVersion?: number;
  boundaryHash?: string;
  coverage?: unknown;
  consolidation?: Record<string, unknown>;
}

export interface ResolvedClose {
  spec: CloseSpec;
  periodIndex: number;
  version: number;
  periodStart: number;
  periodEnd: number;
  cutoff: number;
  tables: Tables;
  statements: Fmt;
  document: Record<string, unknown>;
  documentHash: string;
  closeHash: string;
  fields: CloseFields;
  prevCloseHash: string;
  revises: string;
  activity: number;
  affected?: boolean;
}

export interface Resolution {
  chart: Chart;
  policyId: string;
  streamId: bigint;
  postings: Posting[];
  closes: ResolvedClose[];
  violations: { posting?: string; close?: unknown; errors: string[] }[];
  ctx: Ctx;
}

export function resolveJournal(journal: Journal, opts: { chart: ChartDocument; policy: Record<string, unknown> & { id: string; amountDecimals?: number } }): Resolution {
  const chart = loadChart(opts.chart);
  const policy = opts.policy;
  const st = journal.stream;
  const measurement = MEASUREMENT[st.measurement];
  const decimals = st.amountDecimals ?? policy.amountDecimals ?? 0;
  const ctx: Ctx = { chart, decimals, series: journal.series ?? {}, measurement };
  const streamId = BigInt(st.streamId ?? 1);
  const postings = journal.postings.map((p) => normalizePosting(p, ctx));
  for (const p of postings) p.hash = postingHash(streamId, p.struct);

  const state: PostState = { periodCount: 0, revision: 0, postingRefs: new Set(), corrections: new Set() };
  const violations: Resolution["violations"] = [];
  const closes: ResolvedClose[] = [];
  let posted = 0;
  const latest = new Map<number, ResolvedClose>();
  const openedFrom = toUnix(st.openedFrom);
  const asBytes32 = (v: unknown): string => (/^0x[0-9a-fA-F]{64}$/.test(String(v)) ? String(v) : utf8Hash(String(v)));
  const unitBoundary = asBytes32(st.unit.boundaryHash);
  const postUpTo = (n: number): void => {
    for (; posted < n; posted++) {
      const p = postings[posted];
      const errs = checkPosting(p.struct, ctx, state);
      if (errs.length) violations.push({ posting: p.ref, errors: errs });
      state.postingRefs.add(p.struct.postingRef);
      if (p.struct.correctionRef !== ZERO32) state.corrections.add(p.struct.correctionRef);
    }
  };
  for (const spec of journal.closes ?? []) {
    if (spec.openRevision) {
      postUpTo(spec.cutoff ?? posted);
      state.revision = spec.openRevision;
      continue;
    }
    const cutoff = spec.cutoff ?? postings.length;
    postUpTo(cutoff);
    const periodIndex = spec.period;
    const isRevision = !!spec.revises;
    if (!isRevision && periodIndex !== state.periodCount + 1) violations.push({ close: spec, errors: ["PeriodOutOfSequence"] });
    if (isRevision && state.revision !== periodIndex && journal.stream.journal !== false) violations.push({ close: spec, errors: ["RevisionNotOpen"] });
    const t = tablesOf(postings, cutoff, periodIndex, chart, measurement);
    const prevClose = periodIndex > 1 ? latest.get(periodIndex - 1) ?? null : null;
    const prior = latest.get(periodIndex) ?? null;
    const version = isRevision ? prior!.version + 1 : 1;
    const periodStart = isRevision ? prior!.periodStart : periodIndex === 1 ? openedFrom : prevClose!.periodEnd;
    const periodEnd = isRevision ? prior!.periodEnd : toUnix(spec.periodEnd!);
    if (spec.periodStart !== undefined && toUnix(spec.periodStart) !== periodStart) violations.push({ close: spec, errors: ["PeriodStartMismatch"] });
    let statements: Fmt;
    try {
      statements = statementsOf(ctx, t, postings, cutoff, periodIndex);
    } catch (e) {
      violations.push({ close: { period: periodIndex, cutoff }, errors: [`StatementsNotDerivable:${(e as Error).message}`] });
      statements = emptyStatements();
    }
    const activityName = spec.activity ?? (t.postingCount ? "active" : "no-activity");
    const activity = PERIOD_ACTIVITY[activityName];
    const notes = statements.notes as Fmt;
    const document: Record<string, unknown> = {
      atb: "1.0",
      kind: "period-close",
      stream: {
        streamId: streamId.toString(),
        unit: { ...st.unit, boundaryHash: unitBoundary, boundaryLabel: st.unit.boundaryHash },
        basis: st.basis,
        measurement: st.measurement,
        unitOfAccount: st.unitOfAccount ?? null,
        amountDecimals: decimals,
        policy: policy.id,
        policyId: policyIdOf(policy),
        chart: chart.id,
        chartId: chart.chartId,
      },
      period: { index: periodIndex, version, start: periodStart, end: periodEnd, activity: activityName },
      succession: { prevCloseHash: prevClose ? prevClose.closeHash : ZERO32, revises: isRevision ? prior!.closeHash : ZERO32 },
      unitVersion: spec.unitVersion ?? st.unit.version,
      boundaryHash: spec.boundaryHash ? asBytes32(spec.boundaryHash) : unitBoundary,
      journalCutoff: cutoff,
      roots: { journalRoot: t.journalRoot, trialBalanceRoot: t.trialBalanceRoot, quantityRoot: t.quantityRoot },
      totals: { postingCount: t.postingCount, debitTotal: t.debitTotal.toString(), creditTotal: t.creditTotal.toString() },
      trialBalance: t.rows.map((r) => ({ account: r.code, opening: r.opening.toString(), debit: r.debit.toString(), credit: r.credit.toString(), closing: r.closing.toString() })),
      quantityRegister: t.qrows.map((r) => ({ accountId: r.accountId, seriesId: r.seriesId, opening: r.opening.toString(), in: r.inQty.toString(), out: r.outQty.toString(), mint: r.mintQty.toString(), burn: r.burnQty.toString(), adjust: r.adjustQty.toString(), internalNet: r.internalNet.toString(), closing: r.closing.toString() })),
      statements: { position: statements.position, result: statements.result, flows: statements.flows, netAssetsChange: statements.netAssetsChange },
      notes: { ...notes, coverage: spec.coverage ?? st.coverage ?? null, consolidation: spec.consolidation ? { ...spec.consolidation, reconciliation: statements.consolidation } : statements.consolidation },
      indicators: statements.indicators,
      authorization: st.authorization ?? null,
    };
    if (isRevision && prior) {
      document.openingBridge = t.rows
        .filter((r) => prior.tables.rows.find((o) => o.code === r.code && o.opening !== r.opening))
        .map((r) => ({ account: r.code, previousOpening: prior.tables.rows.find((o) => o.code === r.code)!.opening.toString(), opening: r.opening.toString() }));
    }
    const documentHash = canonicalHash(document);
    const succession = document.succession as { prevCloseHash: string; revises: string };
    const fields: CloseFields = {
      streamId,
      periodIndex,
      version,
      periodStart,
      periodEnd,
      prevCloseHash: succession.prevCloseHash,
      revises: succession.revises,
      unitVersion: document.unitVersion as number,
      boundaryHash: document.boundaryHash as string,
      policyId: (document.stream as { policyId: string }).policyId,
      journalRoot: t.journalRoot,
      postingCount: t.postingCount,
      trialBalanceRoot: t.trialBalanceRoot,
      quantityRoot: t.quantityRoot,
      debitTotal: t.debitTotal,
      creditTotal: t.creditTotal,
      activity,
      documentHash,
    };
    const closeHash = closeHashOf(fields);
    const close: ResolvedClose = { spec, periodIndex, version, periodStart, periodEnd, cutoff, tables: t, statements, document, documentHash, closeHash, fields, prevCloseHash: fields.prevCloseHash, revises: fields.revises, activity };
    closes.push(close);
    latest.set(periodIndex, close);
    if (!isRevision) state.periodCount = periodIndex;
    else state.revision = 0;
  }
  for (const c of closes) c.affected = c.periodIndex > 1 ? latest.get(c.periodIndex - 1)!.closeHash !== c.prevCloseHash : false;
  return { chart, policyId: policyIdOf(policy), streamId, postings, closes, violations, ctx };
}

/** The CloseInput of ATBRegistry.closePeriod for a resolved close: what the issuer publishes. */
export function closeInputOf(c: ResolvedClose, closeURI: string): unknown[] {
  const f = c.fields;
  return [f.streamId, f.periodIndex, f.periodStart, f.periodEnd, f.prevCloseHash, f.revises, f.unitVersion, f.boundaryHash, f.policyId, f.journalRoot, f.postingCount, f.trialBalanceRoot, f.quantityRoot, f.debitTotal, f.creditTotal, f.activity, f.documentHash, closeURI];
}

/** The canonical JSON of a document: what documentHash hashes (for comparisons and publication). */
export function jcsOfDocument(doc: unknown): string {
  return jcs(doc);
}
