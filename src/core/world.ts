import { Contract, Interface, type ContractRunner, type Provider, type Signer } from "ethers";
import { PinnedProvider } from "../kernel/provider.js";
import { loadBundle } from "../bundle/load.js";
import { artifactAt, legacyGenerationOf, type ArtifactOf, type LegacyGeneration } from "../bundle/legacy.js";
import type { Bundle, BundleContract } from "../bundle/types.js";
import { readJson } from "../util/fs.js";
import type { WorldFile } from "../world/types.js";

/**
 * A handle on one world instance: the address book plus the ABIs of everything in it (from the bundle),
 * so every module can open a typed ethers Contract by step id ("8414/TaskToken") without carrying ABIs
 * around. Contracts FOGA deploys during a scenario (cell accounts, adapters) are registered on the handle
 * with the bundle key they were built from.
 *
 * A world contract is read with the artifact of the lock generation its entry was written under (bundle/legacy.ts):
 * an entry written before the contract changed upstream keeps the ABI and identity it was deployed with, so a world
 * attached in an earlier generation runs unchanged next to worlds that use the current revisions.
 */
export class World {
  readonly extras: Record<string, any>;
  private readonly dynamic = new Map<string, { address: string; bundleKey: string }>();

  constructor(
    readonly file: WorldFile,
    readonly bundle: Bundle,
    readonly provider: Provider,
  ) {
    this.extras = bundle.extras;
  }

  static load(worldPath: string, rpc?: string, bundlePath?: string): World {
    const file = readJson<WorldFile>(worldPath);
    if (file.schema !== "foga.world/1") throw new Error(`${worldPath} is not a world file`);
    const bundle = loadBundle(bundlePath);
    const url = rpc ?? process.env.FOGA_RPC_URL ?? (file.network === "anvil" ? "http://127.0.0.1:8545" : undefined);
    if (!url) throw new Error("no RPC: pass --rpc or set FOGA_RPC_URL");
    // Reads are pinned to the highest block the provider has seen (kernel/provider.ts): a public endpoint is a
    // cluster whose nodes lag each other by a block, and the kernel reads what it has just written.
    const provider = new PinnedProvider(url, undefined, { staticNetwork: true, cacheTimeout: -1 });
    // A local node answers in microseconds and mines on demand; a public endpoint is shared, rate-limited and
    // makes a block every 12 s, so it is asked a few times per block, not several times per second.
    provider.pollingInterval = file.network === "anvil" ? 250 : 4_000;
    return new World(file, bundle, provider);
  }

  get chainId(): number {
    return this.file.chainId;
  }

  get network(): string {
    return this.file.network;
  }

  /**
   * The covenants this world has contracts for, as ERC ids ("ERC-8414"), read off the contract keys ("8414/TaskToken";
   * "identity8004/…" is the ERC-8004 registry). Data, not a constant: a world that attaches an eleventh covenant under
   * a new key advertises it here with no code change (docs/extending.md), and a world that lacks one does not claim it.
   * ERC-8458 has no registry of its own: its statements are entries of the ERC-8004 Reputation Registry, so a world with
   * one carries it (its verifier is optional; 3.2.0).
   */
  covenants(): string[] {
    const ids = new Set<string>();
    for (const key of [...Object.keys(this.file.contracts), ...this.dynamic.keys()]) {
      const m = /^(?:identity|reputation)?(\d{4,5})$/.exec(key.split("/")[0]);
      if (m) ids.add(`ERC-${m[1]}`);
    }
    if (this.has("reputation8004")) ids.add("ERC-8458");
    return [...ids].sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
  }

  has(id: string): boolean {
    return Boolean(this.file.contracts[id] || this.dynamic.get(id));
  }

  address(id: string): string {
    const entry = this.file.contracts[id] ?? this.dynamic.get(id);
    if (!entry) throw new Error(`world ${this.file.worldId} has no contract ${id}`);
    return entry.address;
  }

  bundleKeyOf(id: string): string {
    const entry = this.file.contracts[id] ?? this.dynamic.get(id);
    if (!entry?.bundleKey) throw new Error(`world contract ${id} has no bundle key`);
    return entry.bundleKey;
  }

