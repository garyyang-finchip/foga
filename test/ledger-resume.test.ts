import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JsonRpcProvider, Wallet, parseEther } from "ethers";
import { FOGA_POLICY_ID, FOGA_POLICY_V1, FOGA_POLICY_V1_ID, FOGA_POLICY_V2_ID, resolveCellJournal } from "../src/core/ledger.js";
import { LEDGER_FACTS, closesOf, latestCloseReference, openInput, openPlan, planOfFixed, streamFact, type FixedOpening } from "../src/node/ledger.js";
import { Node } from "../src/node/node.js";
import { defaultCatalog, OPERATOR_CALLER } from "../src/tools/index.js";
import { hashInput } from "../src/tools/catalog.js";
import { derivedJobId } from "../src/tools/common.js";
import { anvilKeys } from "../src/genesis/roles.js";
import { anvilPath, bornCell, foga, ok, startAnvil } from "./helpers/anvil-cell.js";

/**
 * ERC-8548 across releases (3.1.1, docs/ledger.md): the opening of a cell's books is fixed in the store the first time it
 * is planned, and a release that resumes an opening an earlier release fixed sends it under the policy it was planned
 * with. Two ways a node can stop in the middle: (1) the earlier release sent the opening and it was confirmed, but the
 * node stopped before it recorded the stream — this release resumes the job, sends nothing again and records the stream
 * with the policy it names on chain; (2) the earlier release fixed the opening and stopped before anything was broadcast —
 * this release sends it under the fixed policy, so the stream, its record and its descriptor agree. A record that names
 * another policy than the chain (what 3.1.0 wrote when it resumed case 1) is corrected before the next close, and every
 * close is resolved by the rules of the stream's own policy. Skipped without anvil.
 */
const PORT = 8681;
const RPC = `http://127.0.0.1:${PORT}`;

/** An opening as 3.0.x fixed it: the descriptor names 3.0.x's policy, and the fixed opening carries no policy of its own. */
async function openingOf30x(node: Node): Promise<FixedOpening> {
  const fresh = await openPlan(node);
  assert.equal(fresh.refusal, null, fresh.refusal ?? "");
  assert.equal(fresh.policyId, FOGA_POLICY_ID, "a new plan is made under the current policy");
  return {
    openedFrom: fresh.openedFrom,
    periodSeconds: fresh.periodSeconds,
    unit: { unitRegistry: fresh.unit!.unitRegistry, unitId: fresh.unit!.unitId.toString(), unitVersion: fresh.unit!.unitVersion, boundaryHash: fresh.unit!.boundaryHash },
    descriptor: { ...fresh.descriptor!, policy: FOGA_POLICY_V1.id, policyId: FOGA_POLICY_V1_ID },
    authorization: fresh.authorization!,
  };
}

