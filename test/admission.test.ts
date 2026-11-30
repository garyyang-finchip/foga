import assert from "node:assert/strict";
import { test } from "node:test";
import { AAF_ACTIONS, DISPOSITION, MODE, OUTCOME, POLARITY, ROLE, bindingConfigHash, dispositionOf, outcomeOf } from "../src/core/aaf.ts";
import { ADMISSION_CONTEXT, admissionDesign, admissionDocuments, explainAssessment, proceeds } from "../src/core/admission.ts";
import { keccakJcs } from "../src/core/canonical.ts";

const base = {
  chainId: 31337,
  registry: "0x0000000000000000000000000000000000008507",
  guard: "0x0000000000000000000000000000000000085070",
  account: "0x663f3ad617193148711d28f5334ee4ed07016602",
  evaluator: "0x00000000000000000000000000000000000e7a10",
  moduleCodeHash: "0x" + "c0".repeat(32),
  moduleConfig: "0x" + "cf".repeat(32),
};

test("the default admission: one binding over the identified and the owner's deny list", () => {
  const d = admissionDesign({ ...base, unidentified: "proceed" });
  assert.equal(d.scope.anchor.toLowerCase(), base.account);
  assert.equal(d.scope.context, ADMISSION_CONTEXT, "context zero: every request of the cell's service");
  assert.equal(d.allow.polarity, POLARITY.allow);
  assert.equal(d.allow.mode, MODE.predicate);
  assert.equal(d.allow.criteriaId, d.criteriaId);
  assert.equal(d.deny.polarity, POLARITY.deny);
  assert.equal(d.deny.mode, MODE.enumerated);
  assert.equal(d.deny.noticePeriod, 0, "a denial applies at once");
  assert.equal(d.binding.role, ROLE.actor);
  assert.deepEqual(d.binding.actions, [{ action: AAF_ACTIONS.invoke, reuse: 0 }]);
  assert.equal(d.binding.allow[0].listId, d.allowListId);
  assert.equal(d.binding.deny[0].listId, d.denyListId);
  assert.equal(d.binding.onConflict, OUTCOME.deny);
  assert.equal(d.binding.onNoMatch, OUTCOME.notApplicable);
  assert.equal(d.binding.onIndeterminate, DISPOSITION.proceed);
  assert.equal(d.binding.onNotApplicable, DISPOSITION.proceed);
  assert.equal(d.configHash, bindingConfigHash(d.binding));
  assert.equal(d.binding.documentHash, keccakJcs(d.docs.policy));
  assert.equal(d.scope.documentHash, keccakJcs(d.docs.scope));
  assert.equal(d.criteria.documentHash, keccakJcs(d.docs.criteria));
});

test("stable: the same inputs give the same ids, documents and configuration hash; the rule changes the configuration only", () => {
  const a = admissionDesign({ ...base, unidentified: "proceed" });
  const b = admissionDesign({ ...base, unidentified: "proceed" });
  assert.deepEqual(a, b, "no clock, no randomness: a second setup computes the same and sends nothing");
  const strict = admissionDesign({ ...base, unidentified: "refuse" });
  assert.equal(strict.bindingId, a.bindingId, "one binding, amended in place");
  assert.equal(strict.scopeId, a.scopeId, "the scope fixes the binding: it does not depend on the rule");
  assert.equal(strict.allowListId, a.allowListId);
  assert.equal(strict.denyListId, a.denyListId);
  assert.equal(strict.criteriaId, a.criteriaId);
  assert.notEqual(strict.configHash, a.configHash);
  assert.equal(strict.binding.onNoMatch, OUTCOME.deny);
  assert.equal(strict.binding.onIndeterminate, DISPOSITION.defer);
  // the criteria document names no cell: every cell of a world shares one criteria record
  const other = admissionDesign({ ...base, account: "0x057ef64e23666f000b34ae31332854acbd1c8544", unidentified: "proceed" });
  assert.equal(other.criteriaId, a.criteriaId);
  assert.notEqual(other.bindingId, a.bindingId);
  assert.notEqual(other.denyListId, a.denyListId);
  assert.deepEqual(admissionDocuments(31337, base.account, "proceed").criteria, admissionDocuments(1, other.scope.anchor, "refuse").criteria);
});

test("what each demander meets under each rule", () => {
  const cases = [
    { who: "identified", allow: 1, deny: 2, proceed: "proceed", refuse: "proceed" },
    { who: "unidentified", allow: 2, deny: 2, proceed: "proceed", refuse: "refuse" },
    { who: "denied and identified", allow: 1, deny: 1, proceed: "refuse", refuse: "refuse" },
    { who: "denied, unidentified", allow: 2, deny: 1, proceed: "refuse", refuse: "refuse" },
    { who: "undetermined", allow: 0, deny: 2, proceed: "proceed", refuse: "defer" },
  ];
  const names = ["refuse", "proceed", "defer", "proceed-restricted"];
  for (const rule of ["proceed", "refuse"] as const) {
    const b = admissionDesign({ ...base, unidentified: rule }).binding;
    for (const c of cases) assert.equal(names[dispositionOf(outcomeOf(c.allow, c.deny, b.onConflict, b.onNoMatch), b.onIndeterminate, b.onNotApplicable)], c[rule], `${c.who} under ${rule}`);
  }
  assert.equal(proceeds("proceed"), true);
  assert.equal(proceeds("defer"), false);
  const words = explainAssessment({ bindingId: "0x", bindingVersion: 1, subjectKey: "0x", presenter: base.account, controller: base.account, action: "0x", context: "0x", standing: "match", allowSide: "match", denySide: "match", outcome: "deny", reason: "CONFLICT", disposition: "refuse", assessedAt: 0, validUntil: 0, stateDigest: "0x", findings: [{ listId: "0x", polarity: 1, result: 1, resultName: "match", reason: "0x", reasonText: "IDENTITY_OWNED", revision: 1, stateHash: "0x", criteriaId: "0x", validUntil: 0, basis: "0x", derivedFrom: "0x" }, { listId: "0x", polarity: 2, result: 1, resultName: "match", reason: "0x", reasonText: "LISTED", revision: 2, stateHash: "0x", criteriaId: "0x", validUntil: 0, basis: "0x", derivedFrom: "0x" }] }, base.account);
  assert.match(words, /identified, on the owner's deny list -> deny, refuse \(CONFLICT; binding v1\)/);
});
