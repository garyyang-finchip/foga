import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { BASELINE, DEP_BOUNDARY, ENTRY_INDEX, checkEconomicStatement, checkProfile, commit, coverageOf, dependencyClosure, descriptorCommitment, manifestEntries, manifestRelations, manifestRoot, maskOf, profileRequirements, type ProfileDocument } from "../src/core/accf.js";
import {
  FOGA_SELF_METHOD,
  FOGA_SELF_METHOD_ID,
  ACCOUNT_GRANT_SCOPES,
  SELF_PREMISES,
  assessSelf,
  cellDescriptor,
  cellManifest,
  economicFigures,
  fogaProfile,
  fogaProfileCommitment,
  groupFindings,
  policyInputOf,
  registrationRecord,
  selfPolicyDocument,
  statementDocument,
  upgradeRecord,
  type CellPicture,
  type SelfFacts,
} from "../src/core/completeness.js";
import { validate } from "./helpers/json-schema.js";

/**
 * FOGA's documents under ERC-8523 offline: the program's profile claims the Baseline and passes the upstream check and
 * schema; a cell's descriptor, manifest, transition records, policy and statements validate against the upstream schemas;
 * the self-assessment is honest about what it cannot establish; and the grouping leaves exactly the requirements open
 * that a change of the model or of the capability reaches.
 */
const SCHEMAS = resolve("test/fixtures/accf/schemas");
const schema = (name: string) => JSON.parse(readFileSync(join(SCHEMAS, `${name}.schema.json`), "utf8"));
const A = "0x00000000000000000000000000000000000000a1";

export function picture(o: Partial<CellPicture> = {}): CellPicture {
  return {
    name: "c1",
    chainId: 31337,
    network: "anvil",
    account: A,
    accountRevision: 2,
    owner: "0x00000000000000000000000000000000000000b1",
    operator: "0x00000000000000000000000000000000000000b2",
    guardian: "0x00000000000000000000000000000000000000b3",
    recovery: "0x00000000000000000000000000000000000000b1",
    program: { package: "@finchip.ai/foga", version: "2.0.1" },
    model: { provider: "stub", model: null, dailyCalls: 20, maxToolCallsPerTick: 12, maxActsPerTick: 2 },
    skills: [{ name: "foga-probe", tokenId: "1", version: 1, packageHash: "0x" + "11".repeat(32) }],
    offered: ["foga-probe"],
    maintenance: { registry: "0x00000000000000000000000000000000000000c1", policyHash: "0x" + "22".repeat(32), requiredLayers: 15, controller: "guardian" },
    covenants: ["ERC-8004", "ERC-8338", "ERC-8414", "ERC-8419", "ERC-8434", "ERC-8436", "ERC-8444", "ERC-8447", "ERC-8454", "ERC-8468", "ERC-8471", "ERC-8489", "ERC-8490", "ERC-8523"],
    specification: { specId: "0x" + "33".repeat(32), version: 2, contentHash: "0x" + "44".repeat(32), bindingId: "0x" + "55".repeat(32), adopted: null },
    budget: { dailyValueWei: "2000000000000000", perOperationValueWei: "1000000000000000", dailyGasWei: "5000000000000000" },
    scopeGroups: ["identity", "labour", "maintenance", "completeness"],
    grant: { scopes: ACCOUNT_GRANT_SCOPES, days: 365 },
    identity: { agentId: "7", identityRegistry: "0x00000000000000000000000000000000000000d1", anchorRegistry: "0x00000000000000000000000000000000000000d2", recordId: "0x" + "66".repeat(32), economicUnit: "3" },
    ...o,
  };
}

