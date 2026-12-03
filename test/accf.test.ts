import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Interface, getAddress, keccak256, toUtf8Bytes } from "ethers";
import {
  ACCF_INTERFACE_IDS,
  ACCF_INTERFACE_IDS_V012,
  ADAPTER_METHODS,
  BASELINE,
  CONFLICT,
  DEP_AUTHORIZATION,
  DEP_BOUNDARY,
  DEP_CONTROL,
  ENTRY_INDEX,
  ENTRY_MASK,
  FLAGS,
  KINDS,
  MANIFEST_DOMAIN,
  MIXING,
  RESULT,
  SCOPES,
  STATE,
  accountUnitSubject,
  assessEconomic,
  canonicalize,
  checkEconomicStatement,
  checkProfile,
  commit,
  computeProfileId,
  coverageDependencies,
  coverageOf,
  dependencyClosure,
  dependencyDigest,
  descriptorCommitment,
  flagNames,
  indicesOf,
  manifestEntries,
  manifestRelations,
  manifestRoot,
  maskHex,
  maskOf,
  methodIdOf,
  namesOf,
  profileRequirements,
  recordId8490,
  subjectKey,
  type DigestView,
  type ManifestDocument,
  type ProfileDocument,
} from "../src/core/accf.js";
import { accountSubject, subjectKey as kyaSubjectKey } from "../src/core/kya.js";
import { SURPLUS_REQUIREMENT, policyInputOf, selfPolicyDocument, windowLimitStructs, type PolicyDocument } from "../src/core/completeness.js";
import { validate } from "./helpers/json-schema.js";

/**
 * ERC-8523 offline: the kernel module against the upstream vectors and examples (test/fixtures/accf/SOURCE.md) — the
 * constants, the Baseline table, the canonical form and every document commitment, case A's manifest roots and
 * dependency digests through the upgrade and the rollback, the statements' digests recomputed from their documents, the
 * economic rules case by case, and the schemas over the examples.
 */
const FIX = resolve("test/fixtures/accf");
const rd = <T = any>(p: string): T => JSON.parse(readFileSync(join(FIX, p), "utf8")) as T;
const examples = (() => {
  const out: Record<string, any> = {};
  const walk = (dir: string, prefix = "") => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, `${prefix}${name}/`);
      else if (name.endsWith(".json")) out[prefix + name.slice(0, -5)] = JSON.parse(readFileSync(full, "utf8"));
    }
  };
  walk(join(FIX, "examples"));
  return out;
})();

test("the constants: domain, entries, dependency bits, enums, scopes, flags, adapter methods", () => {
  const c = rd("vectors/constants.json");
  assert.equal(MANIFEST_DOMAIN, c.manifestDomain.value);
  assert.deepEqual({ ...ENTRY_INDEX }, c.entries);
  assert.equal(maskHex(DEP_AUTHORIZATION), c.dependencyBits.authorization);
  assert.equal(maskHex(DEP_CONTROL), c.dependencyBits.control);
  assert.equal(maskHex(DEP_BOUNDARY), c.dependencyBits.boundary);
  assert.equal(maskHex(ENTRY_MASK), c.dependencyBits.entryMask);
  assert.deepEqual({ ...RESULT }, c.results);
  assert.deepEqual({ ...STATE }, c.operatingStates);
  const { firstExtension, ...kinds } = c.transitionKinds;
  assert.deepEqual({ ...KINDS }, kinds);
  assert.equal(firstExtension, 128);
  const { firstApplication, ...scopes } = c.scopes;
  assert.deepEqual(Object.fromEntries(Object.entries(SCOPES).map(([k, v]) => [k, Number(v)])), scopes);
  assert.equal(maskHex(1n << 128n), firstApplication);
  // `window` (0.1.3 onwards) is ACCFTypes' FLAG_WINDOW (1 << 13); the vectors' flag table does not list it yet
  const { window: windowFlag, ...listed } = FLAGS;
  assert.deepEqual(listed, c.flags);
  assert.equal(windowFlag, 1 << 13);
  for (const [erc, text] of Object.entries(ADAPTER_METHODS)) {
    const v = c.methods[`adapter${erc}`];
    assert.equal(text, v.text);
    assert.equal(methodIdOf(text), v.value);
  }
  assert.deepEqual(flagNames(FLAGS.inapplicable | FLAGS.authorizationLapsed), ["inapplicable", "authorizationLapsed"]);
  assert.equal(MIXING["per-axis"], 1);
  assert.equal(CONFLICT.unanimous, 2);
});

