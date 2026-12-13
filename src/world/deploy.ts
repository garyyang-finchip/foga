import { Contract, ContractFactory, NonceManager, Wallet, formatEther, getAddress, isAddress } from "ethers";
import { PinnedProvider } from "../kernel/provider.js";
import { join, relative } from "node:path";
import { loadBundle, getContract } from "../bundle/load.js";
import { artifactAt } from "../bundle/legacy.js";
import type { Bundle } from "../bundle/types.js";
import { linkBytecode } from "../util/bytecode.js";
import { exists, readJson, repoRoot, writeJson } from "../util/fs.js";
import { log } from "../util/log.js";
import { bootstrapFlowsAsSigner, worldHasFlowContracts } from "./flows-bootstrap.js";
import { DEPLOY_PLAN, WIRE_PLAN, type PlanContext } from "./plan.js";
import type { WorldConfig, WorldContract, WorldFile } from "./types.js";
import { envMnemonic, mnemonicKeys } from "../genesis/roles.js";
import { feeFloor, quotePriceOf } from "../genesis/funding.js";
import { rpcLabel } from "../util/rpc.js";
import { version } from "../util/version.js";

/**
 * Gas the deployer is asked to hold per contract it still has to deploy, as a budget priced at the chain's quote
 * (at least the fee floor, FOGA_FEE_FLOOR_GWEI): the 15 reference contracts `foga world deploy` added on Sepolia on
 * 2026-11-01 took 111 M gas in all, 1.6 M to 14.6 M each (code deposit costs about 1,500 gas per byte there), so a
 * contract is budgeted at the average with a margin of one half. Checked before anything is sent, so an unfunded
 * deployer is told what it needs instead of failing on the first transaction.
 */
export const DEPLOY_GAS_PER_STEP = 11_000_000n;

export interface DeployOptions {
  worldConfigPath: string;
  rpc?: string;
  outPath?: string;
  resume?: boolean;
  bundlePath?: string;
  gasMultiplier?: number;
  /** Local chains only: deploy even if the configured chainId differs (e.g. a fork). */
  allowChainMismatch?: boolean;
  /** Print nothing but warnings (the quickstart prints its own summary). */
  quiet?: boolean;
  /**
   * ERC-8489 (0.9.0): whether the deployer bootstraps the chain's flows (FOGA's paradigms registered, the market opened)
   * once the registries are deployed. Default true; false leaves the world without a `flows` block, for a maintainer who
   * bootstraps later through a cell's account (`foga flow bootstrap`).
   */
  flows?: boolean;
}

export function loadWorldConfig(path: string): WorldConfig {
  const cfg = readJson<WorldConfig>(path);
  if (cfg.schema !== "foga.world-config/1") throw new Error(`unsupported world config schema in ${path}`);
  return cfg;
}

function newWorldFile(cfg: WorldConfig, bundle: Bundle | null, mode: "deployed" | "attached", deployer: string | null): WorldFile {
  const batch = new Date().toISOString();
  const compact = batch.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return {
    schema: "foga.world/1",
    worldId: `${cfg.network}-${cfg.chainId}-${compact}`,
    name: cfg.name,
    network: cfg.network,
    chainId: cfg.chainId,
    mode,
    bundleHash: bundle?.hash ?? null,
    batch,
    forkSourceBlock: null,
    deployer,
    identity8004: { mode: cfg.identity8004.mode === "stub" ? "stub" : "address", address: "0x0000000000000000000000000000000000000000", note: cfg.identity8004.note },
    params: cfg.params,
    contracts: {},
    wiring: {},
    steps: [],
    notes: [...(cfg.notes ?? [])],
  };
}

/**
 * An attached entry as the world file records it (2.1.3): the address checksummed, and the lock generation it is read
 * under — the config's own `lock` when it declares an older upstream deployment, the bundle's otherwise (bundle/legacy.ts).
 */
