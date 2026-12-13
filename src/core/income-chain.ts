import { AbiCoder, Contract, Interface, ZeroAddress, getAddress, id as topicOf, toBeHex, zeroPadValue, type Provider } from "ethers";
import { ERC8004_ABI } from "./erc8004.js";
import { INCOME_TAG1, chainOf, type ChainHistory, type ChangeLog, type FeedbackEntry, type TransferLog, type WriterChain } from "./income.js";

/**
 * ERC-8458 over an endpoint (3.2.0): the reads of the ERC's `IChainHistory` (block times, the identity registry's
 * `ownerOf`, `getAgentWallet` and `getMetadata` at the end of a block, the agent's change logs, the asset's `Transfer`
 * logs) and the entries of the ERC-8004 Reputation Registry (`NewFeedback`, `readFeedback`, `getLastIndex`).
 *
 * State at past blocks needs an endpoint that keeps it (an archive endpoint on a public chain); a read it cannot answer
 * fails the read, never turns into a zero. Log queries are made in windows of `logWindow` blocks, the windows' logs
 * concatenated in order: the logs one query returns, in requests a public endpoint accepts.
 */

/** The official ERC-8004 Reputation Registry (erc-8004/erc-8004-contracts, ReputationRegistryUpgradeable 2.0.0) as FOGA calls it. */
export const REPUTATION8004_ABI = [
  "function getIdentityRegistry() view returns (address)",
  "function getVersion() view returns (string)",
  "function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)",
  "function revokeFeedback(uint256 agentId, uint64 feedbackIndex)",
  "function appendResponse(uint256 agentId, address clientAddress, uint64 feedbackIndex, string responseURI, bytes32 responseHash)",
  "function getLastIndex(uint256 agentId, address clientAddress) view returns (uint64)",
  "function readFeedback(uint256 agentId, address clientAddress, uint64 feedbackIndex) view returns (int128 value, uint8 valueDecimals, string tag1, string tag2, bool isRevoked)",
  "function getClients(uint256 agentId) view returns (address[])",
  "function owner() view returns (address)",
  "event NewFeedback(uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex, int128 value, uint8 valueDecimals, string indexed indexedTag1, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)",
  "event FeedbackRevoked(uint256 indexed agentId, address indexed clientAddress, uint64 indexed feedbackIndex)",
];

/** The optional verifier (IIncomeStatementVerifier and ERC-165). */
export const INCOME_VERIFIER_ABI = [
  "function supportsInterface(bytes4 interfaceId) view returns (bool)",
  "function leafHash((uint256 chainId, address asset, uint256 agentId, address owner, address payer, address payTo, uint256 amount, uint64 paidAt, bytes32 txHash, uint32 logIndex) payment) pure returns (bytes32)",
  "function verifyPayment(bytes32 root, bytes32[] proof, (uint256 chainId, address asset, uint256 agentId, address owner, address payer, address payTo, uint256 amount, uint64 paidAt, bytes32 txHash, uint32 logIndex) payment) returns (bool)",
  "event PaymentProven(uint256 indexed agentId, bytes32 indexed root, bytes32 txHash, uint32 logIndex)",
];

export const ERC20_ABI = [
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address to, uint256 value) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
];

const TRANSFER = topicOf("Transfer(address,address,uint256)");
const METADATA_SET = topicOf("MetadataSet(uint256,string,string,bytes)");
const AGENT_WALLET_TOPIC = topicOf("agentWallet");
const NEW_FEEDBACK = topicOf("NewFeedback(uint256,address,uint64,int128,uint8,string,string,string,string,string,bytes32)");
const coder = AbiCoder.defaultAbiCoder();
const identity = new Interface(ERC8004_ABI);
const reputation = new Interface(REPUTATION8004_ABI);

const word = (v: bigint | string): string => zeroPadValue(typeof v === "bigint" ? toBeHex(v) : v, 32);

export interface RpcHistoryOptions {
  /** The block range of one `eth_getLogs` request (default: one request for any range). */
  logWindow?: number;
  /** The block at which "now" reads are made (getLastIndex, decimals, revocations); default the latest. */
  pin?: bigint;
}

/** IChainHistory over an endpoint. */
export class RpcChainHistory implements ChainHistory {
  private readonly times = new Map<bigint, bigint>();
  private readonly changes = new Map<string, ChangeLog[]>();

  constructor(
    readonly provider: Provider,
    readonly opts: RpcHistoryOptions = {},
  ) {}

  private tag(): string | number {
    return this.opts.pin === undefined ? "latest" : Number(this.opts.pin);
  }

