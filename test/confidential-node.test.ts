import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ZeroHash, getAddress } from "ethers";
import { dataUriJcs, keccakJcs, keccakUtf8 } from "../src/core/canonical.js";
import { MATCHING_CLASSES, testOnlyKeyContextDocument } from "../src/core/confidential.js";
import { AUDIENCE_PUBLIC, CAP, EVAL, PROGRAM_IDENTITY, RECORD_MODE, SUCCESSOR, TEST_ONLY_BANNER, classIdOf, disclosureIdOf, inputObjectIdOf, keyContextIdOf, operationIdOf, scopeIdOf, viewIdOf, type DisclosureRequest, type GrantTerms, type OperationRequest } from "../src/core/fheif.js";
import { objectCommitmentOf, programHashOf, testOnlyEncrypt, testOnlyExecute, testOnlyProfile, testOnlyProfileId } from "../src/core/fheif-testonly.js";
import { Node } from "../src/node/node.js";
import { cellCard, formatCard } from "../src/node/card.js";
import { cellPictureOf } from "../src/node/completeness.js";
import { keepProfile } from "../src/node/confidential.js";
import { createHttpServer } from "../src/http/server.js";
import { defaultCatalog } from "../src/tools/index.js";
import { anvilPath, bornCell, foga, ok, startAnvil } from "./helpers/anvil-cell.js";

/**
 * ERC-8525 in the node on anvil: a cell born on a world with the contracts declares the ERC's test-only profile at birth
 * (registered by its account, the first time) with its part through the account open and no scope; the manifest lists the
 * covenant; an extension finds it declared and sends nothing. Another party's scope names the cell's account as the
 * executor and a holder: the cell carries out an admitted operation on the test-only backend (CLI), re-executes another
 * party's result and records the evidence, attests a release after the ledger says it stands, refuses with nothing sent a
 * release whose audience lost its grant, and reports an operation of a homomorphic profile as failed (unsupported) rather
 * than answering it. Skipped without anvil.
 */
const PORT = 8661;
const RPC = `http://127.0.0.1:${PORT}`;

