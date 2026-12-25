import assert from "node:assert/strict";
import { test } from "node:test";
import { Interface } from "ethers";
import { artifactAt, generationIndex, generationOfBundleHash, interfaceIdAt, interfacesAt, legacyGenerationOf } from "../src/bundle/legacy.js";
import { loadBundle } from "../src/bundle/load.js";
import { ACCF, ACCF_INTERFACE_IDS, ACCF_INTERFACE_IDS_V012, Completeness } from "../src/core/accf.js";
import { AIFP, AIFP_INTERFACE_IDS, AIFP_INTERFACE_IDS_V011 } from "../src/core/aifp.js";
import { AMM_CONTRACT, AMM_INTERFACE_ID, AMM_INTERFACE_ID_REV1, Meditation } from "../src/core/amm.js";
import { policyInputOf, selfPolicyDocument } from "../src/core/completeness.js";
import { nativeTerms, Tenders } from "../src/core/tenders.js";
import { World } from "../src/core/world.js";
import { buildProbePlan } from "../src/doctor/probe.js";
import { operatorScope } from "../src/genesis/operator-scope.js";
import type { WorldContract, WorldFile } from "../src/world/types.js";
import { attachedEntry } from "../src/world/deploy.js";

/**
 * Two revisions in one program (2.1.3, docs/version-lock.md): a world entry written before 2.1.3 carries no lock and is
 * read with the artifact of the 2026-11-30 generation (artifacts/legacy.json) wherever its contract changed since; an
 * entry 2.1.3 or 2.1.4 wrote carries the lock of 2026-12-03 and is read with that generation's artifact wherever its
 * contract changed under 3.0.0 (ERC-8414, ERC-8468, ERC-8471); an entry 3.0.0 or 3.0.1 wrote carries the lock of
 * 2026-12-07 and is read with that generation's artifact where its contract changed under 3.0.2 (ERC-8444's task adapter);
 * an entry 3.0.2 wrote carries 2026-12-08 and is read with that generation's artifact where its contract changed under
 * 3.1.0 (ERC-8536 revision 2, ERC-8537 0.3.1); an entry 3.1.0 or 3.1.1 wrote carries 2026-12-12 and is read with that
 * generation's artifact where its contract changed under 3.2.0 (ERC-8548 revision 2, the identity stub with the official
 * semantics); an entry 3.2.0 or 3.2.1 wrote carries 2026-12-13 and is read with that generation's artifact where its contract
 * changed under 4.0.0 (ERC-8536 revision 3, ERC-8548 revision 4); an entry stamped with the bundle's lock is read with the bundle. The module code takes each world as it is: the report, the policy, the mint, the scope selectors and the
 * doctor's interface ids follow the revision the entry is read with.
 */
const bundle = loadBundle();
const LEGACY = "2026-11-30";
const PREVIOUS = "2026-12-03";
const V3 = "2026-12-07";
const V302 = "2026-12-08";
const V31 = "2026-12-12";
const V32 = "2026-12-13";
const NOW = "2026-12-25";
const addr = (n: number) => "0x" + n.toString(16).padStart(40, "0");

function worldOf(lock: string | undefined): World {
  const keys: Record<string, string> = {
    [AMM_CONTRACT]: "agent-meditation-mechanism:AgentMeditationRegistry",
    [ACCF.units]: "ai-cell-completeness:ACCFUnitRegistry",
    [ACCF.profiles]: "ai-cell-completeness:ACCFProfileRegistry",
    [ACCF.statements]: "ai-cell-completeness:ACCFStatementRegistry",
    [AIFP.participation]: "aif-paradigm:AIFPParticipationRegistry",
    [AIFP.verifier]: "aif-paradigm:AIFPCompositeVerifier",
    [AIFP.anchor]: "aif-paradigm:AIFPEventAnchor",
    "8447/ERC8004Eligibility": "swarm-ai-framework:ERC8004Eligibility",
    "8338/SkillToken": "skill-token-standard:SkillToken",
  };
  const contracts: Record<string, WorldContract> = {};
  Object.entries(keys).forEach(([id, bundleKey], i) => (contracts[id] = { address: addr(0x1000 + i), bundleKey, ...(lock ? { lock } : {}) }));
  const file: WorldFile = { schema: "foga.world/1", worldId: `test-${lock ?? "unmarked"}`, name: "test", network: "anvil", chainId: 31337, mode: "deployed", bundleHash: null, batch: "", forkSourceBlock: null, deployer: null, identity8004: { mode: "stub", address: addr(1) }, params: {} as never, contracts, wiring: {}, steps: [], notes: [] };
  return new World(file, bundle, {} as never);
}

