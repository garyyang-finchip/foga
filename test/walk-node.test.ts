import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Wallet, keccak256, toUtf8Bytes } from "ethers";
import { anvilKeys } from "../src/genesis/roles.js";
import { EntryStatus, cellEnvironmentId, descriptorDigest } from "../src/core/arw.js";
import { LocalEnvironments, buildEnvironment } from "../src/core/arw-environment.js";
import { plainGet } from "../src/core/arw-walk.js";
import { IssuerRole, SubjectKind, ZERO32, type SeriesInput } from "../src/core/sef.js";
import { documentDigest, recompute } from "../src/core/sef-recompute.js";
import { MEMBER_WORK_PLAN, MEMBER_WORK_SCOPE_RULE, SWARM_WORK_COMPARABILITY_LABEL, WORK_COVENANTS, WORK_ROLES, emptyCounts, fogaSwarmWorkMeasure, manifestOf } from "../src/core/sef-work.js";
import { createHttpServer } from "../src/http/server.js";
import { fogaMeasureId, fogaMeasureInput } from "../src/node/entropy.js";
import { Node } from "../src/node/node.js";
import { Watchers } from "../src/node/watchers.js";
import { OPERATOR_CALLER, defaultCatalog } from "../src/tools/index.js";
import { anvilPath, bornCell, startAnvil } from "./helpers/anvil-cell.js";

/**
 * ERC-8584 and ERC-8568 in the node (4.0.0; docs/walk.md, docs/entropy.md). The cell as an environment: the documents its
 * node serves under /arw/, the entry it publishes (create, in step, update when the served descriptor changed, suspend and
 * resume, a hand-over to a successor), as a walker reads them. The cell as a walker: a walk on command through another
 * environment, the record kept and listed, the wake rule on the watchers' tick. The entropy side: the status, a
 * recomputation of another issuer's observation (MATCH, then DIVERGENT from a changed table), the attestation recorded,
 * a comparison of two observations, and the refusal to observe a swarm the cell holds no seat in. Skipped without anvil.
 */
const PORT = 8701;
const HTTP = 8702;
const ENVS = 8703;
const RPC = `http://127.0.0.1:${PORT}`;