test("ERC-8525: the profile at birth, the executor, the re-execution, the holder's re-check, the unsupported class", { timeout: 900_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-fheif-"));
  try {
    const cell = await bornCell(RPC, dir);
    const k = cell.kernel;
    assert.ok(k.fheif.available, "the local world deploys the registry, the ledger and the grant authorizer");
    const operatorEnv = { FOGA_OPERATOR_KEY: cell.keys.operator.privateKey };
    const ownerEnv = { FOGA_OWNER_KEY: cell.keys.owner.privateKey };
    const account = getAddress(cell.account);

    // --- the profile at birth: the ERC's test-only profile, registered by the account; the part open; no scope
    const status = ok(foga(RPC, ["confidential", "status", "--config", cell.configPath]), "confidential status").output;
    const { profileId, descriptorHash } = testOnlyProfileId();
    assert.equal(status.profile.profileId, profileId);
    assert.equal(status.profile.registrant, account, "the first cell of the world registered it, through its account");
    assert.equal(status.confidentialityClaimed, false);
    assert.equal(status.part.open, true, "the operator's part (the confidential group) was opened with the account");
    const onChain = await k.fheif.profileOf(profileId);
    assert.equal(onChain?.evaluationClass, EVAL["test-only"]);
    assert.equal(onChain?.descriptorHash, descriptorHash);
    const again = ok(foga(RPC, ["cell", "extend", "--covenants", "8525", "--config", cell.configPath], ownerEnv), "extend 8525");
    assert.match(String(again["8525"].declared.complete), /is declared/, "an extension finds the profile declared and sends nothing");
    {
      const node = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: {} });
      try {
        const card = cellCard(node, { version: "test" });
        assert.equal(card.confidential?.profileId, profileId);
        assert.match(formatCard(card), /confidential ERC-8525: the test-only profile 0x[0-9a-f]+… \(it protects nothing/);
        assert.match(card.facts.specification, /^FOGA-Cell-v4/, "a cell born by 3.0.0 operates under version 4");
      } finally {
        node.close();
      }
    }
    {
      const node = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: {} });
      try {
        const picture = await cellPictureOf(node);
        assert.ok(picture.covenants.includes("ERC-8525"), "the manifest lists ERC-8525 among the covenants the cell uses once it declares the profile");
        assert.ok(picture.scopeGroups.includes("confidential"));
        // the profile document is served (2.1.2: the route answered with headers and never ended the response)
        keepProfile(node);
        const http = await createHttpServer({ node, catalog: defaultCatalog(), version: "test", log: () => {} }).listen("127.0.0.1:0");
        try {
          const served = await fetch(`${http.url}/documents/confidential/profile/${keccakJcs(testOnlyProfile())}.json`, { signal: AbortSignal.timeout(10_000) });
          assert.equal(served.status, 200);
          assert.match(await served.text(), /test-only|TEST-ONLY/i);
        } finally {
          await http.close();
        }
      } finally {
        node.close();
      }
    }

    // --- another party's scope: W the controller and client; the cell's account the executor and a holder with W
    const W = cell.keys.W;
    const wAddress = getAddress(W.address);
    const registry = k.fheif.registryAddress;
    const ledger = k.fheif.ledgerAddress;
    const send = (key: string, to: string, data: string) => k.tx.send({ key, signer: "W", kind: "call", build: () => ({ to, data, value: 0n }) });
    const keySalt = keccakUtf8("test key context");
    const scopeSalt = keccakUtf8("test scope");
    const keyContextId = keyContextIdOf(k.chainId, registry, wAddress, keySalt);
    const scopeId = scopeIdOf(k.chainId, registry, wAddress, scopeSalt);
    const kcDoc = testOnlyKeyContextDocument({ quorum: 2 });
    await send("kc", registry, k.fheif.encodeCreateKeyContext(keySalt, profileId, keccakJcs(kcDoc), dataUriJcs(kcDoc), { materialHash: keccakUtf8("m"), accessHash: keccakUtf8("a"), releaseQuorum: 2, holders: [wAddress, account] }));
    await send("scope", registry, k.fheif.encodeCreateScope(scopeSalt, keccakUtf8("scope doc"), "urn:test:scope", RECORD_MODE.open, { policyHash: keccakUtf8("policy doc"), authorizer: k.fheif.authorizerAddress, successorRight: SUCCESSOR.NARROW_ONLY }));
    await send("admit", registry, k.fheif.encodeAdmitKeyContext(scopeId, keyContextId));
    const quote = classIdOf(MATCHING_CLASSES.quote);
    const stateOne = classIdOf(MATCHING_CLASSES.stateOne);
    const identityView = viewIdOf(scopeId, PROGRAM_IDENTITY, keccakUtf8("the state as it is"), keyContextId, [stateOne]);
    await send("view", registry, k.fheif.encodeDefineView(scopeId, PROGRAM_IDENTITY, keccakUtf8("the state as it is"), keyContextId, [stateOne]));
    const now = await k.blockTimestamp();
    const grant = (subject: string, capability: string, resource = ZeroHash): GrantTerms => ({ subject, capability, classId: ZeroHash, resource, validAfter: now - 60, validUntil: now + 30 * 86400, delegable: false });
    const grants: Record<string, string> = {};
    for (const [name, g] of [["submit", grant(wAddress, CAP["submit-input"])], ["request", grant(wAddress, CAP["request-operation"])], ["execute.cell", grant(account, CAP["execute-operation"])], ["execute.W", grant(wAddress, CAP["execute-operation"])], ["accept", grant(wAddress, CAP["accept-result"])], ["disclose", grant(wAddress, CAP["request-disclosure"])], ["receive", grant(wAddress, CAP["receive-view"], identityView)], ["receive.public", grant(AUDIENCE_PUBLIC, CAP["receive-view"], identityView)]] as const) {
      const c = await send(`grant.${name}`, k.fheif.authorizerAddress, k.fheif.encodeGrant(scopeId, g));
      grants[name] = k.fheif.grantIdFromReceipt(c.receipt);
    }
    const a = testOnlyEncrypt(41250, 1);
    const b = testOnlyEncrypt(39800, 1);
    for (const [key, o] of [["in.a", a], ["in.b", b]] as const) await send(key, ledger, k.fheif.encodeSubmitInput({ scopeId, keyContextId, keyEpoch: 1, classId: quote, commitment: objectCommitmentOf(o), locator: dataUriJcs(o) }));
    const inputs = [a, b].map((o) => inputObjectIdOf(ledger, scopeId, keyContextId, 1, quote, objectCommitmentOf(o), wAddress));
    const request = (nonce: bigint, executor: string): OperationRequest => ({ scopeId, policyVersion: 1, keyContextId, inputEpoch: 1, outputEpoch: 1, programHash: programHashOf("best-quote"), viewId: ZeroHash, outputClass: stateOne, inputs, requester: wAddress, executor, nonce, validUntil: now + 7 * 86400 });

    // --- the cell carries out an admitted operation named to its account (the CLI, the operator's key)
    const op1 = request(1n, account);
    const op1Id = operationIdOf(k.fheif.domain(), op1);
    await send("op1", ledger, k.fheif.encodeRequestOperation(op1));
    const executed = ok(foga(RPC, ["confidential", "execute", "--operation", op1Id, "--config", cell.configPath], operatorEnv), "confidential execute").output;
    assert.equal(executed.phase, "submitted");
    assert.equal(executed.program, "best-quote");
    await k.blockNumber(); // the driver's reads follow the chain past the CLI's transactions
    const record1 = await k.fheif.operationOf(op1Id);
    assert.equal(record1?.statusName, "RESULT_SUBMITTED");
    assert.equal(record1?.submittedBy, account, "the result was submitted by the account, the executor");
    const expected = objectCommitmentOf(testOnlyExecute("best-quote", [a, b], 1).output);
    assert.equal((await k.fheif.objectOf(record1!.outputs[0]))?.commitment, expected, "the output is the program applied to the inputs");
    const reexecSelf = foga(RPC, ["confidential", "reexecute", "--operation", op1Id, "--config", cell.configPath], operatorEnv);
    assert.notEqual(reexecSelf.code, 0, "a re-execution by the executor supports nothing: refused");
    await send("accept1", ledger, k.fheif.encodeAcceptResult(op1Id));

    // --- the cell re-executes W's result and records the evidence
    const op2 = request(2n, wAddress);
    const op2Id = operationIdOf(k.fheif.domain(), op2);
    await send("op2", ledger, k.fheif.encodeRequestOperation(op2));
    const out = testOnlyExecute("best-quote", [a, b], 1).output;
    await send("result2", ledger, k.fheif.encodeSubmitResult(op2Id, [{ commitment: objectCommitmentOf(out), locator: dataUriJcs(out) }]));
    const reexec = ok(foga(RPC, ["confidential", "reexecute", "--operation", op2Id, "--config", cell.configPath], operatorEnv), "confidential reexecute").output;
    assert.equal(reexec.equal, true);
    assert.equal(reexec.recorded, true);
    await k.blockNumber();
    const evidence = await k.fheif.evidenceOf(op2Id);
    assert.equal(evidence[0]?.attester, account);
    assert.equal(evidence[0]?.mechanism, "fheif.mechanism.re-execution");
    await send("accept2", ledger, k.fheif.encodeAcceptResult(op2Id));

    // --- a release attested by the cell after the ledger says it stands; W's attestation completes the quorum, and the cell
    // contributes only then (ERC-8525 0.2.0: a holder contributes once the disclosure is RELEASED, never before)
    const state = (await k.fheif.operationOf(op1Id))!.outputs[0];
    const disclosure = (nonce: bigint, audience: string): DisclosureRequest => ({ scopeId, objectId: state, viewId: identityView, keyContextId, keyEpoch: 1, policyVersion: 1, audience, deliveryKeyHash: ZeroHash, requester: wAddress, nonce, validAfter: now - 60, validUntil: now + 7 * 86400 });
    const d1 = disclosure(1n, wAddress);
    const d1Id = disclosureIdOf(k.fheif.domain(), d1);
    await send("d1", ledger, k.fheif.encodeRequestDisclosure(d1));
    const attested = ok(foga(RPC, ["confidential", "attest", "--disclosure", d1Id, "--config", cell.configPath], operatorEnv), "confidential attest").output;
    assert.equal(attested.phase, "attested");
    assert.equal(attested.release, null, "the quorum is not reached: nothing is contributed");
    const releases = join(dirname(cell.configPath), "confidential", "releases");
    const kept = () => (existsSync(releases) ? readdirSync(releases).length : 0);
    assert.equal(kept(), 0, "no release record before the disclosure is RELEASED");
    await k.blockNumber();
    await send("d1.W", ledger, k.fheif.encodeAttestRelease(d1Id));
    assert.equal((await k.fheif.disclosureOf(d1Id))?.statusName, "RELEASED");
    const before = await k.world.provider.getTransactionCount(cell.keys.operator.address);
    const contributed = ok(foga(RPC, ["confidential", "attest", "--disclosure", d1Id, "--config", cell.configPath], operatorEnv), "the same request once the disclosure is RELEASED").output;
    assert.equal(contributed.phase, "contributed", "the holder that attested before the quorum contributes now");
    assert.equal(kept(), 1, "the record of what the release made available is kept once it is RELEASED");
    assert.equal(await k.world.provider.getTransactionCount(cell.keys.operator.address), before, "contributing sends nothing");
    const same = ok(foga(RPC, ["confidential", "attest", "--disclosure", d1Id, "--config", cell.configPath], operatorEnv), "the same request again").output;
    assert.equal(same.phase, "contributed", "the same request (its job) answers what it did, sending nothing");
    const twice = ok(foga(RPC, ["confidential", "attest", "--disclosure", d1Id, "--job-id", "attest-again", "--config", cell.configPath], operatorEnv), "attest again").output;
    assert.equal(twice.phase, "already", "a holder attests once and contributes once");

    // --- the public audience loses its grant after the request: the cell asks, is refused, sends nothing
    const d2 = disclosure(2n, AUDIENCE_PUBLIC);
    const d2Id = disclosureIdOf(k.fheif.domain(), d2);
    await send("d2", ledger, k.fheif.encodeRequestDisclosure(d2));
    await send("revoke", k.fheif.authorizerAddress, k.fheif.encodeRevokeGrant(grants["receive.public"]));
    const nonce = await k.world.provider.getTransactionCount(cell.keys.operator.address);
    const refused = ok(foga(RPC, ["confidential", "attest", "--disclosure", d2Id, "--config", cell.configPath], operatorEnv), "attest after the revocation").output;
    assert.equal(refused.phase, "refused");
    assert.match(String(refused.reason), /not-authorized/);
    assert.equal(await k.world.provider.getTransactionCount(cell.keys.operator.address), nonce, "nothing sent");

    // --- an operation under a homomorphic profile: reported failed (unsupported), never answered with a guess
    const homDoc = { fheif: "profile/1", name: "a homomorphic profile this backend cannot run", evaluationClass: "fheif.evaluation.homomorphic" };
    await send("hom.profile", registry, k.fheif.encodeRegisterProfile(keccakJcs(homDoc), EVAL.homomorphic, "urn:test:hom"));
    const homProfile = (await import("../src/core/fheif.js")).profileIdOf(keccakJcs(homDoc), EVAL.homomorphic);
    const homSalt = keccakUtf8("hom key context");
    const homKc = keyContextIdOf(k.chainId, registry, wAddress, homSalt);
    await send("hom.kc", registry, k.fheif.encodeCreateKeyContext(homSalt, homProfile, keccakUtf8("hom kc"), "urn:test:hom-kc", { materialHash: keccakUtf8("hm"), accessHash: keccakUtf8("ha"), releaseQuorum: 1, holders: [wAddress] }));
    await send("hom.admit", registry, k.fheif.encodeAdmitKeyContext(scopeId, homKc));
    const h = testOnlyEncrypt(5, 1);
    await send("hom.in", ledger, k.fheif.encodeSubmitInput({ scopeId, keyContextId: homKc, keyEpoch: 1, classId: quote, commitment: objectCommitmentOf(h), locator: dataUriJcs(h) }));
    const hIn = inputObjectIdOf(ledger, scopeId, homKc, 1, quote, objectCommitmentOf(h), wAddress);
    const op3: OperationRequest = { ...request(3n, account), keyContextId: homKc, inputs: [hIn, hIn], programHash: programHashOf("best-quote") };
    const op3Id = operationIdOf(k.fheif.domain(), op3);
    await send("op3", ledger, k.fheif.encodeRequestOperation(op3));
    const failed = ok(foga(RPC, ["confidential", "execute", "--operation", op3Id, "--config", cell.configPath], operatorEnv), "execute a homomorphic operation").output;
    assert.equal(failed.phase, "failed");
    assert.match(String(failed.reason), /^unsupported: .*homomorphic/);
    await k.blockNumber();
    assert.equal((await k.fheif.operationOf(op3Id))?.statusName, "FAILED");

    // --- what the cell did, as its status says; no confidentiality claimed
    const after = ok(foga(RPC, ["confidential", "status", "--config", cell.configPath]), "confidential status after").output;
    assert.deepEqual([after.acts.executed, after.acts.failed, after.acts.reexecuted, after.acts.attested, after.acts.refused], [1, 1, 1, 1, 1]);
    assert.match(after.meaning, new RegExp(TEST_ONLY_BANNER));
  } finally {
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