test("the legacy file: six generations in a chain, the 2.1.2, 2.1.4, 3.0.1, 3.0.2, 3.1.1 and 3.2.1 bundles, each with what changed after it", () => {
  assert.equal(bundle.lockedAt, NOW);
  const gens = bundle.legacy?.generations ?? [];
  assert.deepEqual(gens.map((g) => [g.lock, g.foga]), [[LEGACY, "2.1.2"], [PREVIOUS, "2.1.4"], [V3, "3.0.1"], [V302, "3.0.2"], [V31, "3.1.1"], [V32, "3.2.1"]]);
  const [g, h, v, w, x, y] = gens;
  assert.equal(g.bundleHash, "0xc133d6d2e5482be972c56ded3eef877bd7f01117985dbc779b2c2fdaac475a4a");
  assert.equal(h.bundleHash, "0x443b430522af1874f16d9bfe2abf7a8567926fb8d7e374848c2b26cc3237d2ea", "the bundle 2.1.3 built and 2.1.4 published");
  assert.equal(g.nextBundleHash, h.bundleHash, "each generation is measured against the next one");
  assert.equal(h.nextBundleHash, v.bundleHash);
  assert.equal(v.bundleHash, "0xea370dfc794827c4378b7fc4e178fbc8d69beade21ae914d84e25227979a82f1", "the bundle 3.0.0 built and 3.0.1 published");
  assert.equal(v.nextBundleHash, w.bundleHash);
  assert.equal(w.bundleHash, "0xaef28038b978d66fc459368b40c022558bfd6751d6112f0230894bd7e80b4ace", "the bundle 3.0.2 built and published");
  assert.equal(w.nextBundleHash, x.bundleHash);
  assert.equal(x.bundleHash, "0x2a9d38be4c7b60747884a0a77f5718e266f5dad107e61190704278ceeb74b074", "the bundle 3.1.0 built and 3.1.1 published");
  assert.equal(x.nextBundleHash, y.bundleHash);
  assert.match(y.bundleHash, /^0x22d1aabc/, "the bundle 3.2.0 built and 3.2.1 published");
  assert.equal(y.nextBundleHash, bundle.hash, "the last one against this bundle");
  // 4.0.0: ERC-8536 revision 3 (the two-sided terms offer, the frozen selection; new interface ids) and ERC-8548 revision 4
  // (kind-2 grants under their controller; the Close record unchanged, the registry's ABI not)
  assert.deepEqual(Object.keys(y.contracts).sort(), ["agent-trial-balance:ATBRegistry", "agent-trial-balance:ATBRegistryLogic", "agent-trial-balance:IATBRegistry", "swarm-task-recruitment:AscendingBidSelection", "swarm-task-recruitment:IRecruitmentRegistry", "swarm-task-recruitment:ISelectionModule", "swarm-task-recruitment:PlacementLib", "swarm-task-recruitment:RecruitmentRegistry"]);
  assert.deepEqual(y.changed["swarm-task-recruitment:IRecruitmentRegistry"], ["abi", "interfaceId"]);
  assert.deepEqual(y.changed["swarm-task-recruitment:RecruitmentRegistry"], ["abi", "runtimeIdentity", "linkReferences"]);
  assert.ok(y.added.includes("swarm-entropy-framework:SwarmEntropyRegistry") && y.added.includes("swarm-entropy-framework:SEFMeasureRegistry") && y.added.includes("agent-random-walk:ARWEntryResolver"));
  assert.deepEqual(y.interfaceIds, { "swarm-task-recruitment": { IRecruitmentRegistry: { computed: "0x79300075", upstream: "0x79300075", match: true, source: "assets/erc-8536/vectors/interface-ids.json" }, ISelectionModule: { computed: "0x3372a1f4", upstream: "0x3372a1f4", match: true, source: "assets/erc-8536/vectors/interface-ids.json" } } });
  // 3.2.0: ERC-8548 revision 2 (the authorization re-checked at every close) and the identity stub with the official
  // semantics (permissions, the wallet's signature); the stub's ERC-1271 helper is gone
  assert.deepEqual(Object.keys(x.contracts).sort(), ["agent-trial-balance:ATBRegistry", "agent-trial-balance:ATBRegistryLogic", "agent-trial-balance:IATBRegistry", "foga:IERC1271Stub", "foga:Identity8004Stub"]);
  assert.deepEqual(x.changed["foga:Identity8004Stub"], ["abi", "runtimeIdentity"]);
  assert.deepEqual(x.changed["foga:IERC1271Stub"], ["removed"]);
  assert.ok(x.added.includes("erc-8004-contracts:ReputationRegistryUpgradeable") && x.added.includes("agent-income-statements:IncomeStatementVerifier") && x.added.includes("foga:FogaTestAsset"));
  assert.deepEqual(x.interfaceIds, {});
  // 3.1.0: ERC-8536 revision 2 (the bond deposit, the signed assent) and ERC-8537 0.3.1 (the minimum intake, the close statement)
  assert.deepEqual(Object.keys(w.contracts).sort(), [
    "agent-coevolution:AgentCoevolutionRegistry",
    "agent-coevolution:CandidateModule",
    "agent-coevolution:CoevolutionStorage",
    "agent-coevolution:IAgentCoevolution",
    "agent-coevolution:ICoevolutionErrors",
    "agent-coevolution:SessionModule",
    "agent-coevolution:StatementModule",
    "agent-coevolution:ViewModule",
    "swarm-task-recruitment:NativeBondModule",
    "swarm-task-recruitment:RecruitmentRegistry",
  ]);
  assert.deepEqual(w.changed["swarm-task-recruitment:RecruitmentRegistry"], ["runtimeIdentity", "linkReferences"], "the assent digest moved (and with the code, the library's link offsets); the ABI did not");
  assert.deepEqual(w.interfaceIds, { "agent-coevolution": { IAgentCoevolution: { computed: "0xeab0a16a", upstream: "0xeab0a16a", match: true, source: "assets/erc-8537/vectors/vectors.json" } } });
  for (const gen of gens) for (const c of Object.values(gen.contracts)) assert.equal((c as { bytecode?: string }).bytecode, undefined, `${c.key}: no code is carried`);
  // the contracts that changed their ABI are all there; one that did not is not
  for (const k of ["agent-meditation-mechanism:AgentMeditationRegistry", "ai-cell-completeness:ACCFStatementRegistry", "aif-paradigm:AIFPEventAnchor", "swarm-ai-framework:ERC8004Eligibility", "ai-dispute-resolution:ADRFBindingModule"]) assert.ok(g.contracts[k], k);
  assert.equal(g.contracts["skill-token-standard:SkillToken"], undefined);
  assert.ok(g.added.includes("agent-meditation-mechanism:IAgentMeditationStart"));
  // 3.0.0: the admission slot of ERC-8414, ERC-8468 revisions 13 and 14, ERC-8471 revision 9
  assert.deepEqual(Object.keys(h.contracts).sort(), [
    "agent-safety-framework:ASFEvaluation",
    "agent-safety-framework:ASFLifecycle",
    "ai-dispute-resolution:ADRFDecisionModule",
    "task-token-standard:HashlockVerifier",
    "task-token-standard:ITaskTender",
    "task-token-standard:JuryPanel",
    "task-token-standard:TaskToken",
    "task-token-standard:TaskVault",
  ]);
  assert.deepEqual(h.changed["task-token-standard:TaskToken"], ["abi", "runtimeIdentity"]);
  assert.ok(h.added.includes("task-token-standard:ITaskAdmission"));
  assert.ok(h.added.includes("agent-trial-balance:ATBRegistry"));
  assert.equal(generationOfBundleHash(bundle, g.bundleHash)?.lock, LEGACY);
  assert.equal(generationOfBundleHash(bundle, h.bundleHash)?.lock, PREVIOUS);
  // 3.0.2: ERC-8444's task adapter, which recognizes both tender kernel interface ids; nothing else moved
  assert.deepEqual(Object.keys(v.contracts), ["ard-onchain-framework:TaskAdapter"]);
  assert.deepEqual(v.changed["ard-onchain-framework:TaskAdapter"], ["abi", "runtimeIdentity"]);
  assert.deepEqual(v.added, []);
  assert.deepEqual(v.commits, { "ard-onchain-framework": "26416854e489564fc32c4a69cf9c176b703dc089" });
  assert.equal(generationOfBundleHash(bundle, v.bundleHash)?.lock, V3);
});

