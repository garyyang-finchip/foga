import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSkillPackage, checkManifest, verifySkillPackage } from "../src/core/pack/skillpack.js";
import { cidString, encode, leafLink } from "../src/core/pack/cbor.js";
import { jcs } from "../src/core/canonical.js";
import { repoRoot } from "../src/util/fs.js";

const vectors = join(repoRoot(), "vendor", "skill-token-standard", "vectors");
const present = existsSync(join(vectors, "public-v1", "vector.json"));

function filesFromVector(dir: string): { files: Record<string, Uint8Array>; vector: any } {
  const vector = JSON.parse(readFileSync(join(dir, "vector.json"), "utf8"));
  const files: Record<string, Uint8Array> = {};
  for (const [path, hex] of Object.entries(vector.leaves as Record<string, string>)) {
    files[path] = new Uint8Array(readFileSync(join(dir, "objects", hex.slice(2))));
  }
  return { files, vector };
}

test("DAG-CBOR encoder: heads, key order and links match the reference rules", () => {
  // shortest heads
  assert.equal(Buffer.from(encode(23)).toString("hex"), "17");
  assert.equal(Buffer.from(encode(24)).toString("hex"), "1818");
  assert.equal(Buffer.from(encode(256)).toString("hex"), "190100");
  assert.equal(Buffer.from(encode(-1)).toString("hex"), "20");
  // map keys sorted by encoded bytes: "b" (0x61 62) before "aa" (0x62 61 61) because the head byte (length) sorts first
  assert.equal(Buffer.from(encode({ aa: 1, b: 2 })).toString("hex"), "a2" + "6162" + "02" + "626161" + "01");
  // a raw leaf link: d8 2a 58 25 00 01 55 12 20 <digest>
  const link = leafLink(new Uint8Array([1, 2, 3]));
  const hex = Buffer.from(encode(link)).toString("hex");
  assert.ok(hex.startsWith("d82a582500015512 20".replace(/ /g, "")));
  assert.equal(hex.length, 2 * (4 + 1 + 36));
  assert.ok(cidString(link.cid).startsWith("bafkrei"));
});

test("public-v1 vector reproduces mdHash, packageHash and the exact skillroot.cbor", { skip: !present && "vendor sources not present" }, () => {
  const { files, vector } = filesFromVector(join(vectors, "public-v1"));
  const pkg = buildSkillPackage(files);
  assert.equal(pkg.mdHash, vector.mdHash);
  assert.equal(pkg.packageHash, vector.packageHash);
  assert.equal(pkg.rootCid, vector.rootCID_digest);
  const cbor = readFileSync(join(vectors, "public-v1", "skillroot.cbor"));
  assert.equal(Buffer.from(pkg.rootBytes).toString("hex"), cbor.toString("hex"));
  assert.deepEqual(pkg.leaves, vector.leaves);
  assert.deepEqual(verifySkillPackage(files, { mdHash: vector.mdHash, packageHash: vector.packageHash }), []);
  // a tampered file changes the package hash and is detected
  const tampered = { ...files, "requirements.txt": new Uint8Array(Buffer.from("tampered")) };
  assert.ok(verifySkillPackage(tampered, { mdHash: vector.mdHash, packageHash: vector.packageHash }).length > 0);
});

test("custom-primary-path-v1 (primary under a subdirectory) and update-v2 (prev link) vectors", { skip: !present && "vendor sources not present" }, () => {
  const custom = filesFromVector(join(vectors, "custom-primary-path-v1"));
  const pkgCustom = buildSkillPackage(custom.files, { primaryPath: "docs/agent.md" });
  assert.equal(pkgCustom.mdHash, custom.vector.mdHash);
  assert.equal(pkgCustom.packageHash, custom.vector.packageHash);
  assert.equal(Buffer.from(pkgCustom.rootBytes).toString("hex"), readFileSync(join(vectors, "custom-primary-path-v1", "skillroot.cbor")).toString("hex"));

  const v1 = filesFromVector(join(vectors, "public-v1"));
  const v2 = filesFromVector(join(vectors, "update-v2-companion-only"));
  const pkgV2 = buildSkillPackage(v2.files, { version: 2, previousPackageHash: v1.vector.packageHash });
  assert.equal(pkgV2.packageHash, v2.vector.packageHash);
  assert.equal(Buffer.from(pkgV2.rootBytes).toString("hex"), readFileSync(join(vectors, "update-v2-companion-only", "skillroot.cbor")).toString("hex"));
});

