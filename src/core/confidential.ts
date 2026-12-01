import { getAddress } from "ethers";
import { keccakUtf8 } from "./canonical.js";
import { TEST_ONLY_BANNER } from "./fheif.js";

/**
 * The documents FOGA writes for a confidential interaction under ERC-8525 when the key context is of the test-only
 * profile (docs/confidential.md): the activity scope, the key context with its epoch's key material and access
 * structure, and the policy version. Each says what it is — the profile protects nothing, so every surface a scope
 * declares is public, and a release decrypts nothing — and validates against the ERC's schemas (test/fheif.test.ts).
 * A deployment with a homomorphic backend writes its own; nothing here is presented as protection.
 */

/** The class names of the matching case's programs (scenarios/fheif/programs/*.json). */
export const MATCHING_CLASSES = {
  quote: "fheif.example.class.quote",
  cap: "fheif.example.class.cap",
  stateOne: "fheif.example.class.state.best-quote",
  stateTwo: "fheif.example.class.state.match",
  viewOutput: "fheif.example.class.view-output",
} as const;

export function testOnlyScopeDocument(p: { purpose: string; rounds: string }): Record<string, unknown> {
  return {
    fheif: "scope/1",
    purpose: p.purpose,
    subjects: "accounts of any kind; here FOGA cells, through their accounts, and plain accounts",
    interaction: { sharedState: true, rounds: p.rounds },
    exposure: {
      participants: "public: accounts appear in ledger records",
      inputs: `public: objects of the test-only profile are plain bits, and their locators are data URIs in the ledger's events (${TEST_ONLY_BANNER})`,
      intermediateState: "public, for the same reason: nothing is encrypted",
      outputs: "public for the same reason; a release under a view records who may receive what, it decrypts nothing",
      programs: "public: the program documents of the ERC's matching case",
      timingAndLinkage: "public: which account requested, executed, approved or attested what, and when",
      releases: "public: that a view was released to an audience; the released content was never hidden",
    },
    records: "fheif.record.open",
    release: { finality: "a holder attests only on a release the ledger says still stands; under the test-only profile it contributes nothing to decrypt" },
  };
}

export function testOnlyKeyContextDocument(p: { quorum: number }): Record<string, unknown> {
  return {
    fheif: "key-context/1",
    profile: "test-only-plain-bits",
    control: "none: the test-only profile has no key; the key context exists so that epochs, holders and release quorums can be exercised",
    access: { structure: "test-only", shares: "none", rule: `a release is recorded when ${p.quorum} holder(s) of the epoch attest; nothing is decrypted, because nothing was encrypted` },
    custody: "none: there is no secret material",
    conversion: "none",
    material: { public: [TEST_ONLY_BANNER], secret: [] },
    enforcement: {
      decryption: "none: objects are plain bits",
      evaluation: "admission only: an admitted and accepted result is an object of the scope; anybody can compute the same bits",
      history: "a holder of a later epoch holds nothing of an earlier one, as there is nothing to hold",
      exit: "not applicable",
    },
  };
}

/** The key material of a test-only epoch: hashes of the banner, never a key. */
export function testOnlyKeyMaterialDocument(epoch: number): Record<string, unknown> {
  return {
    fheif: "key-material/1",
    context: keccakUtf8(`${TEST_ONLY_BANNER} context epoch ${epoch}`),
    jointPublicKey: keccakUtf8(`${TEST_ONLY_BANNER} joint public key epoch ${epoch}`),
    evaluationKey: keccakUtf8(`${TEST_ONLY_BANNER} evaluation key epoch ${epoch}`),
  };
}

export function testOnlyKeyAccessDocument(p: { holders: string[]; threshold: number }): Record<string, unknown> {
  return {
    fheif: "key-access/1",
    structure: "test-only",
    shares: "none",
    threshold: p.threshold,
    holders: p.holders.map((h) => getAddress(h)),
    lead: getAddress(p.holders[0]),
  };
}

export function testOnlyPolicyDocument(p: { client: string; suppliers: string[]; executor: string; holders: string[] }): Record<string, unknown> {
  return {
    fheif: "policy/1",
    authorizer: "table of grants (the world's FHEIFGrantAuthorizer)",
    successorRight: "NARROW_ONLY",
    capabilities: {
      "submit-input": `each supplier for its quote (${p.suppliers.map((s) => getAddress(s)).join(", ")}), the client for the cap (${getAddress(p.client)})`,
      "request-operation": "the client",
      "execute-operation": `the executor (${getAddress(p.executor)}), through its account`,
      "accept-result": "the client",
      "request-disclosure and receive-view": "the client for the client view; anybody for the public view",
      "approve-disclosure": "the client, for a release that needs an approval",
    },
    acceptance: { requires: [{ proposition: "fheif.proposition.operation-correct", mechanism: "fheif.mechanism.re-execution", by: "an account other than the executor" }] },
    release: { holders: p.holders.map((h) => getAddress(h)), recheck: "every holder asks the ledger whether the release stands immediately before it attests" },
    inFlight: "an operation or a release in flight when the policy version is superseded ends and is requested again",
    revocation: "a revoked grant ends every release that was not yet attested by the quorum",
    note: `${TEST_ONLY_BANNER}: the key context is of the test-only profile; nothing in this scope is confidential`,
  };
}
