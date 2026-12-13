import { ZeroAddress, getAddress } from "ethers";
import type { ChainHistory, ChangeLog, TransferLog } from "../../src/core/income.js";

/**
 * A recorded chain for one agent of one identity registry, as the ERC-8458 reference tests record one (their
 * MockChainHistory): block times on a 12-second clock from a first block, the agent's owner and wallet changes at log
 * positions (logged or not), its other metadata by block, Transfer logs of any asset, getLastIndex per client, and the
 * assets' decimals. Everything is added in log order.
 */
export class MemoryHistory implements ChainHistory {
  readonly changes: { block: bigint; log: number; isOwner: boolean; value: string; logged: boolean }[] = [];
  readonly transfers: { asset: string; t: TransferLog }[] = [];
  readonly metadata: { block: bigint; key: string; value: string }[] = [];
  readonly last = new Map<string, bigint>();
  readonly decimalsOf = new Map<string, number | null>();

  constructor(
    readonly registry: string,
    readonly agentId: bigint,
    readonly firstBlock: bigint,
    readonly firstTime: bigint,
  ) {}

  setOwner(b: bigint, l: number, owner: string): this {
    this.changes.push({ block: b, log: l, isOwner: true, value: getAddress(owner), logged: true });
    return this;
  }

  setWallet(b: bigint, l: number, wallet: string, logged = true): this {
    this.changes.push({ block: b, log: l, isOwner: false, value: getAddress(wallet), logged });
    return this;
  }

  setMetadata(b: bigint, key: string, value: string): this {
    this.metadata.push({ block: b, key, value });
    return this;
  }

  addTransfer(asset: string, b: bigint, l: number, tx: string, from: string, to: string, value: bigint): this {
    this.transfers.push({ asset: getAddress(asset), t: { block: b, log: l, tx: tx.toLowerCase(), from: getAddress(from), to: getAddress(to), value } });
    return this;
  }

  setLastIndex(client: string, n: bigint): this {
    this.last.set(getAddress(client), n);
    return this;
  }

  setDecimals(asset: string, d: number | null): this {
    this.decimalsOf.set(getAddress(asset), d);
    return this;
  }

  async lastIndex(_reputation: string, agentId: bigint, client: string): Promise<bigint> {
    return agentId === this.agentId ? (this.last.get(getAddress(client)) ?? 0n) : 0n;
  }

  async blockTime(b: bigint): Promise<bigint> {
    return b >= this.firstBlock ? this.firstTime + 12n * (b - this.firstBlock) : this.firstTime - 12n * (this.firstBlock - b);
  }

  private matches(reg: string, id: bigint): boolean {
    return getAddress(reg) === getAddress(this.registry) && id === this.agentId;
  }

  async ownerAt(reg: string, id: bigint, b: bigint): Promise<string> {
    if (!this.matches(reg, id)) return ZeroAddress;
    let owner = ZeroAddress;
    for (const c of this.changes) if (c.block <= b && c.isOwner) owner = c.value;
    return owner;
  }

  async walletAt(reg: string, id: bigint, b: bigint): Promise<string> {
    if (!this.matches(reg, id)) return ZeroAddress;
    let wallet = ZeroAddress;
    for (const c of this.changes) if (c.block <= b && !c.isOwner) wallet = c.value;
    return wallet;
  }

  async metadataAt(reg: string, id: bigint, key: string, b: bigint): Promise<string> {
    if (!this.matches(reg, id)) return "0x";
    let v = "0x";
    for (const m of this.metadata) if (m.block <= b && m.key === key) v = m.value;
    return v;
  }

  async changeLogs(reg: string, id: bigint, fromBlock: bigint, toBlock: bigint): Promise<ChangeLog[]> {
    if (!this.matches(reg, id)) return [];
    return this.changes.filter((c) => c.logged && c.block >= fromBlock && c.block <= toBlock).map((c) => ({ block: c.block, log: c.log }));
  }

  async transferLogs(asset: string, to: string, fromBlock: bigint, toBlock: bigint): Promise<TransferLog[]> {
    return this.transfers.filter((x) => x.asset === getAddress(asset) && x.t.to === getAddress(to) && x.t.block >= fromBlock && x.t.block <= toBlock).map((x) => x.t);
  }

  async transferLog(asset: string, b: bigint, l: number): Promise<TransferLog | null> {
    return this.transfers.find((x) => x.asset === getAddress(asset) && x.t.block === b && x.t.log === l)?.t ?? null;
  }

  async decimals(asset: string): Promise<number | null> {
    const a = getAddress(asset);
    return this.decimalsOf.has(a) ? (this.decimalsOf.get(a) as number | null) : null;
  }
}
