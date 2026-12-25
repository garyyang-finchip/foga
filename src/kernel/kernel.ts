import { Contract, Interface, Wallet, getCreateAddress, type ContractRunner, type TransactionReceipt } from "ethers";
import { Admission } from "../core/aaf.js";
import { Aito } from "../core/aito.js";
import { Fheif } from "../core/fheif.js";
import { Completeness } from "../core/accf.js";
import { ACDF } from "../core/acdf.js";
import { ADRF } from "../core/adrf.js";
import { AID } from "../core/aid.js";
import { Flows } from "../core/aifp.js";
import { Meditation } from "../core/amm.js";
import { ARD } from "../core/ard.js";
import { ASF } from "../core/asf.js";
import { ERC8004_ABI, Identity8004 } from "../core/erc8004.js";
import { Geo } from "../core/geof.js";
import { KYA } from "../core/kya.js";
import { Skills } from "../core/skills.js";
import { Swarms } from "../core/swarm.js";
import { Recruitment } from "../core/str.js";
import { Coevolution, COEV_INTERFACE_KEY } from "../core/coevolution.js";
import { Books } from "../core/ledger.js";
import { Entropy } from "../core/sef.js";
import { Environments } from "../core/arw.js";
import { Income } from "../core/income-world.js";
import { Tenders } from "../core/tenders.js";
import { Units } from "../core/units.js";
import { World } from "../core/world.js";
import { OperationStore } from "./store.js";
import { TxManager, type Confirmed, type TxManagerOptions } from "./tx.js";

export interface KernelOptions extends TxManagerOptions {
  worldPath: string;
  rpc?: string;
  bundlePath?: string;
  /** SQLite file for the operation store, or ":memory:". */
  storePath: string;
  /** Signer name -> private key. Names are the scenario's roles ("W", "owner.A", "operator.A", ...). */
  keys: Record<string, string>;
}

export interface EvidenceRecord {
  step: string;
  label: string;
  values: Record<string, unknown>;
  at: string;
}

/**
 * The kernel: one world, one operation store, the signers the node holds, and the ten protocol modules opened on
 * that world. Everything that changes chain state goes through `tx` (idempotent by key); everything a later step
 * or a resumed run needs is a fact in the store; everything a reviewer needs is evidence.
 */
export class Kernel {
  readonly tx: TxManager;
  readonly signers: Record<string, Wallet>;
  readonly kya: KYA;
  readonly aid: AID;
  readonly asf: ASF;
  readonly ard: ARD;
  readonly units: Units;
  readonly skills: Skills;
  readonly tenders: Tenders;
  readonly identity: Identity8004;
  readonly acdf: ACDF;
  readonly adrf: ADRF;
  readonly swarms: Swarms;
  /** ERC-8490 maintenance registration; an extension — `meditation.available` says whether this world has the registry. */
  readonly meditation: Meditation;
  /** ERC-8489 information flows (channels, roles, anchors); an extension — `flows.available` says whether this world has the registries. */
  readonly flows: Flows;
  /** ERC-8523 completeness (units, profiles, statements); an extension until FOGA-Cell-v3 — `completeness.available` says whether this world has the registries. */
  readonly completeness: Completeness;
  /** ERC-8507 admission (the registry, the guard, FOGA's identity evaluator); an extension until FOGA-Cell-v3 — `admission.available` says whether this world has the registry and the guard. */
  readonly admission: Admission;
  /** ERC-8501 declarations (the GEOF registry); an extension until FOGA-Cell-v3 — `geo.available` says whether this world has the registry. */
  readonly geo: Geo;
  /** ERC-8506 inference metering (the records registry, the home ledger); an extension until FOGA-Cell-v3 — `aito.available` says whether this world has both. */
  readonly aito: Aito;
  /** ERC-8525 confidential interactions (the registry, the ledger, the grant authorizer); `fheif.available` says whether this world has all three. */
  readonly fheif: Fheif;
  /** ERC-8536 recruitment (the registry, the swarm placement adapter, the task source); `str.available` says whether this world has them (3.0.0). */
  readonly str: Recruitment;
  /** ERC-8537 coevolution (the router and its modules); `coev.available` says whether this world has it (3.0.0). */
  readonly coev: Coevolution;
  /** ERC-8548 books (the registry and the journal); `books.available` says whether this world has the registry (3.0.0). */
  readonly books: Books;
  /** ERC-8458 income statements (the ERC-8004 Reputation Registry, the optional verifier); `income.available` says whether this world has the registry (3.2.0). */
  readonly income: Income;
  /** ERC-8568 entropy (the measure and observation registries); `entropy.available` says whether this world has them (4.0.0). */
  readonly entropy: Entropy;
  /** ERC-8584 environments (the entry resolver); `environments.available` says whether this world has it (4.0.0). */
  readonly environments: Environments;
  private readonly evidenceList: EvidenceRecord[] = [];