test("the interface ids: the module's constants are the published ones, and match the selectors listed beside them", () => {
  const v = rd("vectors/interfaces.json");
  for (const [name, id] of Object.entries(ACCF_INTERFACE_IDS)) {
    assert.equal(id, v[name].interfaceId, name);
    // the ERC-165 id is the XOR of the interface's selectors
    const xor = Object.values(v[name].selectors as Record<string, string>).reduce((acc, sel) => acc ^ parseInt(sel.slice(2), 16), 0) >>> 0;
    assert.equal("0x" + xor.toString(16).padStart(8, "0"), id, `${name} from its selectors`);
    for (const [sig, sel] of Object.entries(v[name].selectors as Record<string, string>)) assert.equal(keccak256(toUtf8Bytes(sig)).slice(0, 10), sel, sig);
  }
});

test("the Baseline table: 27 classes, their axes, keys, titles and minimum masks; every class depends on the boundary", () => {
  const v = rd("vectors/baseline.json");
  assert.equal(v.version, 1);
  assert.equal(BASELINE.length, 27);
  v.classes.forEach((c: any, i: number) => {
    const mine = BASELINE[i];
    assert.deepEqual({ id: mine.id, axis: mine.axis, key: mine.key, title: mine.title, dependencies: [...mine.deps] }, { id: c.id, axis: c.axis, key: c.key, title: c.title, dependencies: c.dependencies });
    assert.equal(maskHex(maskOf(mine.deps)), c.mask, `class ${c.id} mask`);
    assert.ok(maskOf(mine.deps) & DEP_BOUNDARY, `class ${c.id} depends on the boundary`);
  });
  // names and masks round-trip
  for (const c of BASELINE) assert.equal(maskOf(namesOf(maskOf(c.deps))), maskOf(c.deps));
  assert.deepEqual(namesOf(maskOf(["extension:40", "execution"])), ["execution", "extension:40"]);
  assert.throws(() => maskOf(["extension:3"]), /outside/);
  assert.throws(() => maskOf(["nonsense"]), /unknown dependency/);
});

test("the canonical form and every document commitment, descriptors without their metadata", () => {
  const v = rd("vectors/commitments.json");
  assert.equal(canonicalize(v.canonical.document), v.canonical.form);
  assert.equal(commit(v.canonical.document), v.canonical.commitment);
  for (const [name, expected] of Object.entries(v.documents as Record<string, string>)) {
    assert.ok(examples[name], `example ${name} is in the fixture`);
    assert.equal(commit(examples[name]), expected, `commitment of ${name}`);
  }
  for (const [name, expected] of Object.entries(v.descriptors as Record<string, string>)) {
    assert.equal(descriptorCommitment(examples[name]), expected, `descriptor commitment of ${name}`);
    const changed = { ...examples[name], metadata: { name: "renamed", note: "metadata is not committed" } };
    assert.equal(descriptorCommitment(changed), expected, `${name}: a metadata change changes nothing`);
  }
  assert.throws(() => canonicalize({ x: 1.5 }), /safe integers/);
  assert.throws(() => canonicalize({ x: undefined }), /undefined/);
});

