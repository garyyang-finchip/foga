import { TypedDataEncoder, ZeroAddress, getAddress } from "ethers";
import { RpcChainHistory, entriesOf, writerChainOf } from "../core/income-chain.js";
import {
  INCOME_FILE_VERSION,
  IncomeError,
  chainOf,
  isStatementEntry,
  leafHashes,
  merkleProof,
  paymentOf,
  readChain,
  rebuild,
  verifyMembership,
  windowContains,
  writeFirst,
  writeNext,
  type FeedbackEntry,
  type IncomeAnchor,
  type IncomeResult,
  type IncomeStatement,
  type WriterChain,
  type WriterOutput,
} from "../core/income.js";
import type { IncomeApplicability } from "../core/income-world.js";
import type { Node } from "./node.js";

/**
 * ERC-8458 on a node (3.2.0; docs/income.md). The cell's agent is an ERC-8004 agent its account owns; its income in an
 * asset is what statements about it say, read from the writer its owner names (or from the writers a reader chooses),
 * light (a sample: the writer's claim) or full (rebuilt from the token's logs). The cell may also write statements about
 * other agents, through its account, one chain per agent and asset. Three things are reported apart, as 3.2.0's review asked: what
 * this program supports, whether the world can carry statements at all, and whether statements exist.
 */

export const INCOME_FACTS = { written: "income.written", named: "income.named" } as const;

/** The writer the account last named under the cell's agent's `incomeWriter` (null: unset), as its act recorded it. */
export interface NamedWriter {
  agentId: string;
  writer: string | null;
  txHash: string | null;
  at: string;
}

/** What the cell wrote about an agent: its chain's asset and since, kept so the status lists the cell's chains. */
export interface WrittenChain {
  agentId: string;
  asset: string;
  since: string;
  seq: string;
  feedbackHash: string;
  throughBlock: string;
  txHash: string | null;
}

export const INCOME_MEANING =
  "An income statement (ERC-8458) is a writer's public account of what one ERC-20 token paid into an agent's ERC-8004 agentWallet over a window of blocks, one leaf per transfer, chained to the writer's earlier statements about that agent. It is evidence of receipts at one address in one asset — gross receipts, not profit and not income in an accounting sense — and it is not the cell's books (ERC-8548), which may cite it. A light read samples the statement against the token's logs: its totals are the writer's claim. A full read rebuilds every leaf from the token's logs: only then are the totals checked. A membership proof shows that one payment is a leaf of a statement's root, nothing about the root. No statement from the writers read is no data, never no income.";

export function cellAgentId(node: Node): bigint | null {
  const id = node.config.identity.agentId;
  return id === undefined || id === null || id === "" ? null : BigInt(id);
}

/** Whether the endpoint serves state and logs as far back as `back` blocks (an archive endpoint), asked of the chain. */
export async function historyReadable(node: Node, back = 50_000): Promise<{ readable: boolean; checkedBack: number; detail: string }> {
  const head = await node.world.provider.getBlockNumber();
  const at = Math.max(1, head - back);
  if (head <= 1) return { readable: true, checkedBack: 0, detail: "the chain has no history to read yet" };
  const k = node.kernel;
  try {
    await k.income.identity().ownerOf.staticCall(1n, { blockTag: at }).catch((e: any) => {
      // a revert at that block is an answer (no agent 1 then); only an endpoint's refusal is not
      if (e?.code === "CALL_EXCEPTION" && !/pruned|missing trie|state.*not available|header not found/i.test(String(e?.message ?? ""))) return null;
      throw e;
    });
    await node.world.provider.getLogs({ address: k.income.identityAddress, fromBlock: at, toBlock: Math.min(head, at + 10) });
    return { readable: true, checkedBack: head - at, detail: `the endpoint answers state and logs at block ${at} (${head - at} blocks back)` };
  } catch (e) {
    return { readable: false, checkedBack: head - at, detail: `the endpoint does not serve block ${at} (${head - at} blocks back): ${String((e as Error)?.message ?? e).slice(0, 160)}; ERC-8458 windows that far back need an archive endpoint` };
  }
}

