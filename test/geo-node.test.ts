import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getAddress, parseEther } from "ethers";
import { accountCanonicalSubject, contentHashOf, declarationIdOf, objectProblems, subjectIdOf } from "../src/core/geof.js";
import { createHttpServer } from "../src/http/server.js";
import { cellCard } from "../src/node/card.js";
import { GEO_FACTS, type GeoFact } from "../src/node/geo.js";
import { Node } from "../src/node/node.js";
import { preflight } from "../src/node/preflight.js";
import { Watchers } from "../src/node/watchers.js";
import { defaultCatalog, OPERATOR_CALLER, PUBLIC_CALLER } from "../src/tools/index.js";
import { anvilPath, bornCell, foga, ok, startAnvil, waitForHttp } from "./helpers/anvil-cell.js";

/**
 * ERC-8501 on anvil (docs/geo.md, the 5c acceptance for a node): a cell born on a world with the GEOF registry declares its
 * Object record at birth (the owner, through the account); each skill minted is followed by a new version superseding the
 * last (the operator, through the account); the record passes the object schema and its id is the subject's; a second
 * declaration of the same record is refused and nothing is sent (no hash cycle); the watcher declares when what the cell is
 * changes and does nothing otherwise; the versions are served by their content hashes; the card, the manifest and the
 * preflight say what the record says. Skipped without anvil.
 */
const PORT = 8632;
const RPC = `http://127.0.0.1:${PORT}`;
const HTTP = 8633;