test("the subject: the example's key, and the account subject of a cell is the one its KYA assertions are about", () => {
  const m = rd("vectors/manifest.json");
  assert.equal(m.subject.typeHash, keccak256(toUtf8Bytes("example")));
  assert.equal(subjectKey(m.subject.typeHash, m.subject.dataHex), m.subject.subjectKey);
  const account = "0x00000000000000000000000000000000000000a1";
  const s = accountUnitSubject(11155111, account);
  const k = accountSubject(11155111, account);
  assert.equal(s.subjectType, k.subjectType);
  assert.equal(s.subjectData, k.subjectData);
  assert.equal(subjectKey(s.subjectType, s.subjectData), kyaSubjectKey(k));
});

/** The registry's view of a freshly registered unit (the upstream `unitRecord`): every listed entry and relation entry at revision 1. */
function registered(descriptor: any, manifest: ManifestDocument, controller: string) {
  const pairs = manifestEntries(manifest);
  const relations = manifestRelations(manifest);
  const revisions: Record<number, number> = {};
  for (const [i] of [...pairs, ...relations]) revisions[i] = 1;
  const view: DigestView = { controller: getAddress(controller), controlVersion: 1, authorizationRevision: 0, boundaryVersion: 1, descriptorHash: descriptorCommitment(descriptor), revisions, relations };
  return { pairs, view };
}

/** The unit after a transition that commits `manifest`: every changed entry advances its revision (the upstream `upgraded`). */
function upgraded(unit: { pairs: [number, string][]; view: DigestView }, manifest: ManifestDocument) {
  const pairs = manifestEntries(manifest);
  const before = new Map(unit.pairs);
  const revisions = { ...unit.view.revisions };
  for (const [i, c] of pairs) if (before.get(i) !== c) revisions[i] = (revisions[i] ?? 0) + 1;
  return { pairs, view: { ...unit.view, revisions, relations: manifestRelations(manifest) } };
}

test("case A: roots, relations, closures and digests at registration, after the model upgrade and after the rollback", () => {
  const v = rd("vectors/manifest.json");
  const d = examples["case-a/descriptor"];
  const unit1 = registered(d, examples["case-a/manifest"], v.unit.controller);
  const unit2 = upgraded(unit1, examples["case-a/manifest-upgraded"]);
  const unit3 = upgraded(unit2, examples["case-a/manifest"]);
  assert.equal(unit1.view.descriptorHash, v.unit.descriptorHash);
  assert.deepEqual(unit1.pairs.map(([index, commitment]) => ({ index, commitment })), v.version1.entries);
  assert.equal(manifestRoot(unit1.pairs), v.version1.root);
  assert.deepEqual(unit2.pairs.map(([index, commitment]) => ({ index, commitment })), v.version2.entries);
  assert.equal(manifestRoot(unit2.pairs), v.version2.root);
  assert.deepEqual(v.version2.changed, [ENTRY_INDEX.intelligence]);
  assert.equal(manifestRoot(unit3.pairs), v.rollback.root);
  assert.equal(v.rollback.root, v.version1.root, "the rollback restores the root");
  assert.deepEqual(unit1.view.relations.map(([index, mask]) => ({ index, mask: maskHex(mask) })), v.relations);
  const revisionList = (u: { view: DigestView }) => Object.entries(u.view.revisions).map(([index, revision]) => ({ index: Number(index), revision })).sort((a, b) => a.index - b.index);
  assert.deepEqual(revisionList(unit2), v.version2.revisions);
  assert.deepEqual(revisionList(unit3), v.rollback.revisions);
  for (const row of v.digests) {
    const mask = maskOf(row.dependencies);
    assert.equal(maskHex(mask), row.mask, `${row.name}: mask`);
    assert.equal(maskHex(dependencyClosure(mask, unit1.view.relations)), row.closure, `${row.name}: closure`);
    assert.equal(dependencyDigest(mask, unit1.pairs, unit1.view), row.version1, `${row.name}: digest v1`);
    assert.equal(dependencyDigest(mask, unit2.pairs, unit2.view), row.version2, `${row.name}: digest v2`);
    assert.equal(dependencyDigest(mask, unit3.pairs, unit3.view), row.version3, `${row.name}: digest v3 (rollback)`);
  }
});