test("ERC-8548 across releases: an opening fixed by an earlier release is resumed under its own policy and recorded as the chain has it; a stale record is corrected before a close", { timeout: 1_200_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-ledger-resume-"));
  const catalog = defaultCatalog();
  const plain = new JsonRpcProvider(RPC, undefined, { staticNetwork: true, cacheTimeout: -1 });
  try {
    // two cells born without books (ledger.auto false): their openings are what this test drives
    const base = await bornCell(RPC, dir, "D", (cfg) => {
      cfg.ledger = { auto: false, periodSeconds: 600 };
      cfg.policy.budget.dailyGasWei = parseEther("1").toString();
    });
    const keys = anvilKeys();
    const edir = join(dir, "E");
    mkdirSync(edir);
    const E = { configPath: join(edir, "E.json"), owner: new Wallet(keys["owner.B"]), operator: new Wallet(keys["operator.B"]) };
    assert.equal(foga(RPC, ["cell", "new", "--name", "E", "--world", base.worldPath, "--store", join(edir, "E.ops.sqlite"), "--owner", E.owner.address, "--operator", E.operator.address, "--guardian", new Wallet(keys.G).address, "--out", E.configPath]).code, 0);
    const ecfg = JSON.parse(readFileSync(E.configPath, "utf8"));
    ecfg.ledger = { auto: false, periodSeconds: 600 };
    ecfg.policy.budget.dailyGasWei = parseEther("1").toString();
    writeFileSync(E.configPath, JSON.stringify(ecfg, null, 2));
    ok(foga(RPC, ["cell", "init", "--config", E.configPath], { FOGA_OWNER_KEY: E.owner.privateKey }), "cell init E");

    // --- (1) D: the earlier release's opening confirmed on chain, the node stopped before it recorded the stream
    {
      const node = await Node.open({ configPath: base.configPath, rpc: RPC, keys: { owner: base.keys.owner.privateKey, operator: base.keys.operator.privateKey }, log: () => {} });
      try {
        assert.equal(streamFact(node), null, "D was born without books");
        const fixed = await openingOf30x(node);
        node.store.setFact("ledger.opening", fixed);
        const asFixed = planOfFixed(fixed);
        assert.equal(asFixed.policyId, FOGA_POLICY_V1_ID, "a fixed opening keeps the policy it was planned with, as its descriptor says");
        // what the earlier release had done when it stopped: the job created and running, its opening sent under the job's
        // operation key and confirmed, the stream not yet recorded
        const jobId = derivedJobId("ledger-open", { account: node.body.address, unitId: node.config.identity.unitId ?? null });
        node.store.createJob({ id: jobId, kind: "admin", caller: OPERATOR_CALLER.id, cell: node.cell?.address, inputHash: hashInput({}), input: { ledgerOpen: node.body.address, unitId: node.config.identity.unitId ?? null } });
        node.store.updateJob(jobId, { status: "running" });
        const uris = openInput(node, asFixed);
        await node.body.execute(`job:${jobId}:open`, node.kernel.books.registryAddress, node.kernel.books.encodeOpenStream(uris.input), { by: "owner" });
        // this release takes the job over: nothing is sent again, and the stream is recorded as the chain has it
        const sentBefore = await plain.getTransactionCount(base.keys.owner.address);
        const opened = await catalog.invoke(node, "ledger_open", {}, OPERATOR_CALLER, { mode: "act" });
        assert.ok(opened.ok, JSON.stringify(opened));
        assert.equal(await plain.getTransactionCount(base.keys.owner.address), sentBefore, "the resumed job sends nothing again");
        const s = streamFact(node)!;
        assert.equal((await node.kernel.books.stream(BigInt(s.streamId))).policyId, FOGA_POLICY_V1_ID, "the chain has the stream under 3.0.x's policy");
        assert.equal(s.policyId, FOGA_POLICY_V1_ID, "the record follows the chain, not the policy this release opens new streams under");

        // the first period closed: revision 0's rules, the journal in the form 3.0.x published
        await plain.send("evm_increaseTime", [700]);
        await plain.send("evm_mine", []);
        const closed = await catalog.invoke(node, "ledger_close", {}, OPERATOR_CALLER, { mode: "act" });
        assert.ok(closed.ok, JSON.stringify(closed));
        const journal = JSON.parse(readFileSync(join(base.dir, "ledger", "journal.json"), "utf8"));
        assert.equal(journal.stream.policy, undefined, "a 3.0.x journal names no policy");
        assert.equal(journal.kind, undefined);
        assert.equal(typeof journal.stream.streamId, "string");
        const close1 = closesOf(node)[0];
        assert.equal(await node.kernel.books.latestClose(BigInt(s.streamId), 1), close1.closeHash, "the registry keeps the close");
        assert.equal(resolveCellJournal(journal).closes[0].closeHash, close1.closeHash, "the published journal rebuilds it");
        assert.equal((latestCloseReference(node) as { revision: string }).revision, "agent-trial-balance 1c21fca", "cited with the revision its policy follows");

        // what 3.1.0 recorded when it resumed such an opening: its own policy. The record is corrected before the next close.
        node.store.setFact(LEDGER_FACTS.stream, { ...streamFact(node)!, policyId: FOGA_POLICY_V2_ID });
        await plain.send("evm_increaseTime", [700]);
        await plain.send("evm_mine", []);
        const closed2 = await catalog.invoke(node, "ledger_close", {}, OPERATOR_CALLER, { mode: "act" });
        assert.ok(closed2.ok, JSON.stringify(closed2));
        assert.equal(streamFact(node)!.policyId, FOGA_POLICY_V1_ID, "the record follows the chain again");
        assert.ok(node.store.journalEntries().some((e) => e.event === "ledger-policy-corrected"), "the correction is journaled");
        const journal2 = JSON.parse(readFileSync(join(base.dir, "ledger", "journal.json"), "utf8"));
        assert.equal(journal2.stream.policy, undefined, "still the journal of a 3.0.x stream");
        const rebuilt = resolveCellJournal(journal2);
        assert.deepEqual(rebuilt.violations, []);
        const kept = closesOf(node).sort((a, b) => a.period - b.period);
        assert.deepEqual(rebuilt.closes.map((c) => c.closeHash), kept.map((c) => c.closeHash), "both closes rebuild from the one journal");
        assert.equal(await node.kernel.books.latestClose(BigInt(s.streamId), 2), kept[1].closeHash);
      } finally {
        node.close();
      }
    }

    // --- (2) E: the earlier release fixed the opening and stopped before anything was broadcast
    {
      const node = await Node.open({ configPath: E.configPath, rpc: RPC, keys: { owner: E.owner.privateKey, operator: E.operator.privateKey }, log: () => {} });
      try {
        assert.equal(streamFact(node), null, "E was born without books");
        node.store.setFact("ledger.opening", await openingOf30x(node));
        const opened = await catalog.invoke(node, "ledger_open", {}, OPERATOR_CALLER, { mode: "act" });
        assert.ok(opened.ok, JSON.stringify(opened));
        const s = streamFact(node)!;
        const descriptor = JSON.parse(readFileSync(join(edir, "ledger", "descriptor.json"), "utf8"));
        assert.deepEqual([(await node.kernel.books.stream(BigInt(s.streamId))).policyId, s.policyId, descriptor.policyId], [FOGA_POLICY_V1_ID, FOGA_POLICY_V1_ID, FOGA_POLICY_V1_ID], "the stream, its record and its descriptor agree");
        assert.equal(node.store.journalEntries().filter((e) => e.event === "ledger-policy-from-chain").length, 0, "the opening was sent as planned");
      } finally {
        node.close();
      }
    }
  } finally {
    plain.destroy();
    anvil.kill("SIGTERM");
    rmSync(dir, { recursive: true, force: true });
  }
});