test("generations: an unmarked entry is the oldest, each lock its own, a lock between two the next, the bundle's lock (or a newer one) the bundle's", () => {
  assert.equal(generationIndex(bundle, undefined), 0);
  assert.equal(generationIndex(bundle, LEGACY), 0);
  assert.equal(generationIndex(bundle, "2026-12-01"), 1);
  assert.equal(generationIndex(bundle, PREVIOUS), 1);
  assert.equal(generationIndex(bundle, "2026-12-05"), 2);
  assert.equal(generationIndex(bundle, V3), 2);
  assert.equal(generationIndex(bundle, V302), 3);
  assert.equal(generationIndex(bundle, "2026-12-10"), 4, "a lock between two generations reads as the next");
  assert.equal(generationIndex(bundle, V31), 4);
  assert.equal(generationIndex(bundle, "2026-12-12T12:00"), 5, "a lock between two generations reads as the next");
  assert.equal(generationIndex(bundle, V32), 5);
  assert.equal(generationIndex(bundle, "2026-12-20"), -1, "a lock after the last generation reads as the bundle");
  assert.equal(generationIndex(bundle, NOW), -1, "the bundle's lock reads as the bundle");
  assert.equal(generationIndex(bundle, "2027-01-01"), -1);
  assert.equal(generationIndex(bundle, "2026-11-01"), 0);
  const key = "agent-meditation-mechanism:AgentMeditationRegistry";
  assert.equal(artifactAt(bundle, key, undefined), bundle.legacy!.generations[0].contracts[key]);
  assert.equal(artifactAt(bundle, key, PREVIOUS), bundle.contracts[key], "unchanged under 3.0.0: the bundle's");
  // a contract that changed in both steps: each generation its own artifact
  const asf = "agent-safety-framework:ASFLifecycle";
  assert.equal(artifactAt(bundle, asf, undefined), bundle.legacy!.generations[0].contracts[asf]);
  assert.equal(artifactAt(bundle, asf, PREVIOUS), bundle.legacy!.generations[1].contracts[asf]);
  assert.equal(artifactAt(bundle, asf, NOW), bundle.contracts[asf]);
  assert.notEqual(artifactAt(bundle, asf, undefined)!.runtimeIdentity, artifactAt(bundle, asf, PREVIOUS)!.runtimeIdentity);
  // a contract that changed only under 3.0.0: an unmarked entry reads it through the next generation
  const tt = "task-token-standard:TaskToken";
  assert.equal(artifactAt(bundle, tt, undefined), bundle.legacy!.generations[1].contracts[tt]);
  // the task adapter changed only under 3.0.2: every entry written before reads it through the 3.0.1 generation
  const ta = "ard-onchain-framework:TaskAdapter";
  for (const lock of [undefined, LEGACY, PREVIOUS, V3]) assert.equal(artifactAt(bundle, ta, lock), bundle.legacy!.generations[2].contracts[ta], String(lock));
  assert.equal(artifactAt(bundle, ta, V302), bundle.contracts[ta], "3.0.2 wrote the adapter of this lock");
  // the identity stub changed under 3.2.0: a world 3.1.x wrote reads its stub without isAuthorizedOrOwner, this one with it
  const stub = "foga:Identity8004Stub";
  assert.equal(artifactAt(bundle, stub, V31), bundle.legacy!.generations[4].contracts[stub]);
  assert.ok(!new Interface(artifactAt(bundle, stub, V31)!.abi).getFunction("isAuthorizedOrOwner"));
  assert.ok(new Interface(artifactAt(bundle, stub, NOW)!.abi).getFunction("isAuthorizedOrOwner"));
  // ERC-8548's registry: revision 1's closeOf, without the authorization the revision-2 registry records with a close
  const atb = "agent-trial-balance:ATBRegistry";
  const closeOf = (lock: string) => new Interface(artifactAt(bundle, atb, lock)!.abi).getFunction("closeOf")!.outputs[0].components!.map((c) => c.name);
  assert.ok(!closeOf(V31).includes("authorizationVerified"));
  assert.ok(closeOf(V32).includes("authorizationVerified"));
  assert.ok(closeOf(NOW).includes("authorizationVerified"));
  // ERC-8548 revision 4: ReportingGranted carries the controller; the 3.2.x generation's registry does not
  const granted = (lock: string) => new Interface(artifactAt(bundle, atb, lock)!.abi).getEvent("ReportingGranted")!.inputs.map((i) => i.name);
  assert.ok(!granted(V32).includes("controller"));
  assert.ok(granted(NOW).includes("controller"));
  // ERC-8536 revision 3: the roots of a frozen selection; a world 3.2.x wrote reads a round without them
  const str = "swarm-task-recruitment:IRecruitmentRegistry";
  assert.equal(artifactAt(bundle, str, V32), bundle.legacy!.generations[5].contracts[str]);
  assert.ok(!new Interface(artifactAt(bundle, str, V32)!.abi).getFunction("offerTerms"));
  assert.ok(new Interface(artifactAt(bundle, str, NOW)!.abi).getFunction("offerTerms"));
  assert.equal(artifactAt(bundle, ta, NOW), bundle.contracts[ta]);
  // ERC-8537's interface changed under 3.1.0: a world 3.0.x wrote reads it as 0.2.0 (no intakeClosedAt), this one as 0.3.1
  const ac = "agent-coevolution:IAgentCoevolution";
  for (const lock of [V3, V302]) assert.equal(artifactAt(bundle, ac, lock), bundle.legacy!.generations[3].contracts[ac], lock);
  assert.ok(!new Interface(artifactAt(bundle, ac, V302)!.abi).getFunction("intakeClosedAt"));
  assert.ok(new Interface(artifactAt(bundle, ac, NOW)!.abi).getFunction("intakeClosedAt"));
  assert.notEqual(new Interface(artifactAt(bundle, ac, V302)!.abi).getFunction("openSession")!.selector, new Interface(bundle.contracts[ac].abi).getFunction("openSession")!.selector, "the session config gained minIntake");
  assert.ok(!new Interface(artifactAt(bundle, ta, V3)!.abi).getFunction("TENDER_INTERFACE_ID_ADMISSION"), "the earlier adapter has one id");
  assert.ok(new Interface(bundle.contracts[ta].abi).getFunction("TENDER_INTERFACE_ID_ADMISSION"), "this one recognizes the second");
  // an unchanged contract is the bundle's whatever the lock
  assert.equal(artifactAt(bundle, "skill-token-standard:SkillToken", undefined), bundle.contracts["skill-token-standard:SkillToken"]);
  // a contract added after the generation did not exist under it: the bundle's
  assert.equal(legacyGenerationOf(bundle, "agent-meditation-mechanism:IAgentMeditationStart", undefined), undefined);
  assert.equal(legacyGenerationOf(bundle, "task-token-standard:ITaskAdmission", PREVIOUS), undefined);
});

