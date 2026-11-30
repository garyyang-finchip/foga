import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JsonRpcProvider, Wallet, parseEther } from "ethers";
import { ADMISSION_FACTS } from "../src/node/admission.js";
import { COMPLETENESS_FACTS } from "../src/node/completeness.js";
import { GEO_FACTS, type GeoFact } from "../src/node/geo.js";
import { Node } from "../src/node/node.js";
import { Watchers } from "../src/node/watchers.js";
import { defaultCatalog } from "../src/tools/index.js";
import { anvilKeys } from "../src/genesis/roles.js";
import { anvilPath, bornCell, foga, ok, startAnvil } from "./helpers/anvil-cell.js";

/**
 * ERC-8507 and ERC-8501 in place (docs/admission.md, docs/geo.md; the 5c acceptance "old policies are kept"): a cell born on
 * a world file without them has no admission, no gate and no record, and a node of this build changes nothing for it; its
 * owner brings it on with `foga cell extend`. A one-key cell without ERC-8523 either takes 8507, 8501 and 8523 in one run —
 * the admission and the first declaration before the unit's registration, so the unit is registered with a manifest that
 * lists both and no transition follows — and a second run sends nothing. A one-key cell that has its unit takes 8507 and
 * 8501, and its manifest is committed again so it lists both. A separated cell leaves the first declaration to its node's
 * watcher, which declares once the owner opened the discovery scope, and the manifest follows. A registration that
 * stopped before the node kept its unit (mined, but the run ended first) is recovered on the next run, never repeated.
 * Skipped without anvil.
 */
const PORT = 8642;
const RPC = `http://127.0.0.1:${PORT}`;

/** The five covenants of 2.0: a world file written before 2.0.0 has none of them. */
const TWO_ZERO = ["8501/", "8506/", "8507/", "8523/", "8525/"];

function setConfig(path: string, f: (cfg: any) => void): void {
  const cfg = JSON.parse(readFileSync(path, "utf8"));
  f(cfg);
  writeFileSync(path, JSON.stringify(cfg, null, 2));
}

