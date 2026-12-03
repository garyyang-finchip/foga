import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Wallet, getAddress, parseEther } from "ethers";
import { ENTRY_INDEX, commit, descriptorCommitment, indicesOf, manifestEntries, manifestRoot } from "../src/core/accf.js";
import { ACCOUNT_GRANT_SCOPES } from "../src/core/completeness.js";
import { createHttpServer } from "../src/http/server.js";
import { cellCard, formatCard } from "../src/node/card.js";
import { COMPLETENESS_FACTS, type StatementsFact } from "../src/node/completeness.js";
import { Node } from "../src/node/node.js";
import { preflight } from "../src/node/preflight.js";
import { Watchers } from "../src/node/watchers.js";
import { defaultCatalog, OPERATOR_CALLER, PUBLIC_CALLER } from "../src/tools/index.js";
import { anvilKeys } from "../src/genesis/roles.js";
import { anvilPath, bornCell, foga, ok, startAnvil, waitForHttp } from "./helpers/anvil-cell.js";

/**
 * ERC-8523 on anvil (docs/completeness.md, the 5b acceptance for a node): a cell born on a world with the registries is
 * registered at birth (the owner its controller, the account claimed into it and granted the manifest scope, the owner's
 * profile verified, the self policy);
 * each skill mint commits the manifest again at once; the watcher assesses the cell and keeps it current — an honest self
 * view (the economic axis not satisfied); a model change is an upgrade that opens exactly the model-bound requirements and
 * is reassessed; a rollback revives nothing; the documents are served and every commitment on chain is re-derived from
 * them; the card and the preflight say what the record says; an operator rotation leaves the account's grant where it is
 * (the new operator commits the control section through the account); the operator key sends nothing but to the account; a
 * cell born without the
 * covenant is extended in place. Skipped without anvil.
 */
const PORT = 8612;
const RPC = `http://127.0.0.1:${PORT}`;
const HTTP = 8613;

function setConfig(path: string, f: (cfg: any) => void): void {
  const cfg = JSON.parse(readFileSync(path, "utf8"));
  f(cfg);
  writeFileSync(path, JSON.stringify(cfg, null, 2));
}

async function tick(w: Watchers, node: Node) {
  node.store.setFact(COMPLETENESS_FACTS.watch, { checkedAt: 0, nextCheckAt: 0 });
  return (await w.tick()).completeness;
}

