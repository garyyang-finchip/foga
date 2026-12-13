import { AbiCoder, Contract, Interface, ZeroAddress, getAddress, type ContractRunner } from "ethers";
import { ERC8004_ABI } from "./erc8004.js";
import { INCOME_VERIFIER_ABI, REPUTATION8004_ABI, RpcChainHistory, statementWriters, writerChainOf } from "./income-chain.js";
import {
  INCOME_TAG1,
  INCOME_TAG2,
  INCOME_VERIFIER_INTERFACE_ID,
  INCOME_WRITER_KEY,
  incomeOf,
  namedWriter,
  readAll,
  type IncomePayment,
  type IncomeResult,
  type ReaderContext,
  type WriterOutput,
} from "./income.js";
import type { World } from "./world.js";

/** The world step ids of ERC-8458's registries (world/plan.ts names the same). */
export const INCOME_IDS = { reputation: "reputation8004", verifier: "8458/IncomeStatementVerifier", identity: "identity8004" } as const;

/** The identity registry calls ERC-8458 needs beyond FOGA's common ABI: the official registry's permission check. */
export const IDENTITY_AUTH_ABI = [
  ...ERC8004_ABI,
  "function isAuthorizedOrOwner(address spender, uint256 agentId) view returns (bool)",
  "function unsetAgentWallet(uint256 agentId)",
  "function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes signature)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
  "function setApprovalForAll(address operator, bool approved)",
  "function isApprovedForAll(address owner, address operator) view returns (bool)",
  "function approve(address to, uint256 agentId)",
  "function getApproved(uint256 agentId) view returns (address)",
];

const ERC721_NONEXISTENT = "0x7e273289";
const coder = AbiCoder.defaultAbiCoder();

/** Whether this world can carry ERC-8458 statements, and why not when it cannot (recorded apart from what the program supports and what exists). */
export interface IncomeApplicability {
  /** The world has a Reputation Registry (reputation8004). */
  reputation: boolean;
  /** It reports the world's identity registry as its own (`getIdentityRegistry`). */
  bound: boolean | null;
  /** The identity registry answers `isAuthorizedOrOwner`, so self-feedback is refused. */
  permissions: boolean | null;
  /** The world has the optional verifier, and it declares IIncomeStatementVerifier. */
  verifier: boolean | null;
  /** All of the above that statements need (the verifier is optional). */
  applicable: boolean;
  reasons: string[];
}

/** ERC-8458 on a world: the Reputation Registry, the identity registry, the optional verifier, and the reads over them. */
export class Income {
  constructor(readonly world: World) {}

  /** The world has a Reputation Registry: statements can be read and written there (whether they apply is `applicability`). */
  get available(): boolean {
    return this.world.has(INCOME_IDS.reputation) && this.world.has(INCOME_IDS.identity);
  }
  get hasVerifier(): boolean {
    return this.world.has(INCOME_IDS.verifier);
  }
  get reputationAddress(): string {
    return this.world.address(INCOME_IDS.reputation);
  }
  get identityAddress(): string {
    return this.world.address(INCOME_IDS.identity);
  }
  get verifierAddress(): string {
    return this.world.address(INCOME_IDS.verifier);
  }
  reputation(runner?: ContractRunner): Contract {
    return new Contract(this.reputationAddress, REPUTATION8004_ABI, runner ?? this.world.provider);
  }
  identity(runner?: ContractRunner): Contract {
    return new Contract(this.identityAddress, IDENTITY_AUTH_ABI, runner ?? this.world.provider);
  }
  verifier(runner?: ContractRunner): Contract {
    return new Contract(this.world.address(INCOME_IDS.verifier), INCOME_VERIFIER_ABI, runner ?? this.world.provider);
  }

  /**
   * The chain reads over this world's endpoint. A local chain answers any range in one request; a public endpoint is
   * asked in windows of 2000 blocks. `pin` is the block "now" reads are made at (the latest when absent).
   */
  history(pin?: bigint): RpcChainHistory {
    return new RpcChainHistory(this.world.provider, { logWindow: this.world.network === "anvil" ? 0 : 2000, pin });
  }

