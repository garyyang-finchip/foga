import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TypedDataEncoder, id as keccakText, recoverAddress } from "ethers";
import { keccakJcs } from "../src/core/canonical.js";
import { MATCHING_CLASSES, testOnlyKeyAccessDocument, testOnlyKeyContextDocument, testOnlyKeyMaterialDocument, testOnlyPolicyDocument, testOnlyScopeDocument } from "../src/core/confidential.js";
import {
  AUDIENCE_PUBLIC,
  EVAL,
  FHEIF_INTERFACE_IDS,
  FHEIF_TYPES,
  TEST_ONLY_BANNER,
  WELL_KNOWN_NAMES,
  batchRootOf,
  disclosureIdOf,
  fheifDomain,
  inputObjectIdOf,
  keyContextIdOf,
  nameOfIdentifier,
  operationIdOf,
  outputObjectIdOf,
  profileIdOf,
  recordCommitmentOf,
  scopeIdOf,
  viewIdOf,
  wellKnown,
  type DisclosureRequest,
  type OperationRequest,
} from "../src/core/fheif.js";
import {
  PROGRAM_NAMES,
  matchingReference,
  objectCommitmentOf,
  programByHash,
  programHashOf,
  readClientView,
  testOnlyEncrypt,
  testOnlyExecute,
  testOnlyProfile,
  testOnlyProfileId,
  testOnlyRelease,
  viewOutputHashOf,
} from "../src/core/fheif-testonly.js";
import { validate } from "./helpers/json-schema.js";

/**
 * ERC-8525 in the program's core (src/core/fheif.ts) against the ERC's own vectors (test/fixtures/fheif, copied from the
 * locked upstream commit): the well-known identifiers, the type hashes and interface ids, every identifier of section 3
 * with the two signed requests, the record commitment and the batch root, and the hashes of the example documents;
 * FOGA's test-only backend (src/core/fheif-testonly.ts) on the ERC's two matching cases; and the documents FOGA writes
 * for a test-only interaction against the upstream schemas.
 */
const DIR = join("test", "fixtures", "fheif");
const read = (rel: string) => JSON.parse(readFileSync(join(DIR, rel), "utf8"));

test("well-known identifiers, type hashes, interface ids and the public audience are the ERC's", () => {
  const c = read("vectors/constants.json");
  const listed = new Map<string, string>(Object.entries(c.identifiers));
  assert.equal(listed.size, WELL_KNOWN_NAMES.length, "every name of section 3, and no other");
  for (const name of WELL_KNOWN_NAMES) assert.equal(wellKnown(name), listed.get(name), name);
  for (const [name, id] of listed) assert.equal(nameOfIdentifier(id), name);
  assert.equal(c.audiencePublic, AUDIENCE_PUBLIC);
  const strings = new Map<string, string>(Object.entries(c.typeStrings));
  const hashes = new Map<string, string>(Object.entries(c.typeHashes));
  for (const [name, fields] of Object.entries(FHEIF_TYPES)) {
    const encoded = `${name}(${fields.map((f) => `${f.type} ${f.name}`).join(",")})`;
    assert.equal(encoded, strings.get(name), `type string of ${name}`);
    assert.equal(keccakText(encoded), hashes.get(name), `type hash of ${name}`);
  }
  const ids = new Map<string, string>(Object.entries(c.interfaceIds));
  for (const [name, value] of Object.entries(FHEIF_INTERFACE_IDS)) assert.equal(value, ids.get(name), name);
});

