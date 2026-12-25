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
/** Revision 1 (2026-12-12): the lot methods, a lot's status, the flags a policy must apply, the default base profile. */
export const LOT_METHODS = ["fifo", "average", "specific-id"] as const;
export const LOT_STATUS = { measured: 1, gap: 2 } as const;
export const REQUIRED_FLAGS = ["cash-scope", "restricted", "custody"] as const;
export const DEFAULT_POLICY = "atb:policy:base-usd-accrual-fifo@1";
export const LOT_LEAF_TYPES = ["bytes32", "bytes32", "bytes32", "uint64", "uint8", "int256", "int256", "int256", "int256", "int256", "int256", "int256", "int256"];
export const AVERAGE_LOT = keccak256(toUtf8Bytes("atb:lot:average"));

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
  /** Revision 1: the policy the journal is resolved under (its flags and lots). */
  policy?: AccountingPolicy;
}

/** An accounting policy document (profiles/*.json): its id, decimals, the flags it applies, its lots and revisions. */
export type AccountingPolicy = Record<string, unknown> & {
  id: string;
  amountDecimals?: number;
  flagsApplied?: string[];
  lots?: { method?: string | null; accounts?: string[]; note?: string };
  profile?: { kind: string; base?: string; basePolicyId?: string; deviations?: unknown[]; name?: string };
  revisions?: { reissueGraceDays?: number; note?: string };
};