/**
 * The first block a read searches for entries: the configured one, else the Reputation Registry's deployment block as the
 * world file records it, else the chain's beginning (fine on a local chain; on a public one, name it: a search from block 0
 * is thousands of log requests).
 */
export function readFrom(node: Node): bigint {
  const configured = node.config.income.reader.fromBlock;
  if (configured !== undefined) return BigInt(configured);
  const block = node.world.file.contracts["reputation8004"]?.block;
  return BigInt(block ?? 0);
}

/** Every entry the cell's account gave `agentId` (statements or not), as a writer's chain. */
export async function ownChain(node: Node, agentId: bigint, at: bigint): Promise<WriterChain> {
  const k = node.kernel;
  const h = k.income.history(at);
  return writerChainOf(h, k.income.reputationAddress, agentId, getAddress(node.body.address), readFrom(node), at);
}

/** The last statement of a chain and its entry, if any. */
export function lastStatement(c: WriterChain): { s: IncomeStatement; e: FeedbackEntry } | null {
  for (let i = c.entries.length - 1; i >= 0; i--) if (isStatementEntry(c.entries[i]) && c.statements[i]) return { s: c.statements[i]!, e: c.entries[i] };
  return null;
}

export interface WritePlan {
  refusal: string | null;
  eligibility: { eligible: boolean; why: string } | null;
  output: WriterOutput | null;
  /** The self-check before posting: the chain with this statement, read light and full as a reader would. */
  check: IncomeResult | null;
  first: boolean;
  lastBlock: bigint;
}

/**
 * The next statement the cell's account would post about `agentId` in `asset`: seq 1 from `since` when the cell has no
 * chain about the agent, the next one otherwise, the window ending `confirmations` blocks before the head. Refused when
 * the account may not write about the agent (it owns or operates it), when the chain counts another asset, when there is
 * nothing new to write, or when the result would fail a reader's check (a posted file cannot be replaced).
 */
export async function writePlan(node: Node, o: { agentId: bigint; asset: string; since?: bigint }): Promise<WritePlan> {
  const k = node.kernel;
  const cfg = node.config.income.writer;
  const head = BigInt(await node.world.provider.getBlockNumber());
  const confirmations = node.world.network === "anvil" ? 0n : BigInt(cfg.confirmations);
  const lastBlock = head - confirmations;
  const none = (refusal: string, extra: Partial<WritePlan> = {}): WritePlan => ({ refusal, eligibility: null, output: null, check: null, first: false, lastBlock, ...extra });
  const writer = getAddress(node.body.address);
  const eligibility = await k.income.writerEligibility(o.agentId, writer);
  if (!eligibility.eligible) return none(eligibility.why, { eligibility });
  const chain = await ownChain(node, o.agentId, head);
  const last = lastStatement(chain);
  if (last && getAddress(last.s.asset) !== getAddress(o.asset)) return none(`the cell's chain about agent ${o.agentId} counts ${last.s.asset}: a writer reports one asset per agent (another asset takes another writer address)`, { eligibility });
  const decimals = await k.income.history(head).decimals(o.asset);
  if (decimals === null) return none(`${getAddress(o.asset)} answers no decimals(): not an ERC-20 a statement can count`, { eligibility });
  const createdAt = BigInt((await node.world.provider.getBlock(Number(head)))!.timestamp);
  const input = { chainId: BigInt(node.chainId), identityRegistry: k.income.identityAddress, agentId: o.agentId, writer, asset: getAddress(o.asset), decimals, lastBlock, createdAt, anchors: cfg.anchors };
  const h = k.income.history(head);
  let output: WriterOutput;
  try {
    if (!last) {
      if (o.since === undefined) return none(`the cell has no chain about agent ${o.agentId} yet: its first statement needs \`since\`, the block the chain starts counting from`, { eligibility });
      output = await writeFirst(h, input, o.since);
    } else output = await writeNext(h, input, last.s, last.e.feedbackHash);
  } catch (e) {
    return none(e instanceof IncomeError ? `the writer refuses: ${e.message}` : (e as Error).message, { eligibility });
  }
  // the self-check: the chain as it would stand once this entry is posted in the next block, read full
  const entry: FeedbackEntry = { agentId: o.agentId, client: writer, feedbackIndex: BigInt(chain.entries.length + 1), value: output.statement.value, valueDecimals: output.statement.decimals, tag1: "revenues", tag2: "x402.statement", feedbackURI: output.feedbackURI, feedbackHash: output.feedbackHash, blockNumber: head + 1n, revoked: false };
  const proposed: WriterChain = { ...chain, entries: [...chain.entries, entry], files: [...chain.files, output.file], statements: [...chain.statements, output.statement] };
  const ctx = k.income.readerContext(head);
  const shim = { ...ctx, history: { ...bindHistory(ctx.history as RpcChainHistory), lastIndex: async () => BigInt(proposed.entries.length) } };
  let check: IncomeResult;
  try {
    check = await readChain(shim, proposed, true);
  } catch (e) {
    return none(`the statement would fail a reader's check: ${(e as Error).message}`, { eligibility, output });
  }
  return { refusal: null, eligibility, output, check, first: !last, lastBlock };
}

