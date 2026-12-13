import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { anvilPath, foga, startAnvil } from "./helpers/anvil-cell.js";

/**
 * A world written by an earlier build is extended in place (2.0.0, docs/world.md "Extending a world in place"):
 * `foga world deploy --resume` on its file deploys the plan steps the file lacks and changes nothing the file holds —
 * the worldId (which keys every cell's store), the addresses, the wiring, the flows, the steps already recorded. A
 * second resume adds nothing. A world file of a public chain is never written over without --resume.
 */
const PORT = 8601;
const RPC = `http://127.0.0.1:${PORT}`;
const FIVE = /^(8501|8506|8507|8523|8525)\//;

test("world deploy --resume extends an older world file in place and keeps everything it held", { timeout: 600_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-world-extend-"));
  try {
    const worldPath = join(dir, "world.json");
    const deployed = foga(RPC, ["world", "deploy", "--world", "worlds/local.json", "--rpc", RPC, "--out", worldPath]);
    assert.equal(deployed.code, 0, `world deploy failed:\n${deployed.stderr.slice(-1500)}`);
    const full = JSON.parse(readFileSync(worldPath, "utf8"));
    const fiveIds = Object.keys(full.contracts).filter((id) => FIVE.test(id));
    assert.equal(fiveIds.length, 18, "the five covenants of 2.0.0 are seventeen contracts, and FOGA's ERC-8507 evaluator of 2.0.3 one more");

    // the file as a 1.0.x build left it: the five covenants absent, everything else as deployed
    const older = JSON.parse(JSON.stringify(full));
    for (const id of fiveIds) delete older.contracts[id];
    older.steps = older.steps.filter((s: { id: string }) => !FIVE.test(s.id));
    older.notes = older.notes.filter((n: string) => !/extended in place/.test(n));
    writeFileSync(worldPath, JSON.stringify(older, null, 2));
    assert.equal(Object.keys(older.contracts).length, Object.keys(full.contracts).length - 18);

    const extended = foga(RPC, ["world", "deploy", "--world", "worlds/local.json", "--rpc", RPC, "--out", worldPath, "--resume"]);
    assert.equal(extended.code, 0, `world deploy --resume failed:\n${extended.stderr.slice(-1500)}`);
    assert.match(extended.stdout + extended.stderr, /18 plan step\(s\) the file lacks/);
    const after = JSON.parse(readFileSync(worldPath, "utf8"));
    assert.equal(after.worldId, older.worldId, "the worldId is kept");
    assert.equal(after.batch, older.batch, "the batch is kept");
    for (const [id, c] of Object.entries(older.contracts)) assert.deepEqual(after.contracts[id], c, `${id} unchanged`);
    assert.deepEqual(Object.keys(after.contracts).filter((id) => FIVE.test(id)).sort(), fiveIds.sort(), "the eighteen are added");
    for (const id of fiveIds) assert.notEqual(after.contracts[id].address, full.contracts[id].address, `${id} is a new deployment, not the stripped address`);
    assert.deepEqual(after.wiring, older.wiring, "the wiring is kept");
    assert.deepEqual(after.flows, older.flows, "the flows are kept");
    assert.deepEqual(after.steps.slice(0, older.steps.length), older.steps, "the recorded steps are kept, in order");
    assert.equal(after.steps.length, older.steps.length + 18);
    assert.equal(after.contracts["8523/ACCFUnitRegistry"].libraries?.ACCFManifestLib, after.contracts["8523/ACCFManifestLib"].address, "the unit registry links the libraries this run deployed");
    assert.match(after.notes[after.notes.length - 1], /^extended in place on .* by foga .*: 8501\/GEOFRegistry, .*8525\/FHEIFGrantAuthorizer added; nothing that was in the file changed$/);

    // the doctor sees one world, every layer-1..4 verdict a pass
    const doctor = foga(RPC, ["doctor", "--world", worldPath, "--rpc", RPC, "--out", join(dir, "doctor.json")]);
    assert.equal(doctor.code, 0, `doctor failed:\n${doctor.stderr.slice(-1500)}`);
    const report = JSON.parse(readFileSync(join(dir, "doctor.json"), "utf8"));
    assert.equal(report.summary.Fail, 0, `doctor failures: ${JSON.stringify(report.results.filter((r: { verdict: string }) => r.verdict === "Fail"))}`);
    for (const id of fiveIds) assert.equal(report.perContract[id].layer3, "Pass", `${id} runtime identity`);

    // a second resume finds nothing to add and writes nothing new
    const again = foga(RPC, ["world", "deploy", "--world", "worlds/local.json", "--rpc", RPC, "--out", worldPath, "--resume"]);
    assert.equal(again.code, 0, again.stderr.slice(-1500));
    assert.doesNotMatch(again.stdout + again.stderr, /the file lacks/);
    const twice = JSON.parse(readFileSync(worldPath, "utf8"));
    assert.deepEqual(twice.contracts, after.contracts);
    assert.deepEqual(twice.steps, after.steps);
    assert.deepEqual(twice.notes, after.notes);

    // a world of 2.0.0-2.0.2 (the five covenants, not FOGA's evaluator): one step added, nothing else touched
    const v202 = JSON.parse(JSON.stringify(twice));
    delete v202.contracts["8507/FogaIdentityEvaluator"];
    v202.steps = v202.steps.filter((s: { id: string }) => s.id !== "8507/FogaIdentityEvaluator");
    writeFileSync(worldPath, JSON.stringify(v202, null, 2));
    const one = foga(RPC, ["world", "deploy", "--world", "worlds/local.json", "--rpc", RPC, "--out", worldPath, "--resume"]);
    assert.equal(one.code, 0, one.stderr.slice(-1500));
    assert.match(one.stdout + one.stderr, /1 plan step\(s\) the file lacks \(8507\/FogaIdentityEvaluator\)/);
    const withEvaluator = JSON.parse(readFileSync(worldPath, "utf8"));
    for (const [id, c] of Object.entries(v202.contracts)) assert.deepEqual(withEvaluator.contracts[id], c, `${id} unchanged`);
    assert.equal(String(withEvaluator.contracts["8507/FogaIdentityEvaluator"].args[0]).toLowerCase(), withEvaluator.contracts.identity8004.address.toLowerCase(), "the evaluator reads the world's identity registry");

    // an attach-mode world (the public-chain shape): the entries the config gained since the file was written are attached,
    // what the config leaves to the plan is deployed, a library whose registry is attached is skipped
    const attachCfg = JSON.parse(readFileSync("worlds/local.json", "utf8"));
    attachCfg.name = "attached";
    attachCfg.mode = "attach";
    attachCfg.identity8004 = { mode: "address", address: full.contracts.identity8004.address, note: "the stub of the deployed world, attached" };
    attachCfg.contracts = {};
    for (const [id, c] of Object.entries(full.contracts) as [string, any][]) {
      if (id === "identity8004" || id === "8507/AAFBoundAnchorRelation" || id === "8523/ACCFManifestLib" || id === "8523/ACCFGrantLib") continue;
      attachCfg.contracts[id] = { address: c.address, bundleKey: c.bundleKey, note: "attached from the deployed world" };
    }
    attachCfg.flows = full.flows;
    const attachCfgPath = join(dir, "attached.config.json");
    writeFileSync(attachCfgPath, JSON.stringify(attachCfg, null, 2));
    const attachedPath = join(dir, "attached.world.json");
    const authored = foga(RPC, ["world", "attach", "--world", attachCfgPath, "--out", attachedPath]);
    assert.equal(authored.code, 0, authored.stderr.slice(-1500));
    const olderAttached = JSON.parse(readFileSync(attachedPath, "utf8"));
    for (const id of Object.keys(olderAttached.contracts)) if (FIVE.test(id)) delete olderAttached.contracts[id];
    olderAttached.steps = olderAttached.steps.filter((s: { id: string }) => !FIVE.test(s.id));
    writeFileSync(attachedPath, JSON.stringify(olderAttached, null, 2));
    const extendedAttached = foga(RPC, ["world", "deploy", "--world", attachCfgPath, "--rpc", RPC, "--out", attachedPath, "--resume"]);
    assert.equal(extendedAttached.code, 0, `attach-mode resume failed:\n${extendedAttached.stderr.slice(-1500)}`);
    const afterAttached = JSON.parse(readFileSync(attachedPath, "utf8"));
    assert.equal(afterAttached.worldId, olderAttached.worldId);
    for (const [id, c] of Object.entries(olderAttached.contracts)) assert.deepEqual(afterAttached.contracts[id], c, `${id} unchanged`);
    const newSteps = afterAttached.steps.slice(olderAttached.steps.length);
    assert.deepEqual(newSteps.filter((s: { status: string }) => s.status === "attached").map((s: { id: string }) => s.id).sort(), fiveIds.filter((id) => !/ACCFManifestLib|ACCFGrantLib|AAFBoundAnchorRelation/.test(id)).sort(), "the fourteen the config lists are attached, not deployed");
    assert.deepEqual(newSteps.filter((s: { status: string }) => s.status === "deployed").map((s: { id: string }) => s.id), ["8507/AAFBoundAnchorRelation"], "the one the config leaves to the plan is deployed");
    assert.deepEqual(
      newSteps.filter((s: { status: string }) => s.status === "skipped").map((s: { id: string; note?: string }) => [s.id, s.note]),
      [
        ["8523/ACCFManifestLib", "8523/ACCFUnitRegistry is attached: its libraries were linked upstream"],
        ["8523/ACCFGrantLib", "8523/ACCFUnitRegistry is attached: its libraries were linked upstream"],
        ["8004/upgradeReputation", "Reputation Registry attached: upgraded and initialized upstream"],
        ["8489/setParticipationRegistry", "channel registry attached: wired upstream"],
        ["8444/registerKinds", "ARD registry attached: the kinds were registered upstream"],
      ],
      "the libraries are skipped, and the wiring an authored file never records is recorded as wired upstream — each once",
    );
    for (const id of fiveIds) if (!/ACCFManifestLib|ACCFGrantLib|AAFBoundAnchorRelation/.test(id)) assert.equal(afterAttached.contracts[id].address, full.contracts[id].address, `${id} is the attached instance`);
    assert.notEqual(afterAttached.contracts["8507/AAFBoundAnchorRelation"].address, full.contracts["8507/AAFBoundAnchorRelation"].address);
    assert.ok(!afterAttached.contracts["8523/ACCFManifestLib"], "no library deployed for an attached registry");
    const attachedAgain = foga(RPC, ["world", "deploy", "--world", attachCfgPath, "--rpc", RPC, "--out", attachedPath, "--resume"]);
    assert.equal(attachedAgain.code, 0, attachedAgain.stderr.slice(-1500));
    assert.deepEqual(JSON.parse(readFileSync(attachedPath, "utf8")).steps, afterAttached.steps, "a second attach-mode resume records nothing new");
    const attachedDoctor = foga(RPC, ["doctor", "--world", attachedPath, "--rpc", RPC, "--out", join(dir, "attached.doctor.json")]);
    assert.equal(attachedDoctor.code, 0, attachedDoctor.stderr.slice(-1500));
    assert.equal(JSON.parse(readFileSync(join(dir, "attached.doctor.json"), "utf8")).summary.Fail, 0);

    // a world file of a public chain is not written over: the same chain under another network name stands in for one
    const cfg = JSON.parse(readFileSync("worlds/local.json", "utf8"));
    cfg.network = "rehearsal";
    cfg.name = "rehearsal";
    const cfgPath = join(dir, "rehearsal.json");
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
    const publicPath = join(dir, "rehearsal.world.json");
    const first = foga(RPC, ["world", "deploy", "--world", cfgPath, "--rpc", RPC, "--out", publicPath]);
    assert.equal(first.code, 0, first.stderr.slice(-1500));
    const refused = foga(RPC, ["world", "deploy", "--world", cfgPath, "--rpc", RPC, "--out", publicPath]);
    assert.notEqual(refused.code, 0, "a second plain deploy over a public chain's world file is refused");
    assert.match(refused.stdout + refused.stderr, /exists: a world file of a public chain is extended in place with --resume/);
    assert.equal(JSON.parse(readFileSync(publicPath, "utf8")).worldId, JSON.parse(readFileSync(publicPath, "utf8")).worldId);
    const resumed = foga(RPC, ["world", "deploy", "--world", cfgPath, "--rpc", RPC, "--out", publicPath, "--resume"]);
    assert.equal(resumed.code, 0, resumed.stderr.slice(-1500));
    // and a file of another world is not taken for this one
    const other = foga(RPC, ["world", "deploy", "--world", cfgPath, "--rpc", RPC, "--out", worldPath, "--resume"]);
    assert.notEqual(other.code, 0);
    assert.match(other.stdout + other.stderr, /cannot resume .*: it is the world local of anvil, the config is rehearsal of rehearsal/);
  } finally {
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
