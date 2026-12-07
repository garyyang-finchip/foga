import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JsonRpcProvider, Wallet, getAddress, parseEther } from "ethers";
import { accountSubjectRef, subjectKeyOf } from "../src/core/aaf.js";
import { ADMISSION_FILES } from "../src/core/admission.js";
import { dataUri, keccakJcs, sha256Hex } from "../src/core/canonical.js";
import { hashlock, nativeTerms } from "../src/core/tenders.js";
import { createHttpServer } from "../src/http/server.js";
import { ADMISSION_FACTS, type AdmissionFact } from "../src/node/admission.js";
import { cellCard } from "../src/node/card.js";
import { Node } from "../src/node/node.js";
import { preflight } from "../src/node/preflight.js";
import { defaultCatalog, OPERATOR_CALLER, PUBLIC_CALLER } from "../src/tools/index.js";
import { anvilKeys } from "../src/genesis/roles.js";
import { anvilPath, bornCell, foga, ok, startAnvil, waitForHttp } from "./helpers/anvil-cell.js";

/**
 * ERC-8507 on anvil (docs/admission.md, the 5c acceptance for a node): a cell born on a world with the registry, the guard
 * and FOGA's evaluator adopts its admission at birth; the guard lets an identified demander proceed, an unidentified one
 * proceed by default; the owner's denial makes the taking gate refuse that demander — nothing is sent — and the lift
 * restores it; an identity of the demander's own (agent 0 included) is recognized; the owner's switch to "refuse" amends the
 * binding (a new version) and an unidentified demander is then refused; a second setup sends nothing; the documents are
 * served and every hash on chain is re-derived from them; the card, the manifest and the preflight say what the record says.
 * Skipped without anvil.
 */
const PORT = 8622;
const RPC = `http://127.0.0.1:${PORT}`;
const HTTP = 8623;

function setConfig(path: string, f: (cfg: any) => void): void {
  const cfg = JSON.parse(readFileSync(path, "utf8"));
  f(cfg);
  writeFileSync(path, JSON.stringify(cfg, null, 2));
}