  async logs(filter: { address: string; topics: (string | null)[] }, fromBlock: bigint, toBlock: bigint) {
    const window = BigInt(this.opts.logWindow ?? 0);
    if (toBlock < fromBlock) return [];
    if (window <= 0n || toBlock - fromBlock < window) return this.provider.getLogs({ ...filter, fromBlock: Number(fromBlock), toBlock: Number(toBlock) });
    const out = [];
    for (let a = fromBlock; a <= toBlock; a += window) {
      const b = a + window - 1n < toBlock ? a + window - 1n : toBlock;
      out.push(...(await this.provider.getLogs({ ...filter, fromBlock: Number(a), toBlock: Number(b) })));
    }
    return out;
  }

  async lastIndex(reputationRegistry: string, agentId: bigint, client: string): Promise<bigint> {
    const r = new Contract(reputationRegistry, REPUTATION8004_ABI, this.provider);
    return BigInt(await r.getLastIndex(agentId, client, { blockTag: this.tag() }));
  }

  async blockTime(block: bigint): Promise<bigint> {
    const have = this.times.get(block);
    if (have !== undefined) return have;
    const b = await this.provider.getBlock(Number(block));
    if (!b) throw new Error(`block ${block} is not known to the endpoint`);
    this.times.set(block, BigInt(b.timestamp));
    return BigInt(b.timestamp);
  }

  private async call(to: string, data: string, block: bigint | string | number): Promise<string | null> {
    try {
      return await this.provider.call({ to, data, blockTag: typeof block === "bigint" ? Number(block) : block });
    } catch (e: any) {
      // a revert is the chain's answer; anything else (no state at that block, a transport failure) fails the read
      const revert = e?.code === "CALL_EXCEPTION" || /execution reverted|revert/i.test(String(e?.shortMessage ?? e?.message ?? ""));
      if (revert && !/missing trie node|header not found|state.*not available|pruned/i.test(String(e?.message ?? ""))) return null;
      throw e;
    }
  }

  async ownerAt(registry: string, agentId: bigint, block: bigint): Promise<string> {
    const ret = await this.call(registry, identity.encodeFunctionData("ownerOf", [agentId]), block);
    if (!ret || ret === "0x") return ZeroAddress;
    return getAddress(coder.decode(["address"], ret)[0]);
  }

  async walletAt(registry: string, agentId: bigint, block: bigint): Promise<string> {
    // the official registry answers zero for an agent without a wallet and never reverts; no code at the block answers "0x"
    const ret = await this.call(registry, identity.encodeFunctionData("getAgentWallet", [agentId]), block);
    if (!ret || ret === "0x") return ZeroAddress;
    return getAddress(coder.decode(["address"], ret)[0]);
  }

  async metadataAt(registry: string, agentId: bigint, key: string, block: bigint): Promise<string> {
    const ret = await this.call(registry, identity.encodeFunctionData("getMetadata", [agentId, key]), block);
    if (!ret || ret === "0x") return "0x";
    return coder.decode(["bytes"], ret)[0];
  }

  async changeLogs(registry: string, agentId: bigint, fromBlock: bigint, toBlock: bigint): Promise<ChangeLog[]> {
    const key = `${registry.toLowerCase()}:${agentId}:${fromBlock}:${toBlock}`;
    const have = this.changes.get(key);
    if (have) return have;
    const agent = word(agentId);
    // an ERC-721 Transfer of the agent (four topics: the token id is the third indexed argument) and a MetadataSet of its agentWallet
    const [transfers, wallets] = await Promise.all([
      this.logs({ address: registry, topics: [TRANSFER, null, null, agent] }, fromBlock, toBlock),
      this.logs({ address: registry, topics: [METADATA_SET, agent, AGENT_WALLET_TOPIC] }, fromBlock, toBlock),
    ]);
    const out = [...transfers.filter((l) => l.topics.length === 4), ...wallets]
      .map((l) => ({ block: BigInt(l.blockNumber), log: l.index }))
      .sort((a, b) => (a.block === b.block ? a.log - b.log : a.block < b.block ? -1 : 1));
    this.changes.set(key, out);
    return out;
  }

  async transferLogs(asset: string, to: string, fromBlock: bigint, toBlock: bigint): Promise<TransferLog[]> {
    const logs = await this.logs({ address: asset, topics: [TRANSFER, null, word(getAddress(to))] }, fromBlock, toBlock);
    return logs.filter((l) => l.topics.length === 3 && l.data.length === 66).map(transferOf).sort(byPosition);
  }