  readerContext(pin?: bigint): ReaderContext {
    return { chainId: BigInt(this.world.chainId), identityRegistry: getAddress(this.identityAddress), reputationRegistry: getAddress(this.reputationAddress), history: this.history(pin) };
  }

  /**
   * Whether the world can carry statements: a Reputation Registry bound to the world's identity registry, and an
   * identity registry that answers `isAuthorizedOrOwner` (the stub of a lock before 3.2.0 does not). Asked of the
   * chain, not assumed from the world file.
   */
  async applicability(): Promise<IncomeApplicability> {
    const reasons: string[] = [];
    const out: IncomeApplicability = { reputation: this.world.has(INCOME_IDS.reputation), bound: null, permissions: null, verifier: null, applicable: false, reasons };
    if (!this.world.has(INCOME_IDS.identity)) {
      reasons.push("the world has no ERC-8004 identity registry");
      return out;
    }
    if (!out.reputation) {
      reasons.push("the world has no ERC-8004 Reputation Registry (reputation8004): a local world deployed from 3.2.0 on has one; a public chain's is attached by its world config once verified, and a cell's world file gains it with foga cell extend --covenants 8458 (docs/income.md)");
    } else {
      try {
        out.bound = getAddress(await this.reputation().getIdentityRegistry()) === getAddress(this.identityAddress);
        if (!out.bound) reasons.push("the Reputation Registry reports another identity registry than the world's");
      } catch (e) {
        out.bound = false;
        reasons.push(`the Reputation Registry does not answer getIdentityRegistry (${(e as Error).message.slice(0, 120)})`);
      }
    }
    try {
      await this.identity().isAuthorizedOrOwner("0x0000000000000000000000000000000000000001", 0n);
      out.permissions = true;
    } catch (e: any) {
      const data = String(e?.data ?? e?.info?.error?.data ?? "");
      out.permissions = data.startsWith(ERC721_NONEXISTENT);
      if (!out.permissions) reasons.push("the identity registry does not answer isAuthorizedOrOwner (the stub of a lock before 3.2.0): its Reputation Registry could not refuse self-feedback");
    }
    if (this.hasVerifier) {
      try {
        out.verifier = Boolean(await this.verifier().supportsInterface(INCOME_VERIFIER_INTERFACE_ID));
      } catch {
        out.verifier = false;
      }
    }
    out.applicable = out.reputation && out.bound === true && out.permissions === true;
    return out;
  }

  /**
   * Whether `writer` may write about `agentId`: the Reputation Registry refuses entries from
   * the agent's owner, an operator of the owner and the agent's approved address, so eligibility is the identity
   * registry's `isAuthorizedOrOwner`, read now. An agent that does not exist has no writer.
   */
  async writerEligibility(agentId: bigint, writer: string): Promise<{ eligible: boolean; why: string }> {
    try {
      const authorized = Boolean(await this.identity().isAuthorizedOrOwner(writer, agentId));
      return authorized
        ? { eligible: false, why: `${getAddress(writer)} is agent ${agentId}'s owner, an operator of its owner or its approved address: the Reputation Registry refuses its entries` }
        : { eligible: true, why: `${getAddress(writer)} holds no permission over agent ${agentId}` };
    } catch (e: any) {
      const data = String(e?.data ?? e?.info?.error?.data ?? "");
      if (data.startsWith(ERC721_NONEXISTENT)) return { eligible: false, why: `agent ${agentId} does not exist in the world's identity registry` };
      throw e;
    }
  }

  /** `giveFeedback` calldata for a statement the writer built (endpoint empty, as the ERC recommends). */
  encodeStatement(out: WriterOutput): string {
    const s = out.statement;
    return this.reputation().interface.encodeFunctionData("giveFeedback", [s.agentId, s.value, s.decimals, INCOME_TAG1, INCOME_TAG2, "", out.feedbackURI, out.feedbackHash]);
  }

  /** `setMetadata(agentId, "incomeWriter", abi.encode(writer))`: the owner names the writer readers read first; the zero address unsets it. */
  encodeNameWriter(agentId: bigint, writer: string): string {
    return new Interface(IDENTITY_AUTH_ABI).encodeFunctionData("setMetadata", [agentId, INCOME_WRITER_KEY, coder.encode(["address"], [writer])]);
  }

