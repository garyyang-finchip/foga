import { join } from "node:path";
import { ZeroHash, getAddress, parseEther, type Interface } from "ethers";
import { AID, type AIDDocument } from "../core/aid.js";
import { agentDescriptor, kindId, skillDescriptor, taskDescriptor } from "../core/ard.js";
import { Enforcement, FOGA_CELL_SPEC_SALT_NAME, Rights, accountSubjectKey, cellEnforcement, cellProfile, fogaCellSpecification, oneClause, requirementIdOf, scopeKeyOf } from "../core/asf.js";
import { accountRef, dataUri, dataUriJcs, keccakJcs, sha256Hex } from "../core/canonical.js";
import { accountSubject, fogaAttestedSchemeDescriptor, fogaPredicateSchemeDescriptor, fogaProvedSchemeDescriptor } from "../core/kya.js";
import { buildSkillPackage, readSkillDir, type SkillPackage } from "../core/pack/skillpack.js";
import { hashlock, nativeTerms } from "../core/tenders.js";
import { cellUnitDefinition, skillUnitDefinition } from "../core/units.js";
import { councilDescriptor, councilPolicySpec } from "../core/acdf.js";
import { escrowBindingInput, serviceDescriptor, servicePolicySpec, type ServiceTiming } from "../core/adrf.js";
import { Cell } from "../kernel/cell.js";
import { Kernel } from "../kernel/kernel.js";
import { EPOCH_GRACE, EPOCH_LENGTH, PREDICATE_VALIDITY, attestorKeyFrom, predicateAvailability, proverLibsAvailable, sourceKeyFrom, zk, zkAvailability } from "./zk.js";
import { CELLS, operatorRole, ownerRole, roleKeys, type CellName, type Role } from "./roles.js";
import { CELL_CAPITAL, fundRoles, operatorGasFloor } from "./funding.js";
import { CELL_GROUPS, operatorScope } from "./operator-scope.js";
import { runProbe, type ProbeInput } from "./probe.js";
import { runProbeIsolated, verifiedPackage } from "./skill-runner.js";
import { CELL_SOURCE } from "../core/paradigms.js";
import { ROLES, outcomeName } from "../core/aifp.js";
import { admitGenesisCell, anchorGenesisObject, cycleGenesisCell, enrollGenesisCell, genesisLayerDocuments, marketOf, openGenesisChannel } from "./twelve.js";

export const STEPS = ["T0", "T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T10", "T11", "T12", "T13", "T14", "T15"] as const;
export type StepName = (typeof STEPS)[number];

/** Bumped whenever the operation keys or their inputs change; a store written by another version is refused. */
export const SCENARIO_VERSION = "13";

export type ZkMode = "auto" | "require" | "skip";

export interface GenesisConfig {
  worldPath: string;
  rpc: string;
  bundlePath?: string;
  storePath: string;
  skillsDir: string;
  fixturesDir: string;
  /** The credential-pattern ZK path: run when the prover is available (auto), insist on it (require), or leave it out (skip). */
  zk: ZkMode;
  crashBeforeBroadcast?: string;
  crashAfterBroadcast?: string;
  log: (line: string) => void;
}

/**
 * Windows and margins of the deliberations. On a local chain they are realistic and the clock is moved past them;
 * on any other chain they are short enough to wait for (about fifty minutes of waiting over T5-T7 in all), while
 * keeping the relations the registries enforce: the service policy's decision window holds the council's whole
 * procedure (2 x window + appeal), and a call's dispute period outlasts the service track plus its enactment margin.
 */
export interface Timing {
  councilWindow: number;
  appealWindow: number;
  governanceWindow: number;
  margin: number;
  judgmentWindow: number;
  noDecisionJudgmentWindow: number;
  /** The service-call dispute policy (T6): its decision window must hold the council's whole procedure. */
  service: ServiceTiming;
  /** T12 (3.0.0): the recruitment round's windows, the blind round's deadlines, the ledger's period, the task's judgment window. */
  t12: { assentWindow: number; deliverWindow: number; cureWindow: number; commitWindow: number; revealWindow: number; ledgerPeriod: number; judgmentWindow: number };
}

export const LOCAL_TIMING: Timing = {
  councilWindow: 86_400,
  appealWindow: 3_600,
  governanceWindow: 86_400,
  margin: 3_600,
  judgmentWindow: 7 * 86_400,
  noDecisionJudgmentWindow: 3 * 86_400,
  service: { filingWindow: 7 * 86_400, evidenceWindow: 86_400, decisionWindow: 3 * 86_400, reviewWindow: 86_400, enactmentMargin: 86_400, disputePeriod: 10 * 86_400 },
  t12: { assentWindow: 86_400, deliverWindow: 2 * 86_400, cureWindow: 86_400, commitWindow: 3_600, revealWindow: 3_600, ledgerPeriod: 86_400, judgmentWindow: 7 * 86_400 },
};
export const PUBLIC_TIMING: Timing = {
  councilWindow: 180,
  appealWindow: 60,
  governanceWindow: 180,
  margin: 60,
  judgmentWindow: 900,
  noDecisionJudgmentWindow: 600,
  service: { filingWindow: 1_800, evidenceWindow: 180, decisionWindow: 600, reviewWindow: 120, enactmentMargin: 120, disputePeriod: 1_800 },
  t12: { assentWindow: 600, deliverWindow: 1_200, cureWindow: 300, commitWindow: 180, revealWindow: 180, ledgerPeriod: 1_800, judgmentWindow: 900 },
};

/** The liveness window the cells shorten to in T7 so that STALE is reached by waiting, on every chain (seconds). */
export const LIVENESS_DEMO_WINDOW = 120;

export interface CheckResult {
  step: StepName;
  name: string;
  pass: boolean;
  detail: string;
}

const ZERO32 = "0x" + "00".repeat(32);
const SKILL_NAMES = ["foga-probe", "finch-extract-verify"] as const;

/**
 * The genesis scenario (design memo, section 4), T0 to T3 in this phase. Every chain write is a keyed operation,
 * every value a later step needs is a fact, every post-condition of the memo is a check that re-runs on resume.
 */
export class Genesis {
  readonly checks: CheckResult[] = [];
  readonly cells = new Map<CellName, Cell>();
  readonly timing: Timing;

  private constructor(
    readonly kernel: Kernel,
    readonly cfg: GenesisConfig,
  ) {
    this.timing = kernel.isLocalChain ? LOCAL_TIMING : PUBLIC_TIMING;
  }

  static async open(cfg: GenesisConfig): Promise<Genesis> {
    // The keys are decided by the world file, so load it first through a throw-away World handle.
    const { World } = await import("../core/world.js");
    const w = World.load(cfg.worldPath, cfg.rpc, cfg.bundlePath);
    const keys = roleKeys(w.file);
    w.provider.destroy();
    const kernel = await Kernel.open({
      worldPath: cfg.worldPath,
      rpc: cfg.rpc,
      bundlePath: cfg.bundlePath,
      storePath: cfg.storePath,
      keys,
      crashBeforeBroadcast: cfg.crashBeforeBroadcast,
      crashAfterBroadcast: cfg.crashAfterBroadcast,
      // The genesis is a script that resumes: an operation that failed on a transient condition (an estimate made
      // against a lagging node, say) is sent anew when the run is resumed. That is the script's explicit choice;
      // the kernel's default answers a failed key with its failure (docs/kernel.md).
      retryFailed: true,
      log: cfg.log,
    });
    // The genesis exercises the revisions the bundle locks. A world written before 2.1.3 keeps contracts of earlier
    // revisions (read with artifacts/legacy.json); the node runs on it, the genesis does not (docs/version-lock.md,
    // "Two revisions in one program").
    const legacy = Object.keys(kernel.world.file.contracts).filter((id) => kernel.world.isLegacy(id));
    if (legacy.length) {
      kernel.close();
      const g = kernel.world.legacyOf(legacy[0])!;
      throw new Error(`world ${kernel.world.file.worldId} holds ${legacy.length} contract(s) of revisions earlier than this build's (written under the ${g.lock} lock, FOGA ${g.foga}): ${legacy.join(", ")}. The genesis exercises the current revisions: run it on a world deployed or attached with this build; the node keeps running on this one.`);
    }
    const have = kernel.store.getMeta("scenarioVersion");
    if (have && have !== SCENARIO_VERSION) {
      kernel.close();
      throw new Error(`operation store ${cfg.storePath} was written by scenario version ${have}; this build runs version ${SCENARIO_VERSION}. Start from a fresh store (delete it or pass --store).`);
    }
    if (!have) kernel.store.setMeta("scenarioVersion", SCENARIO_VERSION);
    return new Genesis(kernel, cfg);
  }

  close(): void {
    this.kernel.close();
    this.kernel.world.provider.destroy();
  }

  get world() {
    return this.kernel.world;
  }

  get chainId(): number {
    return this.kernel.chainId;
  }

  log(line: string): void {
    this.cfg.log(line);
  }

  /**
   * Record a check. `until` names operations of later steps that change the state the check is about; when one of
   * them is already confirmed in the store (a replayed or resumed run), the check cannot be remade and is recorded
   * as skipped with the reason, never as passed or failed.
   */
  check(step: StepName, name: string, pass: boolean, detail: string, until?: string | string[]): void {
    const keys = typeof until === "string" ? [until] : (until ?? []);
    const superseded = keys.find((k) => this.kernel.store.get(k)?.status === "confirmed");
    if (superseded) return this.skipped(step, name, `replayed run: the state was changed later by ${superseded}`);
    this.checks.push({ step, name, pass, detail });
    this.log(`  ${pass ? "ok  " : "FAIL"} ${step} ${name}: ${detail}`);
  }

  /** A check that could not be made on this machine; recorded as passed with the reason, never silently dropped. */
  skipped(step: StepName, name: string, reason: string): void {
    this.checks.push({ step, name, pass: true, detail: `skipped: ${reason}` });
    this.log(`  skip ${step} ${name}: ${reason}`);
  }
  /**
   * A check the world cannot carry because two of its locked contracts do not recognize each other (3.0.0: the ERC-8444
   * task adapter and the ERC-8414 tender interface id): a known incompatibility, said as such — neither passed nor
   * "not tested" — with what was skipped because of it. The doctor counts it apart from the effective and the skipped checks.
   */
  knownIncompatible(step: StepName, name: string, reason: string): void {
    this.checks.push({ step, name, pass: true, detail: `known incompatibility: ${reason}` });
  }


  selector(iface: Interface, fn: string): string {
    const f = iface.getFunction(fn);
    if (!f) throw new Error(`no function ${fn}`);
    return f.selector;
  }

  // ------------------------------------------------------------------------------------------------ driver

  async run(until: StepName): Promise<void> {
    const stop = STEPS.indexOf(until);
    for (const step of STEPS.slice(0, stop + 1)) {
      this.log(`${step}: start`);
      await fundRoles(this.kernel, step, (line) => this.log(line));
      if (step === "T0") await this.t0();
      if (step === "T1") await this.t1();
      if (step === "T2") await this.t2();
      if (step === "T3") await this.t3();
      if (step === "T4") await (await import("./t4.js")).t4(this);
      if (step === "T5") await (await import("./t5.js")).t5(this);
      if (step === "T6") await (await import("./t6.js")).t6(this);
      if (step === "T7") await (await import("./t7.js")).t7(this);
      if (step === "T8") await (await import("./t8.js")).t8(this);
      if (step === "T9") await (await import("./t9.js")).t9(this);
      if (step === "T10") await (await import("./t10.js")).t10(this);
      if (step === "T11") await (await import("./t11.js")).t11(this);
      if (step === "T12") await (await import("./t12.js")).t12(this);
      if (step === "T13") await (await import("./t13.js")).t13(this);
      if (step === "T14") await (await import("./t14.js")).t14(this);
      if (step === "T15") await (await import("./t15.js")).t15(this);
      this.kernel.setFact(`step.${step}.done`, true);
      this.log(`${step}: done`);
    }
  }

