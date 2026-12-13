import { AbiCoder, getAddress, keccak256, toUtf8Bytes, ZeroAddress, ZeroHash } from "ethers";
import { jcs } from "./canonical.js";

/**
 * ERC-8458 Agent Income Statements (3.2.0; docs/income.md): what an agent's ERC-8004 `agentWallet` received in one
 * ERC-20 token, one leaf per incoming transfer, posted as chained `giveFeedback` entries of the ERC-8004 Reputation
 * Registry (tag1 `revenues`, tag2 `x402.statement`) whose `data:` URI carries the canonical statement file.
 *
 * This module is the reference implementation of the ERC's assets folder (ethereum/ERCs, assets/erc-8458/src, at the
 * locked commit) written in TypeScript, rule for rule: the codec (`IncomeStatementCodec`), the windows
 * (`IncomeStatementWindows`), the writer (`IncomeStatementWriter`) and the reader (`IncomeStatementChecker`), over a
 * `ChainHistory` with the reads of the ERC's `IChainHistory`. Each reader rule fails with the reference checker's own
 * error name. test/income.test.ts holds it to every vector of the ERC text.
 *
 * Three different things are checked here, and none stands for another:
 *  - a **membership proof** (`verifyPayment`, on chain through the verifier or here): one payment is a leaf of a root;
 *    whether the root is right is the caller's question;
 *  - a **light** read (`Sampled`): every reader rule with the anchors sampled against the token's logs; the totals are
 *    the writer's claim;
 *  - a **full** read (`Rebuilt`): every statement rebuilt from the token's logs; only then are the totals checked.
 * A statement is evidence of receipts at one address in one asset: gross receipts, not income in an accounting sense
 * and not FOGA's books (docs/ledger.md, "Income statements as evidence").
 */

export const INCOME_TAG1 = "revenues";
export const INCOME_TAG2 = "x402.statement";
export const INCOME_FILE_VERSION = "erc8004-income/v1";
/** The identity registry's metadata key under which an agent's owner names the writer readers read first. */
export const INCOME_WRITER_KEY = "incomeWriter";
export const DATA_URI_PREFIX = "data:application/json;base64,";
export const MAX_FILE_BYTES = 8192;
export const TARGET_FILE_BYTES = 4096;
export const MAX_ANCHORS = 16;
export const MAX_JSON_NUMBER = 2n ** 53n - 1n;
export const MAX_VALUE = 2n ** 127n - 1n;
export const MAX_DECIMALS = 18;
/** The anchors a writer carries in full unless told otherwise (the ERC's RECOMMENDED 5). */
export const DEFAULT_ANCHORS = 5;
/** The interface id of IIncomeStatementVerifier (the ERC's Test Cases). */
export const INCOME_VERIFIER_INTERFACE_ID = "0xcc3df75f";

const coder = AbiCoder.defaultAbiCoder();
const MAX_U32 = 2n ** 32n - 1n;
const MAX_U64 = 2n ** 64n - 1n;
const MAX_U256 = 2n ** 256n - 1n;

// ------------------------------------------------------------------ types

/** A window: from (`fromBlock`, `fromLog`) to (`toBlock`, `toLog`), both included; `toLog` null runs to the end of `toBlock`. */
export interface IncomeWindow {
  fromBlock: bigint;
  fromLog: number;
  toBlock: bigint;
  toLog: number | null;
  /** The timestamp of `toBlock`. */
  toTime: bigint;
}

/** A leaf written in full in the file (the reference's `Anchor`). */
export interface IncomeAnchor {
  payer: string;
  amount: bigint;
  paidAt: bigint;
  block: bigint;
  tx: string;
  log: number;
}

/** The decoded fields of a statement file; its canonical encoding (`encodeStatement`) is the file. */
export interface IncomeStatement {
  chainId: bigint;
  identityRegistry: string;
  agentId: bigint;
  /** clientAddress: the writer. */
  writer: string;
  /** Unix seconds. */
  createdAt: bigint;
  /** Cumulative income from seq 1's first position through this window's last position. */
  value: bigint;
  asset: string;
  decimals: number;
  since: bigint;
  seq: bigint;
  /** The previous statement's feedbackHash; ZeroHash for seq 1 (null in the file). */
  prev: string;
  window: IncomeWindow;
  owner: string;
  /** ZeroAddress when the agent had no agentWallet during the window (null in the file). */
  payTo: string;
  count: bigint;
  amount: bigint;
  payers: bigint;
  root: string;
  anchors: IncomeAnchor[];
}

/** An ERC-20 `Transfer` log of the asset (the reference's `IChainHistory.TransferLog`). */
export interface TransferLog {
  block: bigint;
  log: number;
  tx: string;
  from: string;
  to: string;
  value: bigint;
}

/** The position of one of an agent's change logs: an ERC-721 `Transfer` of it, or a `MetadataSet` of its `agentWallet`. */
export interface ChangeLog {
  block: bigint;
  log: number;
}

/**
 * The chain reads a writer and a reader make (the ERC's `IChainHistory`), plus the asset's `decimals()` that the
 * reference reads directly. `chain.ts`'s `RpcChainHistory` answers them over an endpoint; tests answer them from a
 * recorded history.
 */
export interface ChainHistory {
  /** `getLastIndex(agentId, client)` on the Reputation Registry. */
  lastIndex(reputationRegistry: string, agentId: bigint, client: string): Promise<bigint>;
  blockTime(block: bigint): Promise<bigint>;
  /** `ownerOf(agentId)` at the end of a block; the zero address when it reverts. */
  ownerAt(registry: string, agentId: bigint, block: bigint): Promise<string>;
  /** `getAgentWallet(agentId)` at the end of a block. */
  walletAt(registry: string, agentId: bigint, block: bigint): Promise<string>;
  /** `getMetadata(agentId, key)` at the end of a block, as hex. */
  metadataAt(registry: string, agentId: bigint, key: string, block: bigint): Promise<string>;
  /** The agent's change logs in blocks `fromBlock` to `toBlock`, in log order. */
  changeLogs(registry: string, agentId: bigint, fromBlock: bigint, toBlock: bigint): Promise<ChangeLog[]>;
  /** Every `Transfer` log of `asset` whose `to` is `to`, in blocks `fromBlock` to `toBlock`, in log order. */
  transferLogs(asset: string, to: string, fromBlock: bigint, toBlock: bigint): Promise<TransferLog[]>;
  /** The `Transfer` log of `asset` at (`block`, `log`), if there is one. */
  transferLog(asset: string, block: bigint, log: number): Promise<TransferLog | null>;
  /** The asset's `decimals()`; null when it reverts or answers something else than a uint8. */
  decimals(asset: string): Promise<number | null>;
}

