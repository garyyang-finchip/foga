import assert from "node:assert/strict";
import { test } from "node:test";
import { ercsOf, isRefusalCase, semanticVerdicts, type GenesisEvidenceFile } from "../src/doctor/semantic.js";

function evidence(checks: GenesisEvidenceFile["checks"]): GenesisEvidenceFile {
  return { schema: "foga.genesis-evidence/1", worldId: "w", chainId: 31337, until: "T9", ranAt: "now", checks, summary: { checks: checks.length, passed: checks.filter((c) => c.pass).length, failed: checks.filter((c) => !c.pass).length, operations: {} }, facts: {} };
}

test("checks are attributed to the standards their names exercise, with the step as fallback", () => {
  assert.deepEqual(ercsOf({ step: "T1", name: "A.kya.S_cred.level4", pass: true, detail: "" }), ["8419"]);
  assert.deepEqual(ercsOf({ step: "T6", name: "ruling.sustained", pass: true, detail: "" }), ["8471"]);
  // 2.0.3: the admission and the object record
  assert.deepEqual(ercsOf({ step: "T3", name: "A.aaf.denied", pass: true, detail: "" }), ["8507"]);
  assert.deepEqual(ercsOf({ step: "T2", name: "A.geo.updated", pass: true, detail: "" }), ["8501"]);
  assert.deepEqual(ercsOf({ step: "T9", name: "Aprime.geo.declared", pass: true, detail: "" }), ["8501"]);
  // 2.0.5: the metering drill of T3 is about ERC-8506 alone
  for (const n of ["series", "zero", "once", "unreported", "recovered"]) assert.deepEqual(ercsOf({ step: "T3", name: `A.aito.${n}`, pass: true, detail: "" }), ["8506"], n);
  assert.ok(ercsOf({ step: "T7", name: "bypass.reverted", pass: true, detail: "" }).includes("8468"));
  assert.ok(ercsOf({ step: "T5", name: "nd.claimUnjudged", pass: true, detail: "" }).includes("8436"));
  assert.deepEqual(ercsOf({ step: "T8", name: "something.else", pass: true, detail: "" }), ["8454"]);
});

test("a standard passes when every effective check passes, fails on any failure, and is untested when only skipped", () => {
  const e = evidence([
    { step: "T1", name: "A.kya.S_cred.level4", pass: true, detail: "ok" },
    { step: "T3", name: "A.kya.S_pred.shown", pass: true, detail: "skipped: no proving material" },
    { step: "T6", name: "ruling.sustained", pass: false, detail: "Final NoDecision" },
    { step: "T6", name: "case.admitted", pass: true, detail: "ok" },
  ]);
  const v = Object.fromEntries(semanticVerdicts(e, ["8419", "8471", "8454"]).map((x) => [x.erc, x]));
  assert.equal(v["8419"].verdict, "Pass");
  assert.equal(v["8419"].skipped, 1);
  assert.equal(v["8471"].verdict, "Fail");
  assert.deepEqual(v["8471"].failing, ["T6 ruling.sustained"]);
  assert.equal(v["8454"].verdict, "NotTested");
  const onlySkipped = semanticVerdicts(evidence([{ step: "T3", name: "A.kya.S_pred.shown", pass: true, detail: "skipped: x" }]), ["8419"])[0];
  assert.equal(onlySkipped.verdict, "NotTested");
});

test("3.0.0: the three covenants of T12 are attributed, and each standard's checks are counted as success or refusal cases", () => {
  assert.deepEqual(ercsOf({ step: "T12", name: "str.mandate.stranger", pass: true, detail: "" }), ["8536"]);
  assert.deepEqual(ercsOf({ step: "T12", name: "coev.gate.refused", pass: true, detail: "" }), ["8537"]);
  assert.deepEqual(ercsOf({ step: "T12", name: "atb.rotation.oldRefused", pass: true, detail: "" }), ["8548"]);
  assert.deepEqual(ercsOf({ step: "T12", name: "str.members.active", pass: true, detail: "" }).sort(), ["8447", "8536"]);
  assert.deepEqual(ercsOf({ step: "T12", name: "tender.policy.otherRole", pass: true, detail: "" }), ["8414"]);
  assert.deepEqual(ercsOf({ step: "T12", name: "swarm12.distributed", pass: true, detail: "" }), ["8447"]);
  for (const n of ["str.mandate.stranger", "str.assent.wrongTerms", "coev.seed.early", "coev.intake.early", "str.authorizedFor.outside", "tender.policy.swarmOnly", "tender.policy.otherRole", "atb.rotation.oldRefused", "gov.coordinator.cannotVote", "represent.enforced", "join.ineligible.refused", "A.aaf.denied"]) assert.ok(isRefusalCase({ step: "T12", name: n, pass: true, detail: "" }), n);
  assert.ok(isRefusalCase({ step: "T6", name: "expiry.no.refund", pass: true, detail: "no refund can be enacted on the expired case: CallFailed(Escrow_NotEnactable(0x94)) [execution reverted]" }));
  for (const n of ["atb.close.hash", "str.placement.delivered", "coev.crossover", "coev.intake.filed", "tender.accepted"]) assert.ok(!isRefusalCase({ step: "T12", name: n, pass: true, detail: "ok" }), n);
  const v = semanticVerdicts(evidence([
    { step: "T12", name: "atb.close.hash", pass: true, detail: "ok" },
    { step: "T12", name: "atb.close.stranger", pass: true, detail: "C's account closing reverts: NotIssuer" },
    { step: "T12", name: "atb.rotation.oldRefused", pass: true, detail: "skipped: replayed run" },
  ]), ["8548"])[0];
  assert.deepEqual([v.verdict, v.success, v.refusal, v.skipped], ["Pass", 1, 1, 1]);
  assert.match(v.detail, /\(1 success, 1 refusal\)/);
});

test("3.2.0: the checks of T13 are ERC-8458's, with ERC-8004's permissions and wallet, ERC-8548's named assets and ERC-8523's economic axis where they bear on them", () => {
  assert.deepEqual(ercsOf({ step: "T13", name: "income.light", pass: true, detail: "" }), ["8458"]);
  assert.deepEqual(ercsOf({ step: "T13", name: "income.self.refused", pass: true, detail: "" }).sort(), ["8004", "8458"]);
  assert.deepEqual(ercsOf({ step: "T13", name: "income.wallet.set", pass: true, detail: "" }).sort(), ["8004", "8458"]);
  assert.deepEqual(ercsOf({ step: "T13", name: "atb.assets.cited", pass: true, detail: "" }).sort(), ["8458", "8548"]);
  assert.deepEqual(ercsOf({ step: "T13", name: "atb.assets.reconciled", pass: true, detail: "" }), ["8548"]);
  assert.deepEqual(ercsOf({ step: "T13", name: "income.economic.unchanged", pass: true, detail: "" }).sort(), ["8458", "8523"]);
  for (const n of ["income.self.refused", "income.operator.refused", "income.planted.ignored", "income.planted.failed"]) assert.ok(isRefusalCase({ step: "T13", name: n, pass: true, detail: "" }), n);
  for (const n of ["income.full", "income.proven", "income.noData", "atb.assets.close"]) assert.ok(!isRefusalCase({ step: "T13", name: n, pass: true, detail: "ok" }), n);
});