  /** The asset's `Transfer` logs from `from` (outflows), in order: the books' payments of a named asset (3.2.0). */
  async transferLogsFrom(asset: string, from: string, fromBlock: bigint, toBlock: bigint): Promise<TransferLog[]> {
    const logs = await this.logs({ address: asset, topics: [TRANSFER, word(getAddress(from))] }, fromBlock, toBlock);
    return logs.filter((l) => l.topics.length === 3 && l.data.length === 66).map(transferOf).sort(byPosition);
  }

  async transferLog(asset: string, block: bigint, log: number): Promise<TransferLog | null> {
    const logs = await this.provider.getLogs({ address: asset, topics: [TRANSFER], fromBlock: Number(block), toBlock: Number(block) });
    const l = logs.find((x) => x.index === log && x.topics.length === 3 && x.data.length === 66);
    return l ? transferOf(l) : null;
  }

  async decimals(asset: string): Promise<number | null> {
    const ret = await this.call(asset, "0x313ce567", this.tag());
    if (!ret || ret.length !== 66) return null;
    const v = BigInt(ret);
    return v > 255n ? null : Number(v);
  }
}

function transferOf(l: { blockNumber: number; index: number; transactionHash: string; topics: readonly string[]; data: string }): TransferLog {
  return {
    block: BigInt(l.blockNumber),
    log: l.index,
    tx: l.transactionHash.toLowerCase(),
    from: getAddress("0x" + l.topics[1].slice(26)),
    to: getAddress("0x" + l.topics[2].slice(26)),
    value: BigInt(l.data),
  };
}

const byPosition = (a: TransferLog, b: TransferLog) => (a.block === b.block ? a.log - b.log : a.block < b.block ? -1 : 1);

/**
 * Every entry `writer` gave `agentId` in the Reputation Registry, statements or not, in feedbackIndex order: the
 * fields of each `NewFeedback` log, its block, and whether `readFeedback` reports it revoked (at the pin). The set is
 * what the logs hold from `fromBlock`; the reader checks it against `getLastIndex`.
 */
export async function entriesOf(history: RpcChainHistory, reputationRegistry: string, agentId: bigint, writer: string, fromBlock: bigint, toBlock: bigint): Promise<FeedbackEntry[]> {
  const logs = await history.logs({ address: reputationRegistry, topics: [NEW_FEEDBACK, word(agentId), word(getAddress(writer))] }, fromBlock, toBlock);
  const out: FeedbackEntry[] = [];
  const r = new Contract(reputationRegistry, REPUTATION8004_ABI, history.provider);
  const tag = history.opts.pin === undefined ? "latest" : Number(history.opts.pin);
  for (const l of logs) {
    const ev = reputation.parseLog({ topics: [...l.topics], data: l.data });
    if (!ev) continue;
    const index = BigInt(ev.args.feedbackIndex);
    let revoked = false;
    try {
      revoked = Boolean((await r.readFeedback(agentId, writer, index, { blockTag: tag })).isRevoked);
    } catch {
      revoked = false;
    }
    out.push({
      agentId,
      client: getAddress(ev.args.clientAddress),
      feedbackIndex: index,
      value: BigInt(ev.args.value),
      valueDecimals: Number(ev.args.valueDecimals),
      tag1: ev.args.tag1,
      tag2: ev.args.tag2,
      endpoint: ev.args.endpoint,
      feedbackURI: ev.args.feedbackURI,
      feedbackHash: String(ev.args.feedbackHash).toLowerCase(),
      blockNumber: BigInt(l.blockNumber),
      revoked,
      txHash: l.transactionHash,
    });
  }
  return out.sort((a, b) => (a.feedbackIndex < b.feedbackIndex ? -1 : a.feedbackIndex > b.feedbackIndex ? 1 : 0));
}

/** The chain `writer` keeps about `agentId`: its entries and the decoded statements among them. */
export async function writerChainOf(history: RpcChainHistory, reputationRegistry: string, agentId: bigint, writer: string, fromBlock: bigint, toBlock: bigint): Promise<WriterChain> {
  return chainOf(agentId, writer, await entriesOf(history, reputationRegistry, agentId, writer, fromBlock, toBlock));
}

/** The writers that have given `agentId` statements (`revenues` entries) in the logs from `fromBlock`, in order of first entry. */
export async function statementWriters(history: RpcChainHistory, reputationRegistry: string, agentId: bigint, fromBlock: bigint, toBlock: bigint): Promise<string[]> {
  const logs = await history.logs({ address: reputationRegistry, topics: [NEW_FEEDBACK, word(agentId), null, topicOf(INCOME_TAG1)] }, fromBlock, toBlock);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of logs) {
    const w = getAddress("0x" + l.topics[2].slice(26));
    if (!seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  }
  return out;
}