/** A rule that failed, named as the reference implementation names it. */
export class IncomeError extends Error {
  constructor(
    readonly code: string,
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "IncomeError";
  }
}

const fail = (code: string, detail?: string): never => {
  throw new IncomeError(code, detail);
};

const lower = (a: string): string => a.toLowerCase();
const same = (a: string, b: string): boolean => lower(a) === lower(b);
const isZero = (a: string): boolean => same(a, ZeroAddress);

// ------------------------------------------------------------------ the file

/** `eip155:<chainId>:<checksummed address>` (CAIP-10). */
export function caip10(chainId: bigint, address: string): string {
  return `eip155:${chainId}:${getAddress(address)}`;
}

/** Unix seconds as `YYYY-MM-DDTHH:MM:SSZ`. */
export function isoTime(t: bigint): string {
  if (t < 0n || t > 253402300799n) fail("NumberTooLarge", `createdAt ${t}`);
  return new Date(Number(t) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

const jsonNumber = (v: bigint, what: string): number => {
  if (v < 0n || v > MAX_JSON_NUMBER) fail("NumberTooLarge", `${what} ${v}`);
  return Number(v);
};

/** The file as a JSON value, in the shape RFC 8785 then makes canonical. */
function fileObject(s: IncomeStatement): Record<string, unknown> {
  return {
    agentId: s.agentId.toString(),
    agentRegistry: caip10(s.chainId, s.identityRegistry),
    clientAddress: caip10(s.chainId, s.writer),
    createdAt: isoTime(s.createdAt),
    income: {
      anchors: s.anchors.map((a) => ({
        amount: a.amount.toString(),
        block: jsonNumber(a.block, "anchor block"),
        log: a.log,
        paidAt: jsonNumber(a.paidAt, "anchor paidAt"),
        payer: getAddress(a.payer),
        tx: lower(a.tx),
      })),
      asset: `eip155:${s.chainId}/erc20:${getAddress(s.asset)}`,
      decimals: s.decimals,
      owner: getAddress(s.owner),
      payTo: isZero(s.payTo) ? null : getAddress(s.payTo),
      payers: jsonNumber(s.payers, "payers"),
      prev: s.seq === 1n ? null : lower(s.prev),
      received: { amount: s.amount.toString(), count: jsonNumber(s.count, "count") },
      root: lower(s.root),
      seq: jsonNumber(s.seq, "seq"),
      since: jsonNumber(s.since, "since"),
      v: INCOME_FILE_VERSION,
      window: {
        fromBlock: jsonNumber(s.window.fromBlock, "fromBlock"),
        fromLog: s.window.fromLog,
        toBlock: jsonNumber(s.window.toBlock, "toBlock"),
        toLog: s.window.toLog,
        toTime: jsonNumber(s.window.toTime, "toTime"),
      },
    },
    tag1: INCOME_TAG1,
    tag2: INCOME_TAG2,
    value: s.value.toString(),
    valueDecimals: s.decimals,
  };
}

/** The canonical bytes of a statement file (RFC 8785 over the fixed schema). */
export function encodeStatement(s: IncomeStatement): Uint8Array {
  return toUtf8Bytes(jcs(fileObject(s)));
}

/** `data:application/json;base64,` and the padded standard base64 of the bytes (RFC 4648). */
export function dataURI(file: Uint8Array): string {
  return DATA_URI_PREFIX + Buffer.from(file).toString("base64");
}

/** keccak256 of the file's bytes: the entry's `feedbackHash`. */
export function fileHash(file: Uint8Array): string {
  return keccak256(file);
}

/** The bytes a `data:` URI carries, refused (`NotDataURI`) unless the URI is exactly the prefix and canonical base64. */
export function fileOfURI(uri: string): Uint8Array {
  if (!uri.startsWith(DATA_URI_PREFIX)) fail("NotDataURI", "another prefix");
  const b64 = uri.slice(DATA_URI_PREFIX.length);
  if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) fail("NotDataURI", "not padded standard base64");
  const bytes = new Uint8Array(Buffer.from(b64, "base64"));
  if (Buffer.from(bytes).toString("base64") !== b64) fail("NotDataURI", "not the canonical base64 of its bytes");
  return bytes;
}

const DEC = /^(0|[1-9][0-9]*)$/;
const HEX32 = /^0x[0-9a-f]{64}$/;
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;

function exactKeys(o: unknown, keys: string[], where: string): Record<string, unknown> {
  if (!o || typeof o !== "object" || Array.isArray(o)) fail("Malformed", `${where} is not an object`);
  const have = Object.keys(o as object).sort();
  const want = [...keys].sort();
  if (have.length !== want.length || have.some((k, i) => k !== want[i])) fail("Malformed", `${where} has the fields ${have.join(",")}, not ${want.join(",")}`);
  return o as Record<string, unknown>;
}

const decString = (v: unknown, where: string, max: bigint): bigint => {
  if (typeof v !== "string" || !DEC.test(v)) fail("Malformed", `${where} is not a decimal string`);
  const n = BigInt(v as string);
  if (n > max) fail(max === MAX_VALUE ? "ValueTooLarge" : "NumberTooLarge", `${where} ${v}`);
  return n;
};

const int = (v: unknown, where: string, max: bigint): bigint => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) fail("Malformed", `${where} is not a non-negative integer`);
  const n = BigInt(v as number);
  if (n > MAX_JSON_NUMBER) fail("NumberTooLarge", `${where} ${v}`);
  if (n > max) fail("Malformed", `${where} ${v} is out of range`);
  return n;
};

const checksummed = (v: unknown, where: string): string => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(v)) fail("Malformed", `${where} is not an address`);
  const a = getAddress((v as string).toLowerCase());
  if (a !== v) fail("Malformed", `${where} is not ERC-55 checksummed`);
  return a;
};

const hex32 = (v: unknown, where: string): string => {
  if (typeof v !== "string" || !HEX32.test(v)) fail("Malformed", `${where} is not a lowercase 32-byte hex string`);
  return v as string;
};