  /** The feedback index a `giveFeedback` receipt recorded for (agentId, client). */
  feedbackIndexFromReceipt(receipt: { logs: readonly { topics: readonly string[]; data: string; address: string }[] }): bigint {
    const iface = this.reputation().interface;
    for (const l of receipt.logs) {
      if (getAddress(l.address) !== getAddress(this.reputationAddress)) continue;
      const ev = iface.parseLog({ topics: [...l.topics], data: l.data });
      if (ev?.name === "NewFeedback") return BigInt(ev.args.feedbackIndex);
    }
    throw new Error("the receipt has no NewFeedback of the world's Reputation Registry");
  }

  /** The writer named under `incomeWriter` at `atBlock` (zero when unset, as the reader rules read it). */
  async namedWriter(agentId: bigint, atBlock: bigint): Promise<string> {
    return namedWriter(this.readerContext(atBlock), agentId, atBlock);
  }

  /**
   * An agent's income in `asset` as a reader reports it: the named writer's chain first (and, by default, no other),
   * light (`Sampled`, the writer's claim) or full (`Rebuilt`), at a pinned block. `writers` lists more writers to read
   * when the agent names none (or when `everyWriter` is asked); `counted` are the assets the reader counts (by default
   * `asset` alone). No statement from the writers read is `NoData`: no data, not no income.
   */
  async read(opts: { agentId: bigint; asset: string; full: boolean; writers?: string[]; everyWriter?: boolean; counted?: string[]; fromBlock?: bigint; pin?: bigint }): Promise<{ at: bigint; named: string; writersRead: string[]; results: IncomeResult[]; income: IncomeResult }> {
    const at = opts.pin ?? BigInt(await this.world.provider.getBlockNumber());
    const ctx = this.readerContext(at);
    const named = await namedWriter(ctx, opts.agentId, at);
    const from = opts.fromBlock ?? 0n;
    let writers: string[] = [];
    if (named !== ZeroAddress && !opts.everyWriter) writers = [named];
    else {
      writers = [...(named !== ZeroAddress ? [named] : []), ...(opts.writers ?? [])];
      if (opts.everyWriter) writers.push(...(await statementWriters(ctx.history as RpcChainHistory, ctx.reputationRegistry, opts.agentId, from, at)));
    }
    writers = [...new Set(writers.map((w) => getAddress(w)))];
    const chains = [];
    for (const w of writers) chains.push(await writerChainOf(ctx.history as RpcChainHistory, ctx.reputationRegistry, opts.agentId, w, from, at));
    const results = await readAll(ctx, chains, opts.full);
    const income = incomeOf(results, opts.asset, opts.counted ?? [opts.asset], named);
    return { at, named, writersRead: writers, results, income };
  }

  /** The verifier's answer for one payment (an eth_call: nothing is recorded); null when the world has no verifier. */
  async verifyOnChain(root: string, proof: string[], p: IncomePayment): Promise<boolean | null> {
    if (!this.hasVerifier) return null;
    return Boolean(await this.verifier().verifyPayment.staticCall(root, proof, paymentTuple(p)));
  }

  /** `verifyPayment` calldata, for a transaction that leaves the public `PaymentProven` record. */
  encodeVerifyPayment(root: string, proof: string[], p: IncomePayment): string {
    return new Interface(INCOME_VERIFIER_ABI).encodeFunctionData("verifyPayment", [root, proof, paymentTuple(p)]);
  }

  /** The verifier's leaf hash of a payment (an eth_call), to hold the TypeScript leaf against the Solidity one. */
  async leafHashOnChain(p: IncomePayment): Promise<string> {
    return String(await this.verifier().leafHash(paymentTuple(p))).toLowerCase();
  }
}

export function paymentTuple(p: IncomePayment): unknown[] {
  return [p.chainId, p.asset, p.agentId, p.owner, p.payer, p.payTo, p.amount, p.paidAt, p.txHash, p.logIndex];
}
