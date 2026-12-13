import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TypedDataEncoder, concat, keccak256 } from "ethers";
import { loadBundle } from "../src/bundle/load.js";
import { FOGA_ACTION_LIST, FOGA_ACTIONS, STR_INTERFACE_IDS, actionLeaves, actionProof, actionRefOf, actionRoot } from "../src/core/str.js";
import { COEV_INTERFACE_IDS } from "../src/core/coevolution.js";
import { ATB_INTERFACE_IDS } from "../src/core/atb.js";

/**
 * ERC-8536 offline: the action root a FOGA cell assents with, held to the ERC's vectors (test/fixtures/str/SOURCE.md),
 * and the interface ids of the three covenants of 3.0.0 as the bundle computes them.
 */
const FIX = join("test", "fixtures", "str");
const rd = <T = any>(p: string): T => JSON.parse(readFileSync(join(FIX, p), "utf8")) as T;

test("the action root, its leaves and proofs as the vectors: keccak256 of the reference, sorted pairs", () => {
  const v = rd("action-root.json");
  assert.deepEqual(v.refs.map(actionRefOf), v.actionRefs);
  assert.deepEqual(actionLeaves(v.actionRefs), v.leaves);
  assert.equal(actionRoot(v.actionRefs.slice(0, 2)), v.root2);
  assert.equal(actionRoot(v.actionRefs), v.root3);
  assert.deepEqual(actionProof(v.actionRefs.slice(0, 2), 0), v.proofFor0In2);
  assert.deepEqual(actionProof(v.actionRefs, 2), v.proofFor2In3);
  assert.deepEqual(actionProof(v.actionRefs, 0), v.proofFor0In3);
  assert.equal(actionRoot([v.actionRefs[0]]), v.leaves[0], "a single action's root is its leaf");
});

test("the assent digest of the vectors (EIP-712, domain STR 1; revision 2 signs the charter deadline and signature too)", () => {
  const v = rd("assent-digest.json");
  const types = { Assent: [
    { name: "roundId", type: "bytes32" }, { name: "account", type: "address" }, { name: "roleId", type: "bytes32" }, { name: "termsHash", type: "bytes32" },
    { name: "dataHash", type: "bytes32" }, { name: "actionRoot", type: "bytes32" }, { name: "bid", type: "uint256" }, { name: "groupId", type: "bytes32" },
    { name: "groupSize", type: "uint16" }, { name: "expiresAt", type: "uint64" }, { name: "revocable", type: "bool" }, { name: "charterHash", type: "bytes32" },
    { name: "charterDeadline", type: "uint256" }, { name: "charterSig", type: "bytes" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
  ] };
  assert.equal(TypedDataEncoder.from(types).encodeType("Assent"), v.typeString);
  assert.equal(TypedDataEncoder.hash(v.domain, types, v.value), v.digest);
});

test("FOGA's actions: four references, one root, a proof for each", () => {
  assert.deepEqual(FOGA_ACTION_LIST, [FOGA_ACTIONS.candidate, FOGA_ACTIONS.feedback, FOGA_ACTIONS.vote, FOGA_ACTIONS.submit]);
  const refs = FOGA_ACTION_LIST.map(actionRefOf);
  const root = actionRoot(refs);
  refs.forEach((r, i) => {
    let node = actionLeaves([r])[0];
    for (const p of actionProof(refs, i)) node = BigInt(node) < BigInt(p) ? keccak256(concat([node, p])) : keccak256(concat([p, node]));
    assert.equal(node, root, `${FOGA_ACTION_LIST[i]}: the proof leads to the root`);
  });
});

test("the interface ids of ERC-8536, ERC-8537 and ERC-8548 as the bundle computes and upstream publishes them", () => {
  const bundle = loadBundle();
  const ids = (repo: string) => bundle.interfaceIds[repo];
  for (const [name, id] of Object.entries(STR_INTERFACE_IDS)) assert.equal(ids("swarm-task-recruitment")[name]?.computed, id, name);
  assert.equal(ids("agent-coevolution").IAgentCoevolution.computed, COEV_INTERFACE_IDS.IAgentCoevolution);
  for (const [name, id] of Object.entries(ATB_INTERFACE_IDS)) assert.equal(ids("agent-trial-balance")[name]?.computed, id, name);
  for (const [name, id] of Object.entries(rd<{ [k: string]: string }>("interface-ids.json"))) if (typeof id === "string" && /^0x[0-9a-f]{8}$/.test(id)) assert.equal(ids("swarm-task-recruitment")[name]?.computed, id, `vectors: ${name}`);
});
