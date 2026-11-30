import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { accountCanonicalSubject, cellObjectRecord, contentHashOf, declarationIdOf, objectMaterial, objectProblems, subjectIdOf } from "../src/core/geof.ts";
import { registerSchema, validate } from "./helpers/json-schema.ts";

const ASSETS = resolve("test/fixtures/geof"); // the upstream vectors and schemas at the locked commit (test/fixtures/geof/SOURCE.md)
const read = (rel: string) => JSON.parse(readFileSync(join(ASSETS, rel), "utf8"));
const vectors = read("vectors/vectors.json");
const objectSchema = read("schemas/geof-object.schema.json");
registerSchema("geof-defs.schema.json", read("schemas/geof-defs.schema.json"));

const inputs = {
  chainId: 11155111,
  account: "0xd715b9ca4d6e4b4d8dcd8a1b1c0c0e7b2a0eed49",
  agentId: "0",
  identityRegistry: "0x8004a818bfb912233c491871b3d84c89a494bd9e",
  aidRegistry: "0x0000000000000000000000000000000000008434",
  ardRecordId: "0x" + "44".repeat(32),
  specBindingId: "0x" + "68".repeat(32),
  skills: [{ token: "0x0000000000000000000000000000000000008338", tokenId: "7" }, { token: "0x0000000000000000000000000000000000008338", tokenId: "3" }],
  urls: ["https://foga.finchip.ai"],
  description: "the Finch OG Agent",
  declaredAt: 1_800_000_000,
};

test("ERC-8501 identifiers recompute from the vectors", () => {
  for (const v of vectors.subjectIds) assert.equal(subjectIdOf(v.canonicalSubject), v.subjectId, v.canonicalSubject);
  const d = vectors.declarationIdExample;
  assert.equal(declarationIdOf(d.kind, d.declarant, d.contentHash), d.declarationId);
  assert.equal(contentHashOf({ a: 1 }), d.contentHash, "keccak256(utf8(JCS({a:1})))");
  for (const c of vectors.cases) for (const r of c.records) if (r.type === "geof:object") assert.equal(declarationIdOf(0, r.declarant, r.contentHash), r.declarationId, `${c.case} ${r.label}`);
});

test("the cell's object record is a GEOF Object: the upstream schema and FOGA's checks agree", () => {
  const record = cellObjectRecord(inputs);
  assert.deepEqual(validate(objectSchema, record), [], "geof-object.schema.json");
  assert.deepEqual(objectProblems(record as unknown as Record<string, unknown>), []);
  assert.equal(record.canonicalSubject, accountCanonicalSubject(inputs.chainId, inputs.account));
  assert.equal(record.canonicalSubject, "caip10:eip155:11155111:0xd715b9ca4d6e4b4d8dcd8a1b1c0c0e7b2a0eed49", "address-rooted, lower-case, never left-padded");
  assert.equal(record.subjectId, subjectIdOf(record.canonicalSubject));
  assert.equal(record.kind, "agent");
  // agent 0 is an agent: its record and its holder claim are there
  assert.ok(record.externalRecords!.some((r) => r.system === "erc-8004" && r.ref.endsWith("/0")));
  assert.equal(record.holderClaims![0].basis, "identity-binding");
  // the skills in token order, whatever the configuration's order
  assert.deepEqual(record.externalRecords!.filter((r) => r.system === "erc-8338").map((r) => r.ref.split("/")[1]), ["3", "7"]);
  // an unknown field fails both
  const bad = { ...record, card: "dynamic" } as Record<string, unknown>;
  assert.ok(validate(objectSchema, bad).length > 0);
  assert.ok(objectProblems(bad).some((p) => /unknown field card/.test(p)));
  // the upstream example object passes FOGA's checks
  const example = read("examples/case-b-agentic-skill/case.json").objects[0];
  assert.deepEqual(validate(objectSchema, example), []);
  assert.deepEqual(objectProblems(example), []);
});

test("the material excludes the provenance: the same cell at another clock value is the same version's material, another hash", () => {
  const a = cellObjectRecord(inputs);
  const b = cellObjectRecord({ ...inputs, declaredAt: inputs.declaredAt + 3600 });
  assert.equal(objectMaterial(a), objectMaterial(b));
  assert.notEqual(contentHashOf(a), contentHashOf(b));
  const c = cellObjectRecord({ ...inputs, skills: inputs.skills.slice(0, 1) });
  assert.notEqual(objectMaterial(a), objectMaterial(c), "a skill withdrawn is a new version");
  // stable: the same inputs give the same bytes
  assert.equal(contentHashOf(cellObjectRecord(inputs)), contentHashOf(a));
});