  // ------------------------------------------------------------------------------------------------ T0 world

  /** T0: the world exists (deployed by `foga world deploy`); W registers what the cells will adopt. */
  async t0(): Promise<void> {
    const k = this.kernel;
    const W = "W";

    // KYA scheme S_att: attested, ordered levels 0..3, account subjects.
    const attDescriptor = fogaAttestedSchemeDescriptor();
    const attInput = k.kya.attestedSchemeInput(attDescriptor);
    const att = await k.call("T0.kya.S_att.register", W, k.kya.schemeRegistryAddress, k.kya.schemes().interface, "registerScheme", [attInput]);
    const sAtt = k.kya.schemeIdFromReceipt(att.receipt);
    k.setFact("T0.kya.S_att", { schemeId: sAtt, schemeHash: attInput.schemeHash, levelMask: attInput.levelMask.toString() });

    // The credential-pattern ZK path: FOGA's own issuer set (one attestor key held by W) and its own instance of
    // the upstream Groth16 adapter pinned to that set; S_cred admits proofs through it. Decided once per store.
    const zkMode = await k.memo<"on" | "off">("T0.zk", async () => {
      if (this.cfg.zk === "skip") return "off";
      const a = zkAvailability();
      if (a.ok) return "on";
      if (this.cfg.zk === "require") throw new Error(`the ZK path was required but is not available:\n  ${a.missing.join("\n  ")}`);
      this.log(`  zk: proving material not available, the credential-pattern path is left out of this store (${a.missing.join("; ")})`);
      return "off";
    });
    let credVerifier = this.world.address("8419/Groth16KYAVerifierAdapter");
    if (zkMode === "on") {
      const attestor = attestorKeyFrom(k.signer(W).privateKey, "W");
      const set = await k.memo("T0.kya.issuerSet", async () => {
        const r = await zk.issuerSet([attestor]);
        return { root: r.root, attestors: r.attestors };
      });
      const adapter = await k.deploy("T0.kya.adapter.deploy", W, "kya-standard:Groth16KYAVerifierAdapter", [this.world.address("8419/Groth16Verifier"), set.root, EPOCH_LENGTH, EPOCH_GRACE]);
      k.setFact("T0.kya.adapter", adapter.address);
      this.world.attach("foga/Groth16KYAVerifierAdapter", adapter.address, "kya-standard:Groth16KYAVerifierAdapter");
      credVerifier = adapter.address;
      const pinned: string = await this.world.contract("foga/Groth16KYAVerifierAdapter").requiredIssuerSetRoot();
      this.check("T0", "zk.adapter", pinned === set.root, `FOGA's Groth16 adapter ${adapter.address} pins issuer set root ${set.root.slice(0, 10)}…`);
    }
    const credDescriptor = fogaProvedSchemeDescriptor();
    const credInput = k.kya.provedSchemeInput(credDescriptor, credVerifier);
    const cred = await k.call("T0.kya.S_cred.register", W, k.kya.schemeRegistryAddress, k.kya.schemes().interface, "registerScheme", [credInput]);
    const sCred = k.kya.schemeIdFromReceipt(cred.receipt);
    k.setFact("T0.kya.S_cred", { schemeId: sCred, schemeHash: credInput.schemeHash, verifier: credInput.verifier });

    // The predicate-pattern ZK path: FOGA's own circuit (kya-predicate-count-v1), its generated Groth16 verifier
    // and its adapter, pinned to a source set holding one source key (held by W: the node that indexes task
    // completions and signs records of them). The scheme is registered on every machine; the proof (T3) needs the
    // proving material built by prover/build-predicate.mjs. Decided once per store.
    const predMode = await k.memo<"on" | "off">("T0.zk.predicate", async () => {
      if (this.cfg.zk === "skip") return "off";
      const a = predicateAvailability();
      if (a.ok) return "on";
      if (this.cfg.zk === "require") throw new Error(`the predicate ZK path was required but is not available:\n  ${a.missing.join("\n  ")}`);
      this.log(`  zk: predicate proving material not available, the predicate proof is left out of this store (${a.missing.join("; ")})`);
      return "off";
    });
    const sourceSet = await k.memo<{ root: string; sources: { pub: [string, string]; leaf: string }[]; pinned: boolean }>("T0.kya.sourceSet", async () => {
      if (!proverLibsAvailable()) {
        this.log("  zk: the proving libraries are not installed, so no source set root can be computed; the predicate adapter is deployed unpinned");
        return { root: ZeroHash, sources: [], pinned: false };
      }
      const r = await zk.sourceSet([sourceKeyFrom(k.signer(W).privateKey, "completions")]);
      return { root: r.root, sources: r.attestors, pinned: true };
    });
    const groth16Pred = await k.deploy("T0.kya.predicate.verifier.deploy", W, "foga:Groth16PredicateVerifier", []);
    this.world.attach("foga/Groth16PredicateVerifier", groth16Pred.address, "foga:Groth16PredicateVerifier");
    const predAdapter = await k.deploy("T0.kya.predicate.adapter.deploy", W, "foga:Groth16PredicateKYAVerifierAdapter", [groth16Pred.address, sourceSet.root, EPOCH_LENGTH, EPOCH_GRACE, PREDICATE_VALIDITY]);
    this.world.attach("foga/Groth16PredicateKYAVerifierAdapter", predAdapter.address, "foga:Groth16PredicateKYAVerifierAdapter");
    const predInput = k.kya.provedSchemeInput(fogaPredicateSchemeDescriptor(), predAdapter.address);
    const pred = await k.call("T0.kya.S_pred.register", W, k.kya.schemeRegistryAddress, k.kya.schemes().interface, "registerScheme", [predInput]);
    const sPred = k.kya.schemeIdFromReceipt(pred.receipt);
    k.setFact("T0.kya.S_pred", { schemeId: sPred, schemeHash: predInput.schemeHash, verifier: predAdapter.address, groth16: groth16Pred.address, sourceSetRoot: sourceSet.root, pinned: sourceSet.pinned, zk: predMode });

    // The ASF specification of a FOGA cell: version 1 (the account's gates) registered, version 2 (FOGA-Cell-v2, the
    // runtime's duties over the twelve covenants), version 3 (FOGA-Cell-v3, 2.1.0: the seventeen covenants), version 4
    // (FOGA-Cell-v4, 3.0.0: the twenty), version 5 (FOGA-Cell-v5, 3.2.0: the twenty-one, ERC-8458's clause conditional)
    // and version 6 (FOGA-Cell-v6, 4.0.0: the twenty-three) published under it in order; the cells of this genesis bind to version 6.
    const specV1 = fogaCellSpecification(1);
    const specV2 = fogaCellSpecification(2);
    const specV3 = fogaCellSpecification(3);
    const specV4 = fogaCellSpecification(4);
    const specV5 = fogaCellSpecification(5);
    const spec = fogaCellSpecification(6);
    const salt = keccakJcs({ spec: FOGA_CELL_SPEC_SALT_NAME });
    const commitmentV1 = k.asf.specificationCommitment(specV1);
    const commitmentV2 = k.asf.specificationCommitment(specV2);
    const commitmentV3 = k.asf.specificationCommitment(specV3);
    const commitmentV4 = k.asf.specificationCommitment(specV4);
    const commitmentV5 = k.asf.specificationCommitment(specV5);
    const commitment = k.asf.specificationCommitment(spec);
    const reg = await k.call("T0.asf.spec.register", W, k.asf.specRegistryAddress, k.asf.specs().interface, "registerSpecification", [salt, commitmentV1.contentHash, commitmentV1.locator, []]);
    const specId = k.asf.specIdFromReceipt(reg.receipt);
    await k.call("T0.asf.spec.publish2", W, k.asf.specRegistryAddress, k.asf.specs().interface, "publishVersion", [specId, commitmentV2.contentHash, commitmentV2.locator, []]);
    await k.call("T0.asf.spec.publish3", W, k.asf.specRegistryAddress, k.asf.specs().interface, "publishVersion", [specId, commitmentV3.contentHash, commitmentV3.locator, []]);
    await k.call("T0.asf.spec.publish4", W, k.asf.specRegistryAddress, k.asf.specs().interface, "publishVersion", [specId, commitmentV4.contentHash, commitmentV4.locator, []]);
    await k.call("T0.asf.spec.publish5", W, k.asf.specRegistryAddress, k.asf.specs().interface, "publishVersion", [specId, commitmentV5.contentHash, commitmentV5.locator, []]);
    const pub6 = await k.call("T0.asf.spec.publish6", W, k.asf.specRegistryAddress, k.asf.specs().interface, "publishVersion", [specId, commitment.contentHash, commitment.locator, []]);
    k.setFact("T0.asf.spec", { specId, version: 6, contentHash: commitment.contentHash, salt, v1ContentHash: commitmentV1.contentHash, v2ContentHash: commitmentV2.contentHash, v3ContentHash: commitmentV3.contentHash, v4ContentHash: commitmentV4.contentHash, v5ContentHash: commitmentV5.contentHash, publishTx: pub6.txHash });

    // The ACDF policy FOGA-Council (judges J1-J3, two approvals decide) and FOGA's instance of the upstream
    // ACDFTaskTenderAdapter bound to it: the judged acceptance authority of T5.
    const judges = ["J1", "J2", "J3"].map((j) => k.address(j));
    const descriptor = councilDescriptor({ judges, k: 2, window: this.timing.councilWindow, appealWindow: this.timing.appealWindow });
    const policy = councilPolicySpec({ judges, k: 2, window: this.timing.councilWindow, appealWindow: this.timing.appealWindow, updateAuthority: k.address(W), descriptor });
    const pol = await k.call("T0.acdf.policy.register", W, k.acdf.policyRegistryAddress, k.acdf.policies().interface, "registerPolicy", [policy]);
    const policyId = k.acdf.policyIdFromReceipt(pol.receipt);
    k.setFact("T0.acdf.policy", { policyId, judges, k: 2, window: this.timing.councilWindow, appealWindow: this.timing.appealWindow, maxTotalDuration: policy.maxTotalDuration, descriptorHash: policy.descriptorHash });
    const tenderAdapter = await k.deploy("T0.acdf.tenderAdapter.deploy", W, "acd-framework:ACDFTaskTenderAdapter", [k.acdf.registryAddress, k.tenders.address, policyId, this.timing.margin]);
    k.setFact("T0.acdf.tenderAdapter", tenderAdapter.address);
    this.world.attach("foga/ACDFTaskTenderAdapter", tenderAdapter.address, "acd-framework:ACDFTaskTenderAdapter");

    // The ADRF policy FOGA-Service-v1 (judgment tier = FOGA-Council through the bridge) and the world's service
    // escrow bound to it by its admin, W: the dispute path of T6 exists before any call is opened.
    const escrowAdmin: string = await k.adrf.escrow().admin();
    if (getAddress(escrowAdmin) !== getAddress(k.address(W))) throw new Error(`the world's ADRFServiceEscrow ${k.adrf.escrowAddress} is administered by ${escrowAdmin}, not by W ${k.address(W)}: the escrow must be deployed by W for the genesis to bind it (deploy the world with W's key: FOGA_MNEMONIC makes W the deployer, or set FOGA_DEPLOYER_PK to W's key)`);
    const serviceParams = { escrow: k.adrf.escrowAddress, versionVerifier: k.adrf.versionVerifierAddress, bridge: k.adrf.bridgeAddress, councilPolicyId: policyId, timing: this.timing.service };
    const servicePolicy = servicePolicySpec({ ...serviceParams, updateAuthority: k.address(W), descriptor: serviceDescriptor(serviceParams) });
    const spol = await k.call("T0.adrf.policy.register", W, k.adrf.policyRegistryAddress, k.adrf.policies().interface, "registerPolicy", [servicePolicy]);
    const servicePolicyId = k.adrf.policyIdFromReceipt(spol.receipt);
    const bindingTerms = { kind: "binding-terms", escrow: k.adrf.escrowAddress.toLowerCase(), policy: "FOGA-Service-v1", funds: "the escrow enacts a refund only out of the settlement it holds for the disputed call", thirdParties: "none" };
    const bindInput = escrowBindingInput(servicePolicyId, keccakJcs(bindingTerms));
    const bound = await k.call("T0.adrf.escrow.bind", W, k.adrf.escrowAddress, k.adrf.escrow().interface, "bindTo", [bindInput]);
    const bindingId = k.adrf.bindingIdFromReceipt(bound.receipt);
    k.setFact("T0.adrf", { policyId: servicePolicyId, bindingId, escrow: k.adrf.escrowAddress, maxTotalDuration: servicePolicy.track.maxTotalDuration, timing: this.timing.service, descriptorHash: servicePolicy.descriptorHash, bindingTermsHash: bindInput.termsHash });

    k.evidence("T0", "registrations", {
      W: k.address(W),
      schemes: { S_att: sAtt, S_cred: sCred, S_credVerifier: credVerifier, zk: zkMode, S_pred: sPred, S_predVerifier: predAdapter.address, S_predGroth16: groth16Pred.address, sourceSetRoot: sourceSet.root, zkPredicate: predMode },
      specification: { specId, version: 6, contentHash: commitment.contentHash, locatorBytes: commitment.locator.length, v1ContentHash: commitmentV1.contentHash, v2ContentHash: commitmentV2.contentHash, v3ContentHash: commitmentV3.contentHash, v4ContentHash: commitmentV4.contentHash, v5ContentHash: commitmentV5.contentHash },
      council: { policyId, judges, k: 2, window: this.timing.councilWindow, appealWindow: this.timing.appealWindow, tenderAdapter: tenderAdapter.address, margin: this.timing.margin },
      service: { policyId: servicePolicyId, bindingId, escrow: k.adrf.escrowAddress, versionVerifier: k.adrf.versionVerifierAddress, bridge: k.adrf.bridgeAddress, timing: this.timing.service, maxTotalDuration: servicePolicy.track.maxTotalDuration },
      txs: { S_att: att.txHash, S_cred: cred.txHash, S_pred: pred.txHash, spec: reg.txHash, policy: pol.txHash, servicePolicy: spol.txHash, escrowBind: bound.txHash },
    });

    // checks
    const got1 = await k.asf.versionOf(specId, 1);
    this.check("T0", "spec.pinned", got1.contentHash === commitmentV1.contentHash, `versionOf(${specId.slice(0, 10)}…, 1).contentHash matches keccak(JCS(FOGA-Cell-v1))`);
    const got2 = await k.asf.versionOf(specId, 2);
    this.check("T0", "spec.v2.published", got2.contentHash === commitmentV2.contentHash, `versionOf(${specId.slice(0, 10)}…, 2).contentHash matches keccak(JCS(FOGA-Cell-v2))`);
    const got3 = await k.asf.versionOf(specId, 3);
    this.check("T0", "spec.v3.published", got3.contentHash === commitmentV3.contentHash, `versionOf(${specId.slice(0, 10)}…, 3).contentHash matches keccak(JCS(FOGA-Cell-v3))`);
    const got4 = await k.asf.versionOf(specId, 4);
    this.check("T0", "spec.v4.published", got4.contentHash === commitmentV4.contentHash, `versionOf(${specId.slice(0, 10)}…, 4).contentHash matches keccak(JCS(FOGA-Cell-v4))`);
    const got5 = await k.asf.versionOf(specId, 5);
    this.check("T0", "spec.v5.published", got5.contentHash === commitmentV5.contentHash, `versionOf(${specId.slice(0, 10)}…, 5).contentHash matches keccak(JCS(FOGA-Cell-v5))`);
    const got6 = await k.asf.versionOf(specId, 6);
    this.check("T0", "spec.v6.published", got6.contentHash === commitment.contentHash && Number(await k.asf.specs().latestVersion(specId)) === 6, `versionOf(${specId.slice(0, 10)}…, 6).contentHash matches keccak(JCS(FOGA-Cell-v6)); latestVersion 6 — the cells of this genesis bind to it`);
    // the eleventh and twelfth covenants (1.0.0): the world carries the meditation registry and the flows the deployer bootstrapped
    if (k.flows.available) {
      const { cellSourceParadigm, marketOf } = await import("./twelve.js");
      const sourceId = cellSourceParadigm(this);
      const registered = await k.flows.paradigmExists(sourceId);
      const market = marketOf(this);
      const marketRec = market ? await k.flows.channel(market).catch(() => null) : null;
      this.check("T0", "flows.bootstrapped", registered && Boolean(marketRec) && marketRec!.stateName === "Active", `${CELL_SOURCE} ${sourceId.slice(0, 10)}… registered: ${registered}; the default market ${market ? `${market.slice(0, 10)}… ${marketRec?.stateName ?? "unreadable"} (authority ${marketRec?.authority ?? "?"})` : "none in the world file"}`);
      k.setFact("T0.flows", { cellSource: sourceId, market, authority: marketRec?.authority ?? null });
    } else this.skipped("T0", "flows.bootstrapped", "the world has no ERC-8489 registries");
    this.check("T0", "meditation.registry", k.world.has("8490/AgentMeditationRegistry"), k.world.has("8490/AgentMeditationRegistry") ? `${k.meditation.address} (CLOCK_MODE ${await k.meditation.registry().CLOCK_MODE()})` : "the world has no ERC-8490 registry");
    const schemeOk = await k.kya.schemes().schemeExists(sAtt);
    this.check("T0", "scheme.S_att", Boolean(schemeOk), `S_att ${sAtt.slice(0, 10)}… exists`);
    const credOk = await k.kya.schemes().schemeExists(sCred);
    this.check("T0", "scheme.S_cred", Boolean(credOk), `S_cred ${sCred.slice(0, 10)}… exists (verifier ${credVerifier})`);
    const predOk = await k.kya.schemes().schemeExists(sPred);
    const pinnedRoot: string = await this.world.contract("foga/Groth16PredicateKYAVerifierAdapter").requiredSourceSetRoot();
    this.check("T0", "scheme.S_pred", Boolean(predOk) && pinnedRoot === sourceSet.root, `S_pred ${sPred.slice(0, 10)}… exists; FOGA's predicate adapter ${predAdapter.address} over verifier ${groth16Pred.address} pins source set root ${sourceSet.root.slice(0, 10)}…${sourceSet.pinned ? "" : " (unpinned: no proving libraries)"}`);
    const policyOk = await k.acdf.policies().policyExists(policyId);
    this.check("T0", "council.policy", Boolean(policyOk), `FOGA-Council ${policyId.slice(0, 10)}… registered: ${judges.length} judges, k = 2, window ${this.timing.councilWindow} s`);
    const adapterPolicy: string = await this.world.contract("foga/ACDFTaskTenderAdapter").policyId();
    const judged = !(await this.world.contract("foga/ACDFTaskTenderAdapter").supportsInterface("0x9977db15"));
    this.check("T0", "council.tenderAdapter", adapterPolicy === policyId && judged, `ACDFTaskTenderAdapter ${tenderAdapter.address} bound to the policy; does not declare ITaskVerifier (judged authority)`);
    const servicePolicyOk = await k.adrf.policies().policyExists(servicePolicyId);
    const binding = await k.adrf.registry().getBinding(bindingId);
    const escrowBindingId: string = await k.adrf.escrow().bindingId();
    this.check("T0", "service.policy", Boolean(servicePolicyOk) && getAddress(binding.source) === getAddress(k.adrf.escrowAddress) && binding.policyId === servicePolicyId && escrowBindingId === bindingId, `FOGA-Service-v1 ${servicePolicyId.slice(0, 10)}… registered (decision window ${this.timing.service.decisionWindow} s holds the council's ${policy.maxTotalDuration} s); the escrow ${k.adrf.escrowAddress} is bound to it (binding ${bindingId.slice(0, 10)}…, refund authorized)`);
    // ERC-8523 (2.0.1): W publishes the program's profile, the world's profile every genesis cell states itself under; the profile
    // is verified the way a reader verifies it — content, the whole requirements array, its order and dependencies, the id
    if (k.completeness.available) {
      const { publishGenesisProfile } = await import("./accf.js");
      const { verifyProfileWith } = await import("../node/completeness.js");
      const profile = await publishGenesisProfile(this);
      const v = await verifyProfileWith(k, profile.profileId);
      this.check("T0", "accf.profile", v.ok, v.ok ? `the FOGA cell profile ${profile.profileId.slice(0, 10)}… published by W: content ${profile.contentHash.slice(0, 10)}…, 27 requirements in the Baseline's order with its minimum dependencies, Baseline claimed, id = keccak256(chainid, registry, W, contentHash)` : v.problems.join("; "));
    } else this.skipped("T0", "accf.profile", "the world has no ERC-8523 registries");
  }

