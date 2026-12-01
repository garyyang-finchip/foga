import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TypedDataEncoder, Wallet, id as keccakText, recoverAddress } from "ethers";
import {
  AITO_INTERFACE_IDS,
  AITO_TYPES,
  OUTCOME,
  acceptanceDigestOf,
  aitoDomain,
  authorizationIdOf,
  cellRequestIdOf,
  chargeOf,
  claimHashOf,
  claimedOf,
  componentName,
  componentWord,
  receiptHashOf,
  receiptRecord,
  recordIdOf,
  requestDigestOf,
  requestKeyOf,
  seriesIdOf,
  seriesRecords,
  seriesTermsOf,
  termsFromJson,
  termsToJson,
  weightOf,
  weightText,
  type Authorization,
  type ConsumptionRequest,
  type SeriesDesign,
  type SeriesTerms,
} from "../src/core/aito.js";
import { validate } from "./helpers/json-schema.js";

/**
 * ERC-8506 in the program's core (src/core/aito.ts) against the ERC's own vectors (test/fixtures/aito, copied from the
 * locked upstream commit): the series id of a set of terms, the EIP-712 domain and types, the authorization id, the
 * request and acceptance digests a consumer signs, the request key, the claim hash, the deduction and the receipt hash
 * of Case B; the record ids; and the cell's own records (a self-supplied and a relayed series, a receipt) against the
 * upstream schemas.
 */
const DIR = join("test", "fixtures", "aito");
const read = (rel: string) => JSON.parse(readFileSync(join(DIR, rel), "utf8"));

function termsOfVector(t: any): SeriesTerms {
  return {
    issuer: t.issuer,
    responsibleParty: t.responsibleParty,
    unit: t.unit,
    grade: t.grade,
    source: t.source,
    termsHash: t.termsHash,
    cap: BigInt(t.cap),
    validFrom: Number(t.validFrom),
    validUntil: Number(t.validUntil),
    transferable: t.transferable,
    scheduleMutable: t.scheduleMutable,
    roundUp: t.roundUp,
    acceptanceRule: t.acceptanceRule,
    objectionWindow: t.objectionWindow,
    resolutionWindow: t.resolutionWindow,
    maxHoldDuration: t.maxHoldDuration,
    resolver: t.resolver,
    components: t.components,
    weights: t.weights.map((w: string) => BigInt(w)),
    outcomeMasks: t.outcomeMasks.map((m: string) => BigInt(m)),
    extensions: t.extensions,
  };
}

test("series ids: keccak256(abi.encode(terms)) as the ledger computes it (Cases A and B)", () => {
  const v = read("vectors/series.json");
  for (const c of ["caseA", "caseB"]) {
    const t = termsOfVector(v[c].terms);
    assert.equal(seriesIdOf(t), BigInt(v[c].seriesId), c);
    assert.equal(seriesIdOf(t).toString(), v[c].seriesIdDecimal, c);
    assert.equal(seriesIdOf(termsFromJson(termsToJson(t))), seriesIdOf(t), `${c}: the stored form gives the same id`);
  }
  assert.equal(componentWord("input"), v.caseB.terms.components[0]);
  assert.equal(componentName(v.caseB.terms.components[1]), "output");
  assert.throws(() => componentWord("Input"), /a-z, 0-9/);
});