test("identifiers of section 3: profile, key context, scope, view, objects, operation, disclosure, record, batch", () => {
  const v = read("vectors/identifiers.json");
  const domain = fheifDomain(v.chainId, v.ledger);
  assert.equal(profileIdOf(v.profile.descriptorHash, v.profile.evaluationClass), v.profile.profileId);
  assert.equal(keyContextIdOf(v.chainId, v.registry, v.keyContext.creator, v.keyContext.salt), v.keyContext.keyContextId);
  assert.equal(scopeIdOf(v.chainId, v.registry, v.scope.creator, v.scope.salt), v.scope.scopeId);
  assert.equal(viewIdOf(v.scope.scopeId, v.view.programHash, v.view.outputHash, v.keyContext.keyContextId, v.view.inputClasses), v.view.viewId);
  assert.equal(inputObjectIdOf(v.ledger, v.scope.scopeId, v.keyContext.keyContextId, v.inputObject.keyEpoch, v.inputObject.classId, v.inputObject.commitment, v.inputObject.submitter), v.inputObject.objectId);
  assert.equal(TypedDataEncoder.hashDomain(domain), v.operation.domainSeparator);
  const op: OperationRequest = { ...v.operation.request, nonce: BigInt(v.operation.request.nonce) };
  const operationId = operationIdOf(domain, op);
  assert.equal(operationId, v.operation.operationId);
  assert.equal(TypedDataEncoder.hashStruct("OperationRequest", { OperationRequest: FHEIF_TYPES.OperationRequest.map((f) => ({ ...f })) }, { ...op, nonce: op.nonce }), v.operation.structHash);
  assert.equal(recoverAddress(operationId, v.operation.signature), v.operation.signer, "the requester signed the operation request");
  assert.equal(outputObjectIdOf(v.ledger, op.scopeId, op.keyContextId, op.outputEpoch, op.outputClass, v.outputObject.commitment, operationId, v.outputObject.index), v.outputObject.objectId);
  const d: DisclosureRequest = { ...v.disclosure.request, nonce: BigInt(v.disclosure.request.nonce) };
  const disclosureId = disclosureIdOf(domain, d);
  assert.equal(disclosureId, v.disclosure.disclosureId);
  assert.equal(recoverAddress(disclosureId, v.disclosure.signature), v.disclosure.signer, "the requester signed the disclosure request");
  assert.equal(recordCommitmentOf(v.record.recordHash, v.record.salt), v.record.commitment);
  assert.equal(batchRootOf(v.batch.leaves), v.batch.root);
  assert.equal(batchRootOf([v.batch.leaves[0]]), v.batch.leaves[0], "a batch of one is its record");
});

test("the example documents hash as the vectors say (keccak256 of RFC 8785)", () => {
  const v = read("vectors/documents.json");
  for (const [file, hash] of Object.entries(v.hashes as Record<string, string>)) assert.equal(keccakJcs(read(`examples/matching/${file}`)), hash, file);
  // the copies the package carries are the same bytes the ledger names
  assert.equal(keccakJcs(testOnlyProfile()), v.hashes["profile-test-only.json"]);
  for (const name of PROGRAM_NAMES) assert.equal(programHashOf(name), v.hashes[`programs/${name}.json`], name);
  for (const name of ["client", "supplier-a", "supplier-b", "public", "audit"] as const) assert.equal(viewOutputHashOf(name), v.hashes[`views/${name}.json`], name);
  const { descriptorHash, profileId } = testOnlyProfileId();
  assert.equal(descriptorHash, v.hashes["profile-test-only.json"]);
  assert.equal(profileId, profileIdOf(descriptorHash, EVAL["test-only"]));
  assert.match(String(testOnlyProfile().warning), /NOT CONFIDENTIAL/);
});