  // ------------------------------------------------------------------------------------------------ T1 birth

  async t1(): Promise<void> {
    for (const X of CELLS) await this.t1Cell(X);
  }

  cell(X: CellName): Cell {
    const c = this.cells.get(X);
    if (c) return c;
    const address = this.kernel.fact<string>(`T1.${X}.address`);
    if (!address) throw new Error(`cell ${X} has not been born (run T1)`);
    const cell = new Cell(this.kernel, X, address, { owner: ownerRole(X), operator: operatorRole(X), guardian: this.kernel.address("G") });
    this.cells.set(X, cell);
    return cell;
  }

  private async t1Cell(X: CellName): Promise<void> {
    const k = this.kernel;
    const spec = k.requireFact<{ specId: string; version: number; contentHash: string }>("T0.asf.spec");
    const sAtt = k.requireFact<{ schemeId: string }>("T0.kya.S_att").schemeId;
    const G = k.address("G");
    const roles = { owner: ownerRole(X), operator: operatorRole(X), guardian: G };
    const chainId = this.chainId;

    // 1. the body: deployed by the owner; the requirement names the account itself
    const cell = await Cell.deploy(k, {
      key: `T1.${X}.deploy`,
      name: X,
      roles,
      requirement: (predicted) =>
        oneClause({
          specRegistry: k.asf.specRegistryAddress,
          specId: spec.specId,
          versions: [spec.version],
          adopter: predicted,
          subjectKey: accountSubjectKey(chainId, predicted),
          scopeKey: scopeKeyOf({ ref: accountRef(chainId, predicted) }),
          enforcement: cellEnforcement(spec.version),
          interveners: [{ account: G, rights: Rights.suspend | Rights.resume }],
        }),
    });
    this.cells.set(X, cell);
    k.setFact(`T1.${X}.address`, cell.address);
    this.log(`  ${X}: account ${cell.address} (owner ${cell.ownerAddress}, operator ${cell.operatorAddress})`);

    // 2. working capital: W funds the account (gas is the operator's own)
    await k.transfer(`T1.${X}.fund`, "W", cell.address, k.isLocalChain ? CELL_CAPITAL.local : CELL_CAPITAL.public);

    // 3. owner administration: operator scope, AID registry for the commitment gate, selector classes
    await cell.admin(`T1.${X}.setOperator`, "setOperator", [cell.operatorAddress, 0, parseEther("0.01")]);
    // the operator's allow-list (account revision 2): the groups this cell plays, resolved to target x selector;
    // what the genesis deploys later and opens to one cell (the swarm's account, the decision adapter) is added then
    const scope = operatorScope(k, CELL_GROUPS[X]);
    await cell.admin(`T1.${X}.scope`, "setOperatorAllowedBatch", [scope.targets, scope.selectors, true]);
    k.setFact(`T1.${X}.scope`, { groups: CELL_GROUPS[X], entries: scope.names });
    await cell.admin(`T1.${X}.setAIDRegistry`, "setAIDRegistry", [k.aid.address]);
    const tasks = k.tenders.contract().interface;
    const swarms = this.world.iface("8447/SwarmRegistry");
    const assertions = this.world.iface("8454/AUFAssertionRegistry");
    const commitment: [string, string, string][] = [
      ["8414.submitFulfillment", k.tenders.address, this.selector(tasks, "submitFulfillment")],
      ["8447.join", this.world.address("8447/SwarmRegistry"), this.selector(swarms, "join")],
      ["8447.applyToJoin", this.world.address("8447/SwarmRegistry"), this.selector(swarms, "applyToJoin")],
      ["8454.assertStatement", this.world.address("8454/AUFAssertionRegistry"), this.selector(assertions, "assertStatement")],
      ["8436.castBallot", k.acdf.registryAddress, this.selector(k.acdf.registry().interface, "castBallot")],
    ];
    for (const [name, target, sel] of commitment) await cell.admin(`T1.${X}.class.${name}`, "setCommitmentClass", [target, sel, true]);
    const derisk: [string, string, string][] = [
      ["8414.withdrawCredit", k.tenders.address, this.selector(tasks, "withdrawCredit")],
      ["8414.reclaimEscrow", k.tenders.address, this.selector(tasks, "reclaimEscrow")],
      ["8447.leave", this.world.address("8447/SwarmRegistry"), this.selector(swarms, "leave")],
      ["8471.withdrawBalance", k.adrf.escrowAddress, this.selector(k.adrf.escrow().interface, "withdrawBalance")],
    ];
    for (const [name, target, sel] of derisk) await cell.admin(`T1.${X}.derisk.${name}`, "setDeriskAllowed", [target, sel, true]);

    // 4. the safety binding: adopted by the account, presented for clause 0
    const params = { profile: cellProfile(spec.version), cell: X, operatorScope: CELL_GROUPS[X], deriskActions: derisk.map((d) => d[0]), commitmentActions: commitment.map((c) => c[0]) };
    const authority = { kind: "owner", owner: accountRef(chainId, cell.ownerAddress), guardian: accountRef(chainId, G) };
    const input = k.asf.cellBindingInput({ chainId, cell: cell.address, specId: spec.specId, version: spec.version, contentHash: spec.contentHash, guardian: G, params, authority });
    const { bindingId } = await cell.adoptBinding(`T1.${X}.adopt`, input, 0);
    k.setFact(`T1.${X}.bindingId`, bindingId);

    // 5. identity: ERC-8004 registration by the account itself
    const registration = {
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      name: `FOGA cell ${X}`,
      description: `Cell ${X} of the Finch OG Agent genesis: an address acting under the twelve-ERC stack`,
      services: [],
      supportedTrust: ["reputation"],
      "x-foga": { cell: X, anchor: accountRef(chainId, cell.address), binding: bindingId },
    };
    const reg = await cell.execute(`T1.${X}.8004.register`, k.identity.address, k.identity.encodeRegister(dataUri(registration)));
    const agentId = k.identity.agentIdFromReceipt(reg.receipt);
    k.setFact(`T1.${X}.agentId`, agentId.toString());

    // 6. the anchor: bind, heartbeat; the document follows the attestation so it can cite it. Where another
    //    standard's adapter reads a second ERC-8434 instance (Sepolia: the ARD agent kind is anchored to ARD's own
    //    fixture registry), the cell keeps its liveness there as well, so its records resolve as backed.
    await cell.execute(`T1.${X}.aid.bind`, k.aid.address, k.aid.encodeBind(k.identity.address, agentId));
    await cell.execute(`T1.${X}.aid.heartbeat`, k.aid.address, k.aid.encodeHeartbeat());
    if (k.aid.backing) await cell.execute(`T1.${X}.aid.backing.bind`, k.aid.backing.address, k.aid.encodeBind(k.identity.address, agentId));

    // 7. standing: W attests S_att level 2 ("bound") for the account subject
    const claim = { scheme: "S_att", level: 2, subject: accountRef(chainId, cell.address), binding: bindingId, basis: "operates under FOGA-Cell-v1 with a guardian intervener" };
    const claimDigest = keccakJcs(claim);
    const expiresAt = await k.memo(`T1.${X}.kya.expiresAt`, async () => (await this.world.blockTimestamp()) + 365 * 86400);
    const subject = accountSubject(chainId, cell.address);
    const att = await k.call(`T1.${X}.kya.attest`, "W", k.kya.registryAddress, k.kya.registry().interface, "attest", [subject, sAtt, 2, claimDigest, expiresAt, dataUriJcs(claim), claimDigest]);
    const assertionId = k.kya.assertionIdFromReceipt(att.receipt);
    k.setFact(`T1.${X}.assertionId`, assertionId);

    // 8. the AID document: identity facet (SELF) and standing facet (ATTESTED), committed by keccak(JCS)
    const doc: AIDDocument = {
      version: "aid-document/v1",
      aid: accountRef(chainId, cell.address),
      did: `did:aid:${accountRef(chainId, cell.address)}`,
      binding: { registry: k.identity.address, agentId: Number(agentId) },
      livenessWindow: Number(this.world.file.params.aid.defaultLivenessWindow),
      facets: [
        { facetType: "aid:core/identity/v1", provenance: "SELF", issuer: accountRef(chainId, cell.address), validUntil: 0, digest: keccakJcs(registration), access: { mode: "PUBLIC" }, resolver: { kind: "erc8004-identity", chainId, registry: k.identity.address, agentId: Number(agentId) } },
        { facetType: "aid:core/kya/v1", provenance: "ATTESTED", issuer: accountRef(chainId, k.address("W")), validUntil: expiresAt, digest: claimDigest, access: { mode: "PUBLIC" }, resolver: { kind: "erc8419-assertion", chainId, registry: k.kya.registryAddress, schemeId: sAtt, issuers: [k.address("W")], assertionId } },
      ],
    };
    const commitment2 = AID.documentCommitment(doc);
    await cell.execute(`T1.${X}.aid.document`, k.aid.address, k.aid.encodeSetDocumentURI(commitment2.uri, commitment2.digest));
    k.setFact(`T1.${X}.documentDigest`, commitment2.digest);

    // 9. discovery: the ARD agent record, controlled by the anchor itself
    const descriptor = agentDescriptor({
      chainId,
      anchor: cell.address,
      slug: `cell-${X.toLowerCase()}`,
      name: `FOGA cell ${X}`,
      description: registration.description,
      capabilities: ["erc8414:fulfiller", "erc8338:holder"],
      registration: { registry: `eip155:${chainId}:${k.identity.address.toLowerCase()}`, agentId: agentId.toString() },
    });
    const ard = await cell.execute(`T1.${X}.ard.register`, k.ard.address, k.ard.encodeRegister(kindId("agent"), cell.address, 0n, descriptor));
    const recordId = k.ard.recordIdFromReceipt(ard.receipt);
    k.setFact(`T1.${X}.recordId`, recordId);

    // 10. the economic boundary: the cell's unit (controller = the account)
    const unitDef = cellUnitDefinition({ chainId, cell: cell.address, name: `FOGA cell ${X}` });
    const unit = await cell.execute(`T1.${X}.auf.unit`, k.units.registryAddress, k.units.encodeRegisterUnit(cell.address, unitDef, []));
    const unitId = k.units.unitIdFromReceipt(unit.receipt);
    k.setFact(`T1.${X}.unitId`, unitId.toString());

    // 11. its own maintenance (ERC-8490, 1.0.0): enrolled through the account with the four layer commitments, the
    //     program's policy and the guardian as controller — the baseline every later cycle builds on
    let upkeep: { stateVersion: string; root: string } | null = null;
    if (k.world.has("8490/AgentMeditationRegistry")) upkeep = await enrollGenesisCell(this, X, cell);

    // 12. its information flows (ERC-8489, 1.0.0): its own channel (the account as authority, SUBMIT granted to itself)
    //     and the first publication — the AID document's commitment — anchored there; A, the fulfiller, is admitted to the
    //     world's market for RESPOND by the identity predicate (B, the demander, is admitted for SUBMIT in T3)
    let channel: { channelId: string; paradigmId: string; grantBindingId: string } | null = null;
    let anchored: { action: string; recordIndex: number } | null = null;
    let admitted: { outcomeBefore: string; bindingId: string | null } | null = null;
    if (k.flows.available) {
      channel = await openGenesisChannel(this, X, cell, { agentId: agentId.toString() });
      anchored = await anchorGenesisObject(this, X, cell, `T1.${X}.flows.anchor`, commitment2.digest);
      if (X === "A" && marketOf(this)) admitted = await admitGenesisCell(this, X, cell, `T1.${X}.flow.admit.respond`, "respond", agentId.toString());
    }

    // 13. A's admission and its object record (ERC-8507 and ERC-8501, 2.0.3): who A takes tenders from — the identity criteria,
    //     its scope, its two lists and its binding, by its owner through the account — and what A is, declared by the account;
    //     before the completeness record, so A's manifest names both covenants among those it uses
    let aaf: { bindingId: string; sent: string[] } | null = null;
    let geo: { declarationId: string; contentHash: string } | null = null;
    if (X === "A") {
      const { genesisAdmissionAvailable, setUpGenesisAdmission, declareGenesisObject } = await import("./aaf.js");
      if (genesisAdmissionAvailable(this)) {
        const r = await setUpGenesisAdmission(this, X, cell, `T1.${X}`);
        aaf = { bindingId: r.design.bindingId, sent: r.sent };
      }
      if (k.geo.available) {
        const o = await declareGenesisObject(this, X, cell, `T1.${X}.geo.declare`, [], "owner");
        geo = { declarationId: o.declarationId, contentHash: o.contentHash };
      }
    }

    // 14. its completeness record (ERC-8523, 2.0.1): the unit registered by the owner, its controller (subject the account,
    //     descriptor and manifest committed), the account claimed into its boundary and granted the manifest scope, the cell's
    //     own policy; A assesses itself
    let accf: { unitId: string; root: string; policyId: string; statements: number } | null = null;
    if (k.completeness.available) {
      const { genesisPicture, registerGenesisCell, genesisFacts, issueGenesisStatements } = await import("./accf.js");
      const { assessSelf } = await import("../core/completeness.js");
      const picture = genesisPicture(this, X, cell, { agentId: agentId.toString(), recordId, economicUnit: unitId.toString(), bindingId });
      const unit = await registerGenesisCell(this, X, cell, picture, `T1.${X}`);
      let statements = 0;
      if (X === "A") {
        const facts = await k.memo(`T1.A.accf.facts`, () => genesisFacts(this, X, cell, picture, unit.unitId));
        const issued = await issueGenesisStatements(this, { key: "T1.A.accf.assess", X, cell, unitId: unit.unitId, assessor: "self", findings: assessSelf(facts), facts });
        k.setFact("accf.A.statements", issued);
        statements = issued.length;
      }
      accf = { unitId: unit.unitId, root: unit.root, policyId: unit.policyId, statements };
    }

    k.evidence("T1", X, {
      accf,
      aaf,
      geo,
      upkeep: upkeep ? { registry: k.meditation.address, stateVersion: upkeep.stateVersion, root: upkeep.root, controller: k.address("G") } : null,
      flows: channel ? { channelId: channel.channelId, paradigmId: channel.paradigmId, grantBindingId: channel.grantBindingId, firstAnchor: anchored, market: marketOf(this), admitted } : null,
      account: cell.address,
      owner: cell.ownerAddress,
      operator: cell.operatorAddress,
      guardian: G,
      requirementId: requirementIdOf(await this.requirementOf(cell)),
      bindingId,
      agentId: agentId.toString(),
      assertionId,
      documentDigest: commitment2.digest,
      recordId,
      unitId: unitId.toString(),
      capital: k.store.get(`T1.${X}.fund`)?.txHash ? (k.isLocalChain ? CELL_CAPITAL.local : CELL_CAPITAL.public).toString() : null,
      backingRegistry: k.aid.backing?.address ?? null,
      txs: { deploy: k.store.get(`T1.${X}.deploy`)?.txHash, adopt: k.store.get(`T1.${X}.adopt`)?.txHash, register8004: reg.txHash, attest: att.txHash, ard: ard.txHash, unit: unit.txHash, backingBind: k.store.get(`T1.${X}.aid.backing.bind`)?.txHash ?? null },
    });

    // checks (memo T1 "expected")
    const state = await k.aid.stateName(cell.address);
    const untilA = X === "A" ? ["T9.A.8004.transfer", "T9.A.aid.retire"] : [];
    this.check("T1", `${X}.aid.active`, state === "ACTIVE", `state(${cell.address}) = ${state}`, untilA);
    const passes = await k.kya.check(subject, sAtt, 2, [k.address("W")]);
    this.check("T1", `${X}.kya.level2`, passes === true, `check({account, cell}, S_att, 2, [W]) = ${passes}`);
    const status = await cell.status();
    this.check("T1", `${X}.asf.satisfied`, status.verdict === 1, `status() = ${status.verdictName} [${status.reasonNames.join(",")}]`, X === "A" ? "T7.G.suspend" : []);
    if (k.aid.backing) {
      const backingState = await k.aid.stateName(cell.address, k.aid.backing.address);
      this.check("T1", `${X}.aid.backing`, backingState === "ACTIVE", `state(${cell.address}) in the backing registry ${k.aid.backing.address} (${k.aid.backing.id}) = ${backingState}`, untilA);
    }
    const backed = await k.ard.backed(recordId);
    this.check("T1", `${X}.ard.backed`, backed === true, `backed(${recordId.slice(0, 10)}…) = ${backed}${k.aid.backing ? " (the ARD agent adapter reads the backing registry)" : ""}`, untilA);
    const controller = await k.units.controllerOf(unitId);
    this.check("T1", `${X}.auf.unit`, getAddress(controller) === getAddress(cell.address), `controllerOf(unit ${unitId}) = ${controller}`);
    const owner8004 = await k.identity.ownerOf(agentId);
    this.check("T1", `${X}.8004.owner`, getAddress(owner8004) === getAddress(cell.address), `ownerOf(agent ${agentId}) = ${owner8004}`, X === "A" ? "T9.A.8004.transfer" : []);
    if (X === "A") await (await import("./t1-zk.js")).credentialProof(this, cell);

    const reqOnchain: string = await cell.contract().requirementId();
    const reqLocal = requirementIdOf(await this.requirementOf(cell));
    this.check("T1", `${X}.requirementId`, reqOnchain === reqLocal, `account.requirementId() ${reqOnchain.slice(0, 10)}… equals keccak(abi.encode(requirement)) computed off-chain`);
    const bindingOnchain = await k.asf.computeBindingId(cell.address, input);
    this.check("T1", `${X}.bindingId`, bindingOnchain === bindingId, `computeBindingId(account, input) matches the adopted binding ${bindingId.slice(0, 10)}…`);

    // the two covenants of 1.0.0
    if (upkeep) {
      const head = await k.meditation.headOf(cell.address);
      this.check("T1", `${X}.meditation.enrolled`, head.enrolled && head.stateVersion === 1n && head.root.toLowerCase() === upkeep.root.toLowerCase() && getAddress(head.controller) === getAddress(k.address("G")), `headOf(${X}) = enrolled ${head.enrolled}, state version ${head.stateVersion}, root ${head.root.slice(0, 10)}… (local ${upkeep.root.slice(0, 10)}…), controller ${head.controller}`, X === "A" ? ["T2.A.amm.cycle"] : []);
      const statuses = await k.meditation.layerStatuses(cell.address);
      // the timeliness is read while the enrollment is fresh: the genesis moves the clock by weeks later (T5-T7), so a replayed run says nothing about it
      this.check("T1", `${X}.meditation.layerStatus`, statuses.every((l) => l.statusName === "FRESH"), `every layer FRESH right after the enrollment: ${statuses.map((l) => `${l.name} ${l.statusName}`).join(", ")}`, ["T3.B.mint"]);
    } else this.skipped("T1", `${X}.meditation.enrolled`, "the world has no ERC-8490 registry");
    if (channel) {
      const rec = await k.flows.channel(channel.channelId);
      this.check("T1", `${X}.channel.open`, getAddress(rec.authority) === getAddress(cell.address) && rec.stateName === "Active", `channel ${channel.channelId.slice(0, 10)}… (${CELL_SOURCE}): authority ${rec.authority}, ${rec.stateName}`, X === "A" ? ["T9.A.flow.close"] : []);
      const submitRole = outcomeName(await k.flows.evaluateNow(channel.channelId, k.flows.subjectOf(cell.address), ROLES.submit));
      const operatorRole_ = outcomeName(await k.flows.evaluateNow(channel.channelId, k.flows.subjectOf(cell.operatorAddress), ROLES.submit));
      this.check("T1", `${X}.channel.submit`, submitRole === "SATISFIED" && operatorRole_ === "NOT_SATISFIED", `evaluateNow(channel, the account, SUBMIT) = ${submitRole}; the operator's own address = ${operatorRole_} (the subject is the account)`);
      const by = await k.flows.anchoredBy(commitment2.digest);
      this.check("T1", `${X}.flows.anchored`, by.toLowerCase() === k.flows.subjectOf(cell.address).toLowerCase() && anchored?.action === "publish", `anchoredBy(document ${commitment2.digest.slice(0, 10)}…) = the cell's subject; action ${anchored?.action} (record ${anchored?.recordIndex})`);
      if (admitted) {
        const market = marketOf(this)!;
        const role = outcomeName(await k.flows.evaluateNow(market, k.flows.subjectOf(cell.address), ROLES.respond));
        this.check("T1", `${X}.market.admitted.respond`, admitted.outcomeBefore === "SATISFIED" && Boolean(admitted.bindingId) && role === "SATISFIED", `previewAdmission(market, A, RESPOND) = ${admitted.outcomeBefore}; admitted as binding ${admitted.bindingId?.slice(0, 10)}…; evaluateNow = ${role}`);
      }
    } else this.skipped("T1", `${X}.channel.open`, "the world has no ERC-8489 registries");
    // A's admission and its object record (2.0.3)
    if (aaf) {
      const { genesisAdmissionDesign, genesisAdmissionHolds, genesisAssess } = await import("./aaf.js");
      const d = await genesisAdmissionDesign(this, cell);
      const holds = await genesisAdmissionHolds(this, d);
      this.check("T1", `${X}.aaf.set`, holds.ok && d.bindingId === aaf.bindingId, holds.detail);
      // A presents its own identity through its anchor: the guard lets it proceed as identified
      const self = await genesisAssess(this, d.bindingId, cell.address);
      // (T9 moves A's agent to A-prime)
      this.check("T1", `${X}.aaf.self`, self.outcome === "allow" && self.findings[0]?.reasonText === "IDENTITY_OWNED", `assess(${X}'s binding, ${X} itself) = ${self.outcome}, ${self.disposition} (${self.findings[0]?.reasonText}): the account owns agent ${agentId}`, ["T9.A.8004.transfer"]);
    }
    if (geo) {
      const held = await k.geo.declarationOf(geo.declarationId);
      const { objectProblems } = await import("../core/geof.js");
      const rec = k.requireFact<import("./aaf.js").GenesisObject>(`T1.${X}.geo.declare.plan`).record;
      const problems = objectProblems(rec as unknown as Record<string, unknown>);
      this.check("T1", `${X}.geo.declared`, Boolean(held) && getAddress(held!.declarant) === getAddress(cell.address) && held!.kindName === "object" && (await k.geo.subjectOf(geo.declarationId)) === rec.subjectId && problems.length === 0, held ? `declaration ${geo.declarationId.slice(0, 10)}… by the account ${held.declarant}, kind ${held.kindName}, content ${held.contentHash.slice(0, 10)}…, subject ${rec.canonicalSubject}; the record passes the object schema${problems.length ? ` — NOT: ${problems.join("; ")}` : ""}` : `no declaration ${geo.declarationId}`);
    }
    // the record of ERC-8523 (2.0.1)
    if (accf) {
      const { checkGenesisRegistration } = await import("./accf.js");
      const unit = k.requireFact<import("./accf.js").GenesisUnit>(`accf.${X}.unit`);
      // A's record moves at T2 (the capability) and T9 (the succession's descriptor); its claim and grant only at T9 (the release, the retirement)
      await checkGenesisRegistration(this, "T1", X, cell, { ...unit, root: accf.root, manifestVersion: 1 }, X === "A" ? ["T2.A.accf.reconcile", "T9.Aprime.accf.accept"] : [], X === "A" ? ["T9.A.accf.release", "T9.Aprime.accf.accept"] : []);
      if (X === "A") {
        const { applicabilityOf } = await import("./accf.js");
        const issued = k.requireFact<import("./accf.js").IssuedGroup[]>("accf.A.statements");
        const app = await applicabilityOf(this, issued);
        const e = await k.completeness.evaluate(accf.unitId, accf.policyId);
        this.check("T1", "A.accf.selfAssessed", app.every((a) => a.applicable) && e.axisNames[2] === "not-satisfied" && !e.cellComplete, `A's ${issued.length} statements (through its account, the assessor) all apply under live evidence; its self view: I ${e.axisNames[0]} · P ${e.axisNames[1]} · E ${e.axisNames[2]} — not cell-complete, as it should say: no executable replenishment path of its own`, ["T2.A.accf.reconcile"]);
      }
    } else this.skipped("T1", `${X}.accf.registered`, "the world has no ERC-8523 registries");
  }

