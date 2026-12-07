import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { loadBundle } from "../src/bundle/load.js";
import { defaultBundlePath } from "../src/bundle/load.js";
import { DEPLOY_PLAN } from "../src/world/plan.js";
import { bundleHash } from "../src/build/bundle.js";
import { EXTENSIONS } from "../src/node/extend.js";
import { AAF, AAF_INTERFACE_IDS } from "../src/core/aaf.js";
import { ACCF, ACCF_INTERFACE_IDS } from "../src/core/accf.js";
import { AITO, AITO_INTERFACE_IDS } from "../src/core/aito.js";
import { FHEIF, FHEIF_INTERFACE_IDS } from "../src/core/fheif.js";
import { ATB, ATB_INTERFACE_IDS } from "../src/core/atb.js";
import { COEV, COEV_INTERFACE_IDS } from "../src/core/coevolution.js";
import { GEOF, GEOF_INTERFACE_IDS } from "../src/core/geof.js";
import { STR, STR_INTERFACE_IDS } from "../src/core/str.js";

const present = existsSync(defaultBundlePath());

test("every published upstream interface id matches the computed one", { skip: !present && "no bundle built" }, () => {
  const bundle = loadBundle();
  const mismatched: string[] = [];
  let checked = 0;
  for (const [repo, ids] of Object.entries(bundle.interfaceIds)) {
    for (const [name, rec] of Object.entries(ids)) {
      if (rec.upstream === null) continue;
      checked++;
      if (!rec.match) mismatched.push(`${repo}:${name} computed ${rec.computed} upstream ${rec.upstream}`);
    }
  }
  assert.ok(checked >= 30, `expected the upstream-published ids to be present, checked ${checked}`);
  assert.deepEqual(mismatched, []);
});

test("the deployment plan only references deployable bundle contracts", { skip: !present && "no bundle built" }, () => {
  const bundle = loadBundle();
  for (const step of DEPLOY_PLAN) {
    const c = bundle.contracts[step.bundleKey];
    assert.ok(c, `${step.id}: ${step.bundleKey} missing from the bundle`);
    assert.ok(c.deployable, `${step.id}: ${step.bundleKey} is not deployable`);
  }
});

test("the committed hash is the hash of the committed content", { skip: !present && "no bundle built" }, () => {
  const bundle = loadBundle();
  assert.equal(bundleHash(bundle.contracts, bundle.sources), bundle.hash);
});

test("the twenty covenants and the local stub are all represented", { skip: !present && "no bundle built" }, () => {
  const bundle = loadBundle();
  const ercs = new Set(bundle.sources.map((s) => String(s.erc)));
  for (const erc of ["8338", "8414", "8419", "8434", "8436", "8444", "8447", "8454", "8468", "8471", "8489", "8490", "8501", "8506", "8507", "8523", "8525", "8536", "8537", "8548", "foga"]) {
    assert.ok(ercs.has(erc), `missing ${erc}`);
  }
  assert.ok(bundle.contracts["foga:Identity8004Stub"]?.deployable);
  // the five of 2.0.0: compiled with upstream's toolchain, the libraries the unit registry links present and deployable
  assert.equal(bundle.sources.find((s) => s.repo === "ai-inference-token")?.solc, "0.8.28");
  const units = bundle.contracts["ai-cell-completeness:ACCFUnitRegistry"];
  const linked = Object.values(units.linkReferences).flatMap((f) => Object.keys(f)).sort();
  assert.deepEqual(linked, ["ACCFGrantLib", "ACCFManifestLib"], "the unit registry links the two external libraries");
  for (const lib of linked) assert.ok(bundle.contracts[`ai-cell-completeness:${lib}`]?.deployable, `${lib} deployable`);
});

test("the interface ids the core modules state for the five covenants are the bundle's (computed from the sources; upstream-published where upstream publishes)", { skip: !present && "no bundle built" }, () => {
  const bundle = loadBundle();
  const expect = (repo: string, ids: Record<string, string>, published: boolean) => {
    for (const [name, id] of Object.entries(ids)) {
      const rec = bundle.interfaceIds[repo]?.[name];
      assert.ok(rec, `${repo}:${name} has no interface-id record`);
      assert.equal(rec.computed, id, `${repo}:${name}`);
      if (published) assert.equal(rec.upstream, id, `${repo}:${name} as published upstream`);
    }
  };
  expect("geo-framework", GEOF_INTERFACE_IDS, false);
  expect("ai-inference-token", AITO_INTERFACE_IDS, true);
  expect("agent-allowlist-framework", AAF_INTERFACE_IDS, true);
  expect("ai-cell-completeness", ACCF_INTERFACE_IDS, true);
  expect("fhe-interaction-framework", FHEIF_INTERFACE_IDS, true);
});

