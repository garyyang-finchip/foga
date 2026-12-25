import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Wallet, getAddress, parseEther } from "ethers";
import { FOGA_CELL_SPEC_SALT_NAME, fogaCellSpecification } from "../src/core/asf.js";
import { keccakJcs } from "../src/core/canonical.js";
import { adviseCell } from "../src/node/advise.js";
import { cellCard } from "../src/node/card.js";
import { Node, ROLE } from "../src/node/node.js";
import { anvilKeys } from "../src/genesis/roles.js";
import { defaultCatalog, OPERATOR_CALLER, PUBLIC_CALLER } from "../src/tools/index.js";
import { anvilPath, bornCell, foga, ok, startAnvil } from "./helpers/anvil-cell.js";

/**
 * The current specification for cells that run (2.1.0's 5e acceptance "the two configurations of an old account, upgraded
 * and restarted", carried to FOGA-Cell-v4 in 3.0.0, to FOGA-Cell-v5 in 3.2.0 and to FOGA-Cell-v6 in 4.0.0): a one-key cell and a cell with its roles separated, each born under
 * version 2 on a world file of 1.0 (none of the five covenants of 2.0, none of the three of 3.0), as every cell born from
 * 1.0.0 to 2.0.5 on such a world was. A node of this build runs them as before — version 2, no record, no admission, no
 * books — and its advice lists the three steps. Each takes the eight covenants in place (`foga cell extend --covenants
 * 8523,8507,8501,8506,8525,8548,8536,8537,8568,8584 --from <the world>`), adopts version 6 as a runtime-enforced binding (`foga cell
 * adopt`), and comes back up under version 6: the account's requirement and its verdict unchanged, nothing presented to
 * it, the advice gone, the card saying the facts apart. A second adoption is refused. Skipped without anvil.
 */
const PORT = 8662;
const RPC = `http://127.0.0.1:${PORT}`;
const TWO_ZERO = ["8501/", "8506/", "8507/", "8523/", "8525/", "8536/", "8537/", "8548/", "8568/", "8584/"];

