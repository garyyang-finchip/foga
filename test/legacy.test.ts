import assert from "node:assert/strict";
import { test } from "node:test";
import { Interface } from "ethers";
import { artifactAt, generationIndex, generationOfBundleHash, interfaceIdAt, interfacesAt, legacyGenerationOf } from "../src/bundle/legacy.js";
import { loadBundle } from "../src/bundle/load.js";
import { ACCF, ACCF_INTERFACE_IDS, ACCF_INTERFACE_IDS_V012, Completeness } from "../src/core/accf.js";
import { AIFP, AIFP_INTERFACE_IDS, AIFP_INTERFACE_IDS_V011 } from "../src/core/aifp.js";
import { AMM_CONTRACT, AMM_INTERFACE_ID, AMM_INTERFACE_ID_REV1, Meditation } from "../src/core/amm.js";
import { policyInputOf, selfPolicyDocument } from "../src/core/completeness.js";
import { World } from "../src/core/world.js";
import { buildProbePlan } from "../src/doctor/probe.js";
import { operatorScope } from "../src/genesis/operator-scope.js";
import type { WorldContract, WorldFile } from "../src/world/types.js";
import { attachedEntry } from "../src/world/deploy.js";

/**
 * Two revisions in one program (2.1.3, docs/version-lock.md): a world entry written before 2.1.3 carries no lock and is
 * read with the artifact of the 2026-11-30 generation (artifacts/legacy.json) wherever its contract changed since; an
 * entry stamped with the bundle's lock is read with the bundle. The module code takes each world as it is: the report,
 * the policy, the scope selectors and the doctor's interface ids follow the revision the entry is read with.
 */
const bundle = loadBundle();
const LEGACY = "2026-11-30";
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

test("the legacy file: one generation, the 2.1.2 bundle's, with the contracts that changed after it", () => {
  assert.equal(bundle.lockedAt, "2026-12-03");
  const gens = bundle.legacy?.generations ?? [];
  assert.equal(gens.length, 1);
  const g = gens[0];
  assert.equal(g.lock, LEGACY);
  assert.equal(g.foga, "2.1.2");
  assert.equal(g.bundleHash, "0xc133d6d2e5482be972c56ded3eef877bd7f01117985dbc779b2c2fdaac475a4a");
  assert.equal(g.nextBundleHash, bundle.hash, "the generation was measured against this bundle");
  for (const c of Object.values(g.contracts)) assert.equal((c as { bytecode?: string }).bytecode, undefined, `${c.key}: no code is carried`);
  // the contracts that changed their ABI are all there; one that did not is not
  for (const k of ["agent-meditation-mechanism:AgentMeditationRegistry", "ai-cell-completeness:ACCFStatementRegistry", "aif-paradigm:AIFPEventAnchor", "swarm-ai-framework:ERC8004Eligibility", "ai-dispute-resolution:ADRFBindingModule"]) assert.ok(g.contracts[k], k);
  assert.equal(g.contracts["skill-token-standard:SkillToken"], undefined);
  assert.ok(g.added.includes("agent-meditation-mechanism:IAgentMeditationStart"));
  assert.equal(generationOfBundleHash(bundle, g.bundleHash)?.lock, LEGACY);
});

test("generations: an unmarked entry is the oldest, the bundle's lock (or a newer one) is the bundle's, a lock between two is the next", () => {
  assert.equal(generationIndex(bundle, undefined), 0);
  assert.equal(generationIndex(bundle, LEGACY), 0);
  assert.equal(generationIndex(bundle, "2026-12-03"), -1);
  assert.equal(generationIndex(bundle, "2027-01-01"), -1);
  assert.equal(generationIndex(bundle, "2026-11-01"), 0);
  const key = "agent-meditation-mechanism:AgentMeditationRegistry";
  assert.equal(artifactAt(bundle, key, undefined), bundle.legacy!.generations[0].contracts[key]);
  assert.equal(artifactAt(bundle, key, "2026-12-03"), bundle.contracts[key]);
  // an unchanged contract is the bundle's whatever the lock
  assert.equal(artifactAt(bundle, "skill-token-standard:SkillToken", undefined), bundle.contracts["skill-token-standard:SkillToken"]);
  // a contract added after the generation did not exist under it: the bundle's
  assert.equal(legacyGenerationOf(bundle, "agent-meditation-mechanism:IAgentMeditationStart", undefined), undefined);
});

test("the World reads each entry with its own generation: ERC-8490, ERC-8523, ERC-8489, ERC-8447", () => {
  const old = worldOf(undefined);
  const now = worldOf("2026-12-03");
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

test("the self policy: a 0.1.2 registry takes the document a cell registered before, and refuses window limits instead of dropping them", () => {
  const account = addr(0xa1);
  const old = new Completeness(worldOf(undefined));
  const now = new Completeness(worldOf("2026-12-03"));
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
  const now = worldOf("2026-12-03");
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
  assert.ok(ids("2026-12-03", AMM_CONTRACT).includes(AMM_INTERFACE_ID));
  assert.ok(ids(undefined, ACCF.statements).includes(ACCF_INTERFACE_IDS_V012.IACCFStatements));
  assert.ok(ids("2026-12-03", ACCF.statements).includes(ACCF_INTERFACE_IDS.IACCFStatements));
  assert.ok(ids(undefined, AIFP.participation).includes(AIFP_INTERFACE_IDS_V011.IAIFPParticipationRegistry));
  assert.ok(ids("2026-12-03", AIFP.participation).includes(AIFP_INTERFACE_IDS.IAIFPParticipationRegistry));
  // the extension check of a packaged world asks for the same ids
  assert.equal(interfaceIdAt(bundle, "agent-meditation-mechanism", AMM_INTERFACE_ID, undefined), AMM_INTERFACE_ID_REV1);
  assert.equal(interfaceIdAt(bundle, "aif-paradigm", AIFP_INTERFACE_IDS.IAIFPCompositeVerifier, undefined), AIFP_INTERFACE_IDS_V011.IAIFPCompositeVerifier);
  assert.equal(interfaceIdAt(bundle, "aif-paradigm", AIFP_INTERFACE_IDS.IAIFPEventAnchor, undefined), AIFP_INTERFACE_IDS.IAIFPEventAnchor, "an unchanged interface keeps its id");
  // an interface added after the generation is not among the ones a legacy entry is expected to declare
  assert.ok(!interfacesAt(bundle, "agent-meditation-mechanism", undefined).some((c) => c.name === "IAgentMeditationStart"));
  assert.ok(interfacesAt(bundle, "agent-meditation-mechanism", "2026-12-03").some((c) => c.name === "IAgentMeditationStart"));
});

test("attach stamps the bundle's lock on what it attaches, unless the config declares an older one", () => {
  const c = { address: addr(0xbeef), bundleKey: "agent-meditation-mechanism:AgentMeditationRegistry" };
  assert.equal(attachedEntry(c, AMM_CONTRACT, bundle).lock, "2026-12-03");
  assert.equal(attachedEntry({ ...c, lock: LEGACY }, AMM_CONTRACT, bundle).lock, LEGACY);
  assert.equal(attachedEntry({ address: addr(0xbeef) }, "identity8004", bundle).lock, undefined, "an entry the bundle does not build carries no lock");
});