test("the five covenants are plan steps and in-place extensions over the same contracts", { skip: !present && "no bundle built" }, () => {
  const bundle = loadBundle();
  const planIds = new Set(DEPLOY_PLAN.map((s) => s.id));
  for (const id of [GEOF.registry, AITO.records, AITO.ledger, AAF.registry, AAF.guard, AAF.boundAnchorRelation, ...Object.values(ACCF), FHEIF.registry, FHEIF.ledger, FHEIF.authorizer]) {
    assert.ok(planIds.has(id), `${id} is a plan step`);
  }
  for (const erc of ["8501", "8506", "8507", "8523", "8525"]) {
    const ext = EXTENSIONS[erc];
    assert.ok(ext, `extension ${erc}`);
    for (const c of ext.contracts) {
      const step = DEPLOY_PLAN.find((s) => s.id === c.id);
      assert.ok(step, `${erc}: ${c.id} is a plan step`);
      assert.equal(step!.bundleKey, c.bundleKey, `${erc}: ${c.id} names the plan's bundle key`);
      assert.ok(bundle.contracts[c.bundleKey]?.deployable, `${erc}: ${c.bundleKey} deployable`);
      if (c.interfaceId) {
        const art = bundle.contracts[c.bundleKey];
        // FOGA's own contracts answer for an interface the covenant publishes (the evaluator: IAAFEvaluator)
        const repoIds = art.repo === "foga" ? Object.values(AAF_INTERFACE_IDS) : Object.values(bundle.interfaceIds[art.repo] ?? {}).map((r) => r.computed);
        assert.ok((repoIds as string[]).includes(c.interfaceId), `${erc}: ${c.id} answers for an interface of its repository (${c.interfaceId})`);
      }
    }
  }
  // the seventeen deployables of 2.0.0 (docs/world.md) and FOGA's identity evaluator of 2.0.3
  assert.equal(DEPLOY_PLAN.filter((s) => /^(8501|8506|8507|8523|8525)\//.test(s.id)).length, 18);
  assert.ok(planIds.has(AAF.identityEvaluator), "FOGA's evaluator is a plan step");
});

test("the three covenants of 3.0.0: upstream's toolchain, the published interface ids, plan steps and in-place extensions", { skip: !present && "no bundle built" }, () => {
  const bundle = loadBundle();
  const solc = (repo: string) => bundle.sources.find((s) => s.repo === repo)?.solc;
  assert.equal(solc("swarm-task-recruitment"), "0.8.24");
  assert.equal(solc("agent-coevolution"), "0.8.28");
  assert.equal(solc("agent-trial-balance"), "0.8.28");
  const expect = (repo: string, ids: Record<string, string>) => {
    for (const [name, id] of Object.entries(ids)) {
      const rec = bundle.interfaceIds[repo]?.[name];
      assert.ok(rec, `${repo}:${name} has no interface-id record`);
      assert.equal(rec.computed, id, `${repo}:${name}`);
      assert.equal(rec.upstream, id, `${repo}:${name} as published upstream`);
    }
  };
  expect("swarm-task-recruitment", STR_INTERFACE_IDS);
  expect("agent-coevolution", COEV_INTERFACE_IDS);
  expect("agent-trial-balance", ATB_INTERFACE_IDS);
  // the registry and the journal link their logic libraries; the recruitment registry its placement library
  const links = (key: string) => Object.values(bundle.contracts[key].linkReferences).flatMap((f) => Object.keys(f)).sort();
  assert.deepEqual(links("swarm-task-recruitment:RecruitmentRegistry"), ["PlacementLib"]);
  assert.deepEqual(links("agent-trial-balance:ATBRegistry"), ["ATBRegistryLogic"]);
  assert.deepEqual(links("agent-trial-balance:ATBJournal"), ["ATBJournalPosting", "ATBJournalSealing"]);
  const planIds = new Set(DEPLOY_PLAN.map((s) => s.id));
  for (const erc of ["8536", "8537", "8548"]) {
    const ext = EXTENSIONS[erc];
    assert.ok(ext, `extension ${erc}`);
    for (const c of ext.contracts) {
      assert.ok(planIds.has(c.id), `${erc}: ${c.id} is a plan step`);
      assert.equal(DEPLOY_PLAN.find((s) => s.id === c.id)!.bundleKey, c.bundleKey, `${erc}: ${c.id} names the plan's bundle key`);
      assert.ok(bundle.contracts[c.bundleKey]?.deployable, `${erc}: ${c.bundleKey} deployable`);
    }
  }
  for (const id of [...Object.values(STR), ...Object.values(COEV), ...Object.values(ATB)]) assert.ok(planIds.has(id), `${id} is a plan step`);
  assert.equal(DEPLOY_PLAN.filter((s) => /^(8536|8537|8548)\//.test(s.id)).length, 15, "fifteen world contracts: five per covenant");
});