test("Case B typed data: domain, types, authorization, request, acceptance, request key, claim, deduction, receipt", () => {
  const v = read("vectors/typed-data.json");
  const series = read("vectors/series.json");
  const domain = aitoDomain(v.domain.chainId, v.domain.verifyingContract);
  assert.equal(TypedDataEncoder.hashDomain(domain), v.domainSeparator);
  for (const [name, fields] of Object.entries(AITO_TYPES)) {
    const encoded = `${name}(${fields.map((f) => `${f.type} ${f.name}`).join(",")})`;
    assert.equal(keccakText(encoded), v.typeHashes[name], `type hash of ${name}`);
  }
  const a: Authorization = { holder: v.authorization.holder, consumer: v.authorization.consumer, seriesId: BigInt(v.authorization.seriesId), cap: BigInt(v.authorization.cap), validAfter: Number(v.authorization.validAfter), validUntil: Number(v.authorization.validUntil), scope: v.authorization.scope, nonce: BigInt(v.authorization.nonce) };
  const authorizationId = authorizationIdOf(domain, a);
  assert.equal(authorizationId, v.authorizationId);
  assert.equal(recoverAddress(authorizationId, v.holderSignature), v.accounts.beta, "the holder (beta) signed the authorization id");
  const r: ConsumptionRequest = { authorizationId: v.request.authorizationId, requestId: v.request.requestId, fulfiller: v.request.fulfiller, maxAmount: BigInt(v.request.maxAmount), holdUntil: Number(v.request.holdUntil), scope: v.request.scope };
  const digest = requestDigestOf(domain, r);
  assert.equal(digest, v.requestDigest);
  assert.equal(recoverAddress(digest, v.consumerSignature), v.accounts.gamma, "the consumer (gamma) signed the request");
  const requestKey = requestKeyOf(v.accounts.gamma, v.request.requestId);
  assert.equal(requestKey, v.requestKey);
  const usage = v.usage.map((u: string) => BigInt(u));
  const claimHash = claimHashOf(requestKey, usage, v.outcome, v.evidenceRoot);
  assert.equal(claimHash, v.claimHash);
  const terms = termsOfVector(series.caseB.terms);
  const computed = chargeOf(terms, usage, v.outcome);
  assert.equal(computed, BigInt(v.computed));
  assert.equal(claimedOf(computed, BigInt(v.request.maxAmount)), BigInt(v.computed));
  assert.equal(claimedOf(5000n, 3000n), 3000n, "a claim never reaches beyond the hold");
  const acceptance = acceptanceDigestOf(domain, requestKey, claimHash, computed);
  assert.equal(acceptance, v.acceptanceDigest);
  assert.equal(recoverAddress(acceptance, v.acceptanceSignature), v.accounts.gamma, "the consumer accepted the claim");
  const receiptHash = receiptHashOf({ chainId: v.domain.chainId, ledger: v.domain.verifyingContract, requestKey, seriesId: BigInt(v.authorization.seriesId), holder: v.accounts.beta, consumer: v.accounts.gamma, fulfiller: v.accounts.alpha, authorizationId, claimHash, deducted: BigInt(v.deducted), released: BigInt(v.released) });
  assert.equal(receiptHash, v.receiptHash);
  // the outcome classes charge as the masks say: refused charges input only in Case B, a provider error nothing
  assert.equal(chargeOf(terms, usage, OUTCOME.refused), 400n);
  assert.equal(chargeOf(terms, usage, OUTCOME["provider-error"]), 0n);
  assert.equal(chargeOf(terms, [0n, 0n], OUTCOME.completed), 0n, "zero usage deducts nothing");
});

test("record ids and interface ids are the ERC's", () => {
  const v = read("vectors/records.json");
  for (const kind of ["unit", "grade", "source", "terms", "receipt"]) {
    const row = v.records.find((x: any) => x.file === `examples/case-b/${kind}.json`);
    assert.ok(row, `the vectors list case-b/${kind}`);
    assert.equal(recordIdOf(read(`examples/case-b/${kind}.json`)), row.id, `id of case-b/${kind}`);
  }
  const ids = read("vectors/interfaces.json");
  for (const [name, value] of Object.entries(AITO_INTERFACE_IDS)) assert.equal(value, ids[name], name);
});

test("weights: decimals and the ledger's 1e6 scale", () => {
  assert.equal(weightOf("0.2"), 200_000n);
  assert.equal(weightOf("1"), 1_000_000n);
  assert.equal(weightOf("0.025"), 25_000n);
  assert.equal(weightText(200_000n), "0.2");
  assert.equal(weightText(1_000_000n), "1");
  assert.throws(() => weightOf("0.0000001"), /six decimals/);
  assert.throws(() => weightOf("-1"), /non-negative/);
});