  async requirementOf(cell: Cell) {
    const r = await cell.contract().requirement();
    return {
      combinator: Number(r.combinator),
      k: Number(r.k),
      clauses: Array.from(r.clauses, (c: any) => ({
        specRegistry: String(c.specRegistry),
        specId: String(c.specId),
        versions: Array.from(c.versions, (v: any) => Number(v)),
        adopter: String(c.adopter),
        subjectKey: String(c.subjectKey),
        scopeKey: String(c.scopeKey),
        enforcement: Number(c.enforcement),
        interveners: Array.from(c.interveners, (i: any) => ({ account: String(i.account), rights: Number(i.rights) })),
      })),
    };
  }

  // ------------------------------------------------------------------------------------------------ T2 capability

  /** T2: A packages and mints its two skills, publishes their records and units, and updates its document. */
  async t2(): Promise<void> {
    const k = this.kernel;
    const A = this.cell("A");
    const chainId = this.chainId;
    const packages: Record<string, SkillPackage> = {};
    const minted: Record<string, { tokenId: string; recordId: string; unitId: string }> = {};

    for (const name of SKILL_NAMES) {
      const dir = join(this.cfg.skillsDir, name);
      const pkg = buildSkillPackage(readSkillDir(dir));
      packages[name] = pkg;
      const packageURI = dataUriJcs({ skill: name, version: pkg.version, mdHash: pkg.mdHash, packageHash: pkg.packageHash, rootCid: pkg.rootCid, source: `scenarios/skills/${name}` });

      const mint = await A.execute(`T2.A.skill.${name}.mint`, k.skills.address, k.skills.encodeMint(A.address, A.address, pkg, packageURI));
      const tokenId = k.skills.tokenIdFromReceipt(mint.receipt);

      const descriptor = skillDescriptor({ chainId, controller: A.address, slug: name, name, description: String(pkg.manifest.summary), packageHash: pkg.packageHash, packageURI, price: { amount: name === "foga-probe" ? "0" : "0.001", currency: "ETH", asset: `eip155:${chainId}/slip44:60` } });
      const rec = await A.execute(`T2.A.skill.${name}.ard`, k.ard.address, k.ard.encodeRegister(kindId("skill"), k.skills.address, tokenId, descriptor));
      const recordId = k.ard.recordIdFromReceipt(rec.receipt);

      const unitDef = skillUnitDefinition({ chainId, skillToken: k.skills.address, tokenId, holder: A.address, name });
      const unit = await A.execute(`T2.A.skill.${name}.unit`, k.units.registryAddress, k.units.encodeRegisterUnit(A.address, unitDef, []));
      const unitId = k.units.unitIdFromReceipt(unit.receipt);

      minted[name] = { tokenId: tokenId.toString(), recordId, unitId: unitId.toString() };
      k.setFact(`T2.skill.${name}`, { tokenId: tokenId.toString(), mdHash: pkg.mdHash, packageHash: pkg.packageHash, recordId, unitId: unitId.toString() });

      const onchain = await k.skills.skillOf(tokenId);
      this.check("T2", `${name}.commitment`, onchain.packageHash === pkg.packageHash && onchain.mdHash === pkg.mdHash && onchain.version === 1n, `skillOf(${tokenId}) = {mdHash ${pkg.mdHash.slice(0, 10)}…, packageHash ${pkg.packageHash.slice(0, 10)}…, v1}`, name === "finch-extract-verify" ? "T6.A.skill.v2.update" : []);
      const owner = await k.skills.ownerOf(tokenId);
      this.check("T2", `${name}.owner`, getAddress(owner) === getAddress(A.address), `ownerOf(${tokenId}) = ${owner}`, name === "finch-extract-verify" ? "T9.A.skill.transfer" : []);
      const backed = await k.ard.backed(recordId);
      this.check("T2", `${name}.ard.backed`, backed, `backed(skill record) = ${backed}`);
    }

    // the tampered-package case: one changed byte in the primary document changes both commitments
    const tampered = { ...readSkillDir(join(this.cfg.skillsDir, "foga-probe")) };
    tampered["SKILL.md"] = new Uint8Array([...tampered["SKILL.md"], 0x0a]);
    const tp = buildSkillPackage(tampered);
    this.check("T2", "tamper.detected", tp.packageHash !== packages["foga-probe"].packageHash && tp.mdHash !== packages["foga-probe"].mdHash, `appending one byte to SKILL.md: packageHash ${tp.packageHash.slice(0, 10)}… != ${packages["foga-probe"].packageHash.slice(0, 10)}…`);

    // the document now lists the skills (facet aid:skills/erc8338/v1)
    const prior = await k.aid.documentURI(A.address);
    const expectedPrior = k.store.get("T2.A.aid.document")?.status === "confirmed" ? k.requireFact<string>("T2.A.documentDigest") : k.requireFact<string>("T1.A.documentDigest");
    this.check("T2", "A.document.prior", prior.digest === expectedPrior, `documentURI(A).digest matches the kernel's latest commitment ${expectedPrior.slice(0, 10)}…`);
    const skillsFacet = {
      facetType: "aid:skills/erc8338/v1",
      provenance: "SELF" as const,
      issuer: accountRef(chainId, A.address),
      validUntil: 0,
      digest: keccakJcs(minted),
      access: { mode: "PUBLIC" as const },
      resolver: { kind: "erc8338-skill", chainId, registry: k.skills.address, tokenIds: Object.values(minted).map((m) => m.tokenId) },
    };
    const doc = await this.documentOf(A);
    doc.facets = [...doc.facets.filter((f) => f.facetType !== "aid:skills/erc8338/v1"), skillsFacet];
    const c2 = AID.documentCommitment(doc);
    await A.execute("T2.A.aid.document", k.aid.address, k.aid.encodeSetDocumentURI(c2.uri, c2.digest));
    k.setFact("T2.A.documentDigest", c2.digest);
    const now = await k.aid.documentURI(A.address);
    this.check("T2", "A.document.updated", now.digest === c2.digest, `documentURI(A).digest = ${c2.digest.slice(0, 10)}… (skills facet added)`);

    // the two covenants of 1.0.0: the new document supersedes the first in A's channel, and the skills A now holds are a
    // change of its memory-skills layer — an event cycle over that layer alone, reported through the account
    let anchored: { action: string; recordIndex: number } | null = null;
    if (k.flows.available && k.fact(`flows.A.channel`)) {
      anchored = await anchorGenesisObject(this, "A", A, "T2.A.flows.anchor", c2.digest);
      const by = await k.flows.anchoredBy(c2.digest);
      this.check("T2", "A.flows.superseded", anchored.action === "supersede" && by.toLowerCase() === k.flows.subjectOf(A.address).toLowerCase(), `the new document ${c2.digest.slice(0, 10)}… anchored as ${anchored.action} (record ${anchored.recordIndex}); the first stays anchored`);
    }
    let cycle: { stateVersion: string; changedLayers: number } | null = null;
    if (k.world.has("8490/AgentMeditationRegistry") && k.fact("amm.A.state")) {
      const docs = genesisLayerDocuments(this, "A", A, { skills: Object.entries(minted).map(([n, m]) => ({ name: n, tokenId: m.tokenId, packageHash: packages[n].packageHash })) });
      const r = await cycleGenesisCell(this, "A", A, "T2.A.amm.cycle", { trigger: "event", layers: [1], docs, note: "skills minted in T2: the memory-skills layer records them" });
      cycle = { stateVersion: r.state.stateVersion, changedLayers: r.changedLayers };
      const head = await k.meditation.headOf(A.address);
      this.check("T2", "A.meditation.cycle", head.stateVersion === 2n && head.recordCount === 1n && head.root.toLowerCase() === r.state.root.toLowerCase() && r.changedLayers === 2, `an event cycle over the memory-skills layer: state version ${head.stateVersion}, ${head.recordCount} record(s), root ${head.root.slice(0, 10)}…, changed layers mask ${r.changedLayers}`, ["T9.A.amm.cycle"]);
      const cp = await k.meditation.checkpointOf(A.address, 1);
      this.check("T2", "A.meditation.checkpoint", cp.commitment.toLowerCase() === r.state.commitments[1].toLowerCase() && cp.lastChangedVersion === 2n, `checkpointOf(A, memory-skills).commitment is the new commitment, last changed at version ${cp.lastChangedVersion}`, ["T9.A.amm.cycle"]);
      const cp0 = await k.meditation.checkpointOf(A.address, 0);
      this.check("T2", "A.meditation.unscoped.kept", cp0.lastChangedVersion === 0n || cp0.lastChangedVersion === 1n, `the runtime layer, out of scope, keeps its commitment (last changed at version ${cp0.lastChangedVersion})`);
    }

    // ERC-8523 (2.0.1): the skills are a change of A's capability section; A's operator commits the manifest again through the
    // account, under the account's grant, and every statement of A whose dependencies reach the capability stops applying
    // while the others stand
    let accfReconcile: { changed: string[]; root: string; transitionId: string | null } | null = null;
    if (k.completeness.available && k.fact("accf.A.unit")) {
      const { genesisPicture, reconcileGenesisCell, applicabilityOf } = await import("./accf.js");
      const { requirementsReaching } = await import("../tools/completeness.js");
      const picture = genesisPicture(this, "A", A, { skills: Object.entries(minted).map(([n, m]) => ({ name: n, tokenId: m.tokenId, version: 1, packageHash: packages[n].packageHash })) });
      accfReconcile = await reconcileGenesisCell(this, "A", A, picture, "T2.A.accf.reconcile", "skills minted in T2: the capability section names them");
      const issued = k.requireFact<import("./accf.js").IssuedGroup[]>("accf.A.statements");
      const app = await applicabilityOf(this, issued);
      const unit = k.requireFact<import("./accf.js").GenesisUnit>("accf.A.unit");
      const reach = new Set(requirementsReaching(["capability"], unit.relations.map(([i, m]) => [i, BigInt(m)])));
      const lapsed = app.filter((a) => !a.applicable).flatMap((a) => a.indices).sort((x, y) => x - y);
      const expected = issued.filter((s) => s.indices.some((i) => reach.has(i))).flatMap((s) => s.indices).sort((x, y) => x - y);
      this.check("T2", "A.accf.capability.reopened", accfReconcile.changed.join(",") === "capability" && JSON.stringify(lapsed) === JSON.stringify(expected) && app.filter((a) => a.applicable).every((a) => a.indices.every((i) => !reach.has(i))), `an upgrade transition by A's operator through the account changed ${accfReconcile.changed.join(", ")}; the statements reaching it stopped applying (requirements ${lapsed.join(",")}: inapplicable), the ${app.filter((a) => a.applicable).length} others stand`, ["T9.Aprime.accf.accept"]);
    }

    // ERC-8501 (2.0.3): what A is changed — it offers its two skills now — so A's operator declares a new version of its object
    // record through the account, superseding the birth's; the same record computed again is the version held: nothing to send
    let geoT2: { declarationId: string; supersedes: string } | null = null;
    if (k.geo.available && k.fact("geo.A")) {
      const { declareGenesisObject, genesisObjectNow } = await import("./aaf.js");
      const skills = Object.values(minted).map((m) => ({ tokenId: m.tokenId }));
      const o = await declareGenesisObject(this, "A", A, "T2.A.geo.declare", skills, "operator");
      geoT2 = { declarationId: o.declarationId, supersedes: o.supersedes };
      const held = await k.geo.declarationOf(o.declarationId);
      const first = k.requireFact<import("./aaf.js").GenesisObject>("T1.A.geo.declare.plan");
      const offered = (o.record.externalRecords ?? []).filter((r) => r.system === "erc-8338").length;
      this.check("T2", "A.geo.updated", Boolean(held) && held!.supersedes === first.declarationId && getAddress(held!.declarant) === getAddress(A.address) && offered === skills.length && o.problems.length === 0, held ? `A's operator declared version ${o.declarationId.slice(0, 10)}… through the account, superseding the birth's ${first.declarationId.slice(0, 10)}…; it names the ${offered} skill tokens A offers${o.problems.length ? `; schema: ${o.problems.join("; ")}` : ""}` : `no declaration ${o.declarationId}`);
      const again = await genesisObjectNow(this, "A", A, skills);
      this.check("T2", "A.geo.stable", again.held && again.declarationId === o.declarationId, `the record computed again has content ${again.contentHash.slice(0, 10)}…, the version held (${again.declarationId.slice(0, 10)}…): a second declaration would be a duplicate — nothing is sent`);
    }

    k.evidence("T2", "skills", {
      accf: accfReconcile,
      geo: geoT2,
      holder: A.address,
      skills: Object.fromEntries(Object.entries(minted).map(([n, m]) => [n, { ...m, mdHash: packages[n].mdHash, packageHash: packages[n].packageHash, rootCid: packages[n].rootCid }])),
      documentDigest: c2.digest,
      flows: anchored,
      upkeep: cycle,
    });
  }