  private constructor(
    readonly world: World,
    readonly store: OperationStore,
    keys: Record<string, string>,
    private readonly options: TxManagerOptions,
  ) {
    this.signers = Object.fromEntries(Object.entries(keys).map(([name, pk]) => [name, new Wallet(pk, world.provider)]));
    // a public endpoint is usually a cluster: after a receipt, wait until the cluster answers from that block before reading
    this.tx = new TxManager(world.provider, store, this.signers, { awaitVisibility: world.file.network !== "anvil", ...options });
    // reads are pinned to the last seen block (kernel/provider.ts); a read that had to give the pin up is part of the record
    const pinned = world.provider as { onLag?: (e: Record<string, unknown>) => void };
    if ("pin" in world.provider) pinned.onLag = (e) => {
      store.journal("pinned-read", e);
      options.log?.(`  rpc: ${e.method} at block ${e.block} refused ${e.attempts} time(s) by the endpoint (${e.nodeError}); ${e.outcome === "re-pinned" ? "read at the head the endpoint reports instead" : "giving up: the run stops here and resumes from its store"}`);
    };
    this.kya = new KYA(world);
    this.aid = new AID(world);
    this.asf = new ASF(world);
    this.ard = new ARD(world);
    this.units = new Units(world);
    this.skills = new Skills(world);
    this.tenders = new Tenders(world);
    this.identity = new Identity8004(world);
    this.acdf = new ACDF(world);
    this.adrf = new ADRF(world);
    this.swarms = new Swarms(world);
    this.meditation = new Meditation(world);
    this.flows = new Flows(world);
    this.completeness = new Completeness(world);
    this.admission = new Admission(world);
    this.geo = new Geo(world);
    this.aito = new Aito(world);
    this.fheif = new Fheif(world);
    this.str = new Recruitment(world);
    this.coev = new Coevolution(world);
    this.books = new Books(world);
    this.entropy = new Entropy(world);
    this.environments = new Environments(world);
    this.income = new Income(world);
    for (const id of Object.keys(world.file.contracts)) {
      if (id === "identity8004") continue;
      try {
        this.tx.decoder.add(world.iface(id), id);
      } catch {
        /* no ABI for this entry */
      }
    }
    this.tx.decoder.add(world.ifaceOf("foga:FogaCellAccount"), "foga:FogaCellAccount");
    for (const key of ["swarm-ai-framework:SwarmAccount", "swarm-ai-framework:SwarmDecisionAdapter", "swarm-ai-framework:CompositeEligibility", "swarm-ai-framework:AssertionLevelEligibility", "acd-framework:ACDFTaskTenderAdapter", "kya-standard:Groth16KYAVerifierAdapter", "foga:Groth16PredicateKYAVerifierAdapter", "ai-dispute-resolution:ADRFErrors", "ai-dispute-resolution:IADRFDisputeRegistry", "ai-dispute-resolution:ADRFACDFBridge", COEV_INTERFACE_KEY, "agent-coevolution:ICoevolutionErrors", "swarm-task-recruitment:STRErrors", "agent-trial-balance:ATBErrors", "foga:FogaSwarmAdmission"]) {
      try {
        this.tx.decoder.add(world.ifaceOf(key), key);
      } catch {
        /* not in this bundle */
      }
    }
    this.tx.decoder.add(new Interface(ERC8004_ABI), "erc8004");
    try {
      // 3.2.0: the stub's ERC-721 errors (ERC721NonexistentToken, ERC721InsufficientApproval, …), the official registry's too
      this.tx.decoder.add(world.ifaceOf("foga:Identity8004Stub"), "foga:Identity8004Stub");
    } catch {
      /* not in this bundle */
    }
  }