test("ERC-8501: declared at birth, superseded by the skills, stable, the watcher, served versions, card, manifest, preflight", { timeout: 1_200_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-geo-"));
  const catalog = defaultCatalog();
  try {
    const cell = await bornCell(RPC, dir);
    const k = cell.kernel;
    assert.ok(k.geo.available, "the local world deploys the GEOF registry");

    // --- declared at birth, then a version per skill minted (the follow-up of skill_mint)
    const st = ok(foga(RPC, ["geo", "status", "--config", cell.configPath]), "geo status").output;
    assert.equal(st.available, true);
    assert.equal(st.current, true, st.reason);
    assert.equal(st.declared.version, 3, "birth, then two skills: three versions");
    const record = st.record;
    assert.deepEqual(objectProblems(record), [], "the record passes the object schema");
    assert.equal(record.canonicalSubject, accountCanonicalSubject(cell.chainId, cell.account));
    assert.equal(record.subjectId, subjectIdOf(record.canonicalSubject));
    assert.equal(record.kind, "agent");
    assert.equal(getAddress(record.provenance.declarant), cell.account, "the account declares itself");
    assert.equal(record.externalRecords.filter((r: any) => r.system === "erc-8338").length, 2, "the two skills offered");
    assert.equal(st.declared.contentHash, contentHashOf(record));
    assert.equal(st.declared.declarationId, declarationIdOf(0, cell.account, contentHashOf(record)));
    await k.blockNumber(); // the driver kernel reads at the head it last saw: advance it past the CLI's transactions
    const v3 = (await k.geo.declarationOf(st.declared.declarationId))!;
    assert.equal(getAddress(v3.declarant), cell.account);
    assert.equal(v3.kindName, "object");
    assert.equal(await k.geo.subjectOf(st.declared.declarationId), record.subjectId, "bound to the cell's subject");
    const v2 = (await k.geo.declarationOf(v3.supersedes))!;
    const v1 = (await k.geo.declarationOf(v2.supersedes))!;
    assert.ok(v2 && v1, "a chain of versions");
    assert.equal(v1.supersedes, "0x" + "00".repeat(32), "the birth's version supersedes nothing");
    assert.equal((await k.geo.objectIdsOf(record.subjectId)).length, 3, "three declarations bound to the subject");
    assert.deepEqual(st.cited, [], "declared, not cited: no process opened over it");

    // --- a second declaration of the same record: the same job (its content hash names it) — nothing is sent
    const again = ok(foga(RPC, ["geo", "declare", "--config", cell.configPath], { FOGA_OPERATOR_KEY: cell.keys.operator.privateKey }), "geo declare");
    assert.equal(again.output.declarationId, st.declared.declarationId, "the declaration made already");
    await k.blockNumber();
    assert.equal((await k.geo.objectIdsOf(record.subjectId)).length, 3, "no fourth declaration");

    // the day's gas budget of a fresh cell is spent by its birth's completeness transitions; the watcher's acts need room
    const cfg0 = JSON.parse(readFileSync(cell.configPath, "utf8"));
    cfg0.policy.budget.dailyGasWei = parseEther("0.2").toString();
    writeFileSync(cell.configPath, JSON.stringify(cfg0, null, 2));
    const node = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: cell.keys.operator.privateKey }, log: () => {} });
    try {
      const w = new Watchers(node, catalog);
      const tick = async () => {
        node.store.setFact(GEO_FACTS.watch, { checkedAt: 0, nextCheckAt: 0 });
        return (await w.tick()).geo;
      };
      const g1 = await tick();
      assert.equal(g1.action, "skipped", g1.reason);
      // what the cell is changes: a homepage; the watcher declares a new version superseding the last
      const cfg = JSON.parse(readFileSync(cell.configPath, "utf8"));
      cfg.presence.homepage = "https://cell-d.example";
      writeFileSync(cell.configPath, JSON.stringify(cfg, null, 2));
      node.config.presence.homepage = "https://cell-d.example";
      const g2 = await tick();
      assert.equal(g2.action, "declared", g2.reason);
      const f = node.store.getFact<GeoFact>(GEO_FACTS.object)!;
      assert.equal(f.version, 4);
      assert.equal(f.supersedes, st.declared.declarationId);
      const g3 = await tick();
      assert.equal(g3.action, "skipped", "nothing changed since: nothing sent");

      // --- the versions served by their content hashes; the record the declaration commits to
      const running = await createHttpServer({ node, catalog, version: "test", log: () => {} }).listen(`127.0.0.1:${HTTP}`);
      try {
        await waitForHttp(`${running.url}/healthz`);
        for (const hash of [f.contentHash, st.declared.contentHash]) {
          const r = await fetch(`${running.url}/documents/geo/objects/${hash}.json`);
          assert.equal(r.status, 200);
          assert.equal(contentHashOf(await r.json()), hash, "the version served is the one declared");
        }
        const cur = await (await fetch(`${running.url}/documents/geo/object.json`)).json();
        assert.equal(contentHashOf(cur), f.contentHash);
        assert.equal((await fetch(`${running.url}/documents/geo/../cell.json`)).status, 404);
        const pub = await catalog.invoke(node, "geo_status", {}, PUBLIC_CALLER);
        assert.ok(pub.ok, "the status is a public read");
      } finally {
        await running.close();
      }

      // --- the card, the manifest and the preflight
      const card = cellCard(node, { version: "test" });
      assert.equal(card.geo?.declarationId, f.declarationId);
      assert.equal(card.geo?.version, 4);
      const manifest = readFileSync(join(dir, "completeness", "manifest.json"), "utf8");
      assert.ok(manifest.includes('"standard":"ERC-8501"') || manifest.includes('"standard": "ERC-8501"'), "the manifest lists the covenant");
      assert.ok(manifest.includes('"discovery"'), "the operator's discovery scope is in the manifest's scope");
      const pf = await preflight(node, { executors: false, network: false });
      const rows = pf.rows.filter((r) => r.area === "discovery");
      assert.deepEqual(rows.map((r) => r.verdict), ["Pass", "Pass"], JSON.stringify(rows, null, 1));
      // stable: asked again, the act is the job made already, and the registry holds four versions, not five
      const declare = await catalog.invoke(node, "geo_declare", { jobId: "geo-declare-again" }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(declare.ok, false, "a fresh job finds the record held: refused");
      assert.match((declare as { reason: string }).reason, /holds the record already/);
      assert.equal((await node.kernel.geo.objectIdsOf(f.subjectId)).length, 4);
    } finally {
      node.close();
    }
  } finally {
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