test("FOGA-Cell-v6 in place: a one-key and a separated cell born under version 2 extend, adopt and restart", { timeout: 1_500_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-v3-"));
  const catalog = defaultCatalog();
  try {
    const base = await bornCell(RPC, dir);
    const k = base.kernel;
    const full = JSON.parse(readFileSync(base.worldPath, "utf8"));
    const keys = anvilKeys();
    const v2 = k.asf.specificationCommitment(fogaCellSpecification(2));

    // an old cell: its world file has none of the five, its configuration names version 2 of its owner's specification
    const birth = async (name: string, owner: Wallet, operator: Wallet, guardian: Wallet) => {
      const cdir = join(dir, name);
      mkdirSync(cdir);
      const w = structuredClone(full);
      for (const id of Object.keys(w.contracts)) if (TWO_ZERO.some((p) => id.startsWith(p))) delete w.contracts[id];
      const worldPath = join(cdir, "world.json");
      writeFileSync(worldPath, JSON.stringify(w, null, 2));
      const configPath = join(cdir, `${name}.json`);
      assert.equal(foga(RPC, ["cell", "new", "--name", name, "--world", worldPath, "--store", join(cdir, `${name}.ops.sqlite`), "--owner", owner.address, "--operator", operator.address, "--guardian", guardian.address, "--out", configPath]).code, 0);
      // the owner's specification: version 1 registered and version 2 published, as a 1.0.0-2.0.5 birth left it
      const cfg = JSON.parse(readFileSync(configPath, "utf8"));
      cfg.policy.budget.dailyGasWei = parseEther("1").toString();
      writeFileSync(configPath, JSON.stringify(cfg, null, 2));
      return { dir: cdir, configPath, owner, operator };
    };
    const one = new Wallet(keys["owner.B"]);
    const O = await birth("O", one, one, one);
    const S = await birth("S", new Wallet(keys["owner.C"]), new Wallet(keys["operator.C"]), new Wallet(keys.G));

    for (const cell of [O, S]) {
      // the owner registers version 1 and publishes version 2 (what a 1.0.0-2.0.5 birth did), then the birth binds version 2
      const specIdOfOwner = await (async () => {
        const node = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { owner: cell.owner.privateKey }, allowUnborn: true, log: () => {} });
        try {
          const nk = node.kernel;
          const v1 = nk.asf.specificationCommitment(fogaCellSpecification(1));
          const salt = keccakJcs({ spec: FOGA_CELL_SPEC_SALT_NAME, publisher: cell.owner.address.toLowerCase() });
          const reg = await nk.call(`spec.${cell.owner.address}.register`, ROLE.owner, nk.asf.specRegistryAddress, nk.asf.specs().interface, "registerSpecification", [salt, v1.contentHash, v1.locator, []]);
          const specId = nk.asf.specIdFromReceipt(reg.receipt);
          await nk.call(`spec.${cell.owner.address}.publish2`, ROLE.owner, nk.asf.specRegistryAddress, nk.asf.specs().interface, "publishVersion", [specId, v2.contentHash, v2.locator, []]);
          return specId;
        } finally {
          node.close();
        }
      })();
      const cfg = JSON.parse(readFileSync(cell.configPath, "utf8"));
      cfg.identity.safety = { specId: specIdOfOwner, version: 2, contentHash: v2.contentHash };
      writeFileSync(cell.configPath, JSON.stringify(cfg, null, 2));
      const born = ok(foga(RPC, ["cell", "init", "--config", cell.configPath], { FOGA_OWNER_KEY: cell.owner.privateKey }), `cell init ${cfg.name}`);
      assert.equal(born.completeness, null, "no ERC-8523 registries in its world file");
      assert.equal(born.confidential, null, "no ERC-8525 contracts in its world file");

      // --- a node of this build runs it as before, and advises the three steps
      const node = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: {}, log: () => {} });
      try {
        const req = await node.body.contract().requirement();
        assert.deepEqual(Array.from(req.clauses[0].versions, (v: bigint) => Number(v)), [2], "the account's requirement names version 2");
        const card = cellCard(node, { version: "test" });
        assert.equal(card.specification.operatesUnder, 2);
        assert.deepEqual(card.covenants.missing, ["ERC-8501", "ERC-8506", "ERC-8507", "ERC-8523", "ERC-8525", "ERC-8536", "ERC-8537", "ERC-8548", "ERC-8568", "ERC-8584"], "the world file lacks the ten of the program's base set");
        const advice = adviseCell(node).find((a) => a.id === "adopt-v6");
        assert.ok(advice, "the advice lists the three steps");
        assert.match(advice!.how, /foga cell extend --covenants 8523,8507,8501,8506,8525,8548,8536,8537,8568,8584 .*foga cell adopt .*foga cell docs publish/);
      } finally {
        node.close();
      }

      // --- the ten in place, then version 6 adopted; the node stopped meanwhile (nothing runs here)
      const ext = ok(foga(RPC, ["cell", "extend", "--covenants", "8523,8507,8501,8506,8525,8548,8536,8537,8568,8584", "--config", cell.configPath, "--from", base.worldPath], { FOGA_OWNER_KEY: cell.owner.privateKey }), `extend ${cfg.name}`);
      assert.ok(ext["8523"], "the unit registered");
      assert.ok(ext["8507"].setup?.bindingId, "the admission adopted");
      assert.ok(ext["8506"].issued?.seriesId, "the drill's series issued");
      assert.ok(ext["8525"].declared?.profileId ?? ext["8525"].declared?.complete, "the test-only profile declared");
      assert.ok(ext["8548"].opened?.streamId, "the books opened by the account");
      assert.ok(ext["8536"].scope && ext["8537"].scope, "the operator's part in recruitments and sessions opened");
      assert.ok(ext["8568"].scope && ext["8584"].scope, "the operator's part in the entropy registries and the resolver opened");
      assert.ok(ext["8584"].published?.notPublished, `no public URL: the entry is not published, and the extension says so: ${JSON.stringify(ext["8584"].published)}`);
      const adopted = ok(foga(RPC, ["cell", "adopt", "--config", cell.configPath], { FOGA_OWNER_KEY: cell.owner.privateKey }), `adopt ${cfg.name}`).output;
      assert.equal(adopted.version, 6);
      assert.equal(adopted.published, true, "the owner's specification lacked versions 3 to 6: published first");
      assert.deepEqual(adopted.enforcement, ["runtime"]);

      // --- restarted: version 6, the account's requirement and verdict unchanged, nothing presented, the advice gone
      const after = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: {}, log: () => {} });
      try {
        await k.blockNumber();
        const req = await after.body.contract().requirement();
        assert.deepEqual(Array.from(req.clauses[0].versions, (v: bigint) => Number(v)), [2], "the account still names version 2");
        assert.equal((await after.body.status()).verdictName, "Satisfied", "nothing stopped");
        const presented: string[] = Array.from(await after.body.contract().presentedBindings(), (x: string) => String(x).toLowerCase());
        assert.deepEqual(presented, [String(JSON.parse(readFileSync(cell.configPath, "utf8")).identity.bindingId).toLowerCase()], "the account presents its version-2 binding alone");
        const card = cellCard(after, { version: "test" });
        assert.equal(card.specification.operatesUnder, 6);
        assert.match(card.facts.specification, /^FOGA-Cell-v6 adopted by the runtime .*the account enforces v2/);
        assert.match(card.facts.books, /^stream \d+ /, "the books in the card");
        assert.match(card.facts.integration, /judged by its genesis/);
        assert.ok(card.confidential?.profileId && card.inference?.series.length && card.admission?.bindingId, "the rows of the covenants of 2.0");
        assert.deepEqual(card.covenants.missing, [], "the world file carries the base set now");
        assert.equal(adviseCell(after).find((a) => a.id === "adopt-v6"), undefined, "no advice to adopt");
        const st = await catalog.invoke(after, "spec_status", {}, PUBLIC_CALLER);
        assert.equal((st as { output: any }).output.adopted.version, 6);
        assert.equal(getAddress((await k.asf.bindingOf(adopted.bindingId)).adopter), getAddress(after.body.address), "adopted through the account");
      } finally {
        after.close();
      }
      // the same command again answers what its job did; another request is refused
      const same = ok(foga(RPC, ["cell", "adopt", "--config", cell.configPath], { FOGA_OWNER_KEY: cell.owner.privateKey }), "the same adoption again").output;
      assert.equal(same.bindingId, adopted.bindingId, "the same request answers what it did, sending nothing");
      const node2 = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { owner: cell.owner.privateKey }, log: () => {} });
      try {
        const again = await catalog.invoke(node2, "spec_adopt", { jobId: "spec-adopt-again" }, OPERATOR_CALLER, { mode: "act" });
        assert.equal(again.ok, false, "a second adoption is refused");
        assert.match((again as { reason: string }).reason, /adopted already/);
      } finally {
        node2.close();
      }
    }
  } finally {
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