/**
 * The fields a file decodes to, refused unless its bytes are UTF-8 JSON with exactly the fields of the profile and
 * are the canonical encoding of what they parse to (`NotCanonical`: whitespace, key order, duplicate keys, number
 * spellings, a null that the fields do not allow). Limits a reader enforces on every entry (`checkEntry`) are left to it.
 */
export function decodeStatement(file: Uint8Array): IncomeStatement {
  if (file.length > MAX_FILE_BYTES) fail("FileTooLarge", `${file.length} bytes`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(file);
  } catch {
    return fail("NotUtf8");
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail("Malformed", "not JSON");
  }
  const top = exactKeys(json, ["agentId", "agentRegistry", "clientAddress", "createdAt", "income", "tag1", "tag2", "value", "valueDecimals"], "the file");
  const inc = exactKeys(top.income, ["anchors", "asset", "decimals", "owner", "payTo", "payers", "prev", "received", "root", "seq", "since", "v", "window"], "income");
  if (inc.v !== INCOME_FILE_VERSION) fail("Malformed", `v is ${JSON.stringify(inc.v)}`);
  const reg = typeof top.agentRegistry === "string" ? /^eip155:(0|[1-9][0-9]*):(0x[0-9a-fA-F]{40})$/.exec(top.agentRegistry) : null;
  if (!reg) fail("Malformed", "agentRegistry is not a CAIP-10 account id");
  const chainId = BigInt(reg![1]);
  const identityRegistry = checksummed(reg![2], "agentRegistry");
  const cli = typeof top.clientAddress === "string" ? /^eip155:(0|[1-9][0-9]*):(0x[0-9a-fA-F]{40})$/.exec(top.clientAddress) : null;
  if (!cli) fail("Malformed", "clientAddress is not a CAIP-10 account id");
  if (BigInt(cli![1]) !== chainId) fail("RegistryMismatch", "clientAddress names another chain");
  const writer = checksummed(cli![2], "clientAddress");
  const asset = typeof inc.asset === "string" ? /^eip155:(0|[1-9][0-9]*)\/erc20:(0x[0-9a-fA-F]{40})$/.exec(inc.asset) : null;
  if (!asset) fail("Malformed", "asset is not a CAIP-19 erc20 asset type");
  if (BigInt(asset![1]) !== chainId) fail("RegistryMismatch", "the asset names another chain");
  const created = typeof top.createdAt === "string" ? ISO.exec(top.createdAt) : null;
  if (!created) fail("Malformed", "createdAt is not UTC to the second");
  const ms = Date.UTC(Number(created![1]), Number(created![2]) - 1, Number(created![3]), Number(created![4]), Number(created![5]), Number(created![6]));
  if (!Number.isFinite(ms) || ms < 0) fail("Malformed", "createdAt is not a date");
  const decimals = Number(int(inc.decimals, "decimals", 255n));
  const valueDecimals = Number(int(top.valueDecimals, "valueDecimals", 255n));
  if (decimals !== valueDecimals) fail("NotCanonical", "decimals and valueDecimals differ");
  const received = exactKeys(inc.received, ["amount", "count"], "received");
  const win = exactKeys(inc.window, ["fromBlock", "fromLog", "toBlock", "toLog", "toTime"], "window");
  if (!Array.isArray(inc.anchors)) fail("Malformed", "anchors is not an array");
  const anchors = (inc.anchors as unknown[]).map((a, i) => {
    const o = exactKeys(a, ["amount", "block", "log", "paidAt", "payer", "tx"], `anchor ${i}`);
    return {
      payer: checksummed(o.payer, `anchor ${i} payer`),
      amount: decString(o.amount, `anchor ${i} amount`, MAX_U256),
      paidAt: int(o.paidAt, `anchor ${i} paidAt`, MAX_U64),
      block: int(o.block, `anchor ${i} block`, MAX_U64),
      tx: hex32(o.tx, `anchor ${i} tx`),
      log: Number(int(o.log, `anchor ${i} log`, MAX_U32)),
    };
  });
  if (top.tag1 !== INCOME_TAG1 || top.tag2 !== INCOME_TAG2) fail("NotCanonical", "tag1 or tag2 is not the profile's");
  const seq = int(inc.seq, "seq", MAX_U64);
  const s: IncomeStatement = {
    chainId,
    identityRegistry,
    agentId: decString(top.agentId, "agentId", MAX_U256),
    writer,
    createdAt: BigInt(ms / 1000),
    value: decString(top.value, "value", MAX_U256),
    asset: checksummed(asset![2], "asset"),
    decimals,
    since: int(inc.since, "since", MAX_U64),
    seq,
    prev: inc.prev === null ? ZeroHash : hex32(inc.prev, "prev"),
    window: {
      fromBlock: int(win.fromBlock, "fromBlock", MAX_U64),
      fromLog: Number(int(win.fromLog, "fromLog", MAX_U32)),
      toBlock: int(win.toBlock, "toBlock", MAX_U64),
      toLog: win.toLog === null ? null : Number(int(win.toLog, "toLog", MAX_U32 - 1n)),
      toTime: int(win.toTime, "toTime", MAX_U64),
    },
    owner: checksummed(inc.owner, "owner"),
    payTo: inc.payTo === null ? ZeroAddress : checksummed(inc.payTo, "payTo"),
    count: int(received.count, "count", MAX_U256),
    amount: decString(received.amount, "received.amount", MAX_U256),
    payers: int(inc.payers, "payers", MAX_U256),
    root: hex32(inc.root, "root"),
    anchors,
  };
  // the bytes must be the canonical encoding of what they decode to
  let again: Uint8Array;
  try {
    again = encodeStatement(s);
  } catch (e) {
    if (e instanceof IncomeError) throw e;
    return fail("NotCanonical", String((e as Error).message));
  }
  if (Buffer.compare(Buffer.from(again), Buffer.from(file)) !== 0) fail("NotCanonical");
  return s;
}

// ------------------------------------------------------------------ leaves, root and proofs