export function attachedEntry(c: WorldContract, id: string, bundle: Bundle | null): WorldContract {
  const lock = c.lock ?? (c.bundleKey ? bundle?.lockedAt : undefined);
  return { ...c, address: normalizeAddress(c.address, id), ...(lock ? { lock } : {}) };
}

/** Pure transform for public chains: author the address book from the config, no transactions. */
export function attachWorld(cfg: WorldConfig, bundle: Bundle | null): WorldFile {
  if (cfg.mode !== "attach") throw new Error(`world ${cfg.name} is not an attach-mode config`);
  if (cfg.identity8004.mode !== "address") throw new Error("attach-mode worlds must name the ERC-8004 Identity Registry address");
  const world = newWorldFile(cfg, bundle, "attached", null);
  world.identity8004 = { mode: "official", address: cfg.identity8004.address, note: cfg.identity8004.note };
  for (const [id, c] of Object.entries(cfg.contracts ?? {})) {
    world.contracts[id] = attachedEntry(c, id, bundle);
    world.steps.push({ id, status: "attached", note: c.note });
  }
  world.contracts["identity8004"] = { address: normalizeAddress(cfg.identity8004.address, "identity8004"), ...(cfg.identity8004.implementation ? { implementation: cfg.identity8004.implementation } : {}), note: cfg.identity8004.note ?? "official ERC-8004 Identity Registry" };
  world.identity8004.address = world.contracts["identity8004"].address;
  if (cfg.expectations) {
    world.wiring.expectations = Object.fromEntries(
      Object.entries(cfg.expectations).map(([k, v]) => [k, /^0x[0-9a-fA-F]{40}$/.test(v) ? normalizeAddress(v, k) : v]),
    );
  }
  const kinds = bundle?.extras?.["ard-onchain-framework"]?.kindIds?.kinds;
  if (kinds) world.wiring["8444/kindIds"] = kinds;
  // the ERC-8489 flows the maintainer bootstrapped on that chain, when the config records them
  if (cfg.flows) world.flows = cfg.flows;
  // the ERC-8523 profile the maintainer published on that chain, when the config records it (2.0.1)
  if (cfg.completeness) world.completeness = cfg.completeness;
  return world;
}

/** Accept any casing (upstream records are not all EIP-55) and return the checksummed form. */
export function normalizeAddress(address: string, label: string): string {
  const lower = address.toLowerCase();
  if (!isAddress(lower)) throw new Error(`${label}: bad address ${address}`);
  return getAddress(lower);
}

/** Expand ${ENV_VAR} references in an RPC URL. */
export function resolveRpc(rpc: string): string {
  return rpc.replace(/\$\{([A-Z0-9_]+)\}/g, (_m, name) => {
    const v = process.env[name];
    if (!v) throw new Error(`RPC URL references ${name}, which is not set`);
    return v;
  });
}

