import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { getAddress } from "ethers";
import {
  AAF_ACTIONS,
  AAF_INTERFACE_IDS,
  AAF_TAGS,
  BINDING_CONFIG_TYPE,
  DISPOSITION,
  IDENTITY_RULES,
  OUTCOME,
  SUBJECT_KINDS,
  accountSubjectRef,
  bindingConfigHash,
  bindingIdOf,
  criteriaIdOf,
  dispositionOf,
  listIdOf,
  outcomeOf,
  reasonCode,
  reasonText,
  scopeIdOf,
  sideOf,
  stateDigest,
  subjectKeyOf,
} from "../src/core/aaf.ts";
import { abi } from "../src/core/canonical.ts";

const VECTORS = resolve("test/fixtures/aaf/vectors"); // the upstream vectors at the locked commit (test/fixtures/aaf/SOURCE.md)
const read = (name: string) => JSON.parse(readFileSync(join(VECTORS, name), "utf8"));
const ids = read("identifiers.json");
const constants = read("constants.json");
const outcomes = read("outcomes.json");
const interfaces = read("interfaces.json");

test("ERC-8507 tags, subject kinds, actions and reason codes are the ERC's", () => {
  assert.equal(AAF_TAGS.scope, constants.tags.SCOPE_TAG);
  assert.equal(AAF_TAGS.criteria, constants.tags.CRITERIA_TAG);
  assert.equal(AAF_TAGS.list, constants.tags.LIST_TAG);
  assert.equal(AAF_TAGS.state, constants.tags.STATE_TAG);
  assert.equal(AAF_TAGS.setLeaf, constants.tags.SET_LEAF_TAG);
  assert.equal(AAF_TAGS.binding, constants.tags.BINDING_TAG);
  assert.equal(AAF_TAGS.digest, constants.tags.DIGEST_TAG);
  for (const [name, value] of Object.entries(constants.subjectKinds)) {
    const key = name.replace("aaf.subject.", "") as keyof typeof SUBJECT_KINDS;
    assert.equal(SUBJECT_KINDS[key], value, name);
  }
  assert.equal(AAF_ACTIONS.invoke, constants.actions["aaf.action.invoke"]);
  assert.equal(AAF_ACTIONS.bid, constants.actions["aaf.action.bid"]);
  assert.equal(AAF_ACTIONS.join, constants.actions["aaf.action.join"]);
  assert.equal(AAF_ACTIONS.useTool, constants.actions["aaf.action.use-tool"]);
  for (const [name, value] of Object.entries(constants.reasons as Record<string, string>)) {
    assert.equal(reasonCode(name), value, name);
    assert.equal(reasonText(value), name);
  }
  assert.equal(IDENTITY_RULES.registered, reasonCode("registered"));
});

test("ERC-8507 interface ids are the published ones", () => {
  const published = interfaces.interfaces ?? interfaces;
  for (const [name, id] of Object.entries(AAF_INTERFACE_IDS)) {
    const want = published[name]?.interfaceId ?? published[name];
    if (want === undefined) continue;
    assert.equal(String(want).toLowerCase(), id, name);
  }
});

test("subject keys, scope, criteria, list and binding ids recompute from the vectors", () => {
  const chainId = ids.chainId;
  const kinds = constants.subjectKinds as Record<string, string>;
  for (const s of ids.subjects) assert.equal(subjectKeyOf({ ...s.ref, kind: kinds[s.ref.kind] }), s.key, s.label);
  for (const s of ids.scopes) assert.equal(scopeIdOf(chainId, s.scope), s.id, s.name);
  for (const c of ids.criteria) assert.equal(criteriaIdOf(chainId, c.criteria), c.id, c.name);
  for (const l of ids.lists) assert.equal(listIdOf(chainId, ids.registry, l.creator, l.config), l.id, l.name);
  for (const b of ids.bindings) assert.equal(bindingIdOf(chainId, ids.guard, b.consumer, b.scopeId, b.salt), b.id, b.name);
});

test("an account subject is the account kind, the zero namespace and the address left-padded", () => {
  const alice = ids.subjects.find((s: { label: string }) => s.label.startsWith("alice"));
  const ref = accountSubjectRef(ids.chainId, ids.accounts.alice);
  assert.equal(ref.kind, SUBJECT_KINDS.account);
  assert.equal(ref.id, alice.ref.id);
  assert.equal(subjectKeyOf(ref), alice.key);
  assert.equal(getAddress("0x" + ref.id.slice(26)), ids.accounts.alice);
});