test("ERC-8523: registration at birth, the watcher's assessment, upgrade and rollback, served documents, card, preflight, rotation, extension", { timeout: 1_200_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-accf-"));
  const catalog = defaultCatalog();
  try {
    const cell = await bornCell(RPC, dir);
    const k = cell.kernel;
    assert.ok(k.completeness.available, "the local world deploys the registries");
    // a full self-assessment issues a dozen statements: the day's gas budget holds it (foga join sets 0.02 ETH)
    setConfig(cell.configPath, (c) => (c.policy.budget.dailyGasWei = parseEther("0.2").toString()));

    // --- registered at birth; each skill mint committed the capability again (the follow-up of skill_mint)
    const st0 = ok(foga(RPC, ["accf", "status", "--config", cell.configPath, "--as-json"]), "accf status");
    const s0 = st0.output;
    assert.equal(s0.unit.state, "active");
    assert.equal(getAddress(s0.unit.controller), getAddress(cell.keys.owner.address), "the owner controls the unit");
    assert.equal(getAddress(s0.grant.holder), cell.account, "the grant is the account's");
    assert.equal(s0.grant.claimed, true, "the account is inside the unit's boundary");
    assert.equal(s0.profile.source, "owner");
    assert.equal(s0.profile.verified, true, "the owner's profile is the program's");
    assert.deepEqual(s0.grant.scopes, ["manifest"]);
    assert.deepEqual(s0.history.map((h: any) => h.kind), ["registration", "upgrade", "upgrade"], "two skill mints, two upgrades");
    assert.deepEqual(s0.history[1].changed, ["capability"]);
    assert.equal(getAddress(s0.history[0].actor), getAddress(cell.keys.owner.address), "the owner registered the unit");
    assert.ok(s0.history.slice(1).every((h: any) => getAddress(h.actor) === cell.account), "the upgrades are the account's: the operator commits the manifest through it");
    assert.equal(s0.statements.length, 0);
    assert.equal(s0.self.overall, "undetermined", "no statement yet: everything open");
    assert.equal(s0.self.open.length, 27);

    const node = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: cell.keys.operator.privateKey }, log: () => {} });
    const w = new Watchers(node, catalog);
    // the node's kernel reads at the blocks it wrote; the driver kernel (k) would read at the block it last saw
    const nk = node.kernel;
    try {
      // the budget edit is a change of the economic section: the watcher commits it first, then assesses
      const t1 = await tick(w, node);
      assert.equal(t1.action, "reconciled", t1.reason);
      assert.match(t1.reason, /economic/);
      const t2 = await tick(w, node);
      assert.equal(t2.action, "assessed", t2.reason);
      const t3 = await tick(w, node);
      assert.equal(t3.action, "skipped", "nothing to do: every statement stands");
      const kept0 = node.store.getFact<StatementsFact>(COMPLETENESS_FACTS.statements)!;
      const unitId = node.store.getFact<{ unitId: string }>(COMPLETENESS_FACTS.unit)!.unitId;
      const policyId = node.store.getFact<{ policyId: string }>(COMPLETENESS_FACTS.policy)!.policyId;
      const self1 = await nk.completeness.evaluate(unitId, policyId);
      assert.deepEqual(self1.axisNames, ["satisfied", "satisfied", "not-satisfied"], "an honest self view");
      assert.deepEqual(indicesOf(self1.open), [20, 21, 22], "surplus and solvency undetermined, replenishment not satisfied");
      assert.equal(self1.cellComplete, false);

      // --- window limits (ERC-8523 0.1.3 onwards, 2.1.3): the self policy bounds the surplus window to the economics report's
      // 30 days; a relying party's policy that asks for a sustained surplus (a 90-day window) finds the cell's window too short
      const selfPolicy = await nk.completeness.policyOf(policyId);
      assert.deepEqual(selfPolicy.windowLimits, [{ requirements: 1n << 20n, maxAge: 30 * 86_400, minDuration: 0 }], "the self policy's surplus window");
      const sustained = await catalog.invoke(node, "accf_policy", { assessors: [{ assessor: cell.account }], windowLimits: [{ requirements: [20], maxAge: 30 * 86_400, minDuration: 90 * 86_400 }], note: "a sustained surplus" }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(sustained.ok, true, JSON.stringify(sustained));
      const sustainedId = (sustained as any).output.policyId as string;
      assert.deepEqual((await nk.completeness.policyOf(sustainedId)).windowLimits, [{ requirements: 1n << 20n, maxAge: 30 * 86_400, minDuration: 90 * 86_400 }]);
      const underSustained = await nk.completeness.evaluate(unitId, sustainedId);
      assert.ok(underSustained.flagNames.includes("window"), `a window shorter than 90 days is flagged under the sustained policy: ${underSustained.flagNames.join(", ")}`);
      assert.ok(!self1.flagNames.includes("window"), "the self view's own window limit is met");
      const empty = await catalog.invoke(node, "accf_policy", { assessors: [{ assessor: cell.account }], windowLimits: [{ requirements: [20] }] }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(empty.ok, false, "a window limit names a bound");

      // --- a model change is an upgrade: exactly the model-bound requirements open, the rest stands, the reassessment restores
      const rootBefore = (await nk.completeness.unitOf(unitId)).manifestRoot;
      const revBefore = await nk.completeness.revisionOf(unitId, ENTRY_INDEX.intelligence);
      setConfig(cell.configPath, (c) => (c.runtime.model.dailyCalls = 40));
      node.config.runtime.model.dailyCalls = 40;
      const u1 = await tick(w, node);
      assert.equal(u1.action, "reconciled", u1.reason);
      assert.match(u1.reason, /intelligence committed/);
      const lapsed = [] as number[];
      for (const g of kept0.groups) if (!(await nk.completeness.applicability(g.statementId, true)).applicable) lapsed.push(...g.indices);
      assert.deepEqual(lapsed.sort((a, b) => a - b), [1, 3, 13, 20, 22], "the statements reaching the intelligence section stopped applying");
      const view2 = await nk.completeness.evaluate(unitId, policyId);
      assert.deepEqual(indicesOf(view2.open), [1, 3, 13, 20, 21, 22]);
      const u2 = await tick(w, node);
      assert.equal(u2.action, "assessed");
      assert.match(u2.reason, /^5 statement\(s\) issued/, "exactly the five model-bound statements again");
      const self3 = await nk.completeness.evaluate(unitId, policyId);
      assert.deepEqual(indicesOf(self3.open), [20, 21, 22], "restored");

      // --- the rollback: the earlier root at a newer revision, and the old statements stay lapsed
      setConfig(cell.configPath, (c) => (c.runtime.model.dailyCalls = 20));
      node.config.runtime.model.dailyCalls = 20;
      const r1 = await tick(w, node);
      assert.equal(r1.action, "reconciled");
      assert.equal((await nk.completeness.unitOf(unitId)).manifestRoot, rootBefore, "the root returns");
      assert.equal(await nk.completeness.revisionOf(unitId, ENTRY_INDEX.intelligence), revBefore + 2, "the revision does not");
      for (const g of kept0.groups.filter((x) => x.indices.includes(1))) assert.equal((await nk.completeness.applicability(g.statementId, true)).applicable, false, "nothing revives");
      const r2 = await tick(w, node);
      assert.equal(r2.action, "assessed");

      // --- the documents: served, and every commitment on chain re-derived from what is served
      const running = await createHttpServer({ node, catalog, version: "test", log: () => {} }).listen(`127.0.0.1:${HTTP}`);
      try {
        await waitForHttp(`${running.url}/healthz`);
        const get = async (rel: string) => {
          const r = await fetch(`${running.url}/documents/completeness/${rel}`);
          assert.equal(r.status, 200, rel);
          return r.json() as Promise<any>;
        };
        const unit = await nk.completeness.unitOf(unitId);
        const descriptor = await get("descriptor.json");
        assert.equal(descriptorCommitment(descriptor), unit.descriptorHash, "the descriptor served is the one the record commits to");
        const manifest = await get("manifest.json");
        assert.equal(manifestRoot(manifestEntries(manifest)), unit.manifestRoot, "the manifest served gives the root on chain");
        const profile = await get("profile.json");
        assert.equal(commit(profile), (await nk.completeness.profileOf(s0.profile.profileId)).contentHash);
        const kept = node.store.getFact<StatementsFact>(COMPLETENESS_FACTS.statements)!;
        const fresh = kept.groups.find((g) => g.evidenceHash)!;
        const st = await get(`statements/${fresh.evidenceHash}.json`);
        assert.equal(commit(st), (await nk.completeness.statementOf(fresh.statementId)).evidenceHash, "the statement served is the one its record commits to");
        assert.equal((await fetch(`${running.url}/documents/completeness/../cell.json`)).status, 404, "nothing outside the documents");
        const pub = await catalog.invoke(node, "accf_status", {}, PUBLIC_CALLER);
        assert.ok(pub.ok, "the status is a public read");
      } finally {
        await running.close();
      }

      // --- the card and the preflight say what the record says
      const card = cellCard(node, { version: "test" });
      assert.equal(card.completeness?.unitId, unitId);
      assert.deepEqual(card.completeness?.self?.axes, ["satisfied", "satisfied", "not-satisfied"]);
      assert.match(formatCard(card), /complete {2}ERC-8523: unit 0x[0-9a-f]{64} under profile/);
      const pf = await preflight(node, { executors: false, network: false });
      const rows = pf.rows.filter((r) => r.area === "completeness");
      assert.deepEqual(rows.map((r) => r.verdict), ["Pass", "Pass", "Pass", "Pass", "Pass", "Pass", "Pass"], JSON.stringify(rows, null, 1));
    } finally {
      node.close();
    }

    // --- an operator rotation leaves the account's grant where it is; the new operator commits the control section through
    //     the account and reassesses
    const fresh = Wallet.createRandom();
    await k.blockNumber();
    await k.transfer("fund-new-operator", "W", fresh.address, parseEther("1"));
    ok(foga(RPC, ["cell", "owner", "operator_rotate", "--config", cell.configPath, "--operator", fresh.address], { FOGA_OWNER_KEY: cell.keys.owner.privateKey }), "operator_rotate");
    const unitId = await (async () => {
      const n = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: {}, log: () => {} });
      try {
        return n.store.getFact<{ unitId: string }>(COMPLETENESS_FACTS.unit)!.unitId;
      } finally {
        n.close();
      }
    })();
    await k.blockNumber();
    assert.equal((await k.completeness.operatorOf(unitId, cell.account)).scopes, ACCOUNT_GRANT_SCOPES, "the account keeps its grant");
    assert.equal((await k.completeness.operatorOf(unitId, fresh.address)).scopes, 0n, "the new operator key holds none");
    assert.equal((await k.completeness.operatorOf(unitId, cell.keys.operator.address)).scopes, 0n, "nor did the previous one");
    const n2 = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: fresh.privateKey }, log: () => {} });
    try {
      const w2 = new Watchers(n2, catalog);
      const c1 = await tick(w2, n2);
      assert.equal(c1.action, "reconciled", c1.reason);
      assert.match(c1.reason, /control/);
      const c2 = await tick(w2, n2);
      assert.equal(c2.action, "assessed", c2.reason);
    } finally {
      n2.close();
    }

    // --- a cell born on a world file without the covenant is extended in place: registered, assessed by its node
    const stripped = join(dir, "world-stripped.json");
    const full = JSON.parse(readFileSync(cell.worldPath, "utf8"));
    const w0 = structuredClone(full);
    for (const id of Object.keys(w0.contracts)) if (id.startsWith("8523/")) delete w0.contracts[id];
    writeFileSync(stripped, JSON.stringify(w0, null, 2));
    const keys = anvilKeys();
    const owner = new Wallet(keys["owner.B"]);
    const operator = new Wallet(keys["operator.B"]);
    const cfgPath = join(dir, "E.json");
    const created = foga(RPC, ["cell", "new", "--name", "E", "--world", stripped, "--store", join(dir, "E.ops.sqlite"), "--owner", owner.address, "--operator", operator.address, "--guardian", cell.keys.guardian.address, "--out", cfgPath]);
    assert.equal(created.code, 0, `cell new E: ${created.stderr.slice(-1000)}`);
    setConfig(cfgPath, (c) => (c.policy.budget.dailyGasWei = parseEther("0.2").toString()));
    const bornE = ok(foga(RPC, ["cell", "init", "--config", cfgPath], { FOGA_OWNER_KEY: owner.privateKey }), "cell init E");
    assert.equal(bornE.completeness, null, "no registries in its world file: no unit at birth");
    const ext = ok(foga(RPC, ["cell", "extend", "--covenants", "8523", "--config", cfgPath, "--from", cell.worldPath], { FOGA_OWNER_KEY: owner.privateKey }), "extend 8523");
    assert.ok(ext["8523"].registration.unitId, "registered by the extension");
    assert.deepEqual(ext["8523"].registration.scopeOpened.length > 0, true, "the statements scope opened for a cell born before it");
    const again = ok(foga(RPC, ["cell", "extend", "--covenants", "8523", "--config", cfgPath, "--from", cell.worldPath], { FOGA_OWNER_KEY: owner.privateKey }), "extend 8523 again");
    assert.match(String(again["8523"].registration.complete), /setup is complete/, "a second extension sends nothing");
    const nE = await Node.open({ configPath: cfgPath, rpc: RPC, keys: { operator: operator.privateKey }, log: () => {} });
    try {
      const wE = new Watchers(nE, catalog);
      const e1 = await tick(wE, nE);
      assert.equal(e1.action, "assessed", e1.reason);
    } finally {
      nE.close();
    }
  } finally {
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