test("the World reads each entry with its own generation: ERC-8490, ERC-8523, ERC-8489, ERC-8447", () => {
  const old = worldOf(undefined);
  const now = worldOf(NOW);
  assert.equal(old.isLegacy(AMM_CONTRACT), true);
  assert.equal(now.isLegacy(AMM_CONTRACT), false);
  assert.equal(old.isLegacy("8338/SkillToken"), false, "an unchanged contract is never legacy");
  assert.equal(old.legacyOf(AMM_CONTRACT)?.foga, "2.1.2");
  // ERC-8490: revision 1 has no per-layer times, revision 5 has; the head has eleven fields, then twelve
  assert.equal(new Meditation(old).perLayerCompletion, false);
  assert.equal(new Meditation(now).perLayerCompletion, true);
  assert.equal(new Meditation(old).interfaceId, AMM_INTERFACE_ID_REV1);
  assert.equal(new Meditation(now).interfaceId, AMM_INTERFACE_ID);
  assert.equal(old.iface(AMM_CONTRACT).getFunction("headOf")!.outputs[0].components!.length, 11);
  assert.equal(now.iface(AMM_CONTRACT).getFunction("headOf")!.outputs[0].components!.length, 12);
  assert.equal(old.hasFunction(AMM_CONTRACT, "begin"), false);
  assert.equal(now.hasFunction(AMM_CONTRACT, "begin"), true);
  // ERC-8523: window limits in a policy from 0.1.3
  assert.equal(new Completeness(old).windowLimits, false);
  assert.equal(new Completeness(now).windowLimits, true);
  // ERC-8489: the anchor's record names the binding from v0.1.3; the verifier's gas bound is a function, not a constant
  assert.equal(old.iface(AIFP.anchor).getFunction("record")!.outputs[0].components!.length, 6);
  assert.equal(now.iface(AIFP.anchor).getFunction("record")!.outputs[0].components!.length, 7);
  assert.equal(old.hasFunction(AIFP.verifier, "LEAF_GAS_LIMIT"), true);
  assert.equal(now.hasFunction(AIFP.verifier, "leafGasLimit"), true);
  // ERC-8447: v0.3 declared once, v0.5 per swarm with a bond
  assert.equal(old.iface("8447/ERC8004Eligibility").getFunction("declareAgent")!.inputs.length, 1);
  assert.equal(now.iface("8447/ERC8004Eligibility").getFunction("declareAgent")!.inputs.length, 2);
  // a contract the kernel deploys is always the bundle's
  assert.equal(old.artifact("agent-meditation-mechanism:AgentMeditationRegistry"), bundle.contracts["agent-meditation-mechanism:AgentMeditationRegistry"]);
});