test("ERC-8584 and ERC-8568 in the node: the environment, the entry, a walk, recomputation and comparison", { timeout: 1_200_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-walk-"));
  const local = new LocalEnvironments();
  let running: { close(): Promise<void> } | null = null;
  let node: Node | null = null;
  try {
    const base = await bornCell(RPC, dir, "D", (cfg) => {
      cfg.runtime.http = { ...(cfg.runtime.http ?? {}), listen: `127.0.0.1:${HTTP}`, publicUrl: `http://127.0.0.1:${HTTP}` };
      cfg.walk = { enabled: true, chance: 1, budget: 6, everySeconds: 60, stopChance: 0.1, backChance: 0.05 };
    });
    const k = base.kernel;
    const catalog = defaultCatalog();
    node = await Node.open({ configPath: base.configPath, rpc: RPC, keys: { operator: base.keys.operator.privateKey, owner: base.keys.owner.privateKey }, log: () => {} });
    running = await createHttpServer({ node, catalog, version: "test", log: () => {} }).listen(`127.0.0.1:${HTTP}`);
    const invoke = (name: string, input: Record<string, unknown> = {}) => catalog.invoke(node!, name, input, OPERATOR_CALLER, { mode: "act" });

    // --- the environment the node serves, before any entry
    const s0 = await invoke("environment_status");
    assert.ok(s0.ok, JSON.stringify(s0));
    const st0 = s0.output as any;
    assert.equal(st0.world.available, true);
    assert.equal(st0.environment.publishable, true);
    assert.equal(st0.entry.status, "UNSET");
    assert.equal(st0.inStep, null);
    const envId = cellEnvironmentId(base.chainId, base.account);
    assert.equal(st0.environment.env.environmentId, envId, "the identifier is derived from the account");
    assert.ok(st0.environment.places.includes("front"));
    for (const h of Object.values(base.skills)) assert.ok(st0.environment.places.includes(`skills/${h.tokenId}`), `a place per held skill (${h.tokenId})`);
    const d = await plainGet(`http://127.0.0.1:${HTTP}/arw/descriptor.json`);
    assert.equal(d.status, 200);
    assert.equal(descriptorDigest(d.octets), st0.environment.descriptorDigest, "the served octets hash to the digest the status reports");
    assert.equal((d.body as any).environment.environmentId, envId);
    const e = await plainGet(`http://127.0.0.1:${HTTP}/arw/entry.json`);
    assert.equal(e.status, 200);
    assert.equal((e.body as any).view.coverage, "complete");
    const front = await plainGet(`http://127.0.0.1:${HTTP}/arw/place/front.json`);
    assert.equal(front.status, 200);
    assert.ok((front.body as any).exits.links.length >= 2, "the front links to the places");
    const missing = await plainGet(`http://127.0.0.1:${HTTP}/arw/place/no%2Fsuch.json`);
    assert.equal(missing.status, 404);
    assert.equal((missing.body as any).status, "NOT_FOUND");

    // --- the entry: created, in step, resolved as a walker would
    const pub = await invoke("environment_publish");
    assert.ok(pub.ok, JSON.stringify(pub));
    assert.equal((pub.output as any).action, "create");
    assert.equal((pub.output as any).version, 1);
    const again = await invoke("environment_publish");
    assert.equal(again.ok, false);
    assert.match((again as any).reason, /in step/);
    const r1 = await invoke("environment_resolve");
    assert.ok(r1.ok, JSON.stringify(r1));
    assert.equal((r1.output as any).result, "OK");
    assert.equal((r1.output as any).entry.status, "ACTIVE");
    assert.equal((r1.output as any).descriptor.name, node.config.presence.name);
    assert.equal((r1.output as any).batch.view.coverage, "complete");
    const s1 = (await invoke("environment_status")).output as any;
    assert.equal(s1.inStep, true);

    // --- the watcher: nothing to do while in step; an update once the served descriptor changed
    const watchers = new Watchers(node, catalog);
    const t1 = await watchers.tick();
    assert.equal(t1.environment.action, "none");
    assert.equal(t1.walk.action, "rested", JSON.stringify(t1.walk));
    assert.match(t1.walk.reason, /knows no entry but its own/);
    node.config.presence.name = `${node.config.presence.name} (renamed)`;
    node.store.setFact("watch.environment", null as never);
    const t2 = await watchers.tick();
    assert.equal(t2.environment.action, "published", JSON.stringify(t2.environment));
    assert.match(t2.environment.reason, /update v2/);
    const r2 = await invoke("environment_resolve");
    assert.equal((r2.output as any).result, "OK");
    assert.equal((r2.output as any).descriptor.name, node.config.presence.name);

    // --- another environment, served locally, published by W: the cell walks it on command
    await local.listen(ENVS);
    const otherId = keccak256(toUtf8Bytes("foga:test:other-environment"));
    const otherRef = k.environments.envRef(otherId);
    const other = buildEnvironment({
      env: otherRef,
      name: "Another stall",
      baseUrl: local.baseUrl("other"),
      front: { summary: "a stall with a swarm and a tender" },
      places: [
        { localId: "swarms/1", rel: "collection", summary: "a swarm of this stall", links: [{ rel: "via", to: { env: k.environments.envRef(envId), localId: "front" } }] },
        { localId: "tenders/1", rel: "item", summary: "a tender of this stall" },
        { localId: "archive", rel: "archive", summary: "a closed archive", deadEnd: true },
      ],
    });
    local.mount("other", other);
    await k.call("other.create", "W", k.environments.resolverAddress, k.environments.resolver().interface, "create", [otherId, other.descriptorDigest, other.descriptorURI]);
    const entries = (await invoke("walk_entries")).output as any;
    assert.ok(entries.entries.some((x: any) => x.env.environmentId.toLowerCase() === otherId.toLowerCase()), "the resolver's announcement is a known entry");
    assert.ok(!entries.entries.some((x: any) => x.env.environmentId.toLowerCase() === envId.toLowerCase()), "the cell's own entry is not a start");
    const w1 = await invoke("walk_once", { environmentId: otherId, seed: "test:walk:1" });
    assert.ok(w1.ok, JSON.stringify(w1));
    const walk1 = (w1.output as any).walk;
    assert.equal(walk1.wake, "started-without-objective");
    assert.ok(walk1.gains.observed >= 1, `at least the front observed: ${JSON.stringify(walk1.steps)} ${JSON.stringify(walk1.ending)}`);
    assert.ok(walk1.gains.observed >= 1, "at least the front observed");
    assert.ok(["by-choice", "budget-spent", "no-visible-exits"].includes(walk1.ending.kind), walk1.ending.kind);
    assert.ok(walk1.steps.every((s: any) => !s.draw || s.draw.weights.every((x: number) => x > 0)), "every candidate drawn at a non-zero weight");
    // the wake rule on the watchers' tick, with an entry to start from and a chance of one
    node.store.setFact("watch.walk", null as never);
    const t3 = await watchers.tick();
    assert.equal(t3.walk.action, "walked", JSON.stringify(t3.walk));
    const recs = (await invoke("walk_records", { limit: 10 })).output as any;
    assert.ok(recs.records.length >= 3, `records kept: ${recs.records.length}`);
    assert.ok(recs.records.some((r: any) => r.wake === "started-without-objective" && r.ending));
    assert.ok(recs.records.some((r: any) => r.wake === "not-started"), "the rest of the first tick is on record too");

    // --- suspend, resume; the walker's view in between
    const sus = await invoke("environment_suspend");
    assert.ok(sus.ok, JSON.stringify(sus));
    assert.equal((sus.output as any).status, "SUSPENDED");
    const rs = await invoke("environment_resolve");
    assert.equal((rs.output as any).result, "UNAVAILABLE");
    const res = await invoke("environment_resume");
    assert.ok(res.ok, JSON.stringify(res));
    assert.equal((res.output as any).status, "ACTIVE");
    assert.equal((res.output as any).version, 4);

    // --- the hand-over: SUSPENDED in that transaction, the successor its controller; this node can no longer publish
    const wAddress = new Wallet(anvilKeys().W).address;
    const tr = await invoke("environment_transfer", { to: wAddress });
    assert.ok(tr.ok, JSON.stringify(tr));
    assert.equal((tr.output as any).status, "SUSPENDED");
    await k.blockNumber(); // the test's own kernel pins its reads: the head sampled first
    const after = await k.environments.resolve(envId);
    assert.equal(after.status, EntryStatus.SUSPENDED);
    assert.equal(after.controller.toLowerCase(), wAddress.toLowerCase());
    const noLonger = await invoke("environment_publish");
    assert.equal(noLonger.ok, false);
    assert.match((noLonger as any).reason, /controlled by/);

    // --- entropy: the status, no seat to observe
    const es = await invoke("entropy_status");
    assert.ok(es.ok, JSON.stringify(es));
    assert.equal((es.output as any).world.available, true);
    assert.equal((es.output as any).measure.measureId, fogaMeasureId());
    assert.equal((es.output as any).measure.registered, false);
    assert.deepEqual((es.output as any).swarms, []);
    const noSeat = await invoke("entropy_observe", { swarmId: keccak256(toUtf8Bytes("no swarm")) });
    assert.equal(noSeat.ok, false);
    assert.match((noSeat as any).reason, /holds no seat/);

    // W registers FOGA's measure and records two observations of an external subject from tables it publishes
    const descriptor = fogaSwarmWorkMeasure();
    await k.call("sef.measure", "W", k.entropy.measuresAddress, k.entropy.measures().interface, "registerMeasure", [fogaMeasureInput(node)]);
    const subject = { kind: SubjectKind.EXTERNAL, chainId: 1, registry: "0x1111111111111111111111111111111111111111", id: keccak256(toUtf8Bytes("an external subject")) };
    const seriesInput: SeriesInput = { subject, measureId: fogaMeasureId(), scopeRuleHash: documentDigest(MEMBER_WORK_SCOPE_RULE), planHash: documentDigest(MEMBER_WORK_PLAN), parentSeriesId: ZERO32, selectionHash: ZERO32, comparabilityClass: keccak256(toUtf8Bytes(SWARM_WORK_COMPARABILITY_LABEL)), salt: keccak256(toUtf8Bytes("test")) };
    const opened = await k.call("sef.series", "W", k.entropy.registryAddress, k.entropy.registry().interface, "openSeries", [seriesInput]);
    const seriesId = k.entropy.seriesIdFromReceipt(opened.receipt);
    const head = await k.world.provider.getBlock("latest");
    const tablesOf = (fill: (counts: number[]) => void, window: { start: number; end: number }) => {
      const counts = emptyCounts();
      fill(counts);
      return { covenants: [...WORK_COVENANTS], roles: [...WORK_ROLES], counts, operations: counts.reduce((a, b) => a + b, 0), window, source: { blockNumber: head!.number, blockHash: head!.hash! }, evidence: [{ kind: "foga.evidence.operation.v1", digest: keccak256(toUtf8Bytes("op")) }], methods: { counts: [3, 1, 0, 0], evidence: [] } };
    };
    const t1Tables = tablesOf((c) => ((c[0] = 4), (c[3] = 2), (c[8] = 1)), { start: 1000, end: 2000 });
    const t2Tables = tablesOf((c) => ((c[0] = 2), (c[3] = 2), (c[8] = 3), (c[11] = 1)), { start: 2000, end: 3000 });
    const manifests = [t1Tables, t2Tables].map((tables) => manifestOf({ measureId: fogaMeasureId(), scopeRuleHash: seriesInput.scopeRuleHash, scopeInstance: { subject: subject.id, window: tables.window }, context: { test: true }, tables, methods: tables.methods }));
    const observationIds: string[] = [];
    for (const [i, m] of manifests.entries()) {
      const rc = recompute(descriptor, m);
      const input = { seriesId, window: m.window, scopeInstanceHash: m.scopeInstanceHash!, contextHash: m.contextHash!, source: m.source!, commitments: { counts: rc.countsCommitment, evidence: rc.evidenceCommitment, results: rc.resultsCommitment }, values: rc.values, role: IssuerRole.EXTERNAL, flows: { members: 0, information: 0, resources: 0 }, revises: ZERO32 };
      const rec = await k.call(`sef.observe.${i}`, "W", k.entropy.registryAddress, k.entropy.registry().interface, "record", [input]);
      observationIds.push(k.entropy.observationIdFromReceipt(rec.receipt));
    }
    // the node recomputes W's first observation from the manifest W publishes: MATCH; from a changed table: DIVERGENT
    const match = await invoke("entropy_recompute", { observationId: observationIds[0], manifest: manifests[0] });
    assert.ok(match.ok, JSON.stringify(match));
    assert.equal((match.output as any).outcome, "MATCH");
    assert.deepEqual((match.output as any).differences, []);
    const tampered = JSON.parse(JSON.stringify(manifests[0]));
    tampered.tables[0].counts[0][0] += 1;
    const div = await invoke("entropy_recompute", { observationId: observationIds[0], manifest: tampered });
    assert.equal((div.output as any).outcome, "DIVERGENT");
    assert.ok((div.output as any).differences.some((x: string) => /counts commitment/.test(x)));
    const read = await invoke("entropy_read", { observationId: observationIds[0] });
    assert.ok(read.ok, JSON.stringify(read));
    assert.equal((read.output as any).record.current, true);
    assert.equal((read.output as any).record.values.length, descriptor.metrics.length);
    // attested through the account; the manifest then served by the node
    const att = await invoke("entropy_attest", { observationId: observationIds[0], manifest: manifests[0] });
    assert.ok(att.ok, JSON.stringify(att));
    assert.equal((att.output as any).outcome, "MATCH");
    await k.blockNumber();
    const onChain = await k.entropy.recomputation((att.output as any).recomputationId);
    assert.equal(onChain.outcomeName, "MATCH");
    assert.equal(onChain.attester.toLowerCase(), base.account.toLowerCase());
    const served = await plainGet(`http://127.0.0.1:${HTTP}/documents/entropy/manifests/${observationIds[0].toLowerCase()}.json`);
    assert.equal(served.status, 200);
    assert.equal((served.body as any).measureId, fogaMeasureId());
    const ownRecompute = await invoke("entropy_recompute", { observationId: observationIds[0] });
    assert.equal((ownRecompute.output as any).manifestFrom, "this node's documents");
    // a comparison of the two under FOGA's direct policy: DIRECT on every metric (one scope rule, both sides reported)
    const cmp = await invoke("entropy_compare", { left: observationIds[0], right: observationIds[1], question: "did the second window spread the work differently?", leftManifest: manifests[0], rightManifest: manifests[1] });
    assert.ok(cmp.ok, JSON.stringify(cmp));
    const out = cmp.output as any;
    assert.equal(out.sameScopeRule, true);
    assert.ok(out.metrics.every((m: any) => m.verdict === "DIRECT"), JSON.stringify(out.metrics));
    await k.blockNumber();
    const stored = await k.entropy.comparison(out.comparisonId);
    assert.equal(stored.left, observationIds[0]);
    const es2 = (await invoke("entropy_status")).output as any;
    assert.equal(es2.measure.registered, true);
    assert.equal(es2.own.recomputations.length, 1);
    assert.equal(es2.own.comparisons.length, 1);
  } finally {
    await local.close();
    await running?.close();
    node?.close();
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