  /** A contract of the bundle's own generation, by bundle key: what FOGA deploys now. */
  artifact(bundleKey: string): BundleContract {
    const c = this.bundle.contracts[bundleKey];
    if (!c) throw new Error(`bundle has no contract ${bundleKey}`);
    return c;
  }

  /** The lock generation a world contract entry was written under; undefined for an entry written before 2.1.3 (and for scenario-registered contracts, which are the bundle's). */
  lockOf(id: string): string | undefined {
    return this.file.contracts[id]?.lock;
  }

  /** The earlier generation a world contract is read with, when its contract changed after the entry was written. */
  legacyOf(id: string): LegacyGeneration | undefined {
    const entry = this.file.contracts[id];
    if (!entry?.bundleKey) return undefined;
    return legacyGenerationOf(this.bundle, entry.bundleKey, entry.lock);
  }

  /** True when a world contract predates the bundle's revision of it (it is read with an artifact from artifacts/legacy.json). */
  isLegacy(id: string): boolean {
    return this.legacyOf(id) !== undefined;
  }

  /** The artifact a world contract is read with: its generation's when it changed since, the bundle's otherwise. */
  artifactOf(id: string): ArtifactOf {
    const entry = this.file.contracts[id];
    if (entry?.bundleKey) {
      const a = artifactAt(this.bundle, entry.bundleKey, entry.lock);
      if (!a) throw new Error(`bundle has no contract ${entry.bundleKey}`);
      return a;
    }
    return this.artifact(this.bundleKeyOf(id));
  }

  abi(id: string): any[] {
    return this.artifactOf(id).abi;
  }

  /** True when the ABI a world contract is read with has a function of this name (a revision probe without an RPC call). */
  hasFunction(id: string, name: string): boolean {
    return this.abi(id).some((f: any) => f.type === "function" && f.name === name);
  }

  iface(id: string): Interface {
    return new Interface(this.abi(id));
  }

  ifaceOf(bundleKey: string): Interface {
    return new Interface(this.artifact(bundleKey).abi);
  }

  /**
   * A bundle contract's ABI as of the generation the world entry `id` was written under (3.1.0): the interface a router
   * answers through its fallback (ERC-8537's registry) changes with the router's revision, so a world written before
   * reads and writes it with the interface it deployed.
   */
  ifaceAs(bundleKey: string, id: string): Interface {
    const a = artifactAt(this.bundle, bundleKey, this.lockOf(id)) ?? this.artifact(bundleKey);
    return new Interface(a.abi);
  }

  /** Open an address with a bundle contract's ABI as of the generation of the world entry `id` (see ifaceAs). */
  atAs(bundleKey: string, id: string, address: string, runner?: ContractRunner): Contract {
    return new Contract(address, this.ifaceAs(bundleKey, id), runner ?? this.provider);
  }

  /** Open a world contract; pass a signer to send transactions. */
  contract(id: string, runner?: ContractRunner): Contract {
    return new Contract(this.address(id), this.abi(id), runner ?? this.provider);
  }

  /** Open any address with the ABI of a bundle contract. */
  at(bundleKey: string, address: string, runner?: ContractRunner): Contract {
    return new Contract(address, this.artifact(bundleKey).abi, runner ?? this.provider);
  }

  /** Register a scenario-deployed contract under a step id for later lookups. */
  attach(id: string, address: string, bundleKey: string): void {
    this.dynamic.set(id, { address, bundleKey });
  }

  async blockTimestamp(): Promise<number> {
    const b = await this.provider.getBlock("latest");
    return Number(b!.timestamp);
  }
}

/** Decode the first event of a given name from a receipt using an Interface. */
export function eventArgs(iface: Interface, receipt: { logs: readonly { topics: readonly string[]; data: string; address: string }[] }, name: string, address?: string): any {
  for (const log of receipt.logs) {
    if (address && log.address.toLowerCase() !== address.toLowerCase()) continue;
    try {
      const parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
      if (parsed && parsed.name === name) return parsed.args;
    } catch {
      /* not ours */
    }
  }
  throw new Error(`event ${name} not found in receipt`);
}

export type Runner = Signer | ContractRunner;