test("the 3.0.0 generation: ERC-8414's admission slot, ERC-8468 and ERC-8471 read with the artifact each entry was written with", () => {
  const tokenWorld = (lock: string | undefined) => {
    const contracts: Record<string, WorldContract> = {
      "8414/TaskToken": { address: addr(0x2000), bundleKey: "task-token-standard:TaskToken", ...(lock ? { lock } : {}) },
      "8414/HashlockVerifier": { address: addr(0x2001), bundleKey: "task-token-standard:HashlockVerifier", ...(lock ? { lock } : {}) },
      "8471/ADRFDecisionModule": { address: addr(0x2002), bundleKey: "ai-dispute-resolution:ADRFDecisionModule", ...(lock ? { lock } : {}) },
      "8468/ASFLifecycle": { address: addr(0x2003), bundleKey: "agent-safety-framework:ASFLifecycle", ...(lock ? { lock } : {}) },
    };
    const file: WorldFile = { schema: "foga.world/1", worldId: `tt-${lock ?? "unmarked"}`, name: "test", network: "anvil", chainId: 31337, mode: "deployed", bundleHash: null, batch: "", forkSourceBlock: null, deployer: null, identity8004: { mode: "stub", address: addr(1) }, params: {} as never, contracts, wiring: {}, steps: [], notes: [] };
    return new World(file, bundle, {} as never);
  };
  const p = { to: addr(0xa), updateAuthority: addr(0xa), acceptanceAuthority: addr(0x2001), tdHash: "0x" + "01".repeat(32), taskHash: "0x" + "02".repeat(32), taskURI: "data:,", terms: nativeTerms(1n) };
  const policy = addr(0x3000);
  for (const lock of [undefined, LEGACY, PREVIOUS]) {
    const t = new Tenders(tokenWorld(lock));
    assert.equal(t.hasAdmissionSlot, false, `lock ${lock}: the TaskToken of 2.1.2 and 2.1.3 has no admission slot`);
    assert.equal(t.mintArgs(p).length, 7);
    assert.throws(() => t.mintArgs({ ...p, admissionAuthority: policy }), /predates ERC-8414's submission admission slot/, "a policy is refused, never dropped");
    assert.equal(t.encodeMint(p).slice(0, 10), new Interface(tokenWorld(lock).abi("8414/TaskToken")).getFunction("mintTask")!.selector);
  }
  const now = new Tenders(tokenWorld(NOW));
  assert.equal(now.hasAdmissionSlot, true);
  assert.deepEqual(now.mintArgs(p).slice(7), ["0x0000000000000000000000000000000000000000"], "an ordinary task: open submission");
  assert.deepEqual(now.mintArgs({ ...p, admissionAuthority: policy }).slice(7), [policy]);
  assert.notEqual(now.encodeMint(p).slice(0, 10), new Tenders(tokenWorld(PREVIOUS)).encodeMint(p).slice(0, 10), "mintTask changed its selector");
  // ITaskTender: 0xc319d532 before the slot, 0xeff5638b with it; the doctor asks each entry for its own
  assert.equal(interfaceIdAt(bundle, "task-token-standard", "0xeff5638b", PREVIOUS), "0xc319d532");
  assert.equal(interfaceIdAt(bundle, "task-token-standard", "0xeff5638b", undefined), "0xc319d532");
  assert.equal(interfaceIdAt(bundle, "task-token-standard", "0xeff5638b", NOW), "0xeff5638b");
  const probed = (lock: string | undefined) => buildProbePlan(tokenWorld(lock).file, bundle).requests.filter((r) => r.key.startsWith("iface:8414/TaskToken:") && r.note).map((r) => r.note);
  assert.ok(probed(PREVIOUS).includes("0xc319d532") && !probed(PREVIOUS).includes("0xeff5638b"));
  assert.ok(probed(NOW).includes("0xeff5638b"));
  assert.ok(!bundle.contracts["task-token-standard:TaskToken"].baseContracts.includes("ITaskAdmission"), "ITaskAdmission is a policy's interface, not the token's: the doctor does not expect the token to declare it");
  // ERC-8471 revision 9 and ERC-8468 revision 14: the same ABI, another runtime; each entry is judged against its own build
  for (const id of ["8471/ADRFDecisionModule", "8468/ASFLifecycle"]) {
    assert.equal(tokenWorld(PREVIOUS).isLegacy(id), true, id);
    assert.equal(tokenWorld(NOW).isLegacy(id), false, id);
    assert.deepEqual(tokenWorld(PREVIOUS).iface(id).fragments.map((f) => f.format("full")).sort(), tokenWorld(NOW).iface(id).fragments.map((f) => f.format("full")).sort(), `${id}: the same ABI`);
    assert.notEqual(tokenWorld(PREVIOUS).artifactOf(id).runtimeIdentity, tokenWorld(NOW).artifactOf(id).runtimeIdentity, `${id}: another runtime`);
  }
});

test("the self policy: a 0.1.2 registry takes the document a cell registered before, and refuses window limits instead of dropping them", () => {
  const account = addr(0xa1);
  const old = new Completeness(worldOf(undefined));
  const now = new Completeness(worldOf(NOW));
  const profileId = "0x" + "11".repeat(32);
  const withLimits = policyInputOf(selfPolicyDocument(account), profileId, "data:,");
  const without = policyInputOf(selfPolicyDocument(account, { windowLimits: false }), profileId, "data:,");
  assert.throws(() => old.encodeRegisterPolicy(withLimits), /predates window limits/);
  const legacyData = old.encodeRegisterPolicy(without);
  const legacyIface = new Interface(old.world.abi(ACCF.statements));
  assert.equal(legacyData.slice(0, 10), legacyIface.getFunction("registerPolicy")!.selector);
  const currentData = now.encodeRegisterPolicy(withLimits);
  const decoded = new Interface(now.world.abi(ACCF.statements)).decodeFunctionData("registerPolicy", currentData)[0];
  assert.deepEqual(Array.from(decoded.windowLimits, (w: any) => [BigInt(w.requirements), Number(w.maxAge), Number(w.minDuration)]), [[1n << 20n, 30 * 86_400, 0]]);
  assert.notEqual(legacyData.slice(0, 10), currentData.slice(0, 10), "registerPolicy changed its selector");
});

test("the operator scope resolves the selector of the revision each world has: ERC-8490 report, ERC-8523 registerPolicy", () => {
  const fake = (w: World) => ({ world: w, aid: { backing: null } }) as never;
  const pick = (w: World, group: "maintenance" | "completeness" | "identity", name: string) => {
    const s = operatorScope(fake(w), [group]);
    const i = s.names.findIndex((n) => n.includes(name));
    return { name: s.names[i], selector: s.selectors[i] };
  };
  const old = worldOf(undefined);
  const now = worldOf(NOW);
  // (ERC-8447's declareAgent is in the identity group, which needs registries this test world lacks: the genesis resolves it)
  for (const [group, contract, fn] of [["maintenance", AMM_CONTRACT, "report"], ["completeness", ACCF.statements, "registerPolicy"]] as const) {
    const a = pick(old, group, `${contract}.${fn}(`);
    const b = pick(now, group, `${contract}.${fn}(`);
    assert.equal(a.selector, old.iface(contract).getFunction(fn)!.selector, `${fn} on a world written before 2.1.3`);
    assert.equal(b.selector, now.iface(contract).getFunction(fn)!.selector, `${fn} on a world of this build`);
    assert.notEqual(a.selector, b.selector);
  }
});

test("the doctor probes a legacy entry for the interface ids its revision declares", () => {
  const file = (lock: string | undefined) => worldOf(lock).file;
  const ids = (lock: string | undefined, id: string) => buildProbePlan(file(lock), bundle).requests.filter((r) => r.key.startsWith(`iface:${id}:`) && r.note).map((r) => r.note);
  assert.ok(ids(undefined, AMM_CONTRACT).includes(AMM_INTERFACE_ID_REV1));
  assert.ok(!ids(undefined, AMM_CONTRACT).includes(AMM_INTERFACE_ID));
  assert.ok(ids(NOW, AMM_CONTRACT).includes(AMM_INTERFACE_ID));
  assert.ok(ids(undefined, ACCF.statements).includes(ACCF_INTERFACE_IDS_V012.IACCFStatements));
  assert.ok(ids(NOW, ACCF.statements).includes(ACCF_INTERFACE_IDS.IACCFStatements));
  assert.ok(ids(undefined, AIFP.participation).includes(AIFP_INTERFACE_IDS_V011.IAIFPParticipationRegistry));
  assert.ok(ids(NOW, AIFP.participation).includes(AIFP_INTERFACE_IDS.IAIFPParticipationRegistry));
  // the extension check of a packaged world asks for the same ids
  assert.equal(interfaceIdAt(bundle, "agent-meditation-mechanism", AMM_INTERFACE_ID, undefined), AMM_INTERFACE_ID_REV1);
  assert.equal(interfaceIdAt(bundle, "aif-paradigm", AIFP_INTERFACE_IDS.IAIFPCompositeVerifier, undefined), AIFP_INTERFACE_IDS_V011.IAIFPCompositeVerifier);
  assert.equal(interfaceIdAt(bundle, "aif-paradigm", AIFP_INTERFACE_IDS.IAIFPEventAnchor, undefined), AIFP_INTERFACE_IDS.IAIFPEventAnchor, "an unchanged interface keeps its id");
  // an interface added after the generation is not among the ones a legacy entry is expected to declare
  assert.ok(!interfacesAt(bundle, "agent-meditation-mechanism", undefined).some((c) => c.name === "IAgentMeditationStart"));
  assert.ok(interfacesAt(bundle, "agent-meditation-mechanism", NOW).some((c) => c.name === "IAgentMeditationStart"));
});

test("attach stamps the bundle's lock on what it attaches, unless the config declares an older one", () => {
  const c = { address: addr(0xbeef), bundleKey: "agent-meditation-mechanism:AgentMeditationRegistry" };
  assert.equal(attachedEntry(c, AMM_CONTRACT, bundle).lock, NOW);
  assert.equal(attachedEntry({ ...c, lock: LEGACY }, AMM_CONTRACT, bundle).lock, LEGACY);
  assert.equal(attachedEntry({ address: addr(0xbeef) }, "identity8004", bundle).lock, undefined, "an entry the bundle does not build carries no lock");
});