test("case A: every statement's digest and manifest root recomputed from its own dependencies and the unit it was made on", () => {
  const v = rd("vectors/manifest.json");
  const unit1 = registered(examples["case-a/descriptor"], examples["case-a/manifest"], v.unit.controller);
  const unit2 = upgraded(unit1, examples["case-a/manifest-upgraded"]);
  const names = Object.keys(examples).filter((k) => k.startsWith("case-a/statement-"));
  assert.equal(names.length, 7);
  for (const name of names) {
    const st = examples[name];
    const unit = st.manifest.version === 2 ? unit2 : unit1;
    assert.equal(dependencyDigest(maskOf(st.dependencies), unit.pairs, unit.view), st.dependencyDigest, `${name}: digest`);
    assert.equal(manifestRoot(unit.pairs), st.manifest.root, `${name}: root`);
    assert.equal(st.profile.commitment, commit(examples.profile), `${name}: profile commitment`);
    assert.deepEqual(checkEconomicStatement(st), [], `${name}: the findings agree with the figures`);
  }
});

test("the reference profile: the Baseline check, its on-chain array, coverage and a weakened or thinned copy refused", () => {
  const p = examples.profile as ProfileDocument;
  assert.deepEqual(checkProfile(p), []);
  const reqs = profileRequirements(p);
  assert.equal(reqs.length, 27);
  reqs.forEach((r, i) => {
    assert.equal(r.baselineClass, i + 1);
    assert.equal(r.axis, BASELINE[i].axis);
    assert.equal(r.dependencies, maskOf(BASELINE[i].deps));
    assert.equal(r.conditional, false);
  });
  const protocol = examples["case-a/statement-protocol"];
  const required = coverageDependencies(reqs, coverageOf(protocol.coverage));
  assert.equal(required & ~maskOf(protocol.dependencies), 0n, "the statement's dependencies include every covered requirement's minimum");
  assert.deepEqual(indicesOf(coverageOf(protocol.coverage)), protocol.coverage);
  const weak = structuredClone(p);
  weak.requirements[20].dependencies = weak.requirements[20].dependencies.filter((x) => x !== "intelligence");
  assert.ok(checkProfile(weak).some((x) => /omit part of the minimum/.test(x)));
  const thin = structuredClone(p);
  thin.requirements = thin.requirements.filter((r) => r.baselineClass !== "solvency").map((r, index) => ({ ...r, index }));
  assert.ok(checkProfile(thin).some((x) => /solvency has no requirement/.test(x)));
  // the id is the publisher's: the same content from two publishers is two profiles
  const h = commit(p);
  const a = computeProfileId(11155111, "0x00000000000000000000000000000000000000b1", "0x00000000000000000000000000000000000000c1", h);
  const b = computeProfileId(11155111, "0x00000000000000000000000000000000000000b1", "0x00000000000000000000000000000000000000c2", h);
  assert.notEqual(a, b);
});

test("the economic rules: every upstream case gives the expected figures and results", () => {
  const v = rd("vectors/economic.json");
  assert.equal(v.cases.length, 16);
  for (const c of v.cases) assert.deepEqual(assessEconomic(c.input), c.expected, c.name);
});

test("the schemas over the examples (the subset validator the FOGA documents are checked with too)", () => {
  const schemaOf = (name: string) => {
    if (name === "profile") return "profile";
    if (name === "policy" || name === "policy-sustained") return "policy";
    const leaf = name.split("/").pop()!;
    if (leaf.startsWith("descriptor")) return "unit-descriptor";
    if (leaf.startsWith("manifest")) return "manifest";
    if (leaf.startsWith("statement")) return "statement";
    if (leaf.startsWith("transition")) return "transition";
    return null;
  };
  let checked = 0;
  for (const [name, doc] of Object.entries(examples)) {
    const schema = schemaOf(name);
    if (!schema) continue;
    assert.deepEqual(validate(rd(`schemas/${schema}.schema.json`), doc), [], name);
    checked++;
  }
  assert.ok(checked >= 18);
  // and it refuses what it should
  const bad = structuredClone(examples["case-a/statement-protocol"]);
  bad.result = "fine";
  delete bad.premises;
  const errors = validate(rd("schemas/statement.schema.json"), bad);
  assert.ok(errors.some((e) => /result/.test(e)) && errors.some((e) => /missing premises/.test(e)));
});