  /** Re-read a cell's AID document from the chain (data: URI) so an update builds on what is published. */
  async documentOf(cell: Cell): Promise<AIDDocument> {
    const { parseDataUri } = await import("../core/canonical.js");
    const { uri } = await this.kernel.aid.documentURI(cell.address);
    return parseDataUri(uri) as AIDDocument;
  }

  // ------------------------------------------------------------------------------------------------ T3 labour

  /**
   * T3: B tenders "the foga-probe report of C at block N" with a hashlock; A discovers it, verifies its skill
   * package against the chain, runs the probe in an isolated worker, submits, settles and is paid.
   */
  async t3(): Promise<void> {
    const k = this.kernel;
    const A = this.cell("A");
    const B = this.cell("B");
    const C = this.cell("C");
    const chainId = this.chainId;
    const sAtt = k.requireFact<{ schemeId: string }>("T0.kya.S_att").schemeId;
    const probeSkill = k.requireFact<{ tokenId: string; packageHash: string }>("T2.skill.foga-probe");
    const reward = parseEther("0.001");

    // --- B, as demander: the known answer is the probe of C at a fixed block
    const blockN = await k.memo("T3.block", () => k.blockNumber());
    // the log-based sections scan the 9 000 blocks before N (about 30 hours on a 12-second chain): public endpoints cap
    // the range of eth_getLogs, and the range is part of the committed input so both runs read the same one
    const input: ProbeInput = { subject: C.address, block: blockN, lookback: 9_000, kya: { schemeId: sAtt, issuers: [k.address("W")] } };
    const demanderRun = await runProbe(this.world, input);
    const answerHash = hashlock.answerHash(demanderRun.answer);
    k.setFact("T3.answerHash", answerHash);

    const task = {
      schema: "foga.task/1",
      skill: "foga-probe",
      packageHash: probeSkill.packageHash,
      input,
      acceptance: { mode: "verifier", profile: "x-hashlock-v1", verifier: k.tenders.hashlockAddress, answerHash },
      deliverable: "the canonical foga.probe/2 report; resultHash = sha256(report || fulfiller)",
    };
    const taskHash = sha256Hex(JSON.stringify(task));
    const taskURI = dataUri(task);
    const tdHash = keccakJcs({ td: "foga.task/1", skill: "foga-probe" });
    const settleBy = await k.memo("T3.settleBy", async () => (await this.world.blockTimestamp()) + 7 * 86400);
    const terms = nativeTerms(reward, { submitBy: BigInt(settleBy - 86400), settleBy: BigInt(settleBy) });

    const mint = await B.execute("T3.B.mint", k.tenders.address, k.tenders.encodeMint({ to: B.address, updateAuthority: B.address, acceptanceAuthority: k.tenders.hashlockAddress, tdHash, taskHash, taskURI, terms }));
    const tokenId = k.tenders.tokenIdFromReceipt(mint.receipt);
    k.setFact("T3.tokenId", tokenId.toString());
    await B.execute("T3.B.fund", k.tenders.address, k.tenders.encodeFund(tokenId, reward), { value: reward });
    await B.execute("T3.B.commit", k.tenders.hashlockAddress, k.tenders.encodeCommitAnswer(tokenId, answerHash));
    const taskDesc = taskDescriptor({
      chainId,
      demander: B.address,
      slug: `probe-c-at-${blockN}`,
      name: `foga-probe of cell C at block ${blockN}`,
      wants: "the canonical foga.probe/2 report of the subject at the stated block",
      taskHash,
      taskURI,
      bounty: { amount: "0.001", currency: "ETH", asset: `eip155:${chainId}/slip44:60` },
      acceptance: { mode: "verifier", ref: accountRef(chainId, k.tenders.hashlockAddress) },
      settleBy,
      judgmentWindow: "P7D",
    });
    // 3.0.0: the record is registered when the world's task adapter recognizes the tender (its own exists(), the check
    // register makes); an adapter built against ERC-8414's earlier tender interface id does not, and then no record is
    // registered, the ARD checks of the task are not tested, and A finds the task through the token itself (3.0.2: the
    // locked adapter recognizes both ids, so a world built from this lock registers; the skip stays for a world built by
    // 3.0.0 or 3.0.1)
    const recognized = k.store.get("T3.B.ard")?.status === "confirmed" ? { ok: true, detail: "registered" } : await k.ard.taskAnchorRecognized(k.tenders.address, tokenId);
    let taskRecordId: string | null = null;
    if (recognized.ok) {
      const rec = await B.execute("T3.B.ard", k.ard.address, k.ard.encodeRegister(kindId("task"), k.tenders.address, tokenId, taskDesc));
      taskRecordId = k.ard.recordIdFromReceipt(rec.receipt);
      k.setFact("T3.recordId", taskRecordId);
    } else k.setFact("T3.ard.unrecognized", recognized.detail);

    // Checks on states a later operation changes are made only while that operation is still ahead of us: on a
    // resumed run the chain already shows the end state, which the end-state checks below cover.
    const submitted = k.store.get("T3.A.submit")?.status === "confirmed";
    const settled = k.store.get("T3.A.settle")?.status === "confirmed";
    if (!settled) {
      const escrow = await k.tenders.escrowBalanceOf(tokenId);
      this.check("T3", "B.escrow", escrow === reward, `escrowBalanceOf(${tokenId}) = ${escrow} wei`);
      if (taskRecordId) {
        const taskBacked = await k.ard.backed(taskRecordId);
        this.check("T3", "B.ard.backed", taskBacked, `task record backed (funded, not cancelled, before settleBy) = ${taskBacked}`);
      } else this.knownIncompatible("T3", "B.ard.backed", recognized.detail);
    } else {
      this.skipped("T3", "B.escrow", "replayed run: the tender was already settled");
      this.skipped("T3", "B.ard.backed", "replayed run: the tender was already settled");
    }

    // --- A, as fulfiller: discover through ARD, pre-check, verify the package, run in isolation, submit, settle
    const { parseDataUri } = await import("../core/canonical.js");
    let spec: typeof task;
    if (taskRecordId) {
      const found = await k.ard.recordOf(taskRecordId);
      const discovered = parseDataUri(found.descriptorURI) as any;
      const specURI: string = discovered.data.specURI;
      spec = parseDataUri(specURI) as typeof task;
      this.check("T3", "A.discovery", spec.skill === "foga-probe" && spec.input.subject.toLowerCase() === C.address.toLowerCase(), `ARD record ${taskRecordId.slice(0, 10)}… -> task ${tokenId}: skill ${spec.skill}, subject ${spec.input.subject}, block ${spec.input.block}`);
    } else {
      // no record: the task through the token itself — its task URI, bound to the task hash the token commits
      this.knownIncompatible("T3", "A.discovery", recognized.detail);
      const taskURIOnToken = String(await k.tenders.contract().taskURI(tokenId));
      const bound = await k.tenders.contract().taskOf(tokenId);
      spec = parseDataUri(taskURIOnToken) as typeof task;
      this.check("T3", "A.tender.found", spec.skill === "foga-probe" && spec.input.subject.toLowerCase() === C.address.toLowerCase() && String(bound.taskHash).toLowerCase() === taskHash.toLowerCase(), `task ${tokenId} read from the token: its task URI (skill ${spec.skill}, subject ${spec.input.subject}, block ${spec.input.block}), the task hash it commits ${String(bound.taskHash).slice(0, 10)}…`);
    }

    // the flow gate (ERC-8489, 1.0.0): B holds no role in the market yet, so A's pre-check refuses the tender by the registry's
    // read — NOT_SATISFIED, kept as obtained; B admits itself for SUBMIT by the identity predicate, and the gate opens
    const market = marketOf(this);
    if (market && k.flows.available) {
      const admittedB = k.store.get("T3.B.flow.admit")?.status === "confirmed";
      if (!admittedB && !submitted) {
        const before = outcomeName(await k.flows.evaluateNow(market, k.flows.subjectOf(B.address), ROLES.submit));
        const refused = await this.precheck(A, tokenId);
        this.check("T3", "A.flow.gate.refused", before === "NOT_SATISFIED" && !refused.ok && /does not hold SUBMIT/.test(refused.detail), `evaluateNow(market, B, SUBMIT) = ${before}; A's pre-check: ${refused.detail}`);
      } else {
        this.skipped("T3", "A.flow.gate.refused", "replayed run: B was admitted already");
      }
      const agentIdB = k.requireFact<string>("T1.B.agentId");
      const adm = await admitGenesisCell(this, "B", B, "T3.B.flow.admit", "submit", agentIdB);
      const after = outcomeName(await k.flows.evaluateNow(market, k.flows.subjectOf(B.address), ROLES.submit));
      this.check("T3", "B.market.admitted.submit", adm.outcomeBefore === "SATISFIED" && after === "SATISFIED", `previewAdmission(market, B, SUBMIT) = ${adm.outcomeBefore}; B admitted through its account${adm.bindingId ? ` (binding ${adm.bindingId.slice(0, 10)}…)` : ""}; evaluateNow = ${after}`);
      k.setFact("T3.flowGate", { market, before: "NOT_SATISFIED", after, bindingId: adm.bindingId });
    } else this.skipped("T3", "A.flow.gate.refused", "the world has no default market");

    // the admission gate (ERC-8507, 2.0.3): A's owner bars B through A's account; A's pre-check refuses B's tender for who B is —
    // the guard's view, nothing sent — and the lift restores B
    const aafA = k.fact<import("./aaf.js").GenesisAdmission>("admission.A");
    if (aafA) {
      const { denyCall, liftCall } = await import("./aaf.js");
      if (!submitted) {
        const d1 = denyCall(this, aafA, B.address);
        await A.execute("T3.A.aaf.deny1", d1.target, d1.data, { by: "owner" });
        const sentBefore = await this.world.provider.getTransactionCount(A.operatorAddress);
        const refused = await this.precheck(A, tokenId);
        const sentAfter = await this.world.provider.getTransactionCount(A.operatorAddress);
        this.check("T3", "A.aaf.denied", !refused.ok && /on the owner's deny list -> deny, refuse/.test(refused.detail) && sentBefore === sentAfter, `A's owner added B to A's deny list; A's pre-check: ${refused.detail}; the operator sent nothing (nonce ${sentBefore} -> ${sentAfter})`, ["T3.A.aaf.lift1"]);
      } else this.skipped("T3", "A.aaf.denied", "replayed run: the submission was already made");
      const l1 = liftCall(this, aafA, B.address);
      if (!submitted || k.store.get("T3.A.aaf.lift1")) await A.execute("T3.A.aaf.lift1", l1.target, l1.data, { by: "owner" });
    } else this.skipped("T3", "A.aaf.denied", "the world has no ERC-8507 registry, guard and FOGA identity evaluator");

    if (!submitted) {
      const pre = await this.precheck(A, tokenId);
      this.check("T3", "A.precheck", pre.ok, pre.detail);
      if (!pre.ok) throw new Error(`A refuses the task: ${pre.detail}`);
    } else this.skipped("T3", "A.precheck", "replayed run: the submission was already made");

    const pkg = await verifiedPackage(k, join(this.cfg.skillsDir, "foga-probe"), BigInt(probeSkill.tokenId));
    this.check("T3", "A.skill.verified", pkg.packageHash === spec.packageHash, `local package ${pkg.packageHash.slice(0, 10)}… matches token ${probeSkill.tokenId} and the task's packageHash`);

    const started = Date.now();
    const run = await runProbeIsolated({ worldPath: this.cfg.worldPath, rpc: this.cfg.rpc, bundlePath: this.cfg.bundlePath, input: spec.input });
    const reproduced = hashlock.answerHash(run.answer) === spec.acceptance.answerHash;
    // The probe reads the chain at block N. A run replayed long after N against an endpoint that no longer serves state
    // that old (a public cluster of non-archive nodes keeps about 128 blocks) cannot reproduce the answer the chain
    // accepted; the settlement checked below is the proof of that answer, so the re-run is recorded as skipped, not failed.
    const stale = settled && !reproduced;
    if (!stale) this.check("T3", "A.answer", reproduced, `isolated run (${Date.now() - started} ms): sha256(answer) matches the committed answerHash`);
    else this.skipped("T3", "A.answer", `replayed run: the probe re-run at block ${blockN} does not reproduce the committed answer any more (the endpoint no longer serves state at that block); the settlement on chain is the proof of the original answer`);
    // the result hash and the run receipt are fixed by the first run: the submission was made from them (a stale
    // replay takes the result hash from the submission the chain holds)
    const receiptDoc = await k.memo("T3.A.runReceipt", () => ({ schema: "foga.run-receipt/1", skill: "foga-probe", packageHash: pkg.packageHash, tokenId: probeSkill.tokenId, input: spec.input, answerHash: hashlock.answerHash(run.answer), fulfiller: accountRef(chainId, A.address), worker: "isolated child process, view calls only" }));
    let resultHash = k.fact<string>("T3.resultHash") ?? (stale ? ZERO32 : hashlock.resultHash(run.answer, A.address));

    const submit = await A.execute("T3.A.submit", k.tenders.address, k.tenders.encodeSubmit(tokenId, resultHash, dataUriJcs(receiptDoc)));
    const submissionId = k.tenders.submissionIdFromReceipt(submit.receipt);
    k.setFact("T3.submissionId", submissionId.toString());
    if (resultHash === ZERO32) resultHash = (await k.tenders.submissionOf(tokenId, submissionId)).resultHash;
    k.setFact("T3.resultHash", resultHash);

    // negatives, while the submission is still pending
    if (!settled) {
      const wrong = await this.wouldRevert(A, k.tenders.address, k.tenders.encodeSettle(tokenId, submissionId, Buffer.from(run.answer + " ", "utf8")));
      this.check("T3", "wrong.answer.refused", wrong !== null && /verification failed/.test(wrong), `settling with a wrong proof reverts: ${wrong}`);
    } else this.skipped("T3", "wrong.answer.refused", "replayed run: the tender was already settled");
    if (!stale) {
      const verifier = k.tenders.hashlockVerifier();
      const asA = await verifier.verifyFulfillment(k.tenders.address, tokenId, submissionId, A.address, resultHash, Buffer.from(run.answer, "utf8"));
      const asB = await verifier.verifyFulfillment(k.tenders.address, tokenId, submissionId, B.address, resultHash, Buffer.from(run.answer, "utf8"));
      this.check("T3", "copy.refused", asA === true && asB === false, `verifyFulfillment with A's resultHash: as A ${asA}, as another fulfiller ${asB} (resultHash binds the account)`);
    } else this.skipped("T3", "copy.refused", "replayed run: the original answer cannot be reproduced from this endpoint (see A.answer)");

    // a denial after the tender was taken: what A committed to is settled as agreed (the gate is for new commitments only)
    if (aafA && (!settled || k.store.get("T3.A.aaf.deny2"))) {
      const d2 = (await import("./aaf.js")).denyCall(this, aafA, B.address);
      await A.execute("T3.A.aaf.deny2", d2.target, d2.data, { by: "owner" });
    }
    const balanceBefore = await A.balance();
    const settle = await A.execute("T3.A.settle", k.tenders.address, k.tenders.encodeSettle(tokenId, submissionId, Buffer.from(run.answer, "utf8")));
    const balanceAfter = await A.balance();
    if (aafA && k.store.get("T3.A.aaf.deny2")) {
      const { genesisAssess, liftCall } = await import("./aaf.js");
      const view = await genesisAssess(this, aafA.bindingId, B.address);
      const accepted = (await k.tenders.submissionOf(tokenId, submissionId)).status === 1;
      this.check("T3", "A.aaf.unaffected", accepted && view.disposition === "refuse", `with B on A's deny list (the guard: ${view.outcome}, ${view.disposition}) A's settlement of the tender it took went through: submission ${submissionId} accepted`, ["T3.A.aaf.lift2"]);
      const l2 = liftCall(this, aafA, B.address);
      await A.execute("T3.A.aaf.lift2", l2.target, l2.data, { by: "owner" });
    }
    const credit = await k.tenders.creditOf(tokenId, A.address);
    let withdrawTx: string | null = null;
    if (credit > 0n) {
      const w = await A.execute("T3.A.withdraw", k.tenders.address, k.tenders.encodeWithdrawCredit(tokenId, A.address));
      withdrawTx = w.txHash;
    }
    const paid = (await A.balance()) - balanceBefore;

    k.evidence("T3", "tender", {
      tokenId: tokenId.toString(),
      demander: B.address,
      fulfiller: A.address,
      subject: C.address,
      block: blockN,
      answerHash,
      resultHash,
      submissionId: submissionId.toString(),
      reward: reward.toString(),
      paidToA: paid.toString(),
      creditPath: credit > 0n ? "settlement credited; withdrawn" : "paid at settlement (the account can receive)",
      flowGate: k.fact("T3.flowGate") ?? null,
      runReceipt: receiptDoc,
      txs: { mint: mint.txHash, fund: k.store.get("T3.B.fund")?.txHash, commit: k.store.get("T3.B.commit")?.txHash, ard: k.store.get("T3.B.ard")?.txHash ?? null, submit: submit.txHash, settle: settle.txHash, withdraw: withdrawTx },
    });

    // checks (memo T3 "expected")
    const sub = await k.tenders.submissionOf(tokenId, submissionId);
    this.check("T3", "submission.accepted", sub.status === 1 && sub.machineSettled === true && getAddress(sub.fulfiller) === getAddress(A.address), `submissionOf(${tokenId}, ${submissionId}) = status ${sub.status} (1 = Accepted), machineSettled ${sub.machineSettled}, fulfiller ${sub.fulfiller}`);
    if (!settled) this.check("T3", "A.paid", paid === reward && balanceAfter >= balanceBefore, `A's account balance rose by ${paid} wei (reward ${reward})`);
    else this.skipped("T3", "A.paid", "replayed run: the tender was already settled");
    const count = await k.tenders.submissionCount(tokenId);
    this.check("T3", "submissions.one", count === 1n, `submissionCountOf(${tokenId}) = ${count}`);
    const escrowAfter = await k.tenders.escrowBalanceOf(tokenId);
    this.check("T3", "escrow.spent", escrowAfter === 0n, `escrowBalanceOf(${tokenId}) = ${escrowAfter} after settlement`);
    // negative: a second settlement of the same submission must fail (maxCompletions reached, not pending)
    const again = await this.wouldRevert(A, k.tenders.address, k.tenders.encodeSettle(tokenId, submissionId, Buffer.from(run.answer, "utf8")));
    this.check("T3", "settle.twice.refused", again !== null, `second settleFulfillment reverts: ${again}`);
    // negative: a second completion beyond maxCompletions is refused at submission
    const second = await this.wouldRevert(B, k.tenders.address, k.tenders.encodeSubmit(tokenId, hashlock.resultHash(run.answer, B.address), "second"));
    this.check("T3", "second.completion.refused", second !== null, `a further submission after the single completion reverts: ${second}`);

    // the guard after the lifts: B — an ERC-8004 identity it owns, presented by its anchor — proceeds as identified; an account
    // that presents none proceeds by A's default rule (unidentified: proceed); W, an EOA without an anchor, stands for it
    if (aafA) {
      const { genesisAssess } = await import("./aaf.js");
      const vb = await genesisAssess(this, aafA.bindingId, B.address);
      this.check("T3", "B.aaf.identified", vb.outcome === "allow" && vb.disposition === "proceed" && vb.findings[0]?.reasonText === "IDENTITY_OWNED" && vb.denySide === "no-match", `assess(A's binding, B) = ${vb.outcome}, ${vb.disposition} (allow list: ${vb.findings[0]?.reasonText}; deny list: ${vb.findings[1]?.reasonText})`);
      const vw = await genesisAssess(this, aafA.bindingId, k.address("W"));
      this.check("T3", "W.aaf.unidentified", vw.outcome === "not-applicable" && vw.disposition === "proceed" && vw.findings[0]?.reasonText === "IDENTITY_NOT_PRESENTED", `assess(A's binding, W) = ${vw.outcome}, ${vw.disposition} (${vw.findings[0]?.reasonText}): an account without an identity proceeds under A's default rule`);
    }

    // the predicate-pattern proof over this completion (S_pred), see t3-zk.ts
    const settledAt = await k.memo("T3.A.settledAt", async () => (await this.world.provider.getBlock(settle.receipt.blockNumber))!.timestamp);
    await (await import("./t3-zk.js")).predicateProof(this, A, { tokenId, submissionId, settledAt });

    // 2.0.5: A meters its model requests (ERC-8506): its series through the account, a zero-usage receipt, the same request
    // refused, a usage not reported released, a request a stopped node left open released on resumption (aito.ts)
    await (await import("./aito.js")).aitoDrill(this, A);
  }

  /** The kernel's pre-commitment check: liveness, safety verdict, budget, deadline. */
  async precheck(cell: Cell, tokenId: bigint): Promise<{ ok: boolean; detail: string }> {
    const k = this.kernel;
    const problems: string[] = [];
    const state = await k.aid.stateName(cell.address);
    if (state !== "ACTIVE") problems.push(`anchor ${state}`);
    const status = await cell.status();
    if (status.verdict !== 1) problems.push(`safety ${status.verdictName} [${status.reasonNames.join(",")}]`);
    const gas = await k.balance(cell.operatorAddress);
    const gasFloor = await operatorGasFloor(k, cell.roles.operator as Role);
    if (gas < gasFloor) problems.push(`operator gas ${gas} wei below the budget floor ${gasFloor} wei`);
    const terms = await k.tenders.terms(tokenId);
    const now = await this.world.blockTimestamp();
    if (terms.submitBy !== 0n && BigInt(now) > terms.submitBy) problems.push("past submitBy");
    if (terms.settleBy !== 0n && BigInt(now) > terms.settleBy) problems.push("past settleBy");
    if (await k.tenders.isCancelled(tokenId)) problems.push("tender cancelled");
    const escrow = await k.tenders.escrowBalanceOf(tokenId);
    if (escrow < terms.rewardPerCompletion) problems.push(`escrow ${escrow} below reward ${terms.rewardPerCompletion}`);
    // the flow gate (ERC-8489, 1.0.0): the demander holds SUBMIT in the world's market — the registry's four-valued read, kept as
    // obtained; a read that fails is a failed call, not a verdict
    let flow = "no market";
    const market = marketOf(this);
    if (market) {
      const demander: string = await k.tenders.contract().ownerOf(tokenId);
      try {
        flow = outcomeName(await k.flows.evaluateNow(market, k.flows.subjectOf(demander), ROLES.submit));
        if (flow !== "SATISFIED") problems.push(`the demander ${demander} does not hold SUBMIT in the market: ${flow}`);
      } catch (e) {
        problems.push(`the demander's role could not be read (${(e as Error).message.slice(0, 80)}): not a verdict, the tender is not taken now`);
        flow = "unreadable";
      }
    }
    // the admission gate (ERC-8507, 2.0.3): the demander under the cell's binding — the guard's view, nothing sent
    const owner: string = await k.tenders.contract().ownerOf(tokenId);
    const named = [...this.cells.entries()].find(([, c]) => getAddress(c.address) === getAddress(cell.address))?.[0] ?? null;
    const primeAddress = this.kernel.fact<string>("T9.Aprime.address");
    const X: string | null = named ?? (primeAddress && getAddress(primeAddress) === getAddress(cell.address) ? "A-prime" : null);
    const admission = X ? await (await import("./aaf.js")).genesisAdmissionProblem(this, X, owner) : null;
    if (admission) problems.unshift(admission);
    return problems.length ? { ok: false, detail: problems.join("; ") } : { ok: true, detail: `anchor ACTIVE, safety Satisfied, operator gas ${gas} wei, escrow ${escrow} wei, deadlines open${market ? `, the demander's SUBMIT in the market ${flow}` : ""}${X && this.kernel.fact(`admission.${X}`) ? ", the demander admitted under the cell's binding" : ""}` };
  }

  /** eth_estimateGas as the cell's operator: the decoded revert reason, or null when the call would succeed. */
  async wouldRevert(cell: Cell, target: string, data: string, by: "operator" | "owner" = "operator"): Promise<string | null> {
    return this.wouldRevertCall(by === "owner" ? cell.ownerAddress : cell.operatorAddress, cell.address, cell.iface.encodeFunctionData("execute", [target, 0n, data]));
  }

  /** eth_estimateGas of an arbitrary call: the decoded revert reason, or null when it would succeed. */
  async wouldRevertCall(from: string, to: string, data: string, value = 0n): Promise<string | null> {
    try {
      await this.world.provider.estimateGas({ from, to, data, value });
      return null;
    } catch (e: any) {
      return this.kernel.tx.decoder.explain(e);
    }
  }
}