/** keccak256(bytes.concat(keccak256(abi.encode(the ten fields)))), the double hash OpenZeppelin's MerkleProof expects. */
export function leafHash(p: IncomePayment): string {
  const inner = keccak256(
    coder.encode(
      ["uint256", "address", "uint256", "address", "address", "address", "uint256", "uint64", "bytes32", "uint32"],
      [p.chainId, p.asset, p.agentId, p.owner, p.payer, p.payTo, p.amount, p.paidAt, p.txHash, p.logIndex],
    ),
  );
  return keccak256(inner);
}

/** One payment as the verifier takes it (`IIncomeStatementVerifier.Payment`). */
export interface IncomePayment {
  chainId: bigint;
  asset: string;
  agentId: bigint;
  owner: string;
  payer: string;
  payTo: string;
  amount: bigint;
  paidAt: bigint;
  txHash: string;
  logIndex: number;
}

/** The payment a statement's leaf stands for. */
export function paymentOf(s: IncomeStatement, a: IncomeAnchor): IncomePayment {
  return { chainId: s.chainId, asset: s.asset, agentId: s.agentId, owner: s.owner, payer: a.payer, payTo: s.payTo, amount: a.amount, paidAt: a.paidAt, txHash: a.tx, logIndex: a.log };
}

/** The smaller hash first: OpenZeppelin's `Hashes.commutativeKeccak256`. */
export function hashPair(a: string, b: string): string {
  return BigInt(a) < BigInt(b) ? keccak256(Buffer.concat([Buffer.from(a.slice(2), "hex"), Buffer.from(b.slice(2), "hex")])) : keccak256(Buffer.concat([Buffer.from(b.slice(2), "hex"), Buffer.from(a.slice(2), "hex")]));
}

/** The root over leaf hashes in leaf order: pairs hashed sorted, an odd last node carried up unchanged, zero for none. */
export function merkleRoot(leaves: string[]): string {
  if (!leaves.length) return ZeroHash;
  let level = [...leaves];
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? hashPair(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0];
}

/** The proof of leaf `index`: its sibling at each level where it has one. */
export function merkleProof(leaves: string[], index: number): string[] {
  if (index < 0 || index >= leaves.length) throw new Error(`no leaf ${index} among ${leaves.length}`);
  const proof: string[] = [];
  let level = [...leaves];
  let i = index;
  while (level.length > 1) {
    const sibling = i ^ 1;
    if (sibling < level.length) proof.push(level[sibling]);
    const next: string[] = [];
    for (let j = 0; j < level.length; j += 2) next.push(j + 1 < level.length ? hashPair(level[j], level[j + 1]) : level[j]);
    level = next;
    i >>= 1;
  }
  return proof;
}

/**
 * The verifier's rule (`verifyPayment`), here: true exactly when the payment can be a payment (an amount, a payer that
 * is none of the zero address, `payTo` and the owner) and its leaf with the proof gives `root`. Membership only.
 */
export function verifyMembership(root: string, proof: string[], p: IncomePayment): boolean {
  if (p.amount === 0n || isZero(p.payer) || same(p.payer, p.payTo) || same(p.payer, p.owner)) return false;
  let h = leafHash(p);
  for (const sibling of proof) h = hashPair(h, sibling);
  return lower(h) === lower(root);
}

// ------------------------------------------------------------------ windows (IncomeStatementWindows)

/** The first position after the window's last one. */
export function nextPosition(w: IncomeWindow): { block: bigint; log: number } {
  return w.toLog === null ? { block: w.toBlock + 1n, log: 0 } : { block: w.toBlock, log: w.toLog + 1 };
}

/** Where a window that would start at (`b`, `l`) starts: at the agent's last change log in `b` when (`b`, `l`) is one. */
export async function startAt(h: ChainHistory, registry: string, agentId: bigint, b: bigint, l: number): Promise<{ fromLog: number; atChange: boolean }> {
  const c = await h.changeLogs(registry, agentId, b, b);
  if (c.some((x) => x.log === l)) return { fromLog: c[c.length - 1].log, atChange: true };
  return { fromLog: l, atChange: false };
}

export async function isChange(h: ChainHistory, registry: string, agentId: bigint, b: bigint, l: number): Promise<boolean> {
  return (await h.changeLogs(registry, agentId, b, b)).some((x) => x.log === l);
}

/** The last position of a window from (`b`, `fromLog`) that runs at most through `last`: just before the next change log, or the end of `last`. */
export async function endFrom(h: ChainHistory, registry: string, agentId: bigint, b: bigint, fromLog: number, last: bigint): Promise<{ toBlock: bigint; toLog: number | null }> {
  for (const c of await h.changeLogs(registry, agentId, b, last)) {
    if (c.block > b || c.log > fromLog) {
      if (c.log === 0) return { toBlock: c.block - 1n, toLog: null };
      return { toBlock: c.block, toLog: c.log - 1 };
    }
  }
  return { toBlock: last, toLog: null };
}

/** The block at whose end the registry holds the window's owner and wallet: its first when it starts at a change log, the one before otherwise. */
export function stateBlock(fromBlock: bigint, atChange: boolean): bigint {
  return atChange ? fromBlock : fromBlock - 1n;
}

/** The last block whose end lies inside the window, if any. */
export function lastBlockEnd(w: IncomeWindow): bigint | null {
  if (w.toLog === null) return w.toBlock;
  if (w.toBlock > w.fromBlock) return w.toBlock - 1n;
  return null;
}

export function windowContains(w: IncomeWindow, b: bigint, l: number): boolean {
  const afterStart = b > w.fromBlock || (b === w.fromBlock && l >= w.fromLog);
  const beforeEnd = b < w.toBlock || (b === w.toBlock && (w.toLog === null || l <= w.toLog));
  return afterStart && beforeEnd;
}

// ------------------------------------------------------------------ payments

/** A `Transfer` of the asset inside the window, to `payTo`, of more than nothing, from none of zero, `payTo` and the owner. */
export function isPayment(s: Pick<IncomeStatement, "window" | "payTo" | "owner">, t: TransferLog): boolean {
  return windowContains(s.window, t.block, t.log) && !isZero(s.payTo) && same(t.to, s.payTo) && t.value !== 0n && !isZero(t.from) && !same(t.from, s.payTo) && !same(t.from, s.owner);
}

