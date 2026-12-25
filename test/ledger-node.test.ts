import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JsonRpcProvider, Wallet, getAddress, parseEther } from "ethers";
import { FOGA_CELL_SPEC_SALT_NAME, fogaCellSpecification } from "../src/core/asf.js";
import { keccakJcs } from "../src/core/canonical.js";
import { FOGA_POLICY, FOGA_POLICY_ID, resolveCellJournal } from "../src/core/ledger.js";
import { closesOf, streamFact } from "../src/node/ledger.js";
import { Node, ROLE } from "../src/node/node.js";
import { Watchers } from "../src/node/watchers.js";
import { defaultCatalog } from "../src/tools/index.js";
import { anvilKeys } from "../src/genesis/roles.js";
import { anvilPath, bornCell, foga, ok, startAnvil } from "./helpers/anvil-cell.js";
import { derivedJobId } from "../src/tools/common.js";
import { ownerExecuteScope } from "../src/genesis/operator-scope.js";

/**
 * ERC-8548 in the node (3.0.0, docs/ledger.md; D1, D2, D5, D18): a cell born on a world that has the registry opens its books
 * at birth — the account issues a Self stream on its unit under FOGA's policy; before the first period ends a close is
 * refused; once it ended the watcher closes it through the account with the operator's key, the cash account reconciled
 * to the account's balance, and the journal it publishes recomputes the registry's close hash; another cell recomputes it
 * and records a Recomputation review, a tampered journal is found inconsistent and a cell does not review its own close;
 * the economics report cites the close. An old cell — born under FOGA-Cell-v3 on a world file without the three covenants
 * of 3.0 — has no books; `foga cell extend --covenants 8548,8536,8537` opens them and the operator's part in recruitments
 * and sessions, a second run sends nothing, and `foga cell adopt` takes FOGA-Cell-v6 (4.0.0). Skipped without anvil.
 */
const PORT = 8673;
const RPC = `http://127.0.0.1:${PORT}`;
const THREE = ["8536/", "8537/", "8548/"];