test("ERC-8507: admission at birth, the taking gate, the owner's deny list, the unidentified rule, documents, card, preflight", { timeout: 1_200_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-aaf-"));
  const catalog = defaultCatalog();
  try {
    const cell = await bornCell(RPC, dir);
    const k = cell.kernel;
    const keys = anvilKeys();
    const W = cell.keys.W;
    // the demanders' own transactions go through a plain provider: the kernel's reads are pinned to the head it last saw
    const plain = new JsonRpcProvider(RPC, undefined, { staticNetwork: true, cacheTimeout: -1 });
    assert.ok(k.admission.identityAvailable, "the local world deploys the registry, the guard and FOGA's evaluator");

    // --- adopted at birth: the binding in the guard, the two lists, the rule
    const st0 = ok(foga(RPC, ["admission", "status", "--config", cell.configPath]), "admission status").output;
    assert.equal(st0.available, true);
    assert.equal(st0.binding.version, 1);
    assert.equal(st0.binding.inStep, true);
    assert.equal(st0.binding.retired, false);
    assert.ok(st0.lists.allow && st0.lists.deny, "both lists exist");
    assert.equal(st0.rules.unidentified, "proceed");

    // a demander's tender: minted, funded and committed by the demander's own key
    const mint = async (label: string, as: Wallet) => {
      const t0 = await k.blockTimestamp();
      const answerHash = hashlock.answerHash("42");
      const task = { schema: "foga.task/1", skill: "finch-extract-verify", packageHash: cell.skills["finch-extract-verify"].packageHash, input: { file: "none" }, acceptance: { mode: "verifier", profile: "x-hashlock-v1", verifier: k.tenders.hashlockAddress, answerHash }, deliverable: label };
      const reward = parseEther("0.001");
      const terms = nativeTerms(reward, { submitBy: BigInt(t0 + 86400), settleBy: BigInt(t0 + 7 * 86400) });
      const signer = as.connect(plain);
      const tasks = k.tenders.contract(signer);
      const m = await (await tasks.mintTask(...k.tenders.mintArgs({ to: as.address, updateAuthority: as.address, acceptanceAuthority: k.tenders.hashlockAddress, tdHash: keccakJcs({ td: "foga.task/1", skill: "finch-extract-verify" }), taskHash: sha256Hex(JSON.stringify(task)), taskURI: dataUri(task), terms }))).wait();
      const tokenId = k.tenders.tokenIdFromReceipt(m);
      await (await tasks.fundTask(tokenId, reward, { value: reward })).wait();
      await (await k.tenders.hashlockVerifier().connect(signer).getFunction("commitAnswer")(k.tenders.address, tokenId, answerHash)).wait();
      return tokenId;
    };
    const tender = await mint("w1", W);

    const node = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: cell.keys.operator.privateKey }, log: () => {} });
    const fact = node.store.getFact<AdmissionFact>(ADMISSION_FACTS.setup)!;
    try {
      // --- the guard: the cell itself is identified; W (no identity) proceeds by default
      const self = await catalog.invoke(node, "admission_check", { demander: cell.account }, PUBLIC_CALLER);
      assert.ok(self.ok);
      assert.equal((self.output as any).assessment.outcome, "allow", "the cell's own account presents agent " + cell.agentId);
      assert.equal((self.output as any).assessment.findings[0].reason, "IDENTITY_OWNED");
      const w0 = await catalog.invoke(node, "admission_check", { demander: W.address }, PUBLIC_CALLER);
      assert.equal((w0.output as any).assessment.outcome, "not-applicable");
      assert.equal((w0.output as any).assessment.disposition, "proceed");
      assert.equal((w0.output as any).assessment.findings[0].reason, "IDENTITY_NOT_PRESENTED");
      const pre0 = await catalog.invoke(node, "tender_precheck", { tokenId: tender.toString() }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(pre0.ok, true, JSON.stringify(pre0));
      assert.ok((pre0.output as any).gates.some((g: any) => g.gate === "admission" && g.ok), "the gate was asked and passed");
    } finally {
      node.close();
    }

    // --- the owner denies W: the taking gate refuses W's tender, and nothing is sent
    const denied = ok(foga(RPC, ["admission", "deny", "--config", cell.configPath, "--demander", W.address, "--note", "test denial"], { FOGA_OWNER_KEY: cell.keys.owner.privateKey }), "admission deny");
    assert.equal(denied.output.subjectKey, subjectKeyOf(accountSubjectRef(cell.chainId, W.address)));
    const again = foga(RPC, ["admission", "deny", "--config", cell.configPath, "--demander", W.address], { FOGA_OWNER_KEY: cell.keys.owner.privateKey });
    assert.notEqual(again.code, 0, "a second denial is refused");
    assert.match(again.stdout, /on the deny list already/);
    const n2 = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: cell.keys.operator.privateKey }, log: () => {} });
    try {
      const nonceBefore = await n2.kernel.world.provider.getTransactionCount(cell.keys.operator.address);
      const pre1 = await catalog.invoke(n2, "tender_precheck", { tokenId: tender.toString() }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(pre1.ok, false);
      assert.equal((pre1 as { gate: string }).gate, "admission");
      assert.match((pre1 as { reason: string }).reason, /on the owner's deny list -> deny, refuse/);
      const sub1 = await catalog.invoke(n2, "tender_submit", { tokenId: tender.toString(), resultHash: "0x" + "ab".repeat(32) }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(sub1.ok, false);
      assert.equal((sub1 as { gate: string }).gate, "admission", "the submit passes the same gates");
      assert.equal(await n2.kernel.world.provider.getTransactionCount(cell.keys.operator.address), nonceBefore, "a refusal sends nothing");
    } finally {
      n2.close();
    }

    // --- the lift restores W
    ok(foga(RPC, ["admission", "lift", "--config", cell.configPath, "--demander", W.address], { FOGA_OWNER_KEY: cell.keys.owner.privateKey }), "admission lift");
    const w1 = ok(foga(RPC, ["admission", "check", "--config", cell.configPath, "--demander", W.address]), "admission check").output;
    assert.equal(w1.proceeds, true);
    assert.equal(w1.assessment.denySide, "no-match");

    // --- W gains an identity of its own: the evaluator recognizes it through W's anchor
    const idReg = k.identity.contract(W.connect(plain));
    const regReceipt = await (await idReg["register()"]()).wait();
    const wAgent = k.identity.agentIdFromReceipt(regReceipt);
    const aid = k.aid.contract(W.connect(plain));
    await (await aid.bind(k.identity.address, wAgent)).wait();
    await (await aid.heartbeat()).wait();
    const w2 = ok(foga(RPC, ["admission", "check", "--config", cell.configPath, "--demander", W.address]), "admission check").output;
    assert.equal(w2.assessment.outcome, "allow", JSON.stringify(w2));
    await k.blockNumber(); // the driver kernel reads at the head it last saw: advance it past W's transactions
    assert.equal(await k.admission.evaluateIdentity(cell.chainId, W.address).then((r) => r.result), "match");

    // --- the owner switches to "refuse": the binding is amended (v2), an unidentified demander is refused, W still proceeds
    setConfig(cell.configPath, (c) => (c.admission = { ...(c.admission ?? {}), unidentified: "refuse" }));
    const drift = ok(foga(RPC, ["admission", "status", "--config", cell.configPath]), "admission status").output;
    assert.equal(drift.binding.inStep, false, "the guard holds the old configuration");
    const amended = ok(foga(RPC, ["admission", "setup", "--config", cell.configPath], { FOGA_OWNER_KEY: cell.keys.owner.privateKey }), "admission setup");
    assert.deepEqual(amended.output.steps, ["aaf.amend"]);
    assert.equal(amended.output.version, 2);
    const stable = foga(RPC, ["admission", "setup", "--config", cell.configPath], { FOGA_OWNER_KEY: cell.keys.owner.privateKey });
    assert.notEqual(stable.code, 0);
    assert.match(stable.stdout, /admission is in place/, "a second setup sends nothing: the configuration hash is stable");
    const stranger = new Wallet(keys.J1);
    await k.transfer("fund.j1", "W", stranger.address, parseEther("0.05"));
    const tender2 = await mint("j1", stranger);
    const n3 = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: cell.keys.operator.privateKey }, log: () => {} });
    try {
      const pre2 = await catalog.invoke(n3, "tender_precheck", { tokenId: tender2.toString() }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(pre2.ok, false);
      assert.equal((pre2 as { gate: string }).gate, "admission");
      assert.match((pre2 as { reason: string }).reason, /no identity \(IDENTITY_NOT_PRESENTED\), not denied -> deny, refuse/);
      const pre3 = await catalog.invoke(n3, "tender_precheck", { tokenId: tender.toString() }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(pre3.ok, true, "the identified demander proceeds under the strict rule");

      // --- the documents: served, and every hash on chain re-derived from what is served
      const running = await createHttpServer({ node: n3, catalog, version: "test", log: () => {} }).listen(`127.0.0.1:${HTTP}`);
      try {
        await waitForHttp(`${running.url}/healthz`);
        const get = async (file: string) => {
          const r = await fetch(`${running.url}/documents/admission/${file}`);
          assert.equal(r.status, 200, file);
          return r.json() as Promise<unknown>;
        };
        const f = n3.store.getFact<AdmissionFact>(ADMISSION_FACTS.setup)!;
        assert.equal(f.bindingId, fact.bindingId, "one binding, amended in place");
        assert.equal(f.version, 2);
        const b = (await n3.kernel.admission.bindingOf(f.bindingId))!;
        assert.equal(keccakJcs(await get(ADMISSION_FILES.scope)), b.config.scope.documentHash, "the scope served is the one the binding's scope commits to");
        assert.equal(keccakJcs(await get(ADMISSION_FILES.policy)), b.config.documentHash, "the policy served is the one the binding commits to");
        // both versions of the policy stay served by their hashes: the amendment keeps the first resolvable
        assert.equal(keccakJcs(await get(`policies/${b.config.documentHash}.json`)), b.config.documentHash);
        const first = (await import("../src/core/admission.js")).admissionDocuments(cell.chainId, cell.account, "proceed").policy;
        assert.equal(keccakJcs(await get(`policies/${keccakJcs(first)}.json`)), keccakJcs(first), "the policy of version 1, still served");
        const criteria = await n3.kernel.admission.criteriaOf(f.criteriaId);
        assert.equal(keccakJcs(await get(ADMISSION_FILES.criteria)), criteria.documentHash);
        assert.equal(criteria.module, n3.kernel.admission.evaluatorAddress);
        assert.equal((await fetch(`${running.url}/documents/admission/../cell.json`)).status, 404, "nothing outside the documents");
      } finally {
        await running.close();
      }

      // --- the card, the manifest and the preflight
      const card = cellCard(n3, { version: "test" });
      assert.equal(card.admission?.bindingId, fact.bindingId);
      assert.equal(card.admission?.unidentified, "refuse");
      const manifest = JSON.parse(readFileSync(join(dir, "completeness", "manifest.json"), "utf8"));
      assert.ok(JSON.stringify(manifest).includes('"standard":"ERC-8507"'), "the manifest lists the covenant among those the cell uses");
      const pf = await preflight(n3, { executors: false, network: false });
      const rows = pf.rows.filter((r) => r.area === "admission");
      assert.deepEqual(rows.map((r) => r.verdict), ["Pass", "Pass", "Pass"], JSON.stringify(rows, null, 1));
    } finally {
      n3.close();
    }
    // the deny list's entry for W carries the note it was denied with
    const entry = await k.admission.entryOf(fact.denyListId, subjectKeyOf(accountSubjectRef(cell.chainId, W.address)));
    assert.equal(entry.statusName, "revoked");
    assert.equal(getAddress(entry.controller), "0x0000000000000000000000000000000000000000");
    plain.destroy();
  } finally {
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