test("the cell's records: a self-supplied drill and a relayed series pass the upstream schemas; their terms carry the ids", () => {
  const schemas = Object.fromEntries(["unit", "grade", "source", "terms", "receipt"].map((k) => [k, read(`schemas/${k}.schema.json`)]));
  const account = new Wallet("0x" + "11".repeat(32)).address;
  const operator = new Wallet("0x" + "22".repeat(32)).address;
  const base: SeriesDesign = { chainId: 31337, account, fulfiller: account, provider: "stub", model: "foga-stub/1", supply: "self", acceptance: "optimistic", objectionWindow: 600, maxHoldDuration: 3600, validFrom: 1_800_000_000, validUntil: 1_800_000_000 + 365 * 86400, cap: 1_000_000_000n, weights: { input: 200_000n, output: 1_000_000n }, program: "@finchip.ai/foga 2.0.5" };
  const commitment = "0x" + "9a".repeat(32);
  for (const d of [base, { ...base, provider: "endpoint", model: "c-9a9a9a9a9a9a9a9a", identity: commitment, supply: "relay" as const, acceptance: "provider-metered" as const }]) {
    const r = seriesRecords(d);
    if (d.supply === "relay") {
      // the cell's own model: the Grade carries the commitment, the Source says the supplier and the model are undisclosed
      assert.deepEqual((r.grade as any).executionObject.identity.commitment, commitment);
      assert.equal((r.source as any).upstream.supplier, "undisclosed");
      assert.equal((r.source as any).upstream.model, "undisclosed");
      assert.ok(!JSON.stringify(r).includes("endpoint/"), "no record names a provider beyond the label");
    }
    for (const kind of ["unit", "grade", "source", "terms"] as const) {
      assert.deepEqual(validate(schemas[kind], r[kind]), [], `${d.supply} ${kind} passes the schema`);
      assert.equal(r.ids[kind], recordIdOf(r[kind]));
    }
    assert.equal((r.grade as { unit: string }).unit, r.ids.unit, "the grade names the unit");
    const t = seriesTermsOf(d, r);
    assert.equal(t.unit, r.ids.unit);
    assert.equal(t.termsHash, r.ids.terms);
    assert.equal(t.transferable, false, "the units serve the cell's own consumption");
    assert.equal(t.acceptanceRule, d.acceptance === "optimistic" ? 1 : 2);
    assert.equal(t.objectionWindow, d.acceptance === "optimistic" ? 600 : 0, "only an optimistic series has a window");
    assert.equal(t.outcomeMasks.length, 6);
    assert.equal(t.outcomeMasks[OUTCOME.refused], d.supply === "relay" ? 3n : 1n, "a relayed supplier bills a refusal's tokens");
    assert.notEqual(r.basisRef, "0x" + "00".repeat(32));
  }
  // the same design is the same series; another validity is another series
  assert.equal(seriesIdOf(seriesTermsOf(base, seriesRecords(base))), seriesIdOf(seriesTermsOf(base, seriesRecords({ ...base }))));
  assert.notEqual(seriesIdOf(seriesTermsOf(base, seriesRecords(base))), seriesIdOf(seriesTermsOf({ ...base, validUntil: base.validUntil + 1 }, seriesRecords({ ...base, validUntil: base.validUntil + 1 }))));
  // a receipt of a zero-usage request (the drill) and one of a relayed request pass the receipt schema
  const requestId = cellRequestIdOf(account, "tick-1:round-0");
  assert.equal(requestId, cellRequestIdOf(account, "tick-1:round-0"), "the same request has the same id");
  assert.notEqual(requestId, cellRequestIdOf(account, "tick-1:round-1"));
  for (const [supply, usage, deducted] of [["self", [0n, 0n], 0n], ["relay", [1200n, 340n], 580n]] as const) {
    const rec = receiptRecord({ chainId: 31337, ledger: operator, requestId, requestKey: requestKeyOf(operator, requestId), seriesId: 7n, holder: account, consumer: operator, fulfiller: account, authorizationId: "0x" + "ab".repeat(32), unit: "0x" + "cd".repeat(32), usage: [...usage], outcome: 0, executionObject: { kind: "fixed-model" }, claimHash: "0x" + "ef".repeat(32), evidenceRoot: "0x" + "12".repeat(32), supply, provider: supply === "self" ? "stub" : "endpoint", reported: true, acceptance: { rule: "optimistic, accepted early by the consumer's signature", by: `eip155:31337:${operator.toLowerCase()}`, amount: deducted }, effect: { deducted, released: 50_000n - deducted, receiptHash: "0x" + "34".repeat(32), transaction: "0x" + "56".repeat(32) } });
    assert.deepEqual(validate(schemas.receipt, rec), [], `${supply} receipt passes the schema`);
  }
});
