import { ZeroHash, getAddress, parseEther } from "ethers";
import { dataUri, dataUriJcs, keccakJcs, keccakUtf8, parseDataUri, sha256Hex } from "../core/canonical.js";
import { MATCHING_CLASSES, testOnlyKeyAccessDocument, testOnlyKeyContextDocument, testOnlyKeyMaterialDocument, testOnlyPolicyDocument, testOnlyScopeDocument } from "../core/confidential.js";
import { AUDIENCE_PUBLIC, CAP, EVAL, RECORD_MODE, SUCCESSOR, TEST_ONLY_BANNER, classIdOf, disclosureIdOf, inputObjectIdOf, keyContextIdOf, operationIdOf, scopeIdOf, viewIdOf, type DisclosureRequest, type GrantTerms, type OperationRequest } from "../core/fheif.js";
import { matchingReference, objectCommitmentOf, programHashOf, readClientView, testOnlyEncrypt, testOnlyProfile, testOnlyProfileId, testOnlyRelease, viewOutputHashOf, type ProgramName, type TestOnlyObject } from "../core/fheif-testonly.js";
import { hashlock, nativeTerms } from "../core/tenders.js";
import { Cell } from "../kernel/cell.js";
import { attestRelease, executeOperation, profilePlan, reexecuteOperation, type ConfidentialContext } from "../node/confidential.js";
import { operatorScope } from "./operator-scope.js";
import type { Genesis } from "./scenario.js";

/**
 * T11 — a confidential interaction under ERC-8525 (2.1.0; docs/genesis.md, docs/confidential.md), on the test-only profile:
 * TEST ONLY, NOT CONFIDENTIAL. The ERC's matching case with the genesis's parties: B, the client, controls the scope and
 * the key context (holders B and C, a release quorum of two) and writes the grants in the world's table of grants; W and C
 * submit their quotes and B its cap; A-prime's account carries out the four rounds (the lower quote, the cap check, the
 * client's and the public view) on the program's test-only backend; C re-executes each round and records the evidence; B
 * accepts on it. The client view is released to B by both holders, each asking the ledger first; the public view is not:
 * the public audience's grant is revoked after the request, so a holder's attestation is refused with nothing sent and the
 * request ends refused. Refused as well, with nothing sent: a supplier asking for the client's view, a used request, a
 * request under a policy version that is not current. A-prime is paid for the work through an ERC-8414 tender on the answer
 * the released view holds. Every object carries the banner FHEIF-TEST-ONLY-NOT-CONFIDENTIAL, and so does the evidence:
 * nothing here was hidden, and nothing is claimed to be.
 */
const QUOTE_A = 41250; // W, "supplier a"
const QUOTE_B = 39800; // C, "supplier b"
const CAP_VALUE = 40000; // B, the client
const REWARD = parseEther("0.001");