/** An RpcChainHistory's methods bound to it, so a caller can replace one of them. */
function bindHistory(h: RpcChainHistory) {
  return {
    lastIndex: h.lastIndex.bind(h),
    blockTime: h.blockTime.bind(h),
    ownerAt: h.ownerAt.bind(h),
    walletAt: h.walletAt.bind(h),
    metadataAt: h.metadataAt.bind(h),
    changeLogs: h.changeLogs.bind(h),
    transferLogs: h.transferLogs.bind(h),
    transferLog: h.transferLog.bind(h),
    decimals: h.decimals.bind(h),
  };
}

/** Record what the cell wrote, so its status lists its chains. */
export function recordWritten(node: Node, out: WriterOutput, txHash: string | null): WrittenChain {
  const s = out.statement;
  const fact: WrittenChain = { agentId: s.agentId.toString(), asset: s.asset, since: s.since.toString(), seq: s.seq.toString(), feedbackHash: out.feedbackHash, throughBlock: s.window.toBlock.toString(), txHash };
  const have = (node.store.getFact<WrittenChain[]>(INCOME_FACTS.written) ?? []).filter((w) => w.agentId !== fact.agentId);
  node.store.setFact(INCOME_FACTS.written, [...have, fact]);
  node.store.journal("income-written", { ...fact });
  return fact;
}

export function writtenChains(node: Node): WrittenChain[] {
  return node.store.getFact<WrittenChain[]>(INCOME_FACTS.written) ?? [];
}

/** Record the writer the account named (or the unsetting of the key). */
export function recordNamed(node: Node, agentId: bigint, writer: string | null, txHash: string | null): NamedWriter {
  const fact: NamedWriter = { agentId: agentId.toString(), writer: writer && writer !== ZeroAddress ? getAddress(writer) : null, txHash, at: new Date().toISOString() };
  node.store.setFact(INCOME_FACTS.named, fact);
  node.store.journal("income-named", { ...fact });
  return fact;
}

export function namedFact(node: Node): NamedWriter | null {
  return node.store.getFact<NamedWriter>(INCOME_FACTS.named) ?? null;
}

/**
 * Whether the cell uses ERC-8458, as its completeness manifest lists the covenants it uses: once it wrote a statement or
 * its account named its agent's writer. Reading is open to anyone and makes no use of the covenant on the cell's part;
 * a cell that does neither is no less complete.
 */
export function usesIncome(node: Node): boolean {
  return writtenChains(node).length > 0 || Boolean(namedFact(node)?.writer);
}