/** The policy a journal declares (stream.policy), or the default base profile (revision 1). */
export function policyOf(journal: { stream: { policy?: unknown } }, policies: Map<string, AccountingPolicy>): AccountingPolicy {
  const id = (journal.stream && (journal.stream.policy as string | undefined)) || DEFAULT_POLICY;
  const p = policies.get(id);
  if (!p) throw new Error(`unknown policy ${id}`);
  return p;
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

// ------------------------------------------------------------------------------------------------ metered amounts (Section 5.3, revision 4)

/** A metered entry of a posting's measurement record: the leg's account, the meter unit (and class), the interval, the quantity, the rate, the rounding and the attestation. */
export interface MeteredEntry {
  account: string | number;
  unit: string;
  class?: string;
  from: string | number;
  to: string | number;
  quantity: string;
  rate: string;
  rounding: "half-even" | "half-up" | "down";
  attestation: string;
}

/**
 * Revision 4: an amount that follows from metered usage equals quantity times rate, rounded to the unit of account's
 * decimals under the record's rounding rule; in minor units. Quantity and rate are decimal strings.
 */
export function meteredAmount(entry: Pick<MeteredEntry, "quantity" | "rate" | "rounding">, decimals: number): bigint {
  const dec = (str: string): { int: bigint; scale: number } => {
    const [whole, frac = ""] = String(str).split(".");
    return { int: BigInt(whole + frac), scale: frac.length };
  };
  const q = dec(entry.quantity);
  const r = dec(entry.rate);
  const scale = q.scale + r.scale;
  const product = q.int * r.int * 10n ** BigInt(decimals);
  const den = 10n ** BigInt(scale);
  const quot = product / den;
  const rem = product % den;
  switch (entry.rounding) {
    case "down":
      return quot;
    case "half-up":
      return 2n * rem >= den ? quot + 1n : quot;
    case "half-even":
      return 2n * rem > den || (2n * rem === den && quot % 2n === 1n) ? quot + 1n : quot;
    default:
      throw new Error(`unknown rounding ${String((entry as { rounding: unknown }).rounding)}`);
  }
}

/** Revision 4: the metered entries of a posting against its amount legs — the entries of one account add up to the leg's absolute amount; as error names. */
export function checkMetered(raw: JournalPosting, struct: PostingStruct, ctx: Ctx): string[] {
  const m = (raw.measurement as { metered?: MeteredEntry | MeteredEntry[] } | undefined)?.metered;
  if (!m) return [];
  const entries = Array.isArray(m) ? m : [m];
  const errors: string[] = [];
  const byAccount = new Map<string, bigint>();
  for (const e of entries) {
    if (toUnix(e.to) <= toUnix(e.from)) errors.push(`MeteredIntervalInvalid:${e.account}`);
    let amount: bigint;
    try {
      amount = meteredAmount(e, ctx.decimals);
    } catch {
      errors.push(`MeteredRoundingUnknown:${e.rounding}`);
      continue;
    }
    byAccount.set(String(e.account), (byAccount.get(String(e.account)) ?? 0n) + amount);
  }
  for (const [account, recomputed] of byAccount) {
    const acc = ctx.chart.byCode.get(account);
    if (!acc) {
      errors.push(`MeteredAccountMissing:${account}`);
      continue;
    }
    const legs = struct.amounts.filter(([a]) => a === acc.accountId);
    if (!legs.length) {
      errors.push(`MeteredAccountMissing:${account}`);
      continue;
    }
    const posted = legs.reduce((sum, [, v]) => sum + v, 0n);
    const abs = posted < 0n ? -posted : posted;
    if (abs !== recomputed) errors.push(`MeteredAmountMismatch:${account} posted ${abs} recomputed ${recomputed}`);
  }
  return errors;
}

// ------------------------------------------------------------------------------------------------ lot table (Section 5.6, revision 1)

/** floor(a * b / c) rounded half to even, for a, b >= 0 and c > 0. */
export function mulDivHalfEven(a: bigint, b: bigint, c: bigint): bigint {
  const n = a * b;
  const q = n / c;
  const r = n % c;
  if (2n * r > c || (2n * r === c && q % 2n === 1n)) return q + 1n;
  return q;
}

type LotStatusName = "measured" | "gap";
interface LotState {
  lotId: string;
  label: string | null;
  acquiredAt: number;
  status: LotStatusName;
  seq: number;
  qty: bigint;
  cost: bigint | null;
  opening: { qty: bigint; cost: bigint | null };
  inQty: bigint;
  inCost: bigint | null;
  reliefQty: bigint;
  reliefCost: bigint | null;
}
interface Holding {
  accountId: string;
  seriesId: string;
  lots: Map<string, LotState>;
}
interface Slice {
  lotId: string;
  label: string | null;
  acquiredAt: number;
  status: LotStatusName;
  qty: bigint;
  cost: bigint | null;
}
type Violation = { posting?: string; close?: unknown; policy?: string; errors: string[] };
export interface LotTable {
  method: string | null | undefined;
  accounts: string[];
  rows: Fmt[];
  leaves: string[];
  root: string;
  disposals: Fmt[];
  tieOut: Fmt[];
  violations: Violation[];
}
type LotEntry = { account?: string; series?: string; lot: string; quantity: string | number; cost?: string | number; acquiredAt?: string | number };

/**
 * Replays the lots of the lot-measured accounts the policy names and returns the lot table of `period`: one row per lot
 * (and per unlotted remainder) of every holding on a lot-measured account with a non-zero opening, movement or closing,
 * the disposals of the period with the cost relieved under the policy's method, the tie-out of each lot-measured account
 * to the trial balance, and the root of the table. Postings of earlier periods apply first, in journal order; then the
 * postings of the period, in journal order. (FOGA's port of the reference resolver's lotTableOf, revision 1.)
 */
export function lotTableOf(ctx: Ctx, policy: { lots?: { method?: string | null; accounts?: string[] } }, postings: Posting[], cutoff: number, period: number, tables: Tables): LotTable {
  const { chart, decimals, series } = ctx;
  const lotsPolicy = policy.lots ?? { method: null, accounts: [] };
  const method = lotsPolicy.method;
  const lotAccounts = new Set(
    (lotsPolicy.accounts ?? []).map((c) => {
      const a = chart.byCode.get(c);
      if (!a) throw new Error(`policy lot account ${c} is not in the chart`);
      return a.accountId;
    }),
  );
  const empty: LotTable = { method, accounts: lotsPolicy.accounts ?? [], rows: [], leaves: [], root: ZERO32, disposals: [], tieOut: [], violations: [] };
  if (!lotAccounts.size) return empty;
  if (!(LOT_METHODS as readonly string[]).includes(String(method))) throw new Error(`unknown lot method ${method}`);

  const violations: Violation[] = [];
  const disposals: Fmt[] = [];
  const holdings = new Map<string, Holding>();
  let seq = 0;
  const codeOf = (acc: string): string => chart.byId.get(acc)!.code;
  const seriesOfAlias = (alias: string): string => seriesIdOf(series[alias] || alias);
  const holdingOf = (acc: string, ser: string): Holding => {
    const k = holdingKey(acc, ser);
    if (!holdings.has(k)) holdings.set(k, { accountId: acc, seriesId: ser, lots: new Map() });
    return holdings.get(k)!;
  };
  const lotOf = (h: Holding, lotId: string, label: string | null, acquiredAt: number, status: LotStatusName): LotState => {
    if (!h.lots.has(lotId)) {
      const gap = status === "gap";
      h.lots.set(lotId, { lotId, label, acquiredAt, status, seq: seq++, qty: 0n, cost: gap ? null : 0n, opening: { qty: 0n, cost: gap ? null : 0n }, inQty: 0n, inCost: gap ? null : 0n, reliefQty: 0n, reliefCost: gap ? null : 0n });
    }
    return h.lots.get(lotId)!;
  };
  const addTo = (lot: LotState, qty: bigint, cost: bigint | null, track: boolean): void => {
    lot.qty += qty;
    if (lot.cost !== null) lot.cost += cost as bigint;
    if (track) {
      lot.inQty += qty;
      if (lot.inCost !== null) lot.inCost += cost as bigint;
    }
  };
  const take = (lot: LotState, qty: bigint, track: boolean): Slice => {
    const cost = lot.cost === null ? null : qty === lot.qty ? lot.cost : mulDivHalfEven(lot.cost, qty, lot.qty);
    lot.qty -= qty;
    if (cost !== null) lot.cost = (lot.cost as bigint) - cost;
    if (track) {
      lot.reliefQty += qty;
      if (lot.reliefCost !== null && cost !== null) lot.reliefCost += cost;
    }
    return { lotId: lot.lotId, label: lot.label, acquiredAt: lot.acquiredAt, status: lot.status, qty, cost };
  };
  const matches = (entry: { account?: string; series?: string }, acc: string, ser: string): boolean =>
    (entry.account === undefined || entry.account === codeOf(acc)) && (entry.series === undefined || seriesOfAlias(entry.series) === ser);
  const measurementOf = (p: Posting): { relieved?: LotEntry[]; lots?: LotEntry[]; status?: string } => (p.raw.measurement ?? {}) as { relieved?: LotEntry[]; lots?: LotEntry[]; status?: string };

  /** Relieves `need` units of a holding under the policy method; quantity without a lot record goes first. */
  const relieve = (p: Posting, h: Holding, need: bigint, track: boolean): Slice[] => {
    const slices: Slice[] = [];
    const gap = h.lots.get(ZERO32);
    if (gap && gap.qty > 0n) {
      const q = gap.qty < need ? gap.qty : need;
      slices.push(take(gap, q, track));
      need -= q;
    }
    if (need > 0n && method === "specific-id") {
      const named = (measurementOf(p).relieved ?? []).filter((e) => matches(e, h.accountId, h.seriesId));
      for (const e of named) {
        if (need === 0n) break;
        const lot = h.lots.get(utf8Hash(e.lot));
        const q = BigInt(e.quantity);
        if (!lot || lot.qty < q) {
          violations.push({ posting: p.ref, errors: [`LotNotAvailable:${e.lot}`] });
          continue;
        }
        slices.push(take(lot, q > need ? need : q, track));
        need -= q > need ? need : q;
      }
    } else if (need > 0n) {
      const open = [...h.lots.values()].filter((l) => l.lotId !== ZERO32 && l.qty > 0n).sort((a, b) => a.acquiredAt - b.acquiredAt || a.seq - b.seq);
      for (const lot of open) {
        if (need === 0n) break;
        const q = lot.qty < need ? lot.qty : need;
        slices.push(take(lot, q, track));
        need -= q;
      }
    }
    if (need > 0n) {
      violations.push({ posting: p.ref, errors: [`LotQuantityInsufficient:${codeOf(h.accountId)}`] });
      const gapLot = lotOf(h, ZERO32, null, 0, "gap");
      gapLot.qty += need; // keeps the roll-forward visible; the remainder is unmeasured
      slices.push(take(gapLot, need, track));
    }
    return slices;
  };

  const crossingName = (c: number): string | undefined => (Object.keys(CROSSING) as (keyof typeof CROSSING)[]).find((k) => CROSSING[k] === c);
  const apply = (p: Posting, track: boolean): void => {
    const s = p.struct;
    const m = measurementOf(p);
    const legs = s.quantities.filter(([acc]) => lotAccounts.has(acc));
    if (!legs.length) return;
    const transfers = new Map<string, Slice[]>(); // seriesId -> slices relieved by internal legs of this posting
    // reliefs first
    for (const [acc, ser, q, crossing] of legs) {
      if (q >= 0n) continue;
      const h = holdingOf(acc, ser);
      const slices = relieve(p, h, -q, track);
      if (crossing === CROSSING.internal) {
        transfers.set(ser, [...(transfers.get(ser) ?? []), ...slices]);
        continue;
      }
      if (!track) continue;
      const measured = slices.every((x) => x.cost !== null);
      const relievedCost = measured ? slices.reduce((a, x) => a + (x.cost as bigint), 0n) : null;
      const declared = (m.relieved ?? []).filter((e) => matches(e, acc, ser));
      if (relievedCost === null && m.status !== "gap") violations.push({ posting: p.ref, errors: ["LotGapNotDeclared"] });
      if (relievedCost !== null && declared.length && declared.every((e) => e.cost !== undefined)) {
        const declaredCost = declared.reduce((a, e) => a + parseAmount(e.cost as string, decimals), 0n);
        if (declaredCost !== relievedCost) violations.push({ posting: p.ref, errors: [`LotReliefMismatch:declared ${declaredCost} recomputed ${relievedCost}`] });
      }
      const inflowSameAccount = s.quantities.some(([a2, , q2]) => a2 === acc && q2 > 0n);
      if (relievedCost !== null && !inflowSameAccount && s.amounts.length) {
        const net = s.amounts.filter(([a2]) => a2 === acc).reduce((a, [, v]) => a + v, 0n);
        if (net !== -relievedCost) violations.push({ posting: p.ref, errors: [`LotReliefMismatch:posted ${-net} recomputed ${relievedCost}`] });
      }
      let result = 0n;
      for (const [a2, v] of s.amounts) {
        const cls = chart.byId.get(a2)!.class;
        if (cls === CLASS.income || cls === CLASS.expense) result -= v;
      }
      disposals.push({
        posting: p.ref,
        account: codeOf(acc),
        seriesId: ser,
        quantity: (-q).toString(),
        crossing: crossingName(crossing),
        lots: slices.map((x) => ({ lot: x.label, quantity: x.qty.toString(), cost: x.cost === null ? null : x.cost.toString() })),
        relievedCost: relievedCost === null ? null : relievedCost.toString(),
        status: relievedCost === null ? "gap" : "measured",
        resultOfPosting: relievedCost === null || !s.amounts.length ? null : result.toString(),
      });
    }
    // then inflows
    const positives = legs.filter(([, , q]) => q > 0n);
    for (const [acc, ser, q, crossing] of positives) {
      const h = holdingOf(acc, ser);
      if (crossing === CROSSING.internal) {
        let need = q;
        const pool = transfers.get(ser) ?? [];
        while (need > 0n && pool.length) {
          const sl = pool[0];
          const qty = sl.qty <= need ? sl.qty : need;
          const cost = sl.cost === null ? null : qty === sl.qty ? sl.cost : mulDivHalfEven(sl.cost, qty, sl.qty);
          const lot = lotOf(h, sl.lotId, sl.label, sl.acquiredAt, sl.status);
          addTo(lot, qty, cost, track);
          sl.qty -= qty;
          if (sl.cost !== null) sl.cost -= cost as bigint;
          if (sl.qty === 0n) pool.shift();
          need -= qty;
        }
        if (need > 0n) {
          violations.push({ posting: p.ref, errors: ["LotTransferUnmatched"] });
          addTo(lotOf(h, ZERO32, null, 0, "gap"), need, null, track);
        }
        continue;
      }
      const entries = (m.lots ?? []).filter((e) => matches(e, acc, ser));
      const positiveOnAccount = positives.filter(([a2]) => a2 === acc).length;
      const debit = s.amounts.filter(([a2, v]) => a2 === acc && v > 0n).reduce((a, [, v]) => a + v, 0n);
      if (m.status === "gap" || !entries.length) {
        if (m.status !== "gap") violations.push({ posting: p.ref, errors: [`LotRecordMissing:${codeOf(acc)}`] });
        addTo(lotOf(h, ZERO32, null, 0, "gap"), q, null, track);
        continue;
      }
      let qtySum = 0n;
      let costSum = 0n;
      for (const e of entries) {
        const qty = BigInt(e.quantity);
        const cost = parseAmount(e.cost as string, decimals);
        const acquiredAt = toUnix((e.acquiredAt ?? p.raw.occurredAt) as string | number);
        const lot = method === "average" ? lotOf(h, AVERAGE_LOT, "average", 0, "measured") : lotOf(h, utf8Hash(e.lot), e.lot, acquiredAt, "measured");
        addTo(lot, qty, cost, track);
        qtySum += qty;
        costSum += cost;
      }
      if (qtySum !== q) violations.push({ posting: p.ref, errors: [`LotRecordMismatch:quantity ${qtySum} vs ${q}`] });
      if (positiveOnAccount === 1 && s.amounts.length && costSum !== debit) violations.push({ posting: p.ref, errors: [`LotRecordMismatch:cost ${costSum} vs ${debit}`] });
    }
  };

  const before: Posting[] = [];
  const during: Posting[] = [];
  for (let i = 0; i < cutoff; i++) {
    const st = postings[i].struct;
    if (st.periodIndex < period) before.push(postings[i]);
    else if (st.periodIndex === period) during.push(postings[i]);
  }
  for (const p of before) apply(p, false);
  for (const h of holdings.values()) for (const lot of h.lots.values()) lot.opening = { qty: lot.qty, cost: lot.cost };
  for (const p of during) apply(p, true);

  const rows: Fmt[] = [];
  const leaves: string[] = [];
  const sortedHoldings = [...holdings.values()].sort((a, b) =>
    a.accountId !== b.accountId ? (BigInt(a.accountId) < BigInt(b.accountId) ? -1 : 1) : BigInt(a.seriesId) < BigInt(b.seriesId) ? -1 : BigInt(a.seriesId) > BigInt(b.seriesId) ? 1 : 0,
  );
  for (const h of sortedHoldings) {
    const lots = [...h.lots.values()].sort((a, b) => (BigInt(a.lotId) < BigInt(b.lotId) ? -1 : 1));
    for (const lot of lots) {
      if (lot.opening.qty === 0n && lot.inQty === 0n && lot.reliefQty === 0n && lot.qty === 0n) continue;
      const gap = lot.status === "gap";
      const c = (v: bigint | null): string | null => (gap || v === null ? null : v.toString());
      rows.push({
        account: codeOf(h.accountId),
        seriesId: h.seriesId,
        lot: lot.label,
        lotId: lot.lotId,
        acquiredAt: lot.acquiredAt,
        status: lot.status,
        opening: { quantity: lot.opening.qty.toString(), cost: c(lot.opening.cost) },
        in: { quantity: lot.inQty.toString(), cost: c(lot.inCost) },
        relief: { quantity: lot.reliefQty.toString(), cost: c(lot.reliefCost) },
        closing: { quantity: lot.qty.toString(), cost: c(lot.cost) },
      });
      const z = (v: bigint | null): bigint => (gap || v === null ? 0n : v);
      leaves.push(
        keccak256(
          abi.encode(LOT_LEAF_TYPES, [h.accountId, h.seriesId, lot.lotId, lot.acquiredAt, LOT_STATUS[lot.status], lot.opening.qty, z(lot.opening.cost), lot.inQty, z(lot.inCost), lot.reliefQty, z(lot.reliefCost), lot.qty, z(lot.cost)]),
        ),
      );
    }
  }

  // tie-out: a lot-measured account's balance equals the closing cost of its lots unless an unlotted quantity remains
  const tieOut: Fmt[] = [];
  for (const code of lotsPolicy.accounts ?? []) {
    const acc = chart.byCode.get(code)!.accountId;
    const hs = [...holdings.values()].filter((h) => h.accountId === acc);
    const unmeasured = hs.some((h) => [...h.lots.values()].some((l) => l.status === "gap" && (l.qty !== 0n || l.reliefQty !== 0n || l.inQty !== 0n)));
    const lotCost = hs.reduce((a, h) => a + [...h.lots.values()].filter((l) => l.status === "measured").reduce((x, l) => x + (l.cost as bigint), 0n), 0n);
    const row = tables.rows.find((r) => r.code === code);
    const balance = row ? row.closing : 0n;
    const ties = unmeasured ? null : lotCost === balance;
    if (ties === false) violations.push({ close: { period }, errors: [`LotTableDoesNotTie:${code} lots ${lotCost} balance ${balance}`] });
    tieOut.push({ account: code, lotCost: lotCost.toString(), balance: balance.toString(), ties });
  }
  return { method, accounts: lotsPolicy.accounts ?? [], rows, leaves, root: merkleRoot(leaves), disposals, tieOut, violations };
}

// ------------------------------------------------------------------------------------------------ finality of closes (Section 5.5)

export type CloseStatus = "superseded" | "final" | "provisional" | "overdue";
interface StatusClose {
  closedAt?: number;
  closeHash: string;
  periodIndex: number;
  version: number;
  prevCloseHash: string;
}

/**
 * Reader status of every close visible at time `t` (closes recorded at or before `t`): superseded (a later version of the
 * period exists), final (the latest version, and neither it nor any close it carries from is affected), provisional (the
 * latest version, carrying from an affected or superseded close, within the grace window) and overdue (as provisional,
 * after the grace window has elapsed without re-issue). The chain is affected from the time the first stale predecessor
 * was superseded (its next version's closedAt).
 */
export function statusesAt(closes: StatusClose[], t: number, graceSeconds: number): Record<string, CloseStatus> {
  const visible = closes.filter((c) => c.closedAt !== undefined && c.closedAt !== null && c.closedAt <= t);
  const byHash = new Map(visible.map((c) => [c.closeHash, c]));
  const versionsOf = (p: number): StatusClose[] => visible.filter((c) => c.periodIndex === p).sort((a, b) => a.version - b.version);
  const latestOf = (p: number): StatusClose => {
    const v = versionsOf(p);
    return v[v.length - 1];
  };
  const supersededAt = (c: StatusClose): number | null => {
    const next = versionsOf(c.periodIndex).find((x) => x.version === c.version + 1);
    return next ? (next.closedAt as number) : null;
  };
  const memo = new Map<string, number | null>();
  const affectedSince = (c: StatusClose): number | null => {
    if (memo.has(c.closeHash)) return memo.get(c.closeHash)!;
    let since: number | null = null;
    const pred = c.periodIndex > 1 ? byHash.get(c.prevCloseHash) : undefined;
    if (pred) {
      const candidates = [supersededAt(pred), affectedSince(pred)].filter((x): x is number => x !== null);
      since = candidates.length ? Math.min(...candidates) : null;
    }
    memo.set(c.closeHash, since);
    return since;
  };
  const out: Record<string, CloseStatus> = {};
  for (const c of visible) {
    const key = `${c.periodIndex}v${c.version}`;
    if (latestOf(c.periodIndex) !== c) {
      out[key] = "superseded";
      continue;
    }
    const since = affectedSince(c);
    out[key] = since === null ? "final" : t < since + graceSeconds ? "provisional" : "overdue";
  }
  return out;
}

export const graceSecondsOf = (policy: AccountingPolicy): number => (policy.revisions?.reissueGraceDays ?? 0) * 86400;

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

  // flags the policy applies (Section 6.1, revision 1): without restricted and custody the split of rights is not determinable
  const applied = new Set(ctx.policy?.flagsApplied ?? []);
  const missingFlags = REQUIRED_FLAGS.filter((f) => !applied.has(f));
  const rightsDeterminable = !(missingFlags as readonly string[]).includes("restricted") && !(missingFlags as readonly string[]).includes("custody");
  const disclosureGaps: Fmt[] = [];
  if (!rightsDeterminable) {
    disclosureGaps.push({
      item: "rightsRestrictionsCommitments",
      reason: `the policy does not apply the ${missingFlags.filter((f) => f !== "cash-scope").join(" and ")} flag${missingFlags.length > 1 ? "s" : ""}`,
      withheld: ["ownedFree", "ownedRestricted", "heldForOthers", "owedForFundsHeld", "freeLiquidFunds", "runwayPeriods"],
    });
  }

  const freeLiquidFunds = tables.rows.filter((r) => cashAccounts.has(r.accountId) && !(acct(r.code).flags & FLAG.restricted)).reduce((x, r) => x + r.closing, 0n);
  const burn = flows.operating < 0n ? -flows.operating : 0n;
  const indicators = {
    freeLiquidFunds: rightsDeterminable ? fmt(freeLiquidFunds) : null,
    operatingNetCash: fmt(flows.operating),
    runwayPeriods: rightsDeterminable && burn > 0n ? (Number(freeLiquidFunds) / Number(burn)).toFixed(2) : null,
    externalSupport: { cash: fmt(sumOf(support.cashContributions)), nonCash: flowsStatement.nonCashSupport, freeResources: support.freeResources.length },
    coverage: gaps.length || expenses === 0n ? null : (Number(income) / Number(expenses)).toFixed(4),
    note: "Ratios are omitted when a denominator is zero or a measurement gap affects the period.",
  };
  return {
    position,
    result,
    flows: flowsStatement,
    netAssetsChange,
    notes: {
      rightsRestrictionsCommitments: { determinable: rightsDeterminable, ...Object.fromEntries(Object.entries(rights).map(([k, v]) => [k, rightsDeterminable || k === "futureDelivery" ? fmt(v) : null])) },
      externalSupport: support,
      capacity: applied.has("capacity") ? capacity : null,
      measurementGaps: gaps,
      disclosureGaps,
    },
    consolidation,
    indicators,
  };
}