test("the ERC-8490 adapter's record id and the registries' ABIs in the bundle encode what the interfaces list", () => {
  const subject = "0x00000000000000000000000000000000000000a1";
  assert.equal(recordId8490(subject, 3n), "0x" + (3n << 160n | 0xa1n).toString(16).padStart(64, "0"));
  const bundle = JSON.parse(readFileSync(resolve("artifacts/bundle.json"), "utf8"));
  const v = rd("vectors/interfaces.json");
  for (const [contract, iface] of [["ACCFUnitRegistry", "IACCFUnits"], ["ACCFProfileRegistry", "IACCFProfiles"], ["ACCFStatementRegistry", "IACCFStatements"]] as const) {
    const abi = new Interface(bundle.contracts[`ai-cell-completeness:${contract}`].abi);
    for (const [sig, sel] of Object.entries(v[iface].selectors as Record<string, string>)) assert.equal(abi.getFunction(sig)?.selector, sel, `${contract}.${sig}`);
  }
  // the statements registries attached before 2.1.3 (0.1.2) are read with the artifact of that lock, which encodes 0.1.2's selectors
  const legacy = JSON.parse(readFileSync(resolve("artifacts/legacy.json"), "utf8")).generations.find((g: { lock: string }) => g.lock === "2026-11-30");
  const old = rd("v0.1.2/interfaces.json");
  const abi012 = new Interface(legacy.contracts["ai-cell-completeness:ACCFStatementRegistry"].abi);
  for (const [sig, sel] of Object.entries(old.IACCFStatements.selectors as Record<string, string>)) assert.equal(abi012.getFunction(sig)?.selector, sel, `0.1.2 ACCFStatementRegistry.${sig}`);
  assert.equal(old.IACCFStatements.interfaceId, ACCF_INTERFACE_IDS_V012.IACCFStatements);
  assert.equal(legacy.contracts["ai-cell-completeness:IACCFStatements"].interfaceId, ACCF_INTERFACE_IDS_V012.IACCFStatements);
});

test("window limits (0.1.3 onwards): the policy documents' limits in their on-chain form, and the cell's self view with and without them", () => {
  const sustained = examples["policy-sustained"] as PolicyDocument;
  assert.deepEqual(windowLimitStructs(sustained), [{ requirements: 1n << 20n, maxAge: 2_592_000, minDuration: 7_776_000 }]);
  assert.deepEqual(windowLimitStructs(examples["policy"] as PolicyDocument), [{ requirements: 1n << 20n, maxAge: 7_776_000, minDuration: 0 }]);
  // FOGA's profile puts class 21 (surplus) at requirement 20, as the reference profile does
  assert.equal(SURPLUS_REQUIREMENT, 20);
  const account = "0x00000000000000000000000000000000000000a1";
  const current = selfPolicyDocument(account);
  const v012 = selfPolicyDocument(account, { windowLimits: false });
  assert.deepEqual(current.windowLimits, [{ requirements: [20], maxAge: 30 * 86_400 }]);
  assert.equal(v012.windowLimits, undefined);
  assert.notEqual(commit(current), commit(v012));
  assert.deepEqual(validate(rd("schemas/policy.schema.json"), current), []);
  assert.deepEqual(validate(rd("schemas/policy.schema.json"), v012), []);
  const input = policyInputOf(current, "0x" + "11".repeat(32), "data:,");
  assert.deepEqual(input.windowLimits, [{ requirements: 1n << 20n, maxAge: 30 * 86_400, minDuration: 0 }]);
  assert.deepEqual(policyInputOf(v012, "0x" + "11".repeat(32), "data:,").windowLimits, []);
});