/** Every payment of the statement's window, in leaf order, as anchors with their block times. */
export async function paymentsOf(h: ChainHistory, s: Pick<IncomeStatement, "window" | "payTo" | "owner" | "asset">): Promise<IncomeAnchor[]> {
  if (isZero(s.payTo)) return [];
  const logs = await h.transferLogs(s.asset, s.payTo, s.window.fromBlock, s.window.toBlock);
  const out: IncomeAnchor[] = [];
  for (const t of logs) {
    if (!isPayment(s, t)) continue;
    out.push({ payer: getAddress(t.from), amount: t.value, paidAt: await h.blockTime(t.block), block: t.block, tx: lower(t.tx), log: t.log });
  }
  return out;
}

export function distinctPayers(leaves: IncomeAnchor[]): bigint {
  return BigInt(new Set(leaves.map((l) => lower(l.payer))).size);
}

export function leafHashes(s: IncomeStatement, leaves: IncomeAnchor[]): string[] {
  return leaves.map((a) => leafHash(paymentOf(s, a)));
}

// ------------------------------------------------------------------ the writer (IncomeStatementWriter)

/** What the writer is asked for: `lastBlock` is at the latest the block before the one the entry will be posted in. */
export interface WriterInput {
  chainId: bigint;
  identityRegistry: string;
  agentId: bigint;
  writer: string;
  asset: string;
  decimals: number;
  lastBlock: bigint;
  createdAt: bigint;
  anchors: number;
}

export interface WriterOutput {
  statement: IncomeStatement;
  /** The canonical file. */
  file: Uint8Array;
  feedbackURI: string;
  feedbackHash: string;
  /** Every leaf of the window, in leaf order (the anchors are the last of them): what a proof of any payment needs. */
  leaves: IncomeAnchor[];
}

async function checkInput(h: ChainHistory, input: WriterInput): Promise<void> {
  if (input.decimals > MAX_DECIMALS) fail("DecimalsTooLarge", String(input.decimals));
  if (input.anchors > MAX_ANCHORS) fail("TooManyAnchors", String(input.anchors));
  const d = await h.decimals(input.asset);
  if (d === null || d !== input.decimals) fail("WrongDecimals", `the asset's decimals() is ${d ?? "missing"}, not ${input.decimals}`);
}

/** Seq 1 of a chain, starting in block `since`. */
export async function writeFirst(h: ChainHistory, input: WriterInput, since: bigint): Promise<WriterOutput> {
  await checkInput(h, input);
  const { fromLog, atChange } = await startAt(h, input.identityRegistry, input.agentId, since, 0);
  return build(h, input, { seq: 1n, prev: ZeroHash, since }, since, fromLog, atChange, 0n);
}

/** The statement after `prev`, whose entry's feedbackHash is `prevHash`. */
export async function writeNext(h: ChainHistory, input: WriterInput, prev: IncomeStatement, prevHash: string): Promise<WriterOutput> {
  if (input.chainId !== prev.chainId || !same(input.identityRegistry, prev.identityRegistry) || input.agentId !== prev.agentId || !same(input.writer, prev.writer) || !same(input.asset, prev.asset) || input.decimals !== prev.decimals) {
    fail("ChainMismatch", "what a chain keeps comes from its previous statement");
  }
  await checkInput(h, input);
  const { block, log } = nextPosition(prev.window);
  const { fromLog, atChange } = await startAt(h, input.identityRegistry, input.agentId, block, log);
  return build(h, input, { seq: prev.seq + 1n, prev: lower(prevHash), since: prev.since }, block, fromLog, atChange, prev.value);
}

async function build(h: ChainHistory, input: WriterInput, link: { seq: bigint; prev: string; since: bigint }, fromBlock: bigint, fromLog: number, atChange: boolean, before: bigint): Promise<WriterOutput> {
  if (input.lastBlock < fromBlock) fail("NothingToWrite", `the window would start in block ${fromBlock}, after ${input.lastBlock}`);
  const end = await endFrom(h, input.identityRegistry, input.agentId, fromBlock, fromLog, input.lastBlock);
  const window: IncomeWindow = { fromBlock, fromLog, toBlock: end.toBlock, toLog: end.toLog, toTime: await h.blockTime(end.toBlock) };
  const at = stateBlock(fromBlock, atChange);
  const owner = await h.ownerAt(input.identityRegistry, input.agentId, at);
  if (isZero(owner)) fail("NoOwner", `agent ${input.agentId} has no owner at the end of block ${at}`);
  const payTo = await h.walletAt(input.identityRegistry, input.agentId, at);
  const s: IncomeStatement = {
    chainId: input.chainId,
    identityRegistry: getAddress(input.identityRegistry),
    agentId: input.agentId,
    writer: getAddress(input.writer),
    createdAt: input.createdAt,
    value: 0n,
    asset: getAddress(input.asset),
    decimals: input.decimals,
    since: link.since,
    seq: link.seq,
    prev: link.prev,
    window,
    owner: getAddress(owner),
    payTo: isZero(payTo) ? ZeroAddress : getAddress(payTo),
    count: 0n,
    amount: 0n,
    payers: 0n,
    root: ZeroHash,
    anchors: [],
  };
  // the owner and wallet at the end of the last block ending inside the window are those at its start
  const lastEnd = lastBlockEnd(window);
  if (lastEnd !== null && (!same(await h.ownerAt(s.identityRegistry, s.agentId, lastEnd), s.owner) || !same(await h.walletAt(s.identityRegistry, s.agentId, lastEnd), s.payTo))) {
    fail("ChangeWithoutLog", `the registry's owner or wallet at the end of block ${lastEnd} is not the window's`);
  }
  const leaves = await paymentsOf(h, s);
  s.count = BigInt(leaves.length);
  s.amount = leaves.reduce((t, l) => t + l.amount, 0n);
  s.payers = distinctPayers(leaves);
  s.root = merkleRoot(leafHashes(s, leaves));
  s.value = before + s.amount;
  const n = Math.min(input.anchors, leaves.length);
  s.anchors = leaves.slice(leaves.length - n);
  let file = encodeStatement(s);
  while (file.length > TARGET_FILE_BYTES && s.anchors.length > 0) {
    s.anchors = s.anchors.slice(1); // the oldest goes first
    file = encodeStatement(s);
  }
  if (s.since > MAX_JSON_NUMBER || s.window.toBlock > MAX_JSON_NUMBER || s.window.toTime > MAX_JSON_NUMBER || s.count > MAX_JSON_NUMBER) fail("NumberTooLarge");
  if (s.value > MAX_VALUE) fail("ValueTooLarge", s.value.toString());
  if (file.length > MAX_FILE_BYTES) fail("FileTooLarge", `${file.length} bytes`);
  return { statement: s, file, feedbackURI: dataURI(file), feedbackHash: fileHash(file), leaves };
}

