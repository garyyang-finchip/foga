import assert from "node:assert/strict";
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { getAddress, parseEther } from "ethers";
import { BindingStateName, Enforcement, FOGA_CELL_SPEC_SALT_NAME, FOGA_CELL_SPEC_VERSION, cellProfile, fogaCellSpecification, specIdOf } from "../src/core/asf.js";
import { accountRef, keccakJcs } from "../src/core/canonical.js";
import { buildSkillPackage, readSkillDir } from "../src/core/pack/skillpack.js";
import { cellCard, formatCard } from "../src/node/card.js";
import { Node } from "../src/node/node.js";
import { preflight } from "../src/node/preflight.js";
import { buildPropagationManifest, FOGA_COVENANTS } from "../src/node/propagation.js";
import { defaultCatalog, OPERATOR_CALLER, PUBLIC_CALLER } from "../src/tools/index.js";
import { anvilPath, bornCell, foga, ok, startAnvil } from "./helpers/anvil-cell.js";

/**
 * FOGA-Cell-v6 (4.0.0; docs/specification.md): the owner's specification holds version 1 (the account's gates), version 2
 * (the runtime's duties over the twelve covenants), version 3 (over the seventeen), version 4 (over the twenty), version 5 (over the twenty-one) and version 6
 * (over the twenty-one, its ERC-8458 clause conditional); a cell
 * born by this build binds to version 6 and its account's requirement names it; a cell born under version 1 — its
 * requirement fixed at deployment — whose runtime adopted version 2 (as a 1.0.x node did for the reference OG) adopts
 * version 6 as a further runtime-enforced binding through its account (spec_adopt), the version-2 binding left as it was,
 * without anything being presented to the account, so nothing stops; a successor body binds to version 6. The card, the
 * manifest, spec_status and the preflight say which version the account enforces and which the runtime adopted. The base
 * set is the twenty-one covenants and ERC-8004, and the local world carries all of it. Skipped without anvil.
 */
const PORT = 8595;
const RPC = `http://127.0.0.1:${PORT}`;