export function facts(o: Partial<SelfFacts> = {}): SelfFacts {
  return {
    schema: "foga.assessment-facts/1",
    asOf: 1_800_000_000,
    chainId: 31337,
    account: A,
    rpc: { ok: true, detail: "the RPC serves chain 31337" },
    operator: { address: "0x00000000000000000000000000000000000000b2", balanceWei: "10000000000000000", gasFloorWei: "1250000000000000" },
    accountBalanceWei: "50000000000000000",
    model: { provider: "stub", model: null, credential: null },
    store: { ok: true, detail: "the operation store is open (120 operations)" },
    skills: { held: [{ name: "foga-probe", tokenId: "1", packageHash: "0x" + "11".repeat(32) }], packagesOk: true, problem: null, offered: ["foga-probe"], notHeld: [], noExecutor: [] },
    maintenance: { available: true, enrolled: true, stateVersion: "2", root: "0x" + "77".repeat(32), overdue: [], registry: "0x00000000000000000000000000000000000000c1" },
    binding: { verdict: "Satisfied", reasons: [], bindingId: "0x" + "55".repeat(32), registry: "0x00000000000000000000000000000000000000c2", subjectKey: "0x" + "88".repeat(32), guardian: "0x00000000000000000000000000000000000000b3" },
    identity: { agentId: "7", identityOwner: A, anchor: "ACTIVE", recordId: "0x" + "66".repeat(32), economicUnit: "3" },
    standing: { registry: "0x00000000000000000000000000000000000000c3", assertionId: "0x" + "99".repeat(32), schemeId: "0x" + "aa".repeat(32), level: 2, active: true },
    scope: { groups: ["identity", "labour", "maintenance", "completeness"], missing: [], dailyCapWei: "10000000000000000" },
    control: { owner: "0x00000000000000000000000000000000000000b1", controller: "0x00000000000000000000000000000000000000b1", claimed: true },
    grant: { scopes: ["manifest"], validUntil: 1_800_000_000 + 365 * 86400 },
    world: { tenders: true, disputes: true, swarms: true },
    adapters: { 8419: "0x00000000000000000000000000000000000000e1", 8468: "0x00000000000000000000000000000000000000e2", 8490: "0x00000000000000000000000000000000000000e3" },
    probes: { 8419: "supported", 8468: "supported", 8490: "supported" },
    economic: { windowFrom: 1_800_000_000 - 30 * 86400, windowTo: 1_800_000_000, withdrawnWei: "300000000000000", withdrawals: 3, gasWei: "120000000000000" },
    commitments: { open: 1 },
    ...o,
  };
}

test("the FOGA profile claims the Baseline: the upstream check, the schema, one requirement per class with the class's minimum", () => {
  const p = fogaProfile();
  assert.deepEqual(checkProfile(p), []);
  assert.deepEqual(validate(schema("profile"), p), []);
  const reqs = profileRequirements(p);
  assert.equal(reqs.length, 27);
  reqs.forEach((r, i) => {
    assert.equal(r.baselineClass, i + 1);
    assert.equal(r.dependencies, maskOf(BASELINE[i].deps));
  });
  assert.equal(fogaProfileCommitment(), commit(p));
  // the commitment is fixed: a wording change is a new profile version (this value moves only on purpose)
  assert.match(fogaProfileCommitment(), /^0x[0-9a-f]{64}$/);
  assert.equal(FOGA_SELF_METHOD_ID, "0x" + Buffer.from(FOGA_SELF_METHOD_ID.slice(2), "hex").toString("hex"));
});