export async function t11(g: Genesis): Promise<void> {
  const k = g.kernel;
  const names = ["profile", "scope", "inputs", "executed", "reexecuted", "refused", "clientView", "recheck", "settled", "notConfidential"];
  if (!k.fheif.available) {
    for (const n of names) g.skipped("T11", `fheif.${n}`, "the world has no ERC-8525 registry, ledger and grant authorizer");
    return;
  }
  const A = g.cell("A");
  const B = g.cell("B");
  const C = g.cell("C");
  const primeAddress = k.fact<string>("T9.Aprime.address");
  if (!primeAddress) {
    for (const n of names) g.skipped("T11", `fheif.${n}`, "A-prime does not exist (T9 did not run)");
    return;
  }
  const prime = new Cell(k, "A-prime", primeAddress, { owner: A.roles.owner, operator: A.roles.operator, guardian: k.address("G") });
  const W = "W";
  const wAddress = getAddress(k.address(W));
  const ledger = k.fheif.ledgerAddress;
  const registry = k.fheif.registryAddress;
  const domain = k.fheif.domain();
  const chainId = g.chainId;

  // --- the executor's and the holder's part, through their accounts (what `foga cell extend --covenants 8525` opens)
  for (const [X, cell] of [["C", C], ["Aprime", prime]] as const) {
    const scope = operatorScope(k, ["confidential"]);
    const missing = { targets: [] as string[], selectors: [] as string[] };
    for (let i = 0; i < scope.targets.length; i++) if (!(await cell.contract().operatorAllowed(scope.targets[i], scope.selectors[i]))) (missing.targets.push(scope.targets[i]), missing.selectors.push(scope.selectors[i]));
    if (missing.targets.length || k.store.get(`T11.${X}.scope`)) await cell.admin(`T11.${X}.scope`, "setOperatorAllowedBatch", [missing.targets.length ? missing.targets : scope.targets, missing.targets.length ? missing.selectors : scope.selectors, true]);
  }
  const ctxOf = (cell: Cell, by: "operator" | "owner"): ConfidentialContext => ({ k, account: cell.address, execute: (key, target, data) => cell.execute(key, target, data, { by }), log: (l) => g.log(l) });

  // --- (11a) the profile: the ERC's test-only profile, found or registered (its id names no registrant: never twice)
  const profileUri = dataUriJcs(testOnlyProfile());
  const plan = await profilePlan(k, profileUri);
  if (plan.call || k.store.get("T11.B.profile")) await B.execute("T11.B.profile", plan.call?.target ?? registry, plan.call?.data ?? k.fheif.encodeRegisterProfile(plan.descriptorHash, EVAL["test-only"], profileUri), { by: "owner" });
  const profile = await k.fheif.profileOf(plan.profileId);
  g.check("T11", "fheif.profile", profile !== null && profile.evaluationClass.toLowerCase() === EVAL["test-only"].toLowerCase() && profile.descriptorHash === testOnlyProfileId().descriptorHash, `profile ${plan.profileId.slice(0, 10)}… of the evaluation class ${profile?.evaluationClassName ?? "?"} (the ERC's test-only profile: plain bits, it protects nothing), registered by ${profile?.registrant ?? "?"}`);

  // --- (11b) B's key context (holders B and C, a quorum of two) and scope (the world's table of grants, narrow-only)
  const holders = [getAddress(B.address), getAddress(C.address)];
  const keySalt = keccakUtf8("foga genesis T11 key context");
  const scopeSalt = keccakUtf8("foga genesis T11 scope");
  const keyContextId = keyContextIdOf(chainId, registry, B.address, keySalt);
  const scopeId = scopeIdOf(chainId, registry, B.address, scopeSalt);
  const kcDoc = testOnlyKeyContextDocument({ quorum: 2 });
  const material = testOnlyKeyMaterialDocument(1);
  const access = testOnlyKeyAccessDocument({ holders, threshold: 2 });
  const scopeDoc = testOnlyScopeDocument({ purpose: "the ERC's matching case, rehearsed by FOGA's genesis on the test-only profile", rounds: "best quote, cap check, the client's view, the public view" });
  const policyDoc = testOnlyPolicyDocument({ client: B.address, suppliers: [wAddress, C.address], executor: prime.address, holders });
  await B.execute("T11.B.keyContext", registry, k.fheif.encodeCreateKeyContext(keySalt, plan.profileId, keccakJcs(kcDoc), dataUri(kcDoc), { materialHash: keccakJcs(material), accessHash: keccakJcs(access), releaseQuorum: 2, holders }), { by: "owner" });
  await B.execute("T11.B.scope", registry, k.fheif.encodeCreateScope(scopeSalt, keccakJcs(scopeDoc), dataUri(scopeDoc), RECORD_MODE.open, { policyHash: keccakJcs(policyDoc), authorizer: k.fheif.authorizerAddress, successorRight: SUCCESSOR.NARROW_ONLY }), { by: "owner" });
  await B.execute("T11.B.admit", registry, k.fheif.encodeAdmitKeyContext(scopeId, keyContextId), { by: "owner" });
  const classes = { quote: classIdOf(MATCHING_CLASSES.quote), cap: classIdOf(MATCHING_CLASSES.cap), stateOne: classIdOf(MATCHING_CLASSES.stateOne), stateTwo: classIdOf(MATCHING_CLASSES.stateTwo), view: classIdOf(MATCHING_CLASSES.viewOutput) };
  const views = {
    client: viewIdOf(scopeId, programHashOf("view-client"), viewOutputHashOf("client"), keyContextId, [classes.stateTwo]),
    public: viewIdOf(scopeId, programHashOf("view-public"), viewOutputHashOf("public"), keyContextId, [classes.stateTwo]),
  };
  await B.execute("T11.B.view.client", registry, k.fheif.encodeDefineView(scopeId, programHashOf("view-client"), viewOutputHashOf("client"), keyContextId, [classes.stateTwo]), { by: "owner" });
  await B.execute("T11.B.view.public", registry, k.fheif.encodeDefineView(scopeId, programHashOf("view-public"), viewOutputHashOf("public"), keyContextId, [classes.stateTwo]), { by: "owner" });

  // the grants: who submits what, who requests and accepts, who executes, who may ask for and receive which view
  const validFrom = await k.memo("T11.validFrom", async () => (await k.blockTimestamp()) - 60);
  const validUntil = validFrom + 30 * 86_400;
  const grant = (subject: string, capability: string, classId = ZeroHash, resource = ZeroHash): GrantTerms => ({ subject, capability, classId, resource, validAfter: validFrom, validUntil, delegable: false });
  const grants: [string, GrantTerms][] = [
    ["submit.W", grant(wAddress, CAP["submit-input"], classes.quote)],
    ["submit.C", grant(C.address, CAP["submit-input"], classes.quote)],
    ["submit.B", grant(B.address, CAP["submit-input"], classes.cap)],
    ["request.B", grant(B.address, CAP["request-operation"])],
    ["execute.Aprime", grant(prime.address, CAP["execute-operation"])],
    ["accept.B", grant(B.address, CAP["accept-result"])],
    ["disclose.B", grant(B.address, CAP["request-disclosure"])],
    ["receive.B.client", grant(B.address, CAP["receive-view"], ZeroHash, views.client)],
    ["receive.public", grant(AUDIENCE_PUBLIC, CAP["receive-view"], ZeroHash, views.public)],
  ];
  const grantIds: Record<string, string> = {};
  for (const [name, terms] of grants) {
    const c = await B.execute(`T11.B.grant.${name}`, k.fheif.authorizerAddress, k.fheif.encodeGrant(scopeId, terms), { by: "owner" });
    grantIds[name] = k.fheif.grantIdFromReceipt(c.receipt);
  }
  const [scope, kc, epoch, admitted, clientView, publicView, policy] = await Promise.all([k.fheif.scopeOf(scopeId), k.fheif.keyContextOf(keyContextId), k.fheif.epochOf(keyContextId, 1), k.fheif.isKeyContextAdmitted(scopeId, keyContextId), k.fheif.viewOf(views.client), k.fheif.viewOf(views.public), k.fheif.policyOf(scopeId, 1)]);
  g.check("T11", "fheif.scope", scope?.statusName === "ACTIVE" && scope.controller === getAddress(B.address) && scope.policyVersion === 1 && policy.authorizer === getAddress(k.fheif.authorizerAddress) && policy.successorRight === SUCCESSOR.NARROW_ONLY && kc?.profileId === plan.profileId && epoch?.statusName === "ACTIVE" && epoch.releaseQuorum === 2 && epoch.holderCount === 2 && admitted && clientView !== null && publicView !== null, `scope ${scopeId.slice(0, 10)}… ${scope?.statusName ?? "?"}, controlled by B's account, policy v${scope?.policyVersion ?? "?"} (the table of grants, narrow-only, ${grants.length} grants); key context ${keyContextId.slice(0, 10)}… of the test-only profile, epoch 1 ${epoch?.statusName ?? "?"} with ${epoch?.holderCount ?? "?"} holders (B, C) and a quorum of ${epoch?.releaseQuorum ?? "?"}; the client's and the public view defined`);

  // --- (11c) the inputs: two quotes and a cap, as objects of the test-only profile (plain bits under the banner)
  const objects = { quoteA: testOnlyEncrypt(QUOTE_A, 1), quoteB: testOnlyEncrypt(QUOTE_B, 1), cap: testOnlyEncrypt(CAP_VALUE, 1) };
  const submission = (classId: string, o: typeof objects.cap) => ({ scopeId, keyContextId, keyEpoch: 1, classId, commitment: objectCommitmentOf(o), locator: dataUriJcs(o) });
  await k.tx.send({ key: "T11.W.quote", signer: W, kind: "call", build: () => ({ to: ledger, data: k.fheif.encodeSubmitInput(submission(classes.quote, objects.quoteA)), value: 0n }) });
  await C.execute("T11.C.quote", ledger, k.fheif.encodeSubmitInput(submission(classes.quote, objects.quoteB)), { by: "owner" });
  await B.execute("T11.B.cap", ledger, k.fheif.encodeSubmitInput(submission(classes.cap, objects.cap)), { by: "owner" });
  const ids = {
    quoteA: inputObjectIdOf(ledger, scopeId, keyContextId, 1, classes.quote, objectCommitmentOf(objects.quoteA), wAddress),
    quoteB: inputObjectIdOf(ledger, scopeId, keyContextId, 1, classes.quote, objectCommitmentOf(objects.quoteB), C.address),
    cap: inputObjectIdOf(ledger, scopeId, keyContextId, 1, classes.cap, objectCommitmentOf(objects.cap), B.address),
  };
  const inputRecords = await Promise.all([ids.quoteA, ids.quoteB, ids.cap].map((id) => k.fheif.objectOf(id)));
  g.check("T11", "fheif.inputs", inputRecords.every((r) => r?.statusName === "ACCEPTED" && r.keyEpoch === 1 && r.scopeId === scopeId) && inputRecords[0]!.commitment === objectCommitmentOf(objects.quoteA), `three inputs accepted on registration — W's quote, C's quote, B's cap — each bound to the scope, the key context and epoch 1, known to the ledger by the commitment of an object that carries the banner ${TEST_ONLY_BANNER}`);

  // --- (11d) the four rounds: requested by B, carried out by A-prime's account, re-executed by C, accepted by B
  const executor = ctxOf(prime, "operator");
  const reexecutor = ctxOf(C, "operator");
  const round = async (n: number, program: ProgramName, inputs: string[], outputClass: string, viewId: string): Promise<{ operationId: string; output: string }> => {
    const request: OperationRequest = { scopeId, policyVersion: 1, keyContextId, inputEpoch: 1, outputEpoch: 1, programHash: programHashOf(program), viewId, outputClass, inputs, requester: getAddress(B.address), executor: getAddress(prime.address), nonce: BigInt(n), validUntil };
    const operationId = operationIdOf(domain, request);
    await B.execute(`T11.B.request.${n}`, ledger, k.fheif.encodeRequestOperation(request), { by: "owner" });
    let op = await k.fheif.operationOf(operationId);
    if (op?.statusName === "ADMITTED") {
      const r = await executeOperation(executor, operationId, { key: `T11.Aprime.execute.${n}` });
      if (r.phase !== "submitted") throw new Error(`round ${n} (${program}) was not carried out: ${r.reason}`);
    }
    const evidence = await k.fheif.evidenceOf(operationId);
    if (!evidence.some((e) => e.attester === getAddress(C.address) && e.mechanism === "fheif.mechanism.re-execution")) {
      const r = await reexecuteOperation(reexecutor, operationId, { key: `T11.C.reexecute.${n}` });
      if (!r.recorded) throw new Error(`round ${n} (${program}) did not re-execute to the same bytes: ${r.reason}`);
    }
    op = await k.fheif.operationOf(operationId);
    if (op?.statusName === "RESULT_SUBMITTED" || k.store.get(`T11.B.accept.${n}`)) await B.execute(`T11.B.accept.${n}`, ledger, k.fheif.encodeAcceptResult(operationId), { by: "owner" });
    op = await k.fheif.operationOf(operationId);
    return { operationId, output: op!.outputs[0] };
  };
  const r1 = await round(1, "best-quote", [ids.quoteA, ids.quoteB], classes.stateOne, ZeroHash);
  const r2 = await round(2, "cap-check", [r1.output, ids.cap], classes.stateTwo, ZeroHash);
  const r3 = await round(3, "view-client", [r2.output], classes.view, views.client);
  const r4 = await round(4, "view-public", [r2.output], classes.view, views.public);
  const rounds = [r1, r2, r3, r4];
  const ops = await Promise.all(rounds.map((r) => k.fheif.operationOf(r.operationId)));
  const outputs = await Promise.all(rounds.map((r) => k.fheif.objectOf(r.output)));
  g.check("T11", "fheif.executed", ops.every((o) => o?.statusName === "ACCEPTED" && o.submittedBy === getAddress(prime.address)) && outputs.every((o) => o?.statusName === "ACCEPTED" && o.originName === "OUTPUT") && outputs[2]?.viewId === views.client && outputs[3]?.viewId === views.public, `four rounds (best-quote, cap-check, view-client, view-public) admitted for B, carried out by A-prime's account on the test-only backend, accepted by B: ${ops.map((o) => o?.statusName).join(", ")}; the view outputs carry their views — no object was decrypted between the rounds, because none was encrypted`);
  const evidences = await Promise.all(rounds.map((r) => k.fheif.evidenceOf(r.operationId)));
  g.check("T11", "fheif.reexecuted", evidences.every((ev) => ev.some((e) => e.attester === getAddress(C.address) && e.proposition === "fheif.proposition.operation-correct" && e.mechanism === "fheif.mechanism.re-execution")), `every round re-executed by C's account (not the executor) to the same bytes, the evidence recorded: operation-correct by re-execution (${evidences.map((e) => e.length).join(", ")} record(s)) — evidence changes no state; B accepted on it`);

  // --- refusals, with nothing sent
  const d1: DisclosureRequest = { scopeId, objectId: r3.output, viewId: views.client, keyContextId, keyEpoch: 1, policyVersion: 1, audience: getAddress(B.address), deliveryKeyHash: keccakUtf8("foga genesis T11: B's delivery key"), requester: getAddress(B.address), nonce: 1n, validAfter: validFrom, validUntil };
  const d1Id = disclosureIdOf(domain, d1);
  const supplierAsks = await g.wouldRevertCall(C.address, ledger, k.fheif.encodeRequestDisclosure({ ...d1, audience: getAddress(C.address), requester: getAddress(C.address), nonce: 7n }));
  const stale = await g.wouldRevertCall(B.address, ledger, k.fheif.encodeRequestOperation({ scopeId, policyVersion: 2, keyContextId, inputEpoch: 1, outputEpoch: 1, programHash: programHashOf("view-public"), viewId: views.public, outputClass: classes.view, inputs: [r2.output], requester: getAddress(B.address), executor: getAddress(prime.address), nonce: 99n, validUntil }));

  // --- (11e) the client's view released to B: both holders ask the ledger first, then attest
  await B.execute("T11.B.disclose.client", ledger, k.fheif.encodeRequestDisclosure(d1), { by: "owner" });
  const checks1: string[] = [];
  const firstPhases: Record<string, string> = {};
  for (const [X, cell, by] of [["B", B, "owner"], ["C", C, "operator"]] as const) {
    const before = await k.fheif.isReleasable(d1Id);
    const r = await attestRelease(ctxOf(cell, by), d1Id, { key: `T11.${X}.attest.client` });
    firstPhases[X] = r.phase;
    checks1.push(`${X}: ${r.phase}${before.releasable ? " (releasable when asked)" : ` (${before.reasonName})`}`);
  }
  // ERC-8525 0.2.0 (2.1.3): B attested first and contributed nothing; C's attestation completed the quorum and C contributed;
  // B contributes now that the disclosure is RELEASED. A replayed run reads the phases of the first run.
  const lateB = await attestRelease(ctxOf(B, "owner"), d1Id, { key: "T11.B.contribute.client" });
  const phases = await k.memo<Record<string, string>>("T11.release.phases", async () => ({ ...firstPhases, Blate: lateB.phase }));
  g.check("T11", "fheif.contribution", phases.B === "attested" && phases.C === "released" && phases.Blate === "contributed", `the release rule of ERC-8525 0.2.0: B attested first and contributed nothing (${phases.B}); C's attestation completed the quorum and C contributed (${phases.C}); B contributed once the disclosure was RELEASED (${phases.Blate}) — no holder contributes before the quorum`);
  const used = await g.wouldRevertCall(B.address, ledger, k.fheif.encodeRequestDisclosure(d1));
  g.check("T11", "fheif.refused", supplierAsks !== null && /NotAuthorized/.test(supplierAsks) && used !== null && /RequestAlreadyUsed/.test(used) && stale !== null && /PolicyVersionMismatch/.test(stale), `refused, nothing sent: C, a supplier, asking for the client's view (${supplierAsks}); the client's request submitted again (${used}); a request under policy version 2 while 1 is current (${stale})`);
  const released = await k.fheif.disclosureOf(d1Id);
  // what the release made available to B: the client view's object, read by its locator and checked against its commitment
  const clientObject = await k.memo("T11.clientObject", async () => {
    const object = await k.fheif.objectOf(r3.output);
    const locator = await k.fheif.locatorOf(r3.output);
    const doc = locator ? (parseDataUri(locator) as TestOnlyObject) : null;
    if (!doc || !object || objectCommitmentOf(doc) !== object.commitment) throw new Error("the client view's object does not match its commitment");
    return doc;
  });
  const view = readClientView(testOnlyRelease(clientObject));
  const ref = matchingReference(QUOTE_A, QUOTE_B, CAP_VALUE);
  g.check("T11", "fheif.clientView", released?.statusName === "RELEASED" && released.attestations === 2 && view.deal === ref.deal && view.aWon === ref.aIsLower && view.price === ref.lower, `the client's view released to B after ${released?.attestations ?? "?"} attestations of the quorum of 2 (${checks1.join("; ")}): a deal ${view.deal}, won by ${view.aWon ? "supplier a (W)" : "supplier b (C)"} at ${view.price} — the reference relation gives ${ref.deal ? "a deal" : "no deal"} at ${ref.lower}; nothing about the losing quote is in the view`);

  // --- (11f) the public view: requested, then the public audience's grant revoked; the holder asks, is refused, sends nothing
  const d2: DisclosureRequest = { ...d1, objectId: r4.output, viewId: views.public, audience: AUDIENCE_PUBLIC, deliveryKeyHash: ZeroHash, nonce: 2n };
  const d2Id = disclosureIdOf(domain, d2);
  await B.execute("T11.B.disclose.public", ledger, k.fheif.encodeRequestDisclosure(d2), { by: "owner" });
  await B.execute("T11.B.revoke.public", k.fheif.authorizerAddress, k.fheif.encodeRevokeGrant(grantIds["receive.public"]), { by: "owner" });
  const recheck = await k.memo("T11.recheck", async () => {
    const nonce = await k.world.provider.getTransactionCount(C.operatorAddress);
    const r = await attestRelease(ctxOf(C, "operator"), d2Id, { key: "T11.C.attest.public" });
    const sent = (await k.world.provider.getTransactionCount(C.operatorAddress)) - nonce;
    return { phase: r.phase, reason: r.reason, sent };
  });
  await k.tx.send({ key: "T11.W.refuse.public", signer: W, kind: "call", build: () => ({ to: ledger, data: k.fheif.encodeRefuseDisclosure(d2Id, keccakUtf8("fheif.reason.not-authorized")), value: 0n }) });
  const refused = await k.fheif.disclosureOf(d2Id);
  g.check("T11", "fheif.recheck", recheck.phase === "refused" && /not-authorized/.test(recheck.reason ?? "") && recheck.sent === 0 && refused?.statusName === "REFUSED" && refused.attestations === 0, `the public view was requested and authorized; the public audience's grant was revoked before any holder attested; C asked the ledger again and was refused (${recheck.reason}), sending ${recheck.sent} transaction(s); the request ended ${refused?.statusName ?? "?"} with ${refused?.attestations ?? "?"} attestations — authority is checked at the release, by every holder`);

  // --- (11g) A-prime paid for the work: an ERC-8414 tender on the answer the released view holds (public synthetic data: a
  // hashlock settlement puts the answer in calldata, which is why the rehearsal uses data that was never secret)
  const answer = JSON.stringify({ deal: view.deal, aWon: view.aWon, price: view.price });
  const answerHash = hashlock.answerHash(answer);
  const task = { schema: "foga.task/1", kind: "fheif-matching", scopeId, operations: rounds.map((r) => r.operationId), acceptance: { mode: "verifier", profile: "x-hashlock-v1", verifier: k.tenders.hashlockAddress, answerHash }, deliverable: "the client view's content as JSON {deal, aWon, price}; resultHash = sha256(answer || fulfiller)", warning: TEST_ONLY_BANNER };
  const settleBy = await k.memo("T11.settleBy", async () => (await k.blockTimestamp()) + 7 * 86_400);
  const terms = nativeTerms(REWARD, { submitBy: BigInt(settleBy - 86_400), settleBy: BigInt(settleBy) });
  const mint = await B.execute("T11.B.mint", k.tenders.address, k.tenders.encodeMint({ to: B.address, updateAuthority: B.address, acceptanceAuthority: k.tenders.hashlockAddress, tdHash: keccakJcs({ td: "foga.task/1", kind: "fheif-matching" }), taskHash: sha256Hex(JSON.stringify(task)), taskURI: dataUri(task), terms }));
  const tokenId = k.tenders.tokenIdFromReceipt(mint.receipt);
  await B.execute("T11.B.fund", k.tenders.address, k.tenders.encodeFund(tokenId, REWARD), { value: REWARD });
  await B.execute("T11.B.commit", k.tenders.hashlockAddress, k.tenders.encodeCommitAnswer(tokenId, answerHash));
  const submit = await prime.execute("T11.Aprime.submit", k.tenders.address, k.tenders.encodeSubmit(tokenId, hashlock.resultHash(answer, prime.address), dataUriJcs({ schema: "foga.fheif-receipt/1", scopeId, operations: rounds.map((r) => r.operationId), warning: TEST_ONLY_BANNER })));
  const submissionId = k.tenders.submissionIdFromReceipt(submit.receipt);
  const before = await k.world.provider.getBalance(prime.address);
  const settleStep = await prime.execute("T11.Aprime.settle", k.tenders.address, k.tenders.encodeSettle(tokenId, submissionId, Buffer.from(answer, "utf8")));
  const after = await k.world.provider.getBalance(prime.address);
  const sub = await k.tenders.submissionOf(tokenId, submissionId);
  g.check("T11", "fheif.settled", sub.status === 1 && sub.fulfiller === getAddress(prime.address) && (settleStep.replayed || after - before === REWARD), `tender ${tokenId} minted by B for the matching rounds, A-prime's submission ${submissionId} settled on the answer the released view holds (${answer}): ${settleStep.replayed ? "replayed" : `A-prime's account +${after - before} wei`}`);

  // --- (11h) nothing here is confidential, and everything says so
  const allObjects = [objects.quoteA, objects.quoteB, objects.cap];
  g.check("T11", "fheif.notConfidential", allObjects.every((o) => o.warning === TEST_ONLY_BANNER) && profile?.evaluationClassName === "fheif.evaluation.test-only" && JSON.stringify(scopeDoc).includes(TEST_ONLY_BANNER) && JSON.stringify(policyDoc).includes(TEST_ONLY_BANNER), `every object carries ${TEST_ONLY_BANNER}; the key context's profile is of the test-only class; the scope declares every surface public and the policy says nothing in it is confidential; the evidence below is marked the same`);
  k.evidence("T11", "fheif", {
    marker: TEST_ONLY_BANNER,
    profileId: plan.profileId,
    keyContextId,
    scopeId,
    views,
    grants: grantIds,
    inputs: ids,
    rounds: rounds.map((r, i) => ({ program: ["best-quote", "cap-check", "view-client", "view-public"][i], operationId: r.operationId, output: r.output })),
    disclosures: { client: { id: d1Id, status: released?.statusName ?? null, attestations: released?.attestations ?? null }, public: { id: d2Id, status: refused?.statusName ?? null, recheck } },
    clientView: view,
    tender: { tokenId: tokenId.toString(), submissionId: submissionId.toString(), answer },
  });
}