function emptyStatements(): Fmt {
  return { position: { assets: {}, liabilities: {}, netAssets: {}, totals: {} }, result: { income: {}, expenses: {}, totals: {} }, flows: {}, netAssetsChange: {}, notes: { rightsRestrictionsCommitments: {}, externalSupport: {}, capacity: [], measurementGaps: [], disclosureGaps: [] }, consolidation: null, indicators: null };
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
  /** Revision 2: an event between closes that changes whether the issuer holds a kind 1 or 2 authorization; it closes nothing. */
  authorizationEvent?: "revoke-delegation" | "grant-delegation" | "rotate-issuer" | "controller-changed" | "controller-restored";
  /** Revision 2: whether the issuer holds the authorization after the event. */
  authorized?: boolean;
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
  /** Revision 1: when the close was recorded (for the reader's status of closes). */
  closedAt?: string | number;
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
  /** Revision 1: the lot table of the period and when the close was recorded. */
  lots: LotTable;
  closedAt?: number;
  /**
   * Revision 2: what the registry records for this close: for kinds 1 and 2, whether the issuer held the authorization
   * when it recorded the close (re-checked at every close); false for kinds 3 and 4 and for an Observer stream.
   */
  authorizationVerified: boolean;
}

export interface Resolution {
  chart: Chart;
  policy: AccountingPolicy;
  policyId: string;
  streamId: bigint;
  postings: Posting[];
  closes: ResolvedClose[];
  violations: { posting?: string; close?: unknown; policy?: string; errors: string[] }[];
  ctx: Ctx;
  /**
   * The reporting authorization as the registry records it at opening (verified on chain for kinds 1 and 2 only).
   * Revision 2: each close states its own (`ResolvedClose.authorizationVerified`, the document's `authorization`).
   */
  authorization: { kind: string; verified: boolean; document: unknown; basis: string };
  /** Revision 1: the reader's status of every close visible at a time (ISO or unix seconds). */
  statusesAt: (t: string | number) => Record<string, CloseStatus>;
}