test("a binding configuration encodes as the guard hashes it", () => {
  for (const b of ids.bindings) {
    const [c] = abi.decode([BINDING_CONFIG_TYPE], b.encoded);
    // the same configuration as FOGA builds it: named fields, numbers, plain arrays
    const refs = (xs: any[]) => [...xs].map((x) => ({ registry: x.registry, listId: x.listId, pin: x.pin }));
    const plain = {
      scope: { anchor: c.scope.anchor, context: c.scope.context, documentHash: c.scope.documentHash },
      role: Number(c.role),
      actions: [...c.actions].map((x: any) => ({ action: x.action, reuse: Number(x.reuse) })),
      allow: refs(c.allow),
      allowThreshold: Number(c.allowThreshold),
      deny: refs(c.deny),
      denyThreshold: Number(c.denyThreshold),
      onConflict: Number(c.onConflict),
      onNoMatch: Number(c.onNoMatch),
      onIndeterminate: Number(c.onIndeterminate),
      onNotApplicable: Number(c.onNotApplicable),
      resolver: c.resolver,
      documentHash: c.documentHash,
    };
    assert.equal(abi.encode([BINDING_CONFIG_TYPE], [plain]), b.encoded, b.name);
    assert.equal(bindingConfigHash(plain), b.configHash, b.name);
  }
});

test("the state digest is over the binding, its version and its lists' states", () => {
  for (const d of ids.digests) assert.equal(stateDigest(d.bindingId, d.version, d.lists.map((l: { stateHash: string }) => l.stateHash)), d.digest, d.name);
});

test("outcomes and sides follow the ERC's tables", () => {
  for (let i = 0; i < outcomes.count; i++) assert.equal(outcomeOf(outcomes.allowSide[i], outcomes.denySide[i], outcomes.onConflict[i], outcomes.onNoMatch[i]), outcomes.outcome[i], `outcome combination ${i}`);
  const t = outcomes.thresholds;
  for (let i = 0; i < outcomes.thresholdCount; i++) assert.equal(sideOf([t.first[i], t.second[i], t.third[i]], t.threshold[i]), t.side[i], `side combination ${i}`);
  assert.equal(sideOf([], 1), 2, "an empty side matches nothing");
});

test("FOGA's default rules: identified proceed, unidentified per policy, denied refused, undetermined per policy", () => {
  const { allow, deny, notApplicable, indeterminate } = OUTCOME;
  // the default (unidentified: proceed): no match is not-applicable, which proceeds; an undetermined identity proceeds too
  const proceed = { onConflict: deny, onNoMatch: notApplicable, onIndeterminate: DISPOSITION.proceed, onNotApplicable: DISPOSITION.proceed };
  const strict = { onConflict: deny, onNoMatch: deny, onIndeterminate: DISPOSITION.defer, onNotApplicable: DISPOSITION.proceed };
  const decide = (p: typeof proceed, a: number, d: number) => dispositionOf(outcomeOf(a, d, p.onConflict, p.onNoMatch), p.onIndeterminate, p.onNotApplicable);
  // identified, not denied
  assert.equal(outcomeOf(1, 2, proceed.onConflict, proceed.onNoMatch), allow);
  assert.equal(decide(proceed, 1, 2), DISPOSITION.proceed);
  assert.equal(decide(strict, 1, 2), DISPOSITION.proceed);
  // unidentified, not denied
  assert.equal(decide(proceed, 2, 2), DISPOSITION.proceed);
  assert.equal(decide(strict, 2, 2), DISPOSITION.refuse);
  // denied, identified or not
  assert.equal(decide(proceed, 1, 1), DISPOSITION.refuse);
  assert.equal(decide(proceed, 2, 1), DISPOSITION.refuse);
  assert.equal(decide(strict, 1, 1), DISPOSITION.refuse);
  // the identity could not be settled
  assert.equal(outcomeOf(0, 2, proceed.onConflict, proceed.onNoMatch), indeterminate);
  assert.equal(decide(proceed, 0, 2), DISPOSITION.proceed);
  assert.equal(decide(strict, 0, 2), DISPOSITION.defer);
  // denied while the identity is undetermined: refused either way
  assert.equal(decide(proceed, 0, 1), DISPOSITION.refuse);
});