test("jcs sorts keys, skips undefined and serializes like JSON.stringify", () => {
  assert.equal(jcs({ b: 1, a: [true, null, "x"], c: undefined }), '{"a":[true,null,"x"],"b":1}');
  assert.equal(jcs({ "é": 1, "z": 2, "A": 3 }), '{"A":3,"z":2,"é":1}');
  assert.throws(() => jcs({ n: Number.NaN }));
});

test("the manifest is checked before a package is built or verified (skill-token-standard f359e76)", () => {
  const md = new Uint8Array(Buffer.from("# A probe\n\nReads one address.\n"));
  const good = { schemaVersion: "1.0", name: "probe", skillVersion: "1.0.0", summary: "Reads one address.", entrypoint: "SKILL.md", skillType: "tool", standard: "ERC-8338", scopes: ["read"], "x-extension": { any: 1 } };
  const files = (m: unknown): Record<string, Uint8Array> => ({ "SKILL.md": md, "manifest.json": new Uint8Array(Buffer.from(typeof m === "string" ? m : JSON.stringify(m))) });
  const pkg = buildSkillPackage(files(good));
  assert.deepEqual(verifySkillPackage(files(good), { mdHash: pkg.mdHash, packageHash: pkg.packageHash }), [], "a good manifest, extension fields allowed");
  const refused = (m: unknown, why: RegExp): void => {
    assert.throws(() => buildSkillPackage(files(m)), why);
    const problems = verifySkillPackage(files(m), { mdHash: pkg.mdHash, packageHash: pkg.packageHash });
    assert.equal(problems.length, 1);
    assert.match(problems[0], why);
  };
  for (const k of ["schemaVersion", "name", "skillVersion", "summary", "entrypoint"]) {
    const { [k]: _, ...missing } = good as Record<string, unknown>;
    refused(missing, new RegExp(`lacks required field ${k}`));
    refused({ ...good, [k]: 1 }, new RegExp(`manifest.${k} must be a string`));
  }
  for (const k of ["name", "skillVersion", "summary", "entrypoint"]) refused({ ...good, [k]: "" }, new RegExp(`manifest.${k} must not be empty`));
  assert.doesNotThrow(() => buildSkillPackage(files({ ...good, schemaVersion: "" })), "schemaVersion may be empty");
  refused({ ...good, skillType: 2 }, /manifest.skillType must be a string/);
  refused({ ...good, standard: null }, /manifest.standard must be a string/);
  refused({ ...good, scopes: "read" }, /manifest.scopes must be an array of strings/);
  refused({ ...good, scopes: ["read", 3] }, /manifest.scopes must be an array of strings/);
  refused([good], /must be an object/);
  refused("not json", /not valid JSON/);
  refused({ ...good, entrypoint: "OTHER.md" }, /entrypoint OTHER.md is not a file of the package/);
  // a package without a manifest gets one that passes the same check, even when the document opens with an empty line
  const plain = buildSkillPackage({ "SKILL.md": new Uint8Array(Buffer.from("\n# Probe\nReads one address.\n")) });
  assert.equal(plain.manifest.summary, "Probe");
  assert.doesNotThrow(() => checkManifest(plain.manifest));
  const titled = buildSkillPackage({ "SKILL.md": md });
  assert.equal(titled.manifest.summary, "A probe", "a document that opens with its title: the manifest 3.0.x wrote");
});