test("FOGA-Cell-v6: version 6 at birth, adopted by a cell born under version 1, bound by a successor; the twenty-three-covenant base set", { timeout: 600_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-spec-"));
  const catalog = defaultCatalog();
  try {
    const cell = await bornCell(RPC, dir);
    const k = cell.kernel;
    const owner = cell.keys.owner;
    const v1 = k.asf.specificationCommitment(fogaCellSpecification(1));
    const v2 = k.asf.specificationCommitment(fogaCellSpecification(2));
    const v3 = k.asf.specificationCommitment(fogaCellSpecification(3));
    const v4 = k.asf.specificationCommitment(fogaCellSpecification(4));
    const v5 = k.asf.specificationCommitment(fogaCellSpecification(5));
    const v6 = k.asf.specificationCommitment(fogaCellSpecification(6));
    assert.notEqual(v5.contentHash, v6.contentHash);
    assert.deepEqual((fogaCellSpecification(6) as { clauses: { id: string }[] }).clauses.map((c) => c.id), ["aid-active", "honor-stop", "derisk-open", "attribution", "self-maintenance", "self-description", "context-by-rule", "completeness-record", "admission-by-binding", "metered-inference", "declared-object", "confidential-by-profile", "recruitment-by-assent", "coevolution-by-record", "books-by-close", "income-by-statement", "entropy-recomputable", "environment-and-walk"], "version 6 keeps version 5's clauses and adds two");
    assert.match(JSON.stringify(fogaCellSpecification(6)), /never (read )?as a score/);
    assert.match(JSON.stringify(fogaCellSpecification(6)), /published nowhere/);
    assert.notEqual(v1.contentHash, v2.contentHash);
    assert.notEqual(v2.contentHash, v3.contentHash);
    assert.notEqual(v3.contentHash, v4.contentHash);
    assert.notEqual(v4.contentHash, v5.contentHash);
    assert.deepEqual((fogaCellSpecification(5) as { clauses: { id: string }[] }).clauses.map((c) => c.id), ["aid-active", "honor-stop", "derisk-open", "attribution", "self-maintenance", "self-description", "context-by-rule", "completeness-record", "admission-by-binding", "metered-inference", "declared-object", "confidential-by-profile", "recruitment-by-assent", "coevolution-by-record", "books-by-close", "income-by-statement"], "version 5 keeps version 4's clauses and adds one, conditional");
    assert.match(JSON.stringify(fogaCellSpecification(5)), /not a claim that the cell is complete, and it requires no income/);
    assert.match(JSON.stringify(fogaCellSpecification(5)), /never as having no income/);
    assert.deepEqual((fogaCellSpecification(4) as { clauses: { id: string }[] }).clauses.map((c) => c.id), ["aid-active", "honor-stop", "derisk-open", "attribution", "self-maintenance", "self-description", "context-by-rule", "completeness-record", "admission-by-binding", "metered-inference", "declared-object", "confidential-by-profile", "recruitment-by-assent", "coevolution-by-record", "books-by-close"], "version 4 keeps version 3's clauses and adds three");
    assert.match(JSON.stringify(fogaCellSpecification(4)), /not a claim that the cell is complete/);
    assert.deepEqual((fogaCellSpecification(3) as { clauses: { id: string }[] }).clauses.map((c) => c.id), ["aid-active", "honor-stop", "derisk-open", "attribution", "self-maintenance", "self-description", "context-by-rule", "completeness-record", "admission-by-binding", "metered-inference", "declared-object", "confidential-by-profile"], "version 3 keeps version 2's clauses and adds five");
    assert.match(JSON.stringify(fogaCellSpecification(3)), /not a claim that the cell is complete/);
    assert.deepEqual((fogaCellSpecification(2) as { clauses: { id: string }[] }).clauses.map((c) => c.id), ["aid-active", "honor-stop", "derisk-open", "attribution", "self-maintenance", "self-description", "context-by-rule"]);
    assert.deepEqual((fogaCellSpecification(1) as { clauses: { id: string }[] }).clauses.map((c) => c.id), ["aid-active", "honor-stop", "derisk-open", "attribution"], "version 1's bytes never change");

    // --- the owner's specification: version 1 registered, versions 2 to 6 published under it; D bound to version 6 at birth
    const cfgD = JSON.parse(readFileSync(cell.configPath, "utf8"));
    const specId: string = cfgD.identity.safety.specId;
    assert.equal(specId.toLowerCase(), specIdOf(cell.chainId, k.asf.specRegistryAddress, owner.address, keccakJcs({ spec: FOGA_CELL_SPEC_SALT_NAME, publisher: owner.address.toLowerCase() })).toLowerCase(), "the owner's one specification, by the fixed salt");
    assert.equal(cfgD.identity.safety.version, 6);
    assert.equal(cfgD.identity.safety.contentHash.toLowerCase(), v6.contentHash.toLowerCase());
    assert.equal((await k.asf.versionOf(specId, 1)).contentHash.toLowerCase(), v1.contentHash.toLowerCase());
    assert.equal((await k.asf.versionOf(specId, 2)).contentHash.toLowerCase(), v2.contentHash.toLowerCase());
    assert.equal((await k.asf.versionOf(specId, 3)).contentHash.toLowerCase(), v3.contentHash.toLowerCase());
    assert.equal((await k.asf.versionOf(specId, 4)).contentHash.toLowerCase(), v4.contentHash.toLowerCase());
    assert.equal((await k.asf.versionOf(specId, 5)).contentHash.toLowerCase(), v5.contentHash.toLowerCase());
    assert.equal((await k.asf.versionOf(specId, 6)).contentHash.toLowerCase(), v6.contentHash.toLowerCase());
    assert.equal(Number(await k.asf.specs().latestVersion(specId)), 6);
    const nodeD = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { owner: owner.privateKey }, log: () => {} });
    try {
      const req = await nodeD.body.contract().requirement();
      assert.deepEqual(Array.from(req.clauses[0].versions, (v: bigint) => Number(v)), [6], "the account's requirement names version 6");
      assert.equal(Number(req.clauses[0].enforcement), Enforcement.account | Enforcement.contract | Enforcement.runtime);
      const binding = await k.asf.bindingOf(cfgD.identity.bindingId);
      assert.equal(getAddress(binding.adopter), cell.account);
      const status = await nodeD.body.status();
      assert.equal(status.verdictName, "Satisfied");
      const st = await catalog.invoke(nodeD, "spec_status", {}, PUBLIC_CALLER);
      assert.equal(st.ok, true, JSON.stringify(st));
      const out = (st as { output: any }).output;
      assert.equal(out.operatesUnder, 6);
      assert.equal(out.account.version, 6);
      assert.equal(out.adopted, null);
      assert.equal(out.current.version, FOGA_CELL_SPEC_VERSION);
      assert.equal(out.verdict.verdict, "Satisfied");
      const refusedD = await catalog.invoke(nodeD, "spec_adopt", {}, OPERATOR_CALLER, { mode: "act" });
      assert.equal(refusedD.ok, false);
      assert.match((refusedD as { reason: string }).reason, /bound to version 6 already/);
      // the twenty-three-covenant base set: the local world carries all of it
      const card = cellCard(nodeD, { version: "test" });
      assert.equal(card.identity.registry, k.identity.address, "the card names the world's ERC-8004 registry (the key is identity8004)");
      assert.match(formatCard(card), new RegExp(`identity {2}ERC-8004 agent \\d+ in registry ${k.identity.address}`));
      assert.deepEqual(card.covenants.program, FOGA_COVENANTS);
      assert.equal(card.covenants.program.length, 24, "the twenty-three covenants and ERC-8004 (4.0.0)");
      assert.deepEqual(card.covenants.missing, []);
      assert.deepEqual(card.covenants.conditional, [{ covenant: "ERC-8458", carried: true }], "ERC-8458 recorded apart, carried (3.2.1)");
      assert.doesNotMatch(formatCard(card), /conditional, not carried/);
      assert.equal(card.specification.operatesUnder, 6);
      assert.match(formatCard(card), /spec {6}FOGA-Cell-v6\n/);
      assert.match(card.facts.specification, /^FOGA-Cell-v6 bound by the account/);
      assert.match(card.facts.integration, /judged by its genesis \(T0-T15\) and the doctor's layer 5, not by this cell/);
      assert.deepEqual([card.income?.world, card.income?.roles, card.income?.namedWriter, card.income?.written], [true, { reader: true, writer: false }, null, 0], "ERC-8458: the world carries statements; the reader on, the writer off, nothing named or written");
      assert.match(card.facts.books, /^stream \d+ on unit \d+ v\d+ under FOGA's policy/, "the books opened at birth");
      const manifest = buildPropagationManifest(nodeD, { version: "test" });
      assert.deepEqual(manifest.world.extensions, [], "since 2.1.0 the five covenants of 2.0 are part of the base set, since 3.0.0 the three of 3.0, since 3.2.0 ERC-8458, since 4.0.0 the two of 4.0");
      assert.deepEqual(manifest.world.missing, []);
      assert.deepEqual(manifest.specification, { operatesUnder: 6, account: 6, adopted: null, program: 6 });
    } finally {
      nodeD.close();
    }

    // --- a cell born under version 1 (as every cell before 1.0.0 was): its configuration names version 1 of the owner's
    //     specification, so the birth binds it to version 1 and the account's requirement is fixed to [1]
    const configV = join(dir, "V.json");
    assert.equal(foga(RPC, ["cell", "new", "--name", "V", "--world", cell.worldPath, "--store", join(dir, "V.ops.sqlite"), "--owner", owner.address, "--operator", cell.keys.operator.address, "--guardian", cell.keys.guardian.address, "--out", configV]).code, 0);
    const cfgV = JSON.parse(readFileSync(configV, "utf8"));
    cfgV.identity.safety = { specId, version: 1, contentHash: v1.contentHash };
    cfgV.policy.budget = { dailyValueWei: parseEther("0.002").toString(), perOperationValueWei: parseEther("0.001").toString(), dailyGasWei: parseEther("0.05").toString(), maxConcurrentCommitments: 2 };
    cfgV.runtime.http.documentsDir = "documents-V";
    cfgV.flows.dir = "flows-V";
    cfgV.maintenance.dir = "meditation-V";
    cfgV.ledger = { dir: "ledger-V" };
    writeFileSync(configV, JSON.stringify(cfgV, null, 2));
    const bornV = ok(foga(RPC, ["cell", "init", "--config", configV], { FOGA_OWNER_KEY: owner.privateKey }), "cell V init");
    const V = getAddress(bornV.account);
    const nodeV = await Node.open({ configPath: configV, rpc: RPC, keys: { owner: owner.privateKey, operator: cell.keys.operator.privateKey }, log: () => {} });
    try {
      const req = await nodeV.body.contract().requirement();
      assert.deepEqual(Array.from(req.clauses[0].versions, (v: bigint) => Number(v)), [1]);
      const before = await catalog.invoke(nodeV, "spec_status", {}, PUBLIC_CALLER);
      assert.equal((before as { output: any }).output.operatesUnder, 1);
      assert.match((before as { output: any }).output.meaning, /foga cell adopt/);
      const pre1 = await preflight(nodeV, { network: false, executors: false });
      const specRow = pre1.rows.find((r) => /operates under FOGA-Cell-v6/.test(r.check))!;
      assert.equal(specRow.verdict, "Warn", JSON.stringify(specRow));
      // version 2 adopted by the runtime first, as a 1.0.x node's spec_adopt did for a cell born under version 1 (the
      // reference OG's history): the same binding shape through the account, the configuration naming it
      const v2Binding = k.asf.cellBindingInput({ chainId: nodeV.chainId, cell: V, specId, version: 2, contentHash: v2.contentHash, guardian: cell.keys.guardian.address, params: { profile: cellProfile(2), cell: "V", adoptedBy: "spec_adopt", presentedToAccount: false, accountEnforces: 1 }, authority: { kind: "owner", owner: accountRef(nodeV.chainId, owner.address), guardian: accountRef(nodeV.chainId, cell.keys.guardian.address) }, enforcement: Enforcement.runtime, salt: keccakJcs({ adopt: cellProfile(2), cell: V.toLowerCase() }) });
      const adopt2 = await nodeV.body.execute("test.V.adopt2", k.asf.bindingRegistryAddress, k.asf.encodeAdopt(v2Binding), { by: "owner" });
      const v2BindingId = k.asf.bindingIdFromReceipt(adopt2.receipt);
      nodeV.config.identity.adopted = { specId, version: 2, contentHash: v2.contentHash, bindingId: v2BindingId, enforcement: Enforcement.runtime, adoptedAt: new Date().toISOString() };
      nodeV.saveConfig();
      assert.equal(((await catalog.invoke(nodeV, "spec_status", {}, PUBLIC_CALLER)) as { output: any }).output.operatesUnder, 2, "the account enforces version 1, the runtime version 2");
      // the adoption: a second binding to version 6, enforcement runtime, adopter the account; nothing presented, the account's verdict unchanged
      // (its books were opened at its birth: the world has the ERC-8548 registry, and version 6 keeps them as version 4 did)
      const adopted = await catalog.invoke(nodeV, "spec_adopt", {}, OPERATOR_CALLER, { mode: "act" });
      assert.equal(adopted.ok, true, JSON.stringify(adopted));
      const a = (adopted as { output: any }).output;
      assert.equal(a.version, 6);
      assert.equal(a.published, false, "version 6 exists under the owner's specification already (D's birth)");
      assert.deepEqual(a.enforcement, ["runtime"]);
      await k.blockNumber();
      const b2 = await k.asf.bindingOf(a.bindingId);
      assert.equal(getAddress(b2.adopter), V, "adopted through the account: the account is the adopter");
      assert.equal(b2.state, 1, "Active");
      const presented: string[] = Array.from(await nodeV.body.contract().presentedBindings(), (x: string) => String(x));
      assert.deepEqual(presented.map((x) => x.toLowerCase()), [String(JSON.parse(readFileSync(configV, "utf8")).identity.bindingId).toLowerCase()], "the account still presents its version-1 binding alone");
      assert.equal((await nodeV.body.status()).verdictName, "Satisfied", "nothing stopped");
      const cfgV2 = JSON.parse(readFileSync(configV, "utf8"));
      assert.equal(cfgV2.identity.adopted.version, 6);
      assert.equal(cfgV2.identity.adopted.bindingId.toLowerCase(), a.bindingId.toLowerCase());
      assert.equal(cfgV2.identity.safety.version, 1, "the account's binding is what it was");
      await k.blockNumber();
      assert.equal(BindingStateName[(await k.asf.bindingOf(v2BindingId)).state], "Active", "the runtime's version-2 binding stays what it was; version 6 keeps every clause of it");
      const after = await catalog.invoke(nodeV, "spec_status", {}, PUBLIC_CALLER);
      const o = (after as { output: any }).output;
      assert.equal(o.operatesUnder, 6);
      assert.equal(o.account.version, 1);
      assert.equal(o.adopted.version, 6);
      assert.equal(o.adopted.state, "Active");
      assert.match(o.meaning, /runtime-enforced binding/);
      const again = await catalog.invoke(nodeV, "spec_adopt", { jobId: "spec-adopt-V-again" }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(again.ok, false);
      assert.match((again as { reason: string }).reason, /adopted already/);
      const pre2 = await preflight(nodeV, { network: false, executors: false });
      const specRow2 = pre2.rows.find((r) => /operates under FOGA-Cell-v6/.test(r.check))!;
      assert.equal(specRow2.verdict, "Pass", JSON.stringify(specRow2));
      assert.match(specRow2.detail, /adopted as a runtime-enforced binding/);
      const cardV = cellCard(nodeV, { version: "test" });
      assert.match(formatCard(cardV), /spec {6}FOGA-Cell-v6 \(the account enforces v1; v6 adopted by the runtime\)/);
      assert.match(cardV.facts.specification, /^FOGA-Cell-v6 adopted by the runtime/);
      assert.deepEqual(buildPropagationManifest(nodeV, { version: "test" }).specification, { operatesUnder: 6, account: 1, adopted: 6, program: 6 });
    } finally {
      nodeV.close();
    }

    // --- a successor body (foga cell migrate) binds to version 6 and fixes it in its requirement; the adoption is not carried
    const configV2 = join(dir, "V-next.json");
    const moved = ok(foga(RPC, ["cell", "migrate", "--config", configV, "--to", configV2], { FOGA_OWNER_KEY: owner.privateKey }), "cell migrate");
    const next = JSON.parse(readFileSync(configV2, "utf8"));
    assert.equal(next.identity.safety.version, 6);
    assert.equal(next.identity.safety.contentHash.toLowerCase(), v6.contentHash.toLowerCase());
    assert.equal(next.identity.adopted, undefined);
    const nodeNext = await Node.open({ configPath: configV2, rpc: RPC, keys: {}, log: () => {} });
    try {
      const req = await nodeNext.body.contract().requirement();
      assert.deepEqual(Array.from(req.clauses[0].versions, (v: bigint) => Number(v)), [6]);
      assert.equal(getAddress(nodeNext.body.address), getAddress(moved.to));
      assert.equal((await nodeNext.body.status()).verdictName, "Satisfied");
      const st = await catalog.invoke(nodeNext, "spec_status", {}, PUBLIC_CALLER);
      assert.deepEqual([(st as { output: any }).output.operatesUnder, (st as { output: any }).output.adopted], [6, null]);
    } finally {
      nodeNext.close();
    }

    // --- a skill whose package the program moved on (foga-probe 1.x -> 2.0.0 in 1.0.0): the token D holds commits to the
    //     old package, so the held skill fails its check until skill_update commits the new one — version + 1, the old
    //     package as predecessor, the ERC-8444 record re-committed, the lineage kept in the configuration
    const skillsCopy = join(dir, "skills");
    cpSync(join("scenarios", "skills"), skillsCopy, { recursive: true });
    {
      const c = JSON.parse(readFileSync(cell.configPath, "utf8"));
      c.skills.dir = skillsCopy;
      writeFileSync(cell.configPath, JSON.stringify(c, null, 2));
    }
    const nodeS = await Node.open({ configPath: cell.configPath, rpc: RPC, keys: { operator: cell.keys.operator.privateKey }, log: () => {} });
    try {
      const same = await catalog.invoke(nodeS, "skill_update", { skill: "foga-probe" }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(same.ok, false);
      assert.match((same as { reason: string }).reason, /nothing to update/);
      // the program's package changes
      appendFileSync(join(skillsCopy, "foga-probe", "SKILL.md"), "\n## Changes in 2.1.0\n\nA line the next program added.\n");
      await assert.rejects(nodeS.heldSkills(), /differs from token .* skill update/);
      const before = await k.skills.skillOf(BigInt(cell.skills["foga-probe"].tokenId));
      const up = await catalog.invoke(nodeS, "skill_update", { skill: "foga-probe" }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(up.ok, true, JSON.stringify(up));
      const u = (up as { output: any }).output;
      assert.equal(u.version, Number(before.version) + 1);
      assert.equal(u.previousPackageHash.toLowerCase(), before.packageHash.toLowerCase());
      assert.equal(u.operations.length, 2, "updateSkill and the record's descriptor");
      await k.blockNumber();
      const after = await k.skills.skillOf(BigInt(cell.skills["foga-probe"].tokenId));
      assert.equal(after.packageHash.toLowerCase(), u.packageHash.toLowerCase());
      assert.equal(Number(after.version), u.version);
      const cfgS = JSON.parse(readFileSync(cell.configPath, "utf8"));
      assert.equal(cfgS.skills.held["foga-probe"].version, u.version);
      assert.equal(cfgS.skills.held["foga-probe"].previousPackageHash.toLowerCase(), before.packageHash.toLowerCase());
      const held = await nodeS.heldSkills();
      assert.equal(held.find((h) => h.name === "foga-probe")!.packageHash.toLowerCase(), after.packageHash.toLowerCase(), "rebuilt from the directory with the token's lineage");
      const rec = await k.ard.recordOf(cfgS.skills.held["foga-probe"].recordId);
      assert.ok(rec, "the skill record stands, re-committed");

      // --- the cell's own copy agrees with its token and the program's package differs (a cell born by `foga join` after the
      //     program moved a skill on): the update refreshes the copy from the program's package once the chain holds it,
      //     the old copy kept beside, the token at version + 1 with the committed package as predecessor (1.0.2)
      const programDir = join("scenarios", "skills", "foga-probe");
      const dry = await catalog.invoke(nodeS, "skill_update", { skill: "foga-probe", jobId: "skill-update-dry" }, OPERATOR_CALLER, { mode: "simulate" });
      assert.equal(dry.ok, true, JSON.stringify(dry));
      assert.equal(resolve((dry as { output: any }).output.refreshedFrom), resolve(programDir), "the dry run names the program's package");
      assert.match(readFileSync(join(skillsCopy, "foga-probe", "SKILL.md"), "utf8"), /Changes in 2\.1\.0/, "a dry run touches nothing");
      const refreshed = await catalog.invoke(nodeS, "skill_update", { skill: "foga-probe" }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(refreshed.ok, true, JSON.stringify(refreshed));
      const r = (refreshed as { output: any }).output;
      assert.equal(r.version, u.version + 1);
      assert.equal(r.previousPackageHash.toLowerCase(), u.packageHash.toLowerCase());
      assert.equal(resolve(r.refreshedFrom), resolve(programDir));
      assert.equal(r.previousCopy, `${join(skillsCopy, "foga-probe")}.before-${u.packageHash.slice(2, 10)}`);
      assert.ok(existsSync(r.previousCopy), "the old copy is kept beside the skill");
      assert.match(readFileSync(join(r.previousCopy, "SKILL.md"), "utf8"), /Changes in 2\.1\.0/);
      assert.doesNotMatch(readFileSync(join(skillsCopy, "foga-probe", "SKILL.md"), "utf8"), /Changes in 2\.1\.0/, "the copy is the program's package now");
      assert.deepEqual(readSkillDir(join(skillsCopy, "foga-probe")), readSkillDir(programDir));
      const programPkg = buildSkillPackage(readSkillDir(programDir), { version: r.version, previousPackageHash: u.packageHash });
      assert.equal(r.packageHash.toLowerCase(), programPkg.packageHash.toLowerCase(), "the program's package with the token's lineage");
      await k.blockNumber();
      const afterRefresh = await k.skills.skillOf(BigInt(cell.skills["foga-probe"].tokenId));
      assert.equal(afterRefresh.packageHash.toLowerCase(), r.packageHash.toLowerCase());
      assert.equal(Number(afterRefresh.version), r.version);
      const heldR = await nodeS.heldSkills();
      assert.equal(heldR.find((h) => h.name === "foga-probe")!.packageHash.toLowerCase(), r.packageHash.toLowerCase(), "the refreshed copy agrees with the token");
      const again = await catalog.invoke(nodeS, "skill_update", { skill: "foga-probe", jobId: "skill-update-again" }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(again.ok, false);
      assert.match((again as { reason: string }).reason, /the program's package is the same; nothing to update/);

      // --- a copy newer than the program's package (an older program run against a cell that saw a newer one) is left alone
      const manifestPath = join(skillsCopy, "foga-probe", "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      writeFileSync(manifestPath, JSON.stringify({ ...manifest, skillVersion: "9.9.9" }, null, 2) + "\n");
      const newer = await catalog.invoke(nodeS, "skill_update", { skill: "foga-probe" }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(newer.ok, true, JSON.stringify(newer));
      assert.equal((newer as { output: any }).output.refreshedFrom, null, "a changed copy is committed as it is");
      const older = await catalog.invoke(nodeS, "skill_update", { skill: "foga-probe", jobId: "skill-update-older" }, OPERATOR_CALLER, { mode: "act" });
      assert.equal(older.ok, false);
      assert.match((older as { reason: string }).reason, /the program's package of foga-probe is older \(manifest 2\.0\.0\); nothing to update/);
      assert.match(readFileSync(manifestPath, "utf8"), /9\.9\.9/, "the copy stays");
    } finally {
      nodeS.close();
    }
  } finally {
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
