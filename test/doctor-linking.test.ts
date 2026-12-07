import assert from "node:assert/strict";
import { test } from "node:test";
import { loadBundle } from "../src/bundle/load.js";
import { evaluate } from "../src/doctor/doctor.js";
import type { ProbePlan, ProbeResults } from "../src/doctor/probe.js";
import { linkBytecode } from "../src/util/bytecode.js";
import type { WorldFile } from "../src/world/types.js";

/**
 * Layer 4, linking (3.0.0): the runtime identity masks the link slots, so the doctor reads what they hold — the address of
 * the library of that name in the world, or a miswired registry. ERC-8536's RecruitmentRegistry and its PlacementLib.
 */
const bundle = loadBundle();
const REGISTRY = "swarm-task-recruitment:RecruitmentRegistry";
const LIB = "0x00000000000000000000000000000000000a1b01";
const OTHER = "0x00000000000000000000000000000000000a1b02";

function judge(contracts: WorldFile["contracts"], linkedTo: string) {
  const art = bundle.contracts[REGISTRY];
  const code = linkBytecode(art.deployedBytecode, art.deployedLinkReferences, () => linkedTo);
  const world = { schema: "foga.world/1", worldId: "linking-test", chainId: 31337, contracts } as unknown as WorldFile;
  const plan: ProbePlan = { schema: "foga.probe/1", worldId: world.worldId, chainId: 31337, bundleHash: bundle.hash, requests: [] };
  const probe: ProbeResults = { schema: "foga.probe-results/1", worldId: world.worldId, at: "2026-12-07T00:00:00Z", rpc: "test", results: { chainId: { result: "0x7a69" }, blockNumber: { result: "0x1" }, "code:8536/RecruitmentRegistry": { result: code } } };
  const report = evaluate(world, bundle, plan, probe, "replay");
  return { linked: report.results.find((r) => r.layer === 4 && r.subject === "8536/RecruitmentRegistry" && r.check === "linked(PlacementLib)")!, l3: report.perContract["8536/RecruitmentRegistry"].layer3, l4: report.perContract["8536/RecruitmentRegistry"].layer4 };
}

test("a registry linked to the world's library passes; the layer-3 identity is the same whichever address is linked", () => {
  const r = judge({ "8536/PlacementLib": { address: LIB, bundleKey: "swarm-task-recruitment:PlacementLib" }, "8536/RecruitmentRegistry": { address: "0x00000000000000000000000000000000000a1b10", bundleKey: REGISTRY, libraries: { PlacementLib: LIB } } }, LIB);
  assert.equal(r.linked.verdict, "Pass", r.linked.detail);
  assert.equal(r.l3, "Pass");
  assert.equal(r.l4, "Pass");
});

test("a registry linked to another library address fails at layer 4, though its layer-3 identity matches", () => {
  const r = judge({ "8536/PlacementLib": { address: LIB, bundleKey: "swarm-task-recruitment:PlacementLib" }, "8536/RecruitmentRegistry": { address: "0x00000000000000000000000000000000000a1b10", bundleKey: REGISTRY } }, OTHER);
  assert.equal(r.l3, "Pass", "the link slots are masked in the identity");
  assert.equal(r.linked.verdict, "Fail");
  assert.equal(r.linked.actual, OTHER);
  assert.equal(r.l4, "Fail");
});

test("a world file recording another library than it lists fails; a world without the library says what the slots hold", () => {
  const inconsistent = judge({ "8536/PlacementLib": { address: LIB, bundleKey: "swarm-task-recruitment:PlacementLib" }, "8536/RecruitmentRegistry": { address: "0x00000000000000000000000000000000000a1b10", bundleKey: REGISTRY, libraries: { PlacementLib: OTHER } } }, LIB);
  assert.equal(inconsistent.linked.verdict, "Fail");
  assert.match(inconsistent.linked.detail ?? "", /records .* as linked at deployment/);
  const absent = judge({ "8536/RecruitmentRegistry": { address: "0x00000000000000000000000000000000000a1b10", bundleKey: REGISTRY } }, OTHER);
  assert.equal(absent.linked.verdict, "NotApplicable");
  assert.match(absent.linked.detail ?? "", new RegExp(OTHER));
});