test("the test-only backend runs the matching case on plain bits, as the ERC's reference relation says", () => {
  const run = (quoteA: number, quoteB: number, cap: number) => {
    const [a, b, c] = [quoteA, quoteB, cap].map((x) => testOnlyEncrypt(x, 1));
    const s1 = testOnlyExecute("best-quote", [a, b], 1).output;
    const s2 = testOnlyExecute("cap-check", [s1, c], 1).output;
    const client = testOnlyExecute("view-client", [s2], 1).output;
    const views = { client: readClientView(testOnlyRelease(client)), a: testOnlyRelease(testOnlyExecute("view-supplier-a", [s2], 1).output)[0], b: testOnlyRelease(testOnlyExecute("view-supplier-b", [s2], 1).output)[0], public: testOnlyRelease(testOnlyExecute("view-public", [s2], 1).output)[0] };
    return { s1, s2, client, views };
  };
  // the ERC's first case: quotes 41250 and 39800, cap 40000 — a deal with the second supplier at 39800
  const deal = run(41250, 39800, 40000);
  assert.deepEqual(deal.views.client, { deal: true, aWon: false, price: 39800 });
  assert.deepEqual([deal.views.a, deal.views.b, deal.views.public], [0, 1, 1]);
  assert.deepEqual(matchingReference(41250, 39800, 40000), { aIsLower: false, lower: 39800, deal: true });
  // the second: 30500 and 31000, cap 30000 — no deal, and every position of the client view is zero
  const none = run(30500, 31000, 30000);
  assert.ok(testOnlyRelease(none.client).every((bit) => bit === 0));
  assert.deepEqual([none.views.a, none.views.b, none.views.public], [0, 0, 0]);
  // a tie goes to the second supplier
  assert.deepEqual(readClientView(testOnlyRelease(run(500, 500, 600).client)), { deal: true, aWon: false, price: 500 });
  // every object carries the banner; re-execution compares the bytes, so the same program gives the same commitment
  assert.equal(deal.client.warning, TEST_ONLY_BANNER);
  assert.equal(objectCommitmentOf(testOnlyExecute("view-client", [deal.s2], 1).output), objectCommitmentOf(deal.client));
  // refused: a value outside the declared range, inputs of another epoch, the wrong arity, an unknown program
  assert.throws(() => testOnlyEncrypt(65536, 1), /outside the declared range/);
  assert.throws(() => testOnlyExecute("best-quote", [testOnlyEncrypt(1, 1), testOnlyEncrypt(2, 2)], 1), /another key epoch/);
  assert.throws(() => testOnlyExecute("view-public", [deal.s2, deal.s2], 1), /takes 1 input/);
  for (const name of PROGRAM_NAMES) assert.equal(programByHash(programHashOf(name)), name);
  assert.equal(programByHash("0x" + "00".repeat(32)), null, "a program the backend does not know is refused as unsupported");
});

test("FOGA's documents for a test-only interaction pass the ERC's schemas and say they protect nothing", () => {
  const schema = (n: string) => read(`schemas/fheif-${n}.schema.json`);
  const holders = ["0x" + "11".repeat(20), "0x" + "22".repeat(20)];
  const docs: [string, Record<string, unknown>][] = [
    ["scope", testOnlyScopeDocument({ purpose: "a rehearsal of the matching case", rounds: "best quote, cap check, views" })],
    ["key-context", testOnlyKeyContextDocument({ quorum: 2 })],
    ["key-material", testOnlyKeyMaterialDocument(1)],
    ["key-access", testOnlyKeyAccessDocument({ holders, threshold: 2 })],
    ["policy", testOnlyPolicyDocument({ client: holders[0], suppliers: [holders[1], "0x" + "33".repeat(20)], executor: "0x" + "44".repeat(20), holders })],
    ["profile", testOnlyProfile()],
  ];
  for (const [name, doc] of docs) {
    assert.deepEqual(validate(schema(name), doc), [], `${name} passes its schema`);
    if (name !== "key-material" && name !== "key-access") assert.match(JSON.stringify(doc), /NOT[ -]CONFIDENTIAL|test-only|protects nothing/i, `${name} says what it is`);
  }
  for (const name of PROGRAM_NAMES) assert.deepEqual(validate(schema("program"), read(`examples/matching/programs/${name}.json`)), []);
  assert.equal(keccakText(MATCHING_CLASSES.quote), wellKnown("fheif.example.class.quote"));
});