export function resolveJournal(journal: Journal, opts: { chart: ChartDocument; policy: AccountingPolicy }): Resolution {
  const chart = loadChart(opts.chart);
  const policy = opts.policy;
  const st = journal.stream;
  const measurement = MEASUREMENT[st.measurement];
  const decimals = st.amountDecimals ?? policy.amountDecimals ?? 0;
  const ctx: Ctx = { chart, decimals, series: journal.series ?? {}, measurement, policy };
  const streamId = BigInt(st.streamId ?? 1);
  const postings = journal.postings.map((p) => normalizePosting(p, ctx));
  for (const p of postings) p.hash = postingHash(streamId, p.struct);

  const state: PostState = { periodCount: 0, revision: 0, postingRefs: new Set(), corrections: new Set() };
  const violations: Resolution["violations"] = [];
  const missingFlags = REQUIRED_FLAGS.filter((f) => !(policy.flagsApplied ?? []).includes(f));
  if (missingFlags.length) violations.push({ policy: policy.id, errors: [`PolicyFlagsIncomplete:${missingFlags.join(",")}`] });
  // the reporting authorization as the registry records it (Section 4.2): kinds 1 and 2 are verified at opening and,
  // since revision 2, re-checked at every close; a close whose issuer no longer holds the authorization is `lapsed`
  const stAuth = st.authorization as { kind: keyof typeof AUTHORIZATION; document?: unknown } | undefined;
  const authKind = stAuth ? AUTHORIZATION[stAuth.kind] : AUTHORIZATION.none;
  const checkable = authKind === AUTHORIZATION["definition-controller"] || authKind === AUTHORIZATION["delegated-by-controller"];
  const authorizationAt = (heldNow: boolean): Resolution["authorization"] => {
    if (!stAuth) return { kind: "none", verified: false, basis: st.basis === "observer" ? "observer" : "declared", document: null };
    const verified = checkable && heldNow;
    return { kind: stAuth.kind, verified, basis: verified ? "verified-onchain" : checkable ? "lapsed" : "declared", document: stAuth.document };
  };
  const authorization = authorizationAt(true); // as recorded at opening
  let heldNow = true; // changed by the authorization events of the close sequence (revocation, grant, rotation, change of controller)
  const closes: ResolvedClose[] = [];
  let posted = 0;
  const latest = new Map<number, ResolvedClose>();
  const openedFrom = toUnix(st.openedFrom);
  const asBytes32 = (v: unknown): string => (/^0x[0-9a-fA-F]{64}$/.test(String(v)) ? String(v) : utf8Hash(String(v)));
  const unitBoundary = asBytes32(st.unit.boundaryHash);
  const postUpTo = (n: number): void => {
    for (; posted < n; posted++) {
      const p = postings[posted];
      const errs = checkPosting(p.struct, ctx, state).concat(checkMetered(journal.postings[posted], p.struct, ctx));
      if (errs.length) violations.push({ posting: p.ref, errors: errs });
      state.postingRefs.add(p.struct.postingRef);
      if (p.struct.correctionRef !== ZERO32) state.corrections.add(p.struct.correctionRef);
    }
  };
  for (const spec of journal.closes ?? []) {
    if (spec.authorizationEvent) {
      heldNow = !!spec.authorized;
      continue;
    }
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
    let lots: LotTable;
    try {
      lots = measurement === MEASUREMENT.financial ? lotTableOf(ctx, policy, postings, cutoff, periodIndex, t) : lotTableOf(ctx, { lots: { method: null, accounts: [] } }, postings, cutoff, periodIndex, t);
    } catch (e) {
      violations.push({ close: { period: periodIndex, cutoff }, errors: [`LotTableNotDerivable:${(e as Error).message}`] });
      lots = { method: null, accounts: [], rows: [], leaves: [], root: ZERO32, disposals: [], tieOut: [], violations: [] };
    }
    for (const v of lots.violations) if (!violations.some((x) => JSON.stringify(x) === JSON.stringify(v))) violations.push(v);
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
        policyProfile: policy.profile ?? { kind: "custom" },
        chart: chart.id,
        chartId: chart.chartId,
      },
      period: { index: periodIndex, version, start: periodStart, end: periodEnd, activity: activityName },
      succession: { prevCloseHash: prevClose ? prevClose.closeHash : ZERO32, revises: isRevision ? prior!.closeHash : ZERO32 },
      unitVersion: spec.unitVersion ?? st.unit.version,
      boundaryHash: spec.boundaryHash ? asBytes32(spec.boundaryHash) : unitBoundary,
      journalCutoff: cutoff,
      roots: { journalRoot: t.journalRoot, trialBalanceRoot: t.trialBalanceRoot, quantityRoot: t.quantityRoot, lotTableRoot: lots.root },
      totals: { postingCount: t.postingCount, debitTotal: t.debitTotal.toString(), creditTotal: t.creditTotal.toString() },
      trialBalance: t.rows.map((r) => ({ account: r.code, opening: r.opening.toString(), debit: r.debit.toString(), credit: r.credit.toString(), closing: r.closing.toString() })),
      quantityRegister: t.qrows.map((r) => ({ accountId: r.accountId, seriesId: r.seriesId, opening: r.opening.toString(), in: r.inQty.toString(), out: r.outQty.toString(), mint: r.mintQty.toString(), burn: r.burnQty.toString(), adjust: r.adjustQty.toString(), internalNet: r.internalNet.toString(), closing: r.closing.toString() })),
      statements: { position: statements.position, result: statements.result, flows: statements.flows, netAssetsChange: statements.netAssetsChange },
      notes: { ...notes, coverage: spec.coverage ?? st.coverage ?? null, consolidation: spec.consolidation ? { ...spec.consolidation, reconciliation: statements.consolidation } : statements.consolidation },
      lotTable: { method: lots.method, accounts: lots.accounts, rows: lots.rows, disposals: lots.disposals, tieOut: lots.tieOut },
      indicators: statements.indicators,
      authorization: authorizationAt(heldNow),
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
    const close: ResolvedClose = { spec, periodIndex, version, periodStart, periodEnd, cutoff, tables: t, lots, statements, document, documentHash, closeHash, fields, prevCloseHash: fields.prevCloseHash, revises: fields.revises, activity, closedAt: spec.closedAt !== undefined ? toUnix(spec.closedAt) : undefined, authorizationVerified: checkable && heldNow };
    closes.push(close);
    latest.set(periodIndex, close);
    if (!isRevision) state.periodCount = periodIndex;
    else state.revision = 0;
  }
  for (const c of closes) c.affected = c.periodIndex > 1 ? latest.get(c.periodIndex - 1)!.closeHash !== c.prevCloseHash : false;
  return { chart, policy, policyId: policyIdOf(policy), streamId, postings, closes, violations, ctx, authorization, statusesAt: (t) => statusesAt(closes, toUnix(t), graceSecondsOf(policy)) };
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