test("a cell's descriptor and manifest: the schemas, twelve entries, the declared relations, nothing that moves on its own", () => {
  const p = picture();
  const d = cellDescriptor(p);
  assert.deepEqual(validate(schema("unit-descriptor"), d), []);
  const m = cellManifest(p);
  assert.deepEqual(validate(schema("manifest"), m), []);
  const pairs = manifestEntries(m);
  assert.deepEqual(pairs.map(([i]) => i), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(manifestRelations(m).map(([i, mask]) => [i, mask]), [
    [ENTRY_INDEX["scheme:lineage"], maskOf(["control", "protocol"])],
    [ENTRY_INDEX["scheme:interaction"], maskOf(["protocol"])],
    [ENTRY_INDEX["scheme:composition"], maskOf(["protocol"])],
  ]);
  // the metadata is not committed; an endpoint change moves neither the descriptor nor the root
  const withEndpoints = picture({ endpoints: { mcp: "https://x.example/mcp", a2a: "https://x.example/a2a", web: "https://x.example" } });
  assert.equal(descriptorCommitment(cellDescriptor(withEndpoints) as any), descriptorCommitment(d as any));
  assert.equal(manifestRoot(manifestEntries(cellManifest(withEndpoints))), manifestRoot(pairs));
  // a model change moves the intelligence entry alone; a skill change the capability entry alone; a rotation the control and economic entries
  const diff = (q: CellPicture) => {
    const other = new Map(manifestEntries(cellManifest(q)));
    return pairs.filter(([i, c]) => other.get(i) !== c).map(([i]) => i);
  };
  assert.deepEqual(diff(picture({ model: { ...p.model, dailyCalls: 40 } })), [ENTRY_INDEX.intelligence]);
  assert.deepEqual(diff(picture({ skills: [...p.skills, { name: "finch-extract-verify", tokenId: "2", version: 1, packageHash: "0x" + "12".repeat(32) }] })), [ENTRY_INDEX.capability]);
  assert.deepEqual(diff(picture({ program: { ...p.program, version: "2.0.2" } })), [ENTRY_INDEX.capability]);
  assert.deepEqual(diff(picture({ operator: "0x00000000000000000000000000000000000000b9" })), [ENTRY_INDEX.economic, ENTRY_INDEX.control]);
});

test("the transition records and the self policy validate; the upgrade record names exactly the requirements a model change reaches", () => {
  const p = picture();
  const m = cellManifest(p);
  const root = manifestRoot(manifestEntries(m));
  assert.deepEqual(validate(schema("transition"), registrationRecord(p, { root, actor: p.owner, birth: true })), []);
  const up = upgradeRecord(p, { kind: "upgrade", actor: p.operator, reason: "the runner's capacity doubles", from: { manifestVersion: 1, root }, to: { root }, changed: ["intelligence"], relations: manifestRelations(m) });
  assert.deepEqual(validate(schema("transition"), up), []);
  assert.deepEqual(up.invalidated, ["Intelligence supply", "Capability execution environment", "Safety constraints", "Full cost and strictly positive surplus", "Executable replenishment path"]);
  const pol = selfPolicyDocument(A);
  assert.deepEqual(validate(schema("policy"), pol), []);
  const input = policyInputOf(pol, "0x" + "ab".repeat(32), "");
  assert.equal(input.assessors[0].axes, 7);
  assert.equal(input.acceptedStates, 2);
  assert.deepEqual(input.methods, [FOGA_SELF_METHOD_ID]);
  assert.equal(input.contentHash, commit(pol));
});

test("the self-assessment of a healthy cell: infrastructure and protocol satisfied, the economic axis honest (surplus and solvency undetermined, replenishment not satisfied)", () => {
  const f = assessSelf(facts());
  assert.equal(f.length, 27);
  f.forEach((x, i) => assert.equal(x.index, i));
  const byKey = Object.fromEntries(f.map((x) => [x.key, x]));
  for (const x of f.filter((y) => y.axis !== "economic")) assert.equal(x.result, "satisfied", `${x.key}: ${x.basis}`);
  assert.equal(byKey.surplus.result, "undetermined");
  assert.match(byKey.surplus.basis, /compute-and-hosting/);
  assert.equal(byKey.solvency.result, "undetermined");
  assert.equal(byKey.replenishment.result, "not-satisfied");
  for (const k of ["accounting", "lineage-resources", "interaction-resources", "maintenance-resources", "composition-resources"]) assert.equal(byKey[k].result, "satisfied", k);
  // the dynamic evidence: maintenance (ERC-8490), safety (ERC-8468), identity (ERC-8419)
  assert.deepEqual(byKey.maintenance.refs.map((r) => r.erc), [8490]);
  assert.deepEqual(byKey.safety.refs.map((r) => r.erc), [8468]);
  assert.deepEqual(byKey.identity.refs.map((r) => r.erc), [8419]);
  // a model at an endpoint without its key, a lapsed grant, no gas: the rules say so
  const sick = Object.fromEntries(assessSelf(facts({ model: { provider: "endpoint", model: "c-0123456789abcdef", credential: false }, grant: null, operator: { ...facts().operator, balanceWei: "1" } })).map((x) => [x.key, x.result]));
  assert.equal(sick.intelligence, "not-satisfied");
  assert.equal(sick.control, "not-satisfied");
  assert.equal(sick.authority, "not-satisfied");
  assert.equal(sick.execution, "not-satisfied");
  assert.equal(sick["maintenance-resources"], "not-satisfied");
  // a unit the account has not claimed itself into, or whose controller is not the owner: control is not satisfied
  const unclaimed = Object.fromEntries(assessSelf(facts({ control: { ...facts().control, claimed: false } })).map((x) => [x.key, x]));
  assert.equal(unclaimed.control.result, "not-satisfied");
  assert.match(unclaimed.control.basis, /not claimed/);
  const foreign = Object.fromEntries(assessSelf(facts({ control: { ...facts().control, controller: "0x00000000000000000000000000000000000000e9" } })).map((x) => [x.key, x]));
  assert.equal(foreign.control.result, "not-satisfied");
  assert.match(foreign.control.basis, /not the owner/);
  // an adapter that cannot read the record: the finding stands on what the node read, without a live reference, and says why
  const noProbe = Object.fromEntries(assessSelf(facts({ probes: { 8419: "supported", 8468: "supported", 8490: "error" } })).map((x) => [x.key, x]));
  assert.equal(noProbe.maintenance.result, "satisfied");
  assert.deepEqual(noProbe.maintenance.refs, []);
  assert.match(noProbe.maintenance.basis, /answers error/);
  // a world without the maintenance registry: undetermined, not satisfied by default
  const bare = Object.fromEntries(assessSelf(facts({ maintenance: { available: false, enrolled: false, stateVersion: null, root: null, overdue: [], registry: null } })).map((x) => [x.key, x]));
  assert.equal(bare.maintenance.result, "undetermined");
  assert.deepEqual(bare.maintenance.refs, []);
});

test("the grouping: one statement per axis, result, evidence and reach; a model change opens exactly classes 2, 4, 14, 21, 23; every statement validates", () => {
  const p = picture();
  const prof = fogaProfile() as ProfileDocument;
  const m = cellManifest(p);
  const relations = manifestRelations(m);
  const f = facts();
  const findings = assessSelf(f);
  const groups = groupFindings(findings, prof, relations);
  // every requirement in exactly one group
  assert.deepEqual(groups.flatMap((g) => g.indices).sort((a, b) => a - b), [...Array(27).keys()]);
  assert.ok(groups.length <= 16, `${groups.length} statements`);
  // the statements whose closure reaches the intelligence section cover exactly the model-bound requirements
  const reaches = (g: (typeof groups)[number], entry: string) => (dependencyClosure(maskOf(g.dependencies), relations) >> BigInt(ENTRY_INDEX[entry])) & 1n;
  const modelOpen = groups.filter((g) => reaches(g, "intelligence")).flatMap((g) => g.indices).sort((a, b) => a - b);
  assert.deepEqual(modelOpen, [1, 3, 13, 20, 22]);
  const capabilityOpen = groups.filter((g) => reaches(g, "capability")).flatMap((g) => g.indices).sort((a, b) => a - b);
  const expectedCapability = BASELINE.filter((c) => dependencyClosure(maskOf(c.deps), relations) & (1n << BigInt(ENTRY_INDEX.capability))).map((c) => c.id - 1);
  assert.deepEqual(capabilityOpen, expectedCapability);
  // each group's dependencies include its requirements' minimums and the boundary
  for (const g of groups) {
    for (const i of g.indices) assert.equal(maskOf(prof.requirements[i].dependencies) & ~maskOf(g.dependencies), 0n);
    assert.ok(maskOf(g.dependencies) & DEP_BOUNDARY);
  }
  const econ = economicFigures(f);
  for (const g of groups) {
    const doc = statementDocument({ chainId: 31337, unitsRegistry: "0x00000000000000000000000000000000000000f1", unitId: "0x" + "cd".repeat(32), profile: { name: prof.name, version: prof.version, commitment: commit(prof) }, group: g, findings, digest: "0x" + "ef".repeat(32), boundaryVersion: 1, manifest: { version: 1, root: manifestRoot(manifestEntries(m)) }, method: { id: FOGA_SELF_METHOD_ID, name: FOGA_SELF_METHOD.name, version: FOGA_SELF_METHOD.version }, window: { from: f.asOf - 86400, to: f.asOf }, validUntil: f.asOf + 30 * 86400, facts: { commitment: commit(f), scope: "every finding" }, premises: [...SELF_PREMISES], supersedes: null, economic: econ, asOf: f.asOf });
    assert.deepEqual(validate(schema("statement"), doc), [], g.key);
    assert.deepEqual(checkEconomicStatement(doc), [], `${g.key}: the findings agree with the figures`);
    assert.equal(coverageOf(doc.coverage), coverageOf(g.indices));
  }
});