test("ERC-8507 and ERC-8501 in place: at once with ERC-8523, after it, a separated cell, nothing sent twice", { timeout: 1_200_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-aaf-extend-"));
  const catalog = defaultCatalog();
  const plain = new JsonRpcProvider(RPC, undefined, { staticNetwork: true, cacheTimeout: -1 });
  try {
    // the full world (cell D, born on it, registered the world's identity criteria at its birth)
    const base = await bornCell(RPC, dir);
    const k = base.kernel;
    const full = JSON.parse(readFileSync(base.worldPath, "utf8"));
    const keys = anvilKeys();

    // a cell born on its own copy of the world file without some covenants, in its own directory
    const birth = (name: string, strip: string[], owner: Wallet, operator: Wallet, guardian: Wallet) => {
      const cdir = join(dir, name);
      mkdirSync(cdir);
      const w = structuredClone(full);
      for (const id of Object.keys(w.contracts)) if (strip.some((p) => id.startsWith(p))) delete w.contracts[id];
      const worldPath = join(cdir, "world.json");
      writeFileSync(worldPath, JSON.stringify(w, null, 2));
      const configPath = join(cdir, `${name}.json`);
      const created = foga(RPC, ["cell", "new", "--name", name, "--world", worldPath, "--store", join(cdir, `${name}.ops.sqlite`), "--owner", owner.address, "--operator", operator.address, "--guardian", guardian.address, "--out", configPath]);
      assert.equal(created.code, 0, `cell new ${name}: ${created.stderr.slice(-1000)}`);
      setConfig(configPath, (c) => (c.policy.budget.dailyGasWei = parseEther("1").toString()));
      const born = ok(foga(RPC, ["cell", "init", "--config", configPath], { FOGA_OWNER_KEY: owner.privateKey }), `cell init ${name}`);
      return { dir: cdir, configPath, born };
    };
    const extend = (configPath: string, covenants: string, key: Wallet) => ok(foga(RPC, ["cell", "extend", "--covenants", covenants, "--config", configPath, "--from", base.worldPath], { FOGA_OWNER_KEY: key.privateKey }), `extend ${covenants}`);
    const accf = (configPath: string) => ok(foga(RPC, ["accf", "status", "--config", configPath, "--as-json"]), "accf status").output;
    const manifestOf = (cdir: string) => readFileSync(join(cdir, "completeness", "manifest.json"), "utf8");
    const lists = (manifest: string, standard: string) => manifest.includes(`"standard":"${standard}"`) || manifest.includes(`"standard": "${standard}"`);

    // --- O: one key, born on a world file of 1.0 (none of the five); the build changes nothing for it
    const one = new Wallet(keys["owner.B"]);
    const O = birth("O", TWO_ZERO, one, one, one);
    assert.equal(O.born.admission, null, "no registry or guard in its world file: no admission at birth");
    assert.equal(O.born.geo, null, "no GEOF registry: no record at birth");
    assert.equal(O.born.completeness, null, "no ERC-8523 registries: no unit at birth");
    const check0 = ok(foga(RPC, ["admission", "check", "--demander", base.keys.W.address, "--config", O.configPath]), "admission check O").output;
    assert.equal(check0.gated, false, "no binding: no gate");
    assert.equal(check0.proceeds, true);
    {
      const node = await Node.open({ configPath: O.configPath, rpc: RPC, keys: { operator: one.privateKey }, log: () => {} });
      try {
        node.store.setFact(GEO_FACTS.watch, { checkedAt: 0, nextCheckAt: 0 });
        const tick = await new Watchers(node, catalog).tick();
        assert.equal(tick.geo.checked, false, `the watcher has nothing to declare on a world file without the registry: ${tick.geo.reason}`);
        assert.equal(node.store.getFact(ADMISSION_FACTS.setup) ?? null, null, "and no admission");
      } finally {
        node.close();
      }
    }

    // --- O takes the three at once: the admission and the declaration come before the unit's registration
    const extO = extend(O.configPath, "8507,8501,8523", one);
    assert.ok(extO["8507"].setup.bindingId, "the binding adopted");
    assert.equal(extO["8507"].setup.unidentified, "proceed", "the default rule");
    assert.ok(extO["8507"].status.binding.inStep);
    assert.ok(extO["8501"].declared?.declarationId, "a one-key cell declares in the same run");
    const unitO: string = extO["8523"].registration.unitId;
    assert.ok(unitO, "the unit registered");
    const aO = accf(O.configPath);
    assert.equal(aO.manifest.inStep, true, JSON.stringify(aO.manifest));
    assert.deepEqual(aO.history.map((h: any) => h.kind), ["registration"], "registered with both covenants in its manifest: no transition follows");
    const mO = manifestOf(O.dir);
    assert.ok(lists(mO, "ERC-8507") && lists(mO, "ERC-8501"), "the manifest the unit was registered with lists both");
    // a second run: everything is in place, nothing is sent
    const nonce = await plain.getTransactionCount(one.address);
    const againO = extend(O.configPath, "8507,8501,8523", one);
    assert.match(String(againO["8507"].setup.complete), /admission is in place/);
    assert.equal(againO["8501"].declared?.declarationId, extO["8501"].declared.declarationId, "the declaration made already");
    assert.match(String(againO["8523"].registration.complete), /setup is complete/);
    assert.equal(await plain.getTransactionCount(one.address), nonce, "the second extension sent nothing");
    await k.blockNumber();
    assert.equal((await k.completeness.transitionCount(unitO)), 1);
    // a registration that stopped before the node kept its unit (the registration mined, the run ended first — an
    // endpoint that showed the receipt late, for instance): the next run recovers the unit, never registers a second one
    {
      const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
      const db = new DatabaseSync(join(O.dir, "O.ops.sqlite"));
      db.prepare("DELETE FROM facts WHERE key IN ('accf.unit', 'accf.manifest', 'accf.profile', 'accf.policy.self')").run();
      db.close();
    }
    assert.equal(accf(O.configPath).unit, null, "the node no longer knows its unit");
    const nonce2 = await plain.getTransactionCount(one.address);
    const recoveredO = extend(O.configPath, "8523", one);
    assert.match(String(recoveredO["8523"].registration.complete), /recovered from an earlier registration/, JSON.stringify(recoveredO["8523"].registration));
    assert.equal(await plain.getTransactionCount(one.address), nonce2, "nothing sent: the unit and what its job established are read back");
    assert.equal(accf(O.configPath).unit.unitId, unitO, "the node knows its unit again");
    await k.blockNumber();
    assert.equal(await k.completeness.transitionCount(unitO), 1);
    // read back again with the cell changed since its registration (its budget): the manifest is committed again in the
    // same run, before the assessment — one upgrade transition, the statements it reached issued anew
    {
      const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
      const db = new DatabaseSync(join(O.dir, "O.ops.sqlite"));
      db.prepare("DELETE FROM facts WHERE key IN ('accf.unit', 'accf.manifest', 'accf.profile', 'accf.policy.self')").run();
      db.close();
    }
    setConfig(O.configPath, (c) => (c.policy.budget.dailyGasWei = parseEther("2").toString()));
    const movedO = extend(O.configPath, "8523", one);
    assert.match(String(movedO["8523"].registration.complete), /recovered from an earlier registration/);
    assert.ok(movedO["8523"].reconciled?.changed?.includes("economic"), JSON.stringify(movedO["8523"].reconciled));
    assert.ok(movedO["8523"].assessment?.issued?.length > 0, JSON.stringify(movedO["8523"].assessment).slice(0, 400));
    await k.blockNumber();
    assert.equal(await k.completeness.transitionCount(unitO), 2, "the registration and one upgrade");
    assert.equal(accf(O.configPath).manifest.inStep, true);
    const geoO = ok(foga(RPC, ["geo", "status", "--config", O.configPath, "--no-cited"]), "geo status O").output;
    assert.equal(geoO.current, true, geoO.reason);
    assert.equal(geoO.declared.version, 1);

    // --- C: one key, its unit since its birth (a world file with ERC-8523), then 8507 and 8501: the manifest follows
    const oneC = new Wallet(keys["owner.C"]);
    const C = birth("C", ["8501/", "8506/", "8507/", "8525/"], oneC, oneC, oneC);
    assert.ok(C.born.completeness, "registered at birth");
    assert.equal(C.born.admission, null);
    const unitC: string = (C.born.completeness as { unitId: string }).unitId;
    const before = accf(C.configPath);
    assert.equal(before.manifest.inStep, true);
    assert.ok(!lists(manifestOf(C.dir), "ERC-8507"), "the manifest names neither yet");
    const extC = extend(C.configPath, "8507,8501", oneC);
    assert.ok(extC["8507"].setup.bindingId);
    assert.ok(extC["8501"].declared?.declarationId);
    const aC = accf(C.configPath);
    assert.equal(aC.manifest.inStep, true, `the manifest committed again after each act: ${JSON.stringify(aC.manifest)}`);
    assert.ok(aC.history.length > before.history.length, "upgrade transitions follow the extension");
    const mC = manifestOf(C.dir);
    assert.ok(lists(mC, "ERC-8507") && lists(mC, "ERC-8501"), "the manifest lists both now");
    assert.ok(mC.includes('"discovery"'), "the discovery scope is in the control section");
    await k.blockNumber();
    assert.equal((await k.completeness.unitOf(unitC)).manifestVersion, aC.unit.manifestVersion);

    // --- S: separated keys, born on a world file of 1.0; the owner extends, the node's watcher makes the first declaration
    const ownerS = new Wallet(keys["operator.B"]);
    const operatorS = new Wallet(keys["operator.C"]);
    const S = birth("S", TWO_ZERO, ownerS, operatorS, base.keys.guardian);
    const extS = extend(S.configPath, "8507,8501,8523", ownerS);
    assert.ok(extS["8507"].setup.bindingId);
    assert.equal(extS["8501"].declared, null, "a separated cell leaves the declaration to its node");
    assert.ok(extS["8523"].registration.unitId);
    assert.ok(!lists(manifestOf(S.dir), "ERC-8501"), "nothing declared yet: not in the manifest");
    const node = await Node.open({ configPath: S.configPath, rpc: RPC, keys: { operator: operatorS.privateKey }, log: () => {} });
    try {
      const w = new Watchers(node, catalog);
      node.store.setFact(GEO_FACTS.watch, { checkedAt: 0, nextCheckAt: 0 });
      node.store.setFact(COMPLETENESS_FACTS.watch, { checkedAt: 0, nextCheckAt: 0 });
      const t1 = await w.tick();
      assert.equal(t1.geo.action, "declared", t1.geo.reason);
      const f = node.store.getFact<GeoFact>(GEO_FACTS.object)!;
      assert.equal(f.version, 1);
      assert.ok(lists(manifestOf(S.dir), "ERC-8501"), "the declaration is followed by the manifest committed again");
      node.store.setFact(GEO_FACTS.watch, { checkedAt: 0, nextCheckAt: 0 });
      const t2 = await w.tick();
      assert.equal(t2.geo.action, "skipped", "nothing changed since: nothing sent");
    } finally {
      node.close();
    }
    const aS = accf(S.configPath);
    assert.equal(aS.manifest.inStep, true, JSON.stringify(aS.manifest));
    plain.destroy();
  } finally {
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