export async function deployWorld(opts: DeployOptions): Promise<{ world: WorldFile; path: string }> {
  const root = repoRoot();
  const say = opts.quiet ? { info: (_m: string) => {}, step: (_m: string) => {}, warn: log.warn } : log;
  const cfg = loadWorldConfig(opts.worldConfigPath);
  const bundle = loadBundle(opts.bundlePath);
  const outPath = opts.outPath ?? join(root, "deployments", `${cfg.name}.json`);

  // A world file of a public chain is what its cells read (the worldId keys their stores); a second run never writes a
  // new world over it. It is extended in place with --resume — the plan steps it lacks are deployed or attached, nothing
  // it holds changes — or the run names another file. A local chain's file is rewritten freely (the chain is ephemeral).
  if (exists(outPath) && !opts.resume && cfg.network !== "anvil") {
    throw new Error(`${relative(root, outPath)} exists: a world file of a public chain is extended in place with --resume (what the plan has and the file lacks is deployed or attached; worldId, addresses and wiring stay), or another file is named with --out`);
  }

  // An attach-mode config lists what exists upstream. Plan steps it does not list are deployed from the bundle by
  // the deployer (W): a reference instance upstream never deployed, or one deployed at another revision than the
  // locked source. A config that lists everything needs no RPC and no key.
  const toDeploy = cfg.mode === "attach" ? missingPlanSteps(cfg) : [];
  if (cfg.mode === "attach" && toDeploy.length === 0) {
    const world = attachWorld(cfg, bundle);
    writeJson(outPath, world);
    say.info(`attached world ${world.worldId}: ${Object.keys(world.contracts).length} contracts -> ${relative(root, outPath)}`);
    return { world, path: outPath };
  }

  const rpc = opts.rpc ?? resolveRpc(cfg.rpc);
  const provider = new PinnedProvider(rpc, undefined, { staticNetwork: true, cacheTimeout: -1 });
  provider.pollingInterval = cfg.network === "anvil" ? 250 : 4_000;
  const net = await provider.getNetwork();
  await provider.getBlockNumber(); // seeds the read pin at the head (kernel/provider.ts)
  if (Number(net.chainId) !== cfg.chainId) {
    const msg = `chain id mismatch: rpc reports ${net.chainId}, world config says ${cfg.chainId}`;
    if (!opts.allowChainMismatch) throw new Error(msg + " (pass --allow-chain-mismatch for forks)");
    log.warn(msg);
  }
  const pk = deployerKey(cfg);
  if (!pk) throw new Error(`no deployer key: set ${cfg.deployer?.privateKeyEnv ?? "FOGA_DEPLOYER_PK"}, or FOGA_MNEMONIC / FOGA_MNEMONIC_FILE (the deployer is then W, the phrase's first account)`);
  // NonceManager keeps nonces strictly sequential even when a node mines instantly.
  const wallet = new NonceManager(new Wallet(pk, provider));
  const deployer = await wallet.getAddress();
  const balance = await provider.getBalance(deployer);
  say.info(`world ${cfg.name} on chain ${net.chainId} via ${rpcLabel(rpc)}; deployer ${deployer} (balance ${Number(balance) / 1e18} ETH)`);

  let world: WorldFile;
  let extending: string[] = [];
  if (opts.resume && exists(outPath)) {
    world = readJson<WorldFile>(outPath);
    if (world.schema !== "foga.world/1") throw new Error(`cannot resume ${outPath}: not a world file (foga.world/1)`);
    if (world.chainId !== Number(net.chainId) && !opts.allowChainMismatch) throw new Error(`cannot resume ${outPath}: it belongs to chain ${world.chainId}`);
    if (world.network !== cfg.network || world.name !== cfg.name) throw new Error(`cannot resume ${outPath}: it is the world ${world.name} of ${world.network}, the config is ${cfg.name} of ${cfg.network}`);
    // the steps the file lacks that this build's plan has (and the config does not skip): an in-place extension of a world
    // written by an earlier build; a resume after an interrupted run finds the same list and is told nothing special
    const ctx0 = configOnlyContext(cfg);
    extending = DEPLOY_PLAN.filter((s) => !world.contracts[s.id] && !skippedByConfig(s, ctx0)).map((s) => s.id);
    const held = Object.keys(world.contracts).length;
    // an attach-mode config that gained entries since the file was written: they enter the file as attached, before the
    // plan deploys anything (what the config lists is never deployed), with the expectations the config records for them
    if (cfg.mode === "attach") {
      for (const [id, c] of Object.entries(cfg.contracts ?? {})) {
        if (world.contracts[id]) continue;
        world.contracts[id] = attachedEntry(c, id, bundle);
        world.steps.push({ id, status: "attached", note: c.note });
      }
      for (const [k, v] of Object.entries(cfg.expectations ?? {})) {
        const ex = (world.wiring.expectations ?? {}) as Record<string, string>;
        if (ex[k] === undefined) world.wiring.expectations = { ...ex, [k]: /^0x[0-9a-fA-F]{40}$/.test(v) ? normalizeAddress(v, k) : v };
      }
      if (cfg.flows && !world.flows) world.flows = cfg.flows;
      if (cfg.completeness && !world.completeness) world.completeness = cfg.completeness;
    }
    say.info(`resuming world ${world.worldId} from ${relative(root, outPath)}${extending.length ? `: ${extending.length} plan step(s) the file lacks (${extending.join(", ")}) are added in place; the ${held} contracts it holds, its worldId and its wiring stay` : ""}`);
  } else if (cfg.mode === "attach") {
    world = attachWorld(cfg, bundle);
    world.notes.push(`${toDeploy.length} reference contracts the upstream records do not provide at the locked revision are deployed from the bundle by ${deployer}: ${toDeploy.join(", ")}`);
  } else {
    world = newWorldFile(cfg, bundle, "deployed", deployer);
  }
  world.deployer = deployer;
  world.bundleHash = bundle.hash;
  if (cfg.mode === "attach") say.info(`attach-mode world: ${Object.keys(cfg.contracts ?? {}).length} contracts attached; deploying ${toDeploy.length} from the bundle (${toDeploy.join(", ")})`);

  // What the deployer must hold for the contracts not yet in the world file, before the first one is sent.
  const ctxCfg = configOnlyContext(cfg);
  const remaining = DEPLOY_PLAN.filter((s) => !world.contracts[s.id] && !skippedByConfig(s, ctxCfg)).length;
  if (remaining > 0) {
    const price = await quotePriceOf(provider);
    const need = BigInt(remaining) * DEPLOY_GAS_PER_STEP * price;
    const priced = `${remaining} contracts x ${Number(DEPLOY_GAS_PER_STEP) / 1e6} M gas at ${Number(price) / 1e9} gwei (${price === feeFloor() ? "the fee floor FOGA_FEE_FLOOR_GWEI; the chain quotes less" : "the chain's quote"}) = ${formatEther(need)} ETH`;
    if (balance < need) throw new Error(`deployer ${deployer} holds ${formatEther(balance)} ETH, the deployment is budgeted at ${priced}. Fund it and run again${world.steps.some((s) => s.status === "deployed") ? " with --resume" : ""}.`);
    say.info(`deployment budget: ${priced}; the deployer holds ${formatEther(balance)} ETH`);
  }

  const stepById = new Map(DEPLOY_PLAN.map((s) => [s.id, s]));
  const ctx: PlanContext = {
    config: cfg,
    bundle,
    world,
    deployer,
    addr: (id) => {
      const c = world.contracts[id];
      if (!c) throw new Error(`step ${id} has no address yet (plan order?)`);
      return c.address;
    },
  };
  const gasMultiplier = opts.gasMultiplier ?? 1;

  for (const step of DEPLOY_PLAN) {
    const existing = world.contracts[step.id];
    if (existing && cfg.mode === "attach" && cfg.contracts?.[step.id]) {
      say.step(`${step.id}: attached at ${existing.address}`);
      continue;
    }
    if (existing && (await provider.getCode(existing.address)) !== "0x") {
      say.step(`${step.id}: already at ${existing.address}`);
      continue;
    }
    const skip = step.skip?.(ctx);
    if (skip) {
      if (step.id === "identity8004" && cfg.identity8004.mode === "address") {
        world.contracts[step.id] = { address: cfg.identity8004.address, ...(cfg.identity8004.implementation ? { implementation: cfg.identity8004.implementation } : {}), note: cfg.identity8004.note ?? "existing ERC-8004 Identity Registry" };
        world.identity8004 = { mode: "address", address: cfg.identity8004.address, note: cfg.identity8004.note };
      }
      // a resumed file already carries the skip from the run that recorded it
      if (!world.steps.some((s) => s.id === step.id && s.status === "skipped")) world.steps.push({ id: step.id, status: "skipped", note: skip });
      writeJson(outPath, world);
      say.step(`${step.id}: skipped (${skip})`);
      continue;
    }
    const art = getContract(bundle, step.bundleKey);
    if (!art.deployable) throw new Error(`${step.bundleKey} is not deployable (kind ${art.kind}, abstract ${art.abstract})`);
    const libraries: Record<string, string> = {};
    const linked = linkBytecode(art.bytecode, art.linkReferences, (_src, lib) => {
      const libStep = DEPLOY_PLAN.find((s) => s.bundleKey === `${art.repo}:${lib}`);
      if (!libStep) return undefined;
      const a = world.contracts[libStep.id]?.address;
      if (a) libraries[lib] = a;
      return a;
    });
    const args = step.args(ctx);
    const factory = new ContractFactory(art.abi, linked, wallet);
    const txReq = await factory.getDeployTransaction(...args);
    const estimate = await provider.estimateGas({ ...txReq, from: deployer });
    const gasLimit = BigInt(Math.ceil(Number(estimate) * gasMultiplier));
    const contract = await factory.deploy(...args, { gasLimit });
    const deployTx = contract.deploymentTransaction();
    const receipt = await deployTx!.wait();
    const address = await contract.getAddress();
    const rec: WorldContract = {
      address,
      bundleKey: step.bundleKey,
      txHash: receipt?.hash,
      block: receipt?.blockNumber,
      args: args.map((a) => (typeof a === "bigint" ? a.toString() : a)),
      libraries: Object.keys(libraries).length ? libraries : undefined,
      lock: bundle.lockedAt,
      note: cfg.mode === "attach" ? `deployed by FOGA from the bundle (not provided upstream at the locked revision)${step.note ? "; " + step.note : ""}` : step.note,
    };
    world.contracts[step.id] = rec;
    if (step.id === "identity8004") world.identity8004 = { mode: "stub", address, note: cfg.identity8004.note ?? "local stand-in, not the reference registry" };
    world.steps.push({ id: step.id, status: "deployed", txHash: receipt?.hash });
    writeJson(outPath, world);
    say.step(`${step.id}: ${address} (gas ${receipt?.gasUsed}, block ${receipt?.blockNumber})`);
  }

  for (const wire of WIRE_PLAN) {
    if (world.steps.some((s) => s.id === wire.id && s.status === "wired")) {
      say.step(`${wire.id}: already wired`);
      continue;
    }
    const skip = wire.skip?.(ctx);
    if (skip) {
      if (!world.steps.some((s) => s.id === wire.id && s.status === "skipped")) world.steps.push({ id: wire.id, status: "skipped", note: skip });
      continue;
    }
    const hashes: string[] = [];
    for (const call of wire.calls(ctx)) {
      const target = world.contracts[call.stepId];
      const step = stepById.get(call.stepId);
      if (!target || !step) throw new Error(`wiring ${wire.id}: unknown step ${call.stepId}`);
      // the target as the world reads it: a contract an earlier build attached keeps the ABI of its generation; a proxy is
      // called with the ABI the call names
      const art = call.as ? getContract(bundle, call.as) : (artifactAt(bundle, target.bundleKey ?? step.bundleKey, target.lock) ?? getContract(bundle, step.bundleKey));
      const c = new Contract(target.address, art.abi, wallet);
      const tx = await c.getFunction(call.fn)(...call.args);
      const receipt = await tx.wait();
      hashes.push(receipt.hash);
      say.step(`${wire.id}: ${call.fn}(${call.note ?? ""}) in ${receipt.hash}`);
    }
    world.wiring[wire.id] = { txHashes: hashes };
    world.steps.push({ id: wire.id, status: "wired", txHash: hashes[hashes.length - 1] });
    // 3.2.0: the proxy names the implementation it now delegates to
    if (wire.id === "8004/upgradeReputation") {
      const impl = world.contracts["8004/ReputationRegistryUpgradeable"];
      world.contracts["reputation8004"].implementation = { address: impl.address, bundleKey: impl.bundleKey! };
    }
    writeJson(outPath, world);
  }

  const kinds = bundle.extras["ard-onchain-framework"]?.kindIds?.kinds;
  if (kinds) world.wiring["8444/kindIds"] = kinds;
  const added = extending.filter((id) => world.steps.some((s) => s.id === id && (s.status === "deployed" || s.status === "attached")));
  if (added.length) world.notes.push(`extended in place on ${new Date().toISOString()} by foga ${version}: ${added.join(", ")} added; nothing that was in the file changed`);
  writeJson(outPath, world);

  // ERC-8489 (0.9.0): the maintainer's bootstrap — FOGA's paradigms registered in the family `foga`, the market channel
  // opened — by the deployer, on a world that has the registries and no flows recorded yet (an attach-mode config that
  // carries the chain's flows keeps them; a resumed run completes what is missing; --no-flows leaves it to `foga flow bootstrap`)
  if (opts.flows === false && worldHasFlowContracts(world) && !world.flows?.market) {
    say.step("8489/flows: not bootstrapped (--no-flows); a maintainer registers the paradigms and opens the market later with foga flow bootstrap");
  } else if (worldHasFlowContracts(world) && !world.flows?.market) {
    const flows = await bootstrapFlowsAsSigner({ worldFile: world, bundle, provider, signer: wallet, say: (l) => say.step(`8489/flows: ${l}`) });
    world.flows = flows;
    world.steps.push({ id: "8489/flows", status: "wired", txHash: flows.market?.txHash, note: `paradigms ${Object.keys(flows.paradigms).join(", ")}; market ${flows.market?.channelId ?? "none"}` });
    writeJson(outPath, world);
  }
  say.info(`world ${world.worldId}: ${Object.keys(world.contracts).length} contracts -> ${relative(root, outPath)}`);
  return { world, path: outPath };
}