// ------------------------------------------------------------------ the reader (IncomeStatementChecker)

export type IncomeStatus = "NoData" | "Sampled" | "Rebuilt" | "Failed" | "AssetNotCounted";

/** The reader's setting: the identity registry its Reputation Registry reports, that chain, the Reputation Registry and the reads. */
export interface ReaderContext {
  chainId: bigint;
  identityRegistry: string;
  reputationRegistry: string;
  history: ChainHistory;
}

/** One entry: the fields of the registry's `NewFeedback` log, its block, and whether `readFeedback` reports it revoked. */
export interface FeedbackEntry {
  agentId: bigint;
  client: string;
  feedbackIndex: bigint;
  value: bigint;
  valueDecimals: number;
  tag1: string;
  tag2: string;
  endpoint?: string;
  feedbackURI: string;
  feedbackHash: string;
  blockNumber: bigint;
  revoked: boolean;
  txHash?: string;
}

/** Every entry one writer gave one agent, in feedbackIndex order, with the file and the decoded statement of each statement entry. */
export interface WriterChain {
  agentId: bigint;
  writer: string;
  entries: FeedbackEntry[];
  files: (Uint8Array | null)[];
  statements: (IncomeStatement | null)[];
  /** Why a statement entry's file did not decode, at its index (null where it did, or for an entry that is no statement). */
  errors?: (IncomeError | null)[];
}

/** What a reader may report for one chain, or for an agent in an asset: the income through the end of the last window. */
export interface IncomeResult {
  status: IncomeStatus;
  writer: string;
  asset: string;
  value: bigint;
  throughBlock: bigint;
  throughLog: number | null;
  throughTime: bigint;
  /** Statements read in the chain. */
  statements?: number;
  /** For `Failed`: the rule that failed. */
  error?: string;
  /** The last statement read: its entry and hash, the window and the root (what a proof cites). */
  last?: { feedbackIndex: bigint; feedbackHash: string; seq: bigint; root: string; window: IncomeWindow; owner: string; payTo: string; count: bigint; amount: bigint; payers: bigint };
}

const NO_DATA = (writer = ZeroAddress, asset = ZeroAddress): IncomeResult => ({ status: "NoData", writer, asset, value: 0n, throughBlock: 0n, throughLog: null, throughTime: 0n });

export function isStatementEntry(e: Pick<FeedbackEntry, "tag1" | "tag2">): boolean {
  return e.tag1 === INCOME_TAG1 && e.tag2 === INCOME_TAG2;
}

/** The entry carries exactly `file`, `file` is the canonical encoding of `s`, and `s` matches the entry, the registry, the limits and `decimals()`. */
export async function checkEntry(ctx: ReaderContext, e: FeedbackEntry, file: Uint8Array, s: IncomeStatement): Promise<void> {
  if (file.length > MAX_FILE_BYTES) fail("FileTooLarge");
  if (s.anchors.length > MAX_ANCHORS) fail("TooManyAnchors", String(s.anchors.length));
  const m = MAX_JSON_NUMBER;
  const w = s.window;
  if (s.since > m || s.seq > m || s.count > m || s.payers > m || w.fromBlock > m || w.toBlock > m || w.toTime > m || s.anchors.some((a) => a.block > m || a.paidAt > m)) fail("NumberTooLarge");
  if (s.decimals > MAX_DECIMALS) fail("DecimalsTooLarge", String(s.decimals));
  if (s.value > MAX_VALUE) fail("ValueTooLarge");
  if (e.feedbackURI !== dataURI(file)) fail("NotDataURI");
  if (lower(e.feedbackHash) !== lower(fileHash(file))) fail("HashMismatch");
  if (Buffer.compare(Buffer.from(file), Buffer.from(encodeStatement(s))) !== 0) fail("NotCanonical");
  if (s.chainId !== ctx.chainId || !same(s.identityRegistry, ctx.identityRegistry)) fail("RegistryMismatch");
  if (e.agentId !== s.agentId || !same(e.client, s.writer) || e.valueDecimals !== s.decimals || e.value < 0n || e.value !== s.value || e.tag1 !== INCOME_TAG1 || e.tag2 !== INCOME_TAG2) fail("EntryMismatch");
  if (e.revoked) fail("Revoked");
  const d = await ctx.history.decimals(s.asset);
  if (d === null || d !== s.decimals) fail("WrongDecimals", `decimals() is ${d ?? "missing"}`);
}

/** The window ended before its entry's block, `toTime` is right, it starts and ends where the change logs allow, none lies inside, and its owner and wallet are the registry's. */
export async function checkWindow(ctx: ReaderContext, s: IncomeStatement, postedIn: bigint): Promise<void> {
  const w = s.window;
  const h = ctx.history;
  if (w.toBlock >= postedIn) fail("PostedTooEarly", `window to block ${w.toBlock}, posted in ${postedIn}`);
  if (w.toTime !== (await h.blockTime(w.toBlock))) fail("WrongToTime");
  const { fromLog: expected, atChange } = await startAt(h, s.identityRegistry, s.agentId, w.fromBlock, w.fromLog);
  if (atChange ? expected !== w.fromLog : w.fromLog !== 0) fail("BadWindowStart");
  if (w.toBlock < w.fromBlock || (w.toBlock === w.fromBlock && w.toLog !== null && w.toLog < w.fromLog)) fail("BadWindowEnd");
  if (w.toLog !== null && !(await isChange(h, s.identityRegistry, s.agentId, w.toBlock, w.toLog + 1))) fail("BadWindowEnd");
  for (const c of await h.changeLogs(s.identityRegistry, s.agentId, w.fromBlock, w.toBlock)) {
    const first = c.block === w.fromBlock && c.log === w.fromLog;
    if (!first && windowContains(w, c.block, c.log)) fail("ChangeInsideWindow", `(${c.block}, ${c.log})`);
  }
  const at = stateBlock(w.fromBlock, atChange);
  const owner = await h.ownerAt(s.identityRegistry, s.agentId, at);
  if (isZero(owner)) fail("NoOwner");
  if (!same(s.owner, owner)) fail("OwnerMismatch");
  if (!same(s.payTo, await h.walletAt(s.identityRegistry, s.agentId, at))) fail("PayToMismatch");
  const end = lastBlockEnd(w);
  if (end !== null && (!same(await h.ownerAt(s.identityRegistry, s.agentId, end), owner) || !same(await h.walletAt(s.identityRegistry, s.agentId, end), s.payTo))) fail("StateChangedInWindow");
  if (isZero(s.payTo) && s.count !== 0n) fail("PaymentsWithoutPayTo");
  if ((s.root === ZeroHash) !== (s.count === 0n)) fail("RootCountMismatch");
}