  static async open(opts: KernelOptions): Promise<Kernel> {
    const world = World.load(opts.worldPath, opts.rpc, opts.bundlePath);
    const store = OperationStore.open(opts.storePath);
    const net = await world.provider.getNetwork();
    if (Number(net.chainId) !== world.chainId) throw new Error(`RPC chain ${net.chainId} is not the world's chain ${world.chainId}`);
    // Seed the read pin with the chain's head (kernel/provider.ts). A replayed run sees only the receipts of its old
    // operations, whose blocks must not become the pin: reads are about the chain as it is now, not as it was then.
    await world.provider.getBlockNumber();
    // A store belongs to one chain instance and one world: the hash of block 0 tells a restarted local chain from
    // a resumed one; the world id and chain id tell a store opened against the wrong world file.
    const genesis = (await world.provider.getBlock(0))?.hash ?? "unknown";
    const known = store.getMeta("genesisBlockHash");
    if (known && known !== genesis) {
      throw new Error(`operation store ${opts.storePath} belongs to a chain whose block 0 is ${known}; this RPC's block 0 is ${genesis}. The chain was reset: delete the store (or pass a fresh --store) to start over.`);
    }
    const knownWorld = store.getMeta("worldId");
    if (knownWorld && knownWorld !== world.file.worldId) {
      throw new Error(`operation store ${opts.storePath} belongs to world ${knownWorld}, not to ${world.file.worldId} (${opts.worldPath}). Point it at its own world file or start a fresh store.`);
    }
    const knownChain = store.getMeta("chainId");
    if (knownChain && knownChain !== String(world.chainId)) {
      throw new Error(`operation store ${opts.storePath} belongs to chain ${knownChain}, not to chain ${world.chainId}.`);
    }
    if (!known) store.setMeta("genesisBlockHash", genesis);
    if (!knownChain) store.setMeta("chainId", String(world.chainId));
    if (!knownWorld) store.setMeta("worldId", world.file.worldId);
    const { worldPath: _w, rpc: _r, bundlePath: _b, storePath: _s, keys, ...txOptions } = opts;
    return new Kernel(world, store, keys, txOptions);
  }

  close(): void {
    this.store.close();
  }

  get chainId(): number {
    return this.world.chainId;
  }

  signer(name: string): Wallet {
    return this.tx.signer(name);
  }

  address(signerName: string): string {
    return this.signer(signerName).address;
  }

  // ---------------------------------------------------------------------------- sending

  /**
   * Call a function on a contract as an EOA signer. `gasLimit` overrides the estimate for calls whose outcome
   * depends on the gas left (a registry that treats a module's `false` with little gas left as unevaluable).
   */
  async call(key: string, signer: string, target: string, iface: Interface, fn: string, args: unknown[], value = 0n, kind = "call", gasLimit?: bigint): Promise<Confirmed> {
    return this.tx.send({ key, signer, kind, build: () => ({ to: target, data: iface.encodeFunctionData(fn, args), value, ...(gasLimit ? { gasLimit } : {}) }) });
  }

  /** Deploy a bundle contract as an EOA signer. The predicted address is derived from the signer's nonce. */
  async deploy(key: string, signer: string, bundleKey: string, args: unknown[] = [], onPredict?: (predicted: string) => unknown[] | void): Promise<{ address: string; confirmed: Confirmed }> {
    const artifact = this.world.artifact(bundleKey);
    if (!artifact.deployable) throw new Error(`${bundleKey} is not deployable`);
    if (Object.keys(artifact.linkReferences ?? {}).length) throw new Error(`${bundleKey} needs library linking; not supported by Kernel.deploy`);
    const iface = new Interface(artifact.abi);
    const confirmed = await this.tx.send({
      key,
      signer,
      kind: "deploy",
      build: ({ nonce, from }) => {
        const predicted = getCreateAddress({ from, nonce });
        const finalArgs = (onPredict && onPredict(predicted)) || args;
        const ctor = iface.deploy;
        const data = artifact.bytecode + (ctor.inputs.length ? iface.encodeDeploy(finalArgs).slice(2) : "");
        return { data };
      },
    });
    const address = confirmed.receipt.contractAddress;
    if (!address) throw new Error(`deployment ${key} has no contract address in its receipt`);
    return { address, confirmed };
  }

