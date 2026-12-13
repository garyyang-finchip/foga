import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Interface } from "ethers";
import { COEV_INTERFACE_IDS, COEV_INTERFACE_KEY, COEV_ROLES, IntakeCode, KindName, OutcomeResult, Response, ReviewVerdict, SelectionStatus, Severity, candidateEnvelope, charterEnvelope, derivationNote, materialHash, normalizedText, purposeOf, seedCommitment } from "../src/core/coevolution.js";
import { jcs } from "../src/core/canonical.js";
import { loadBundle } from "../src/bundle/load.js";

/**
 * ERC-8537 offline: src/core/coevolution.ts against the ERC's vectors (test/fixtures/coev/SOURCE.md) — the roles and codes,
 * the salted seed commitments of a blind first round, the purposes, the material hashes (keccak256 of RFC 8785).
 */
const FIX = join("test", "fixtures", "coev");
const v = JSON.parse(readFileSync(join(FIX, "vectors.json"), "utf8"));

test("roles and codes as the vectors", () => {
  assert.deepEqual(COEV_ROLES, v.roles);
  assert.deepEqual(Severity, v.codes.FEEDBACK);
  assert.deepEqual(Response, v.codes.RESPONSE);
  assert.deepEqual(ReviewVerdict, v.codes.REVIEW);
  assert.deepEqual(SelectionStatus, v.codes.SELECTION);
  assert.deepEqual(OutcomeResult, v.codes.OUTCOME);
  assert.deepEqual(IntakeCode, v.codes.INTAKE);
  assert.deepEqual([...KindName], v.enums.Kind);
});

test("the interface as the vectors (0.3.0): its id, every selector and event topic in the bundle's ABI, every error selector in its errors'", () => {
  const bundle = loadBundle();
  assert.equal(COEV_INTERFACE_IDS.IAgentCoevolution, v.interfaceIds.IAgentCoevolution);
  assert.equal(bundle.contracts[COEV_INTERFACE_KEY].interfaceId, v.interfaceIds.IAgentCoevolution);
  const iface = new Interface(bundle.contracts[COEV_INTERFACE_KEY].abi);
  for (const [sig, sel] of Object.entries<string>(v.selectors)) assert.equal(iface.getFunction(sig)?.selector, sel, sig);
  for (const [sig, topic] of Object.entries<string>(v.eventTopics)) assert.equal(iface.getEvent(sig)?.topicHash, topic, sig);
  const errors = new Interface(bundle.contracts["agent-coevolution:ICoevolutionErrors"].abi);
  for (const [sig, sel] of Object.entries<string>(v.errorSelectors)) assert.equal(errors.getError(sig)?.selector, sel, sig);
});

test("seed commitments: keccak256(abi.encode(sessionId, participant, contentHash, salt))", () => {
  for (const c of v.commitments) assert.equal(seedCommitment(BigInt(c.sessionId), c.participant, c.contentHash, c.salt), c.commitment);
});

test("purposes: keccak256 of the name", () => {
  for (const [name, hash] of Object.entries<string>(v.purposes)) assert.equal(purposeOf(name), hash, name);
});

test("material hashes: keccak256 of the JCS form of each envelope", () => {
  for (const m of v.materialHashes) {
    assert.equal(m.scheme, "keccak256-jcs");
    assert.equal(jcs(m.envelope), m.canonical);
    assert.equal(materialHash(m.envelope), m.hash);
  }
  // FOGA's own envelopes: a new element of a derivation note names who originated it and what prompted it
  const note = derivationNote([{ from: "1:3", what: "recovery path" }, { from: "1:4", what: "per-step progress report" }, { from: "new", what: "verified completion receipts", origin: "host", promptedBy: [7, 9] }], [7, 9]);
  assert.equal(materialHash(note), v.materialHashes[0].hash, "derivationNote builds the vectors' envelope");
});

test("text bodies are normalized before they are hashed (NFC, LF)", () => {
  const a = candidateEnvelope({ mediaType: "text/markdown", body: "Café\r\nline two\r" });
  const b = candidateEnvelope({ mediaType: "text/markdown", body: "Café\nline two\n" });
  assert.equal(materialHash(a), materialHash(b));
  assert.equal(normalizedText("a\r\nb"), "a\nb");
  const charter = charterEnvelope({ question: "q", participants: [{ address: "0x00000000000000000000000000000000000000a1", roles: ["HOST", "REVIEW", "SELECT"] }], interactionProfile: "island-groups" });
  assert.equal((charter as { hashing: string }).hashing, "keccak256-jcs");
});