/**
 * The deployer's key: the configured variable (FOGA_DEPLOYER_PK), else W as the genesis will see it (FOGA_KEY_W, or
 * account 0 of the phrase in the environment), else the config's default. The genesis binds the escrow this deploys
 * as W, so the deployer is W unless the variable says otherwise.
 */
export function deployerKey(cfg: WorldConfig): string | undefined {
  const fromEnv = cfg.deployer?.privateKeyEnv ? process.env[cfg.deployer.privateKeyEnv] : process.env.FOGA_DEPLOYER_PK;
  if (fromEnv) return fromEnv;
  if (cfg.network !== "anvil") {
    // on anvil the genesis derives W from anvil's phrase, so a phrase in the environment must not move the deployer
    if (process.env.FOGA_KEY_W) return process.env.FOGA_KEY_W;
    const phrase = envMnemonic();
    if (phrase) return mnemonicKeys(phrase).W;
  }
  return cfg.deployer?.defaultPrivateKey;
}

/** A plan context that knows the config alone: what a `skip` can decide before anything is deployed (the rest throws). */
function configOnlyContext(cfg: WorldConfig): PlanContext {
  const notYet = (what: string) => {
    throw new Error(`${what} is not known before the deployment`);
  };
  return {
    config: cfg,
    get bundle(): Bundle {
      return notYet("the bundle");
    },
    get world(): WorldFile {
      return notYet("the world");
    },
    deployer: "",
    addr: (id) => notYet(`the address of ${id}`),
  };
}

/** Whether the config alone makes a step skip (an attached identity registry, a library linked upstream); a skip that needs the world is "not decided", so false. */
function skippedByConfig(step: { skip?: (ctx: PlanContext) => string | null }, ctx: PlanContext): boolean {
  try {
    return Boolean(step.skip?.(ctx));
  } catch {
    return false;
  }
}

/** Plan steps an attach-mode config does not list and does not skip: what `foga world deploy` adds from the bundle. */
export function missingPlanSteps(cfg: WorldConfig): string[] {
  const listed = cfg.contracts ?? {};
  const ctx = configOnlyContext(cfg);
  return DEPLOY_PLAN.filter((s) => !listed[s.id] && !skippedByConfig(s, ctx)).map((s) => s.id);
}