  async transfer(key: string, signer: string, to: string, value: bigint): Promise<Confirmed> {
    return this.tx.send({ key, signer, kind: "transfer", build: () => ({ to, value }) });
  }

  // ---------------------------------------------------------------------------- facts and evidence

  fact<T = unknown>(key: string): T | undefined {
    return this.store.getFact<T>(key);
  }

  requireFact<T = unknown>(key: string): T {
    return this.store.requireFact<T>(key);
  }

  setFact(key: string, value: unknown): void {
    this.store.setFact(key, value);
  }

  /**
   * A value fixed the first time it is computed and read back on every later run. Anything that enters a
   * transaction and depends on the clock or on chain state at run time (deadlines, block numbers) goes through
   * here, so a resumed run rebuilds exactly the inputs the recorded transactions were made from.
   */
  async memo<T>(key: string, compute: () => T | Promise<T>): Promise<T> {
    const have = this.store.getFact<T>(key);
    if (have !== undefined) return have;
    const value = await compute();
    this.store.setFact(key, value);
    return value;
  }

  /** Record what a reviewer needs to check a step; kept in the store and in the run's evidence file. */
  evidence(step: string, label: string, values: Record<string, unknown>): void {
    const rec: EvidenceRecord = { step, label, values, at: new Date().toISOString() };
    this.evidenceList.push(rec);
    this.store.setFact(`evidence.${step}.${label}`, values);
  }

  evidenceRecords(): EvidenceRecord[] {
    return [...this.evidenceList];
  }

  // ---------------------------------------------------------------------------- views

  contract(id: string, runner?: ContractRunner): Contract {
    return this.world.contract(id, runner);
  }

  async balance(address: string): Promise<bigint> {
    return this.world.provider.getBalance(address);
  }

  async blockNumber(): Promise<number> {
    return this.world.provider.getBlockNumber();
  }

  async blockTimestamp(): Promise<number> {
    return this.world.blockTimestamp();
  }

  /** True for a local development chain whose clock the kernel may move. */
  get isLocalChain(): boolean {
    return this.world.file.network === "anvil";
  }

  /**
   * Let `seconds` of chain time pass. On anvil the clock is moved and a block mined (recorded in the journal:
   * a skipped interval is part of the evidence); on any other chain the kernel waits for real time.
   */
  async advanceTime(seconds: number, why: string): Promise<void> {
    const before = await this.blockTimestamp();
    if (this.isLocalChain) {
      await (this.world.provider as any).send("evm_increaseTime", [seconds]);
      await (this.world.provider as any).send("evm_mine", []);
      const after = await this.blockTimestamp();
      this.store.journal("time-skipped", { seconds, from: before, to: after, why });
      return;
    }
    const target = before + seconds;
    this.store.journal("time-waited", { seconds, from: before, until: target, why });
    this.options.log?.(`  wait: ${seconds} s of chain time (${why}); until ${new Date(target * 1000).toISOString()}`);
    while ((await this.blockTimestamp()) < target) await new Promise((r) => setTimeout(r, 5_000));
    this.options.log?.(`  wait: over (${why})`);
  }

  /** Decode the first event `name` from a receipt with the ABI of world contract `id` (or any interface). */
  event(receipt: TransactionReceipt, iface: Interface, name: string, address?: string): any {
    for (const log of receipt.logs) {
      if (address && log.address.toLowerCase() !== address.toLowerCase()) continue;
      try {
        const parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
        if (parsed && parsed.name === name) return parsed.args;
      } catch {
        /* not ours */
      }
    }
    throw new Error(`event ${name} not found in receipt ${receipt.hash}`);
  }
}