/** Each anchor is a payment of the window in the asset's logs, at its time, in leaf order. */
export async function checkAnchors(ctx: ReaderContext, s: IncomeStatement): Promise<void> {
  if (BigInt(s.anchors.length) > s.count) fail("BadAnchor", "more anchors than leaves");
  for (let i = 0; i < s.anchors.length; i++) {
    const a = s.anchors[i];
    const t = await ctx.history.transferLog(s.asset, a.block, a.log);
    if (!t || !same(t.from, a.payer) || !same(t.to, s.payTo) || t.value !== a.amount || lower(t.tx) !== lower(a.tx) || !isPayment(s, t) || a.paidAt !== (await ctx.history.blockTime(a.block))) fail("BadAnchor", `anchor ${i}`);
    if (i > 0) {
      const p = s.anchors[i - 1];
      if (p.block > a.block || (p.block === a.block && p.log >= a.log)) fail("BadAnchor", `anchor ${i} out of order`);
    }
  }
}

/** The statement is exactly what the asset's logs give: every payment and no other, its totals, root and latest leaves as anchors. */
export async function rebuild(ctx: ReaderContext, s: IncomeStatement): Promise<IncomeAnchor[]> {
  const leaves = await paymentsOf(ctx.history, s);
  const amount = leaves.reduce((t, l) => t + l.amount, 0n);
  if (BigInt(leaves.length) !== s.count || amount !== s.amount || distinctPayers(leaves) !== s.payers || lower(merkleRoot(leafHashes(s, leaves))) !== lower(s.root)) fail("RebuildMismatch");
  const n = s.anchors.length;
  for (let i = 0; i < n; i++) {
    const a = s.anchors[i];
    const l = leaves[leaves.length - n + i];
    if (!same(a.payer, l.payer) || a.amount !== l.amount || a.paidAt !== l.paidAt || a.block !== l.block || lower(a.tx) !== lower(l.tx) || a.log !== l.log) fail("RebuildMismatch", `anchor ${i} is not the latest leaf`);
  }
  return leaves;
}

/** Every entry of the writer for the agent: one per feedbackIndex from 1 to getLastIndex, in order, none missing, none twice. */
export async function checkEntries(ctx: ReaderContext, c: WriterChain): Promise<void> {
  const last = await ctx.history.lastIndex(ctx.reputationRegistry, c.agentId, c.writer);
  if (BigInt(c.entries.length) !== last) fail("IndexGap", `${c.entries.length} entries, getLastIndex ${last}`);
  c.entries.forEach((e, i) => {
    if (e.feedbackIndex !== BigInt(i + 1)) fail("IndexGap", `entry ${i} has index ${e.feedbackIndex}`);
    if (e.agentId !== c.agentId || !same(e.client, c.writer)) fail("EntryMismatch");
  });
}

/** Seq 1: no prev, its window starts where `since` allows, its value is its own amount. */
export async function checkFirst(ctx: ReaderContext, s: IncomeStatement): Promise<void> {
  if (s.seq !== 1n) fail("SeqGap", `the first statement is seq ${s.seq}`);
  if (s.prev !== ZeroHash) fail("PrevMismatch");
  if (s.window.fromBlock !== s.since) fail("NotBackToBack");
  const { fromLog } = await startAt(ctx.history, s.identityRegistry, s.agentId, s.since, 0);
  if (s.window.fromLog !== fromLog) fail("NotBackToBack");
  if (s.value !== s.amount) fail("ValueNotCumulative");
}

/** `s` follows `prev`: the next seq, prev set, the same constants, a window right after, a value that adds this window's amount. */
export async function checkLink(ctx: ReaderContext, prev: IncomeStatement, prevHash: string, s: IncomeStatement): Promise<void> {
  if (s.seq !== prev.seq + 1n) fail("SeqGap", `seq ${s.seq} after ${prev.seq}`);
  if (lower(s.prev) !== lower(prevHash)) fail("PrevMismatch");
  if (s.chainId !== prev.chainId || !same(s.identityRegistry, prev.identityRegistry) || s.agentId !== prev.agentId || !same(s.writer, prev.writer) || !same(s.asset, prev.asset) || s.decimals !== prev.decimals || s.since !== prev.since) fail("ConstantChanged");
  const { block, log } = nextPosition(prev.window);
  const { fromLog } = await startAt(ctx.history, s.identityRegistry, s.agentId, block, log);
  if (s.window.fromBlock !== block || s.window.fromLog !== fromLog) fail("NotBackToBack");
  if (s.value !== prev.value + s.amount) fail("ValueNotCumulative");
}

/**
 * Every check of one writer's chain about one agent, light (`full` false: anchors sampled, `Sampled`) or full (every
 * statement rebuilt, `Rebuilt`). Throws the failing rule. The value is the last statement's, through the end of its window.
 */