/** The EIP-712 digest of an agent wallet change in the identity registry's domain (the official name and version). */
export async function agentWalletDigest(node: Node, agentId: bigint, newWallet: string, owner: string, deadline: bigint): Promise<string> {
  const k = node.kernel;
  let name = "ERC8004IdentityRegistry";
  let version = "1";
  try {
    const d = await k.income.identity().eip712Domain();
    name = d.name;
    version = d.version;
  } catch {
    /* a registry without EIP-5267 is read with the official name and version */
  }
  return TypedDataEncoder.hash(
    { name, version, chainId: node.chainId, verifyingContract: getAddress(k.income.identityAddress) },
    { AgentWalletSet: [{ name: "agentId", type: "uint256" }, { name: "newWallet", type: "address" }, { name: "owner", type: "address" }, { name: "deadline", type: "uint256" }] },
    { agentId, newWallet: getAddress(newWallet), owner: getAddress(owner), deadline },
  );
}

/**
 * The proof that one payment is a leaf of a statement: the statement read from its entry, every leaf of its window
 * rebuilt from the token's logs, the leaf of (`tx`, `log`) found among them, its proof, and the verifier's answer (an
 * eth_call where the world has one, the same rule computed here otherwise). Membership only: whether the root is right
 * is a full read's question.
 */
export async function provePayment(node: Node, o: { agentId: bigint; writer: string; feedbackIndex: bigint; tx: string; log: number }): Promise<{ statement: IncomeStatement; leaf: IncomeAnchor; index: number; proof: string[]; root: string; rebuilt: boolean; local: boolean; onChain: boolean | null; payment: ReturnType<typeof paymentOf> }> {
  const k = node.kernel;
  const head = BigInt(await node.world.provider.getBlockNumber());
  const h = k.income.history(head);
  const entries = await entriesOf(h, k.income.reputationAddress, o.agentId, o.writer, readFrom(node), head);
  const entry = entries.find((e) => e.feedbackIndex === o.feedbackIndex);
  if (!entry) throw new Error(`writer ${getAddress(o.writer)} has no entry ${o.feedbackIndex} about agent ${o.agentId}`);
  const c = chainOf(o.agentId, o.writer, [entry]);
  const s = c.statements[0];
  if (!s) throw new Error(`entry ${o.feedbackIndex} is not a statement that decodes${c.errors?.[0] ? `: ${c.errors[0].message}` : ""}`);
  let leaves: IncomeAnchor[];
  let rebuilt = true;
  try {
    leaves = await rebuild(k.income.readerContext(head), s);
  } catch {
    // the statement does not rebuild: its leaves are not what the logs give; the proof is made from the logs anyway
    rebuilt = false;
    const all = await h.transferLogs(s.asset, s.payTo, s.window.fromBlock, s.window.toBlock);
    leaves = [];
    for (const t of all) if (windowContains(s.window, t.block, t.log) && t.value !== 0n && t.from !== ZeroAddress && t.from.toLowerCase() !== s.payTo.toLowerCase() && t.from.toLowerCase() !== s.owner.toLowerCase()) leaves.push({ payer: t.from, amount: t.value, paidAt: await h.blockTime(t.block), block: t.block, tx: t.tx, log: t.log });
  }
  const index = leaves.findIndex((l) => l.tx.toLowerCase() === o.tx.toLowerCase() && l.log === o.log);
  if (index < 0) throw new Error(`the transfer at (${o.tx}, log ${o.log}) is no payment of statement ${o.feedbackIndex}'s window`);
  const hashes = leafHashes(s, leaves);
  const proof = merkleProof(hashes, index);
  const payment = paymentOf(s, leaves[index]);
  const local = verifyMembership(s.root, proof, payment);
  const onChain = await k.income.verifyOnChain(s.root, proof, payment);
  return { statement: s, leaf: leaves[index], index, proof, root: s.root, rebuilt, local, onChain, payment };
}

export type { IncomeApplicability };
export { INCOME_FILE_VERSION };