test("ERC-8548 in the node: books at birth, a period closed by the watcher and recomputed by another cell; an old cell extends and adopts v5", { timeout: 1_500_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-ledger-"));
  const catalog = defaultCatalog();
  const plain = new JsonRpcProvider(RPC, undefined, { staticNetwork: true, cacheTimeout: -1 });
  try {
    const base = await bornCell(RPC, dir, "D", (cfg) => (cfg.ledger = { periodSeconds: 600 }));
    const k = base.kernel;
    const keys = anvilKeys();

    // --- the books at birth
    const status0 = ok(foga(RPC, ["ledger", "status", "--config", base.configPath]), "ledger status").output;
    assert.ok(status0.stream, "the stream was opened at birth");
    assert.equal(status0.stream.periodSeconds, 600);
    assert.equal(getAddress(status0.stream.issuer), getAddress(base.account), "the account issues the books");
    assert.equal(status0.stream.policyId, FOGA_POLICY_ID);
    assert.equal(status0.closes.length, 0);
    assert.equal(status0.due, null, "nothing is due before the first period ends");
    // the books are opened before the completeness registration, so the manifest committed at birth lists them (D18)
    const manifest0 = JSON.parse(readFileSync(join(base.dir, "completeness", "manifest.json"), "utf8"));
    const binding0 = manifest0.entries.protocol.bindings.find((b: { standard: string }) => b.standard === "ERC-8548");
    assert.ok(binding0, "the manifest lists ERC-8548 among the covenants the cell uses");
    assert.match(binding0.role, /issuer through its account/);
    assert.equal(manifest0.entries.economic.books.stream, status0.stream.streamId, "the economic entry names the stream");
    assert.equal(manifest0.entries.economic.books.policy, FOGA_POLICY_ID);
    assert.ok(!manifest0.entries.protocol.bindings.some((b: { standard: string }) => b.standard === "ERC-8536" || b.standard === "ERC-8537"), "no recruitment or session yet: neither is listed");
    const accf0 = ok(foga(RPC, ["accf", "status", "--as-json", "--config", base.configPath]), "accf status").output;
    assert.equal(accf0.manifest.inStep, true, `the manifest committed at birth is in step: ${JSON.stringify(accf0.manifest)}`);
    const early = foga(RPC, ["ledger", "close", "--config", base.configPath], { FOGA_OPERATOR_KEY: base.keys.operator.privateKey });
    assert.notEqual(early.code, 0, "a close before the period ends is refused");
    assert.match(early.stdout, /ends at/);

    // --- the period ends; the watcher closes it with the operator's key
    await plain.send("evm_increaseTime", [700]);
    await plain.send("evm_mine", []);
    let closeHash = "";
    {
      const node = await Node.open({ configPath: base.configPath, rpc: RPC, keys: { operator: base.keys.operator.privateKey }, log: () => {} });
      try {
        const tick = await new Watchers(node, catalog).tick();
        assert.equal(tick.ledger.action, "closed", `the watcher closed period 1: ${tick.ledger.reason}`);
        assert.equal(tick.ledger.period, 1);
        const closes = closesOf(node);
        assert.equal(closes.length, 1);
        closeHash = closes[0].closeHash;
        assert.equal(closes[0].gapWei, "0", "the records explain the account's balance: nothing moved through it but what they say");
        const s = streamFact(node)!;
        assert.equal(await node.kernel.books.latestClose(BigInt(s.streamId), 1), closeHash, "the registry keeps the close");
        // the journal it publishes recomputes the close
        const journal = JSON.parse(readFileSync(join(base.dir, "ledger", "journal.json"), "utf8"));
        // a stream opened from 3.1.1 on publishes its journal in the form of the ERC's journal schema
        assert.deepEqual([journal.atb, journal.kind, typeof journal.stream.streamId, journal.stream.policy], ["1.0", "journal", "number", FOGA_POLICY.id]);
        const again = resolveCellJournal(journal);
        assert.deepEqual(again.violations, []);
        assert.equal(again.closes[0].closeHash, closeHash, "the published journal rebuilds the close hash");
        assert.ok(existsSync(join(base.dir, "ledger", "closes", "1.json")), "the close document is kept");
        const second = await new Watchers(node, catalog).tick();
        assert.equal(second.ledger.action, "none", "period 2 has not ended: nothing to do");
      } finally {
        node.close();
      }
    }
    const status1 = ok(foga(RPC, ["ledger", "status", "--config", base.configPath]), "ledger status after").output;
    assert.equal(status1.closes.length, 1);
    assert.equal(status1.reference.closeHash, closeHash);
    assert.equal(status1.reference.period.index, 1);
    const econ = ok(foga(RPC, ["economics", "report", "--config", base.configPath]), "economics report").output;
    assert.equal(econ.books.reference.closeHash, closeHash, "the economics report cites the close (D5)");
    assert.equal(econ.books.reference.policy.policyId, FOGA_POLICY_ID);

    // --- another cell recomputes the close and records its review; a tampered journal is inconsistent; no self-review
    const full = JSON.parse(readFileSync(base.worldPath, "utf8"));
    const birth = (name: string, owner: Wallet, operator: Wallet, guardian: Wallet, strip: string[] = []) => {
      const cdir = join(dir, name);
      mkdirSync(cdir);
      const w = structuredClone(full);
      for (const id of Object.keys(w.contracts)) if (strip.some((p) => id.startsWith(p))) delete w.contracts[id];
      const worldPath = join(cdir, "world.json");
      writeFileSync(worldPath, JSON.stringify(w, null, 2));
      const configPath = join(cdir, `${name}.json`);
      assert.equal(foga(RPC, ["cell", "new", "--name", name, "--world", worldPath, "--store", join(cdir, `${name}.ops.sqlite`), "--owner", owner.address, "--operator", operator.address, "--guardian", guardian.address, "--out", configPath]).code, 0);
      const cfg = JSON.parse(readFileSync(configPath, "utf8"));
      cfg.policy.budget.dailyGasWei = parseEther("1").toString();
      writeFileSync(configPath, JSON.stringify(cfg, null, 2));
      return { dir: cdir, configPath, owner, operator };
    };
    const E = birth("E", new Wallet(keys["owner.B"]), new Wallet(keys["operator.B"]), new Wallet(keys.G));
    const bornE = ok(foga(RPC, ["cell", "init", "--config", E.configPath], { FOGA_OWNER_KEY: E.owner.privateKey }), "cell init E");
    assert.ok(bornE.ledger?.streamId, "E keeps its own books");
    const journalPath = join(base.dir, "ledger", "journal.json");
    const review = ok(foga(RPC, ["ledger", "review", "--journal", journalPath, "--period", "1", "--config", E.configPath], { FOGA_OPERATOR_KEY: E.operator.privateKey }), "ledger review").output;
    assert.equal(review.conclusion, "consistent");
    assert.equal(review.closeHash, closeHash);
    // a fresh reader: the driver's kernel pins its reads to the blocks it wrote
    const reader = await Node.open({ configPath: E.configPath, rpc: RPC, keys: {}, log: () => {} });
    const reviews = await reader.kernel.books.reviews(closeHash).finally(() => reader.close());
    assert.equal(reviews.length, 1);
    assert.equal(getAddress(reviews[0].reviewer), getAddress(bornE.account), "the review is E's account's");
    assert.deepEqual([reviews[0].kind, reviews[0].conclusion], [2, 1], "Recomputation, Consistent");
    const tampered = JSON.parse(readFileSync(journalPath, "utf8"));
    const line = tampered.postings[0].amounts[0];
    line.amount = `@${BigInt(line.amount.slice(1)) + 1n}`;
    tampered.postings[0].amounts[1].amount = `@${BigInt(tampered.postings[0].amounts[1].amount.slice(1)) - 1n}`;
    const tamperedPath = join(dir, "tampered.json");
    writeFileSync(tamperedPath, JSON.stringify(tampered));
    const dry = ok(foga(RPC, ["ledger", "review", "--journal", tamperedPath, "--period", "1", "--dry-run", "--config", E.configPath], { FOGA_OPERATOR_KEY: E.operator.privateKey }), "ledger review tampered (dry run)").output;
    assert.equal(dry.conclusion, "inconsistent", "a journal that does not rebuild the close is found inconsistent");
    const self = foga(RPC, ["ledger", "review", "--journal", journalPath, "--period", "1", "--config", base.configPath], { FOGA_OPERATOR_KEY: base.keys.operator.privateKey });
    assert.notEqual(self.code, 0, "a cell does not review its own close");
    assert.match(self.stdout, /its own close/);

    // --- an old cell: born under FOGA-Cell-v3 on a world file without the three covenants of 3.0
    const O = birth("O", new Wallet(keys["owner.C"]), new Wallet(keys["operator.C"]), new Wallet(keys.G), THREE);
    const v3 = k.asf.specificationCommitment(fogaCellSpecification(3));
    {
      const node = await Node.open({ configPath: O.configPath, rpc: RPC, keys: { owner: O.owner.privateKey }, allowUnborn: true, log: () => {} });
      try {
        const nk = node.kernel;
        const salt = keccakJcs({ spec: FOGA_CELL_SPEC_SALT_NAME, publisher: O.owner.address.toLowerCase() });
        const reg = await nk.call("spec.O.register", ROLE.owner, nk.asf.specRegistryAddress, nk.asf.specs().interface, "registerSpecification", [salt, nk.asf.specificationCommitment(fogaCellSpecification(1)).contentHash, nk.asf.specificationCommitment(fogaCellSpecification(1)).locator, []]);
        const specId = nk.asf.specIdFromReceipt(reg.receipt);
        for (const v of [2, 3] as const) {
          const c = nk.asf.specificationCommitment(fogaCellSpecification(v));
          await nk.call(`spec.O.publish${v}`, ROLE.owner, nk.asf.specRegistryAddress, nk.asf.specs().interface, "publishVersion", [specId, c.contentHash, c.locator, []]);
        }
        const cfg = JSON.parse(readFileSync(O.configPath, "utf8"));
        cfg.identity.safety = { specId, version: 3, contentHash: v3.contentHash };
        writeFileSync(O.configPath, JSON.stringify(cfg, null, 2));
      } finally {
        node.close();
      }
    }
    const bornO = ok(foga(RPC, ["cell", "init", "--config", O.configPath], { FOGA_OWNER_KEY: O.owner.privateKey }), "cell init O");
    assert.equal(bornO.ledger, null, "no ERC-8548 registry in its world file: no books at birth");
    const noBooks = ok(foga(RPC, ["ledger", "status", "--config", O.configPath]), "ledger status O").output;
    assert.equal(noBooks.available, false);
    // 3.0.1: a one-key cell on a revision-2 account opens its stream through the account as its operator, so the opening
    // is among the owner's pairs through execute; and an opening that failed before it was broadcast (the account
    // refusing it at the dry run, as on such a cell under 3.0.0) is followed by a new attempt, not by the old refusal
    assert.ok(ownerExecuteScope(k).names.includes("8548/ATBRegistry.openStream"), "the stream's opening is an owner pair through execute");
    {
      const cfgO = JSON.parse(readFileSync(O.configPath, "utf8"));
      const node = await Node.open({ configPath: O.configPath, rpc: RPC, keys: {}, log: () => {} });
      try {
        const failed = derivedJobId("ledger-open", { account: getAddress(cfgO.identity.account), unitId: cfgO.identity.unitId ?? null });
        node.store.createJob({ id: failed, kind: "admin", inputHash: "0x00", input: {} });
        node.store.updateJob(failed, { addOperation: `job:${failed}:scope` });
        node.store.updateJob(failed, { status: "failed", error: "operation job:ledger-open:…:open would revert: OperatorNotAllowed(…)" });
      } finally {
        node.close();
      }
    }
    const ext = ok(foga(RPC, ["cell", "extend", "--covenants", "8548,8536,8537", "--config", O.configPath, "--from", base.worldPath], { FOGA_OWNER_KEY: O.owner.privateKey }), "extend 8548,8536,8537");
    assert.ok(ext["8548"].opened.streamId, "the books are opened by the account");
    assert.notEqual(ext["8548"].opened.jobId, derivedJobId("ledger-open", { account: getAddress(JSON.parse(readFileSync(O.configPath, "utf8")).identity.account), unitId: JSON.parse(readFileSync(O.configPath, "utf8")).identity.unitId ?? null }), "a new attempt after the failed one, under its own job");
    assert.ok(ext["8548"].opened.scopeOpened.length === 0 || ext["8548"].opened.scopeOpened.includes("8548/ATBRegistry.closePeriod"), "the ledger pairs opened with it when missing");
    assert.ok(ext["8536"].scope.added?.includes("8536/RecruitmentRegistry.assent") || ext["8536"].scope.complete, "the recruitment-member pairs");
    assert.ok(ext["8537"].scope.added?.includes("8537/AgentCoevolutionRegistry.submitCandidate") || ext["8537"].scope.complete, "the coevolution pairs");
    const again = ok(foga(RPC, ["cell", "extend", "--covenants", "8548,8536,8537", "--config", O.configPath, "--from", base.worldPath], { FOGA_OWNER_KEY: O.owner.privateKey }), "extend again");
    assert.ok(again["8548"].opened.complete, `the second run sends nothing for the books: ${JSON.stringify(again["8548"].opened).slice(0, 600)}`);
    assert.ok(again["8536"].scope.complete && again["8537"].scope.complete, "nor for the scopes");
    const adopted = ok(foga(RPC, ["cell", "adopt", "--config", O.configPath], { FOGA_OWNER_KEY: O.owner.privateKey }), "cell adopt").output;
    assert.equal(adopted.version, 6, "FOGA-Cell-v6 adopted as a runtime-enforced binding");
    const spec = ok(foga(RPC, ["cell", "spec", "--config", O.configPath]), "cell spec").output;
    assert.equal(spec.operatesUnder, 6);
    assert.equal(spec.account.version, 3, "the account keeps enforcing the version its requirement names");
    // the manifest follows (D18): the books and FOGA-Cell-v6 are what it describes now, committed again by the node
    const before = ok(foga(RPC, ["accf", "status", "--as-json", "--config", O.configPath]), "accf status O").output;
    assert.equal(before.manifest.inStep, false, "the books and the adoption changed what the manifest describes");
    assert.ok(before.manifest.changed.includes("protocol") && before.manifest.changed.includes("economic"), `the protocol and economic entries changed: ${before.manifest.changed.join(", ")}`);
    const ticked = ok(foga(RPC, ["node", "tick", "--config", O.configPath], { FOGA_OPERATOR_KEY: O.operator.privateKey }), "node tick O");
    assert.ok(ticked, "the node ticks");
    const after = ok(foga(RPC, ["accf", "status", "--as-json", "--config", O.configPath]), "accf status O after").output;
    assert.equal(after.manifest.inStep, true, `the watcher committed the manifest again: ${JSON.stringify(after.manifest)}`);
    const manifestO = JSON.parse(readFileSync(join(O.dir, "completeness", "manifest.json"), "utf8"));
    assert.ok(manifestO.entries.protocol.bindings.some((b: { standard: string }) => b.standard === "ERC-8548"), "ERC-8548 listed");
    assert.equal(manifestO.entries.protocol.specification.adopted.version, 6, "FOGA-Cell-v6 named as the adopted binding");
  } finally {
    plain.destroy();
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