export async function readChain(ctx: ReaderContext, c: WriterChain, full: boolean): Promise<IncomeResult> {
  const n = c.entries.length;
  if (c.files.length !== n || c.statements.length !== n) fail("LengthMismatch");
  await checkEntries(ctx, c);
  let last: IncomeStatement | null = null;
  let lastEntry: FeedbackEntry | null = null;
  let read = 0;
  for (let i = 0; i < n; i++) {
    const e = c.entries[i];
    if (!isStatementEntry(e)) continue;
    const file = c.files[i];
    const s = c.statements[i];
    if (!file || !s) {
      const why = c.errors?.[i];
      if (why) throw new IncomeError(why.code, `entry ${e.feedbackIndex}: ${why.message}`);
      fail("NotCanonical", `statement entry ${e.feedbackIndex} does not decode`);
    }
    await checkEntry(ctx, e, file!, s!);
    await checkWindow(ctx, s!, e.blockNumber);
    await checkAnchors(ctx, s!);
    if (!last) await checkFirst(ctx, s!);
    else await checkLink(ctx, last, lastEntry!.feedbackHash, s!);
    if (full) await rebuild(ctx, s!);
    last = s!;
    lastEntry = e;
    read++;
  }
  if (!last || !lastEntry) return NO_DATA(getAddress(c.writer));
  return {
    status: full ? "Rebuilt" : "Sampled",
    writer: last.writer,
    asset: last.asset,
    value: last.value,
    throughBlock: last.window.toBlock,
    throughLog: last.window.toLog,
    throughTime: last.window.toTime,
    statements: read,
    last: { feedbackIndex: lastEntry.feedbackIndex, feedbackHash: lower(lastEntry.feedbackHash), seq: last.seq, root: last.root, window: last.window, owner: last.owner, payTo: last.payTo, count: last.count, amount: last.amount, payers: last.payers },
  };
}

/** `readChain` for several writers about one agent: a writer whose chain fails any rule is `Failed` (with the rule), the others read as usual. */
export async function readAll(ctx: ReaderContext, chains: WriterChain[], full: boolean): Promise<IncomeResult[]> {
  const out: IncomeResult[] = [];
  for (const c of chains) {
    try {
      out.push(await readChain(ctx, c, full));
    } catch (e) {
      out.push({ ...NO_DATA(getAddress(c.writer)), status: "Failed", error: e instanceof IncomeError ? e.message : `ReadFailed: ${(e as Error).message}` });
    }
  }
  return out;
}

/**
 * The writer the agent's owner names under `incomeWriter`, read at the end of `atBlock`; the zero address when the key
 * is unset: not 32 bytes, a nonzero top 12 bytes, or naming the zero address or the agent's owner at that block.
 */
export async function namedWriter(ctx: ReaderContext, agentId: bigint, atBlock: bigint): Promise<string> {
  const v = (await ctx.history.metadataAt(ctx.identityRegistry, agentId, INCOME_WRITER_KEY, atBlock)).toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(v) || BigInt(v) >> 160n !== 0n) return ZeroAddress;
  const writer = getAddress("0x" + v.slice(26));
  if (same(writer, await ctx.history.ownerAt(ctx.identityRegistry, agentId, atBlock))) return ZeroAddress;
  return writer;
}

/**
 * The agent's income in `asset`: one chain's value, never a sum or a mean of several. With a named writer only its
 * chain counts; otherwise a rebuilt chain over a sampled one, then the one that reaches furthest. `NoData` when no
 * chain qualifies — no data, not no income —, `AssetNotCounted` when the reader does not count `asset`.
 */
export function incomeOf(results: IncomeResult[], asset: string, countedAssets: string[], named: string = ZeroAddress): IncomeResult {
  if (!countedAssets.some((a) => same(a, asset))) return { ...NO_DATA(ZeroAddress, getAddress(asset)), status: "AssetNotCounted" };
  let best: IncomeResult = NO_DATA(ZeroAddress, ZeroAddress);
  for (const r of results) {
    if (!same(r.asset, asset) || (r.status !== "Sampled" && r.status !== "Rebuilt")) continue;
    if (!isZero(named) && !same(r.writer, named)) continue;
    if (best.status === "NoData" || better(r, best)) best = r;
  }
  return best;
}

function better(a: IncomeResult, b: IncomeResult): boolean {
  if (a.status !== b.status) return a.status === "Rebuilt";
  if (a.throughBlock !== b.throughBlock) return a.throughBlock > b.throughBlock;
  const al = a.throughLog === null ? Number.MAX_SAFE_INTEGER : a.throughLog;
  const bl = b.throughLog === null ? Number.MAX_SAFE_INTEGER : b.throughLog;
  return al > bl;
}

/** Decode the statement entries of a chain's entries (a file that does not decode is left null: the reader then fails the writer). */
export function chainOf(agentId: bigint, writer: string, entries: FeedbackEntry[]): WriterChain {
  const files: (Uint8Array | null)[] = [];
  const statements: (IncomeStatement | null)[] = [];
  const errors: (IncomeError | null)[] = [];
  const asError = (err: unknown): IncomeError => (err instanceof IncomeError ? err : new IncomeError("Malformed", (err as Error).message));
  for (const e of entries) {
    if (!isStatementEntry(e)) {
      files.push(null);
      statements.push(null);
      errors.push(null);
      continue;
    }
    try {
      const file = fileOfURI(e.feedbackURI);
      files.push(file);
      try {
        statements.push(decodeStatement(file));
        errors.push(null);
      } catch (err) {
        statements.push(null);
        errors.push(asError(err));
      }
    } catch (err) {
      files.push(null);
      statements.push(null);
      errors.push(asError(err));
    }
  }
  return { agentId, writer: getAddress(writer), entries, files, statements, errors };
}

/** Statement fields as JSON-safe values (bigints as decimal strings) for documents and tool results. */
export function statementView(s: IncomeStatement): Record<string, unknown> {
  return {
    chainId: s.chainId.toString(),
    identityRegistry: s.identityRegistry,
    agentId: s.agentId.toString(),
    writer: s.writer,
    createdAt: isoTime(s.createdAt),
    value: s.value.toString(),
    asset: s.asset,
    decimals: s.decimals,
    since: s.since.toString(),
    seq: s.seq.toString(),
    prev: s.seq === 1n ? null : s.prev,
    window: { fromBlock: s.window.fromBlock.toString(), fromLog: s.window.fromLog, toBlock: s.window.toBlock.toString(), toLog: s.window.toLog, toTime: s.window.toTime.toString() },
    owner: s.owner,
    payTo: isZero(s.payTo) ? null : s.payTo,
    received: { count: s.count.toString(), amount: s.amount.toString() },
    payers: s.payers.toString(),
    root: s.root,
    anchors: s.anchors.map((a) => ({ payer: a.payer, amount: a.amount.toString(), paidAt: a.paidAt.toString(), block: a.block.toString(), tx: a.tx, log: a.log })),
  };
}

/** Keccak of the UTF-8 bytes of a tag, as the Reputation Registry indexes `tag1`. */
export const TAG1_TOPIC = keccak256(toUtf8Bytes(INCOME_TAG1));
