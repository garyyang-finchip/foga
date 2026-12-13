import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JsonRpcProvider, Wallet, ZeroAddress, getAddress } from "ethers";
import { dataUriJcs, jcs, keccakJcs, sha256Hex } from "../src/core/canonical.js";
import { COEV_ROLES, CarryMode, IntakeMode, Severity, charterEnvelope, feedbackEnvelope, materialHash, objectiveEnvelope } from "../src/core/coevolution.js";
import { FOGA_ACTIONS, Intake, Mandate, SelectorKind, type TaskRef } from "../src/core/str.js";
import { Activation, Admission, Boundary, Contributions, ObjectiveKind, authorities, byAddress, byRole, bytes32Label, initiator, none, originKind, packHashes, roleId, specHashOf, taskOriginRef, term, type SwarmSpec } from "../src/core/swarm.js";
import { nativeTerms } from "../src/core/tenders.js";
import { anvilKeys } from "../src/genesis/roles.js";
import { Kernel } from "../src/kernel/kernel.js";
import { anvilPath, bornCell, foga, ok, startAnvil } from "./helpers/anvil-cell.js";

/**
 * ERC-8536 and ERC-8537 in the node, the member's side (3.0.0; docs/recruitment.md, docs/coevolution.md; D8, D9, D13): a
 * coordinator forms a swarm whose ADMIT authority is the placement adapter, the task's publisher names it the recruiter, it
 * opens a call and a round. Cell D assents through its account — the bonded declaration its role asks for, the application
 * under the current charter, the assent to the terms it holds (another terms document is refused) — and, once delivered,
 * its seat authorizes FOGA's actions. In the coordinator's session D commits a blind draft (its reveal before the deadline
 * is refused), reveals it, answers feedback on it and proposes a revision with its lineage; the material is published. A
 * second, undelivered placement does not authorize an act in a session bound to it, and is withdrawn. Skipped without anvil.
 */
const PORT = 8674;
const RPC = `http://127.0.0.1:${PORT}`;
const AUTHOR = roleId("author");
const COORDINATOR = roleId("coordinator");

test("ERC-8536 and ERC-8537 in the node: assent, delivery, seat, blind draft, response, revision; an undelivered seat authorizes nothing", { timeout: 1_500_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-str-"));
  const plain = new JsonRpcProvider(RPC, undefined, { staticNetwork: true, cacheTimeout: -1 });
  try {
    const D = await bornCell(RPC, dir, "D");
    const keys = anvilKeys();
    const k = await Kernel.open({ worldPath: D.worldPath, rpc: RPC, storePath: join(dir, "coordinator.sqlite"), keys: { W: keys.W, E: keys.E, "operator.C": keys["operator.C"] } });
    const W = k.address("W");
    const E = k.address("E");
    const C = k.address("operator.C");
    const opKey = { FOGA_OPERATOR_KEY: D.keys.operator.privateKey };
    // the driver's reads are made at the highest block it has seen: after the cell's own transactions it reads the head again
    const run = async (args: string[], what: string) => {
      const r = ok(foga(RPC, args, opKey), what);
      await k.blockNumber();
      return r;
    };
    const swarms = k.swarms;
    const str = k.str;
    const coev = k.coev;
    const tasks = k.tenders.address;
    const e8004 = k.world.address("8447/ERC8004Eligibility");
    try {
      // --- the coordinator's swarm, for the task W is about to mint
      const predicted = await k.tenders.nextId();
      const phase = { name: "drafting", boundary: "OPEN", admission: "RECRUIT" };
      const roles = [{ roleId: COORDINATOR, name: "sai.role.coordinator" }, { roleId: AUTHOR, name: "sai.role.author", eligibility: { module: e8004 } }];
      const pack = { version: 1, origin: { kind: "sai.origin.task", ref: taskOriginRef(k.chainId, tasks, predicted) }, charter: { path: "charter.md", digest: `sha256:${sha256Hex("a node test swarm").slice(2)}` }, objective: { kind: "TERMINAL", goal: `Deliver task ${predicted}` }, mode: { phases: [phase] }, roles };
      const spec: SwarmSpec = {
        roles: [
          { roleId: COORDINATOR, min: 0, max: 1, eligibility: ZeroAddress, selfJoin: true },
          { roleId: AUTHOR, min: 1, max: 2, eligibility: e8004, selfJoin: false },
        ],
        phases: [{ name: bytes32Label("drafting"), payoff: term.payoff("shared"), topology: term.topology("partitioned"), coordination: term.coordination("collective"), boundary: Boundary.OPEN, admission: Admission.RECRUIT, inputWindow: 0, descriptorHash: sha256Hex(jcs(phase)) }],
        authorities: authorities({ ACTIVATE: none, ABORT: initiator, SUSPEND: initiator, RESUME: initiator, ADVANCE: none, CONCLUDE: initiator, DISSOLVE: initiator, SUCCEED: none, ADMIT: byAddress(str.adapterAddress), REMOVE: initiator, REINSTATE: initiator, AMEND: initiator, ATTACH: initiator, DETACH: initiator, SET_ACCOUNT: initiator, REPRESENT: byRole(COORDINATOR) }),
        activation: Activation.ROSTER_MET,
        contributions: Contributions.MEMBERS,
        minMembers: 1,
        maxMembers: 3,
        recruitmentWindow: 7 * 86400,
        maxDuration: 30 * 86400,
        inactivityTimeout: 0,
        ineligibleGrace: 86400,
        settlementWindow: 7 * 86400,
        amendmentExitWindow: 86400,
        descriptorHash: sha256Hex(jcs({ roles, mode: pack.mode })),
      };
      const hashes = packHashes({ ...pack, specHash: specHashOf(spec) });
      const formed = await k.call("form", "E", swarms.address, swarms.contract().interface, "form", [spec, hashes.charterHash, hashes.commitmentHash, hashes.charterURI, "0x" + "00".repeat(32), { kind: originKind("task"), ref: taskOriginRef(k.chainId, tasks, predicted) }, { objectiveHash: hashes.objectiveHash, kind: ObjectiveKind.TERMINAL, acceptanceAuthority: k.world.address("8447/SwarmTenderAdapter"), obligation: { chainId: k.chainId, target: tasks, id: predicted }, milestoneCount: 0 }]);
      const swarmId = swarms.swarmIdFromReceipt(formed.receipt);

      // --- the task, the publisher's mandate, the call, the adapter's authorization, a round
      const now0 = await k.blockTimestamp();
      const reward = 10n ** 15n;
      void now0;
      const mint = await k.call("mint", "W", tasks, k.tenders.contract().interface, "mintTask", k.tenders.mintArgs({ to: W, updateAuthority: W, acceptanceAuthority: W, tdHash: keccakJcs({ td: "foga.task/1", kind: "document" }), taskHash: sha256Hex("node test task"), taskURI: dataUriJcs({ task: "node test" }), terms: nativeTerms(reward) }));
      const tokenId = k.tenders.tokenIdFromReceipt(mint.receipt);
      assert.equal(tokenId, predicted);
      const binding = await k.tenders.contract().taskOf(tokenId);
      const task: TaskRef = { chainId: BigInt(k.chainId), target: tasks, id: tokenId, version: BigInt(binding.version), taskHash: binding.taskHash };
      const scopeHash = keccakJcs({ kind: "recruitment-scope", roles: [{ role: "author", seats: 2 }] });
      const mandate = await k.call("mandate", "W", str.registryAddress, str.registry().interface, "registerMandate", [task, str.taskSourceAddress, E, scopeHash, now0 + 30 * 86400]);
      const mandateId = str.mandateIdFromReceipt(mandate.receipt);
      const requirement = { kind: "composition-requirement", roles: [{ role: "author", min: 1 }] };
      const called = await k.call("call", "E", str.registryAddress, str.registry().interface, "openCall", [{ task, source: str.taskSourceAddress, mandate: Mandate.DELEGATED, mandateId, sink: str.adapterAddress, swarmId, requirementHash: keccakJcs(requirement), requirement: [{ roleId: AUTHOR, min: 1, max: 0 }], uri: dataUriJcs(requirement) }]);
      const callId = str.callIdFromReceipt(called.receipt);
      const swarmPhase = (await swarms.getSwarm(swarmId)).phase;
      await k.call("authorize", "E", str.adapterAddress, str.adapter().interface, "setCallAuthorization", [swarmId, callId, swarmPhase, [AUTHOR], true]);
      const terms = { kind: "round-terms", duty: "draft versions in the swarm's session and answer material feedback", actions: [FOGA_ACTIONS.candidate, FOGA_ACTIONS.feedback, FOGA_ACTIONS.vote, FOGA_ACTIONS.submit] };
      const openRound = async (label: string) => {
        const start = await k.blockTimestamp();
        const r = await k.call(`round.${label}`, "E", str.registryAddress, str.registry().interface, "openRound", [callId, { policyHash: keccakJcs({ kind: "round-policy", label }), termsHash: keccakJcs(terms), intake: Intake.BATCH, selectorKind: SelectorKind.MODULE, selector: str.bidSelectionAddress, screen: ZeroAddress, bond: ZeroAddress, observer: E, assentUntil: start + 3600, deliverUntil: start + 4 * 86400, cureWindow: 3600, phase: swarmPhase, roles: [{ roleId: AUTHOR, min: 1, max: 1 }] }]);
        return str.roundIdFromReceipt(r.receipt);
      };
      const round1 = await openRound("1");
      const termsPath = join(dir, "terms.json");
      writeFileSync(termsPath, JSON.stringify(terms));

      // --- D assents through its account; other terms are refused
      const otherTerms = join(dir, "other-terms.json");
      writeFileSync(otherTerms, JSON.stringify({ ...terms, duty: "something else" }));
      const refusedTerms = foga(RPC, ["recruitment", "assent", "--round", round1, "--role", "author", "--bid", "1000", "--terms", otherTerms, "--config", D.configPath], opKey);
      assert.notEqual(refusedTerms.code, 0);
      assert.match(refusedTerms.stdout, /assents only to the terms it holds/);
      const assent = (await run(["recruitment", "assent", "--round", round1, "--role", "author", "--bid", "1000", "--terms", termsPath, "--config", D.configPath], "recruitment assent")).output;
      assert.equal(assent.declared, true, "the role's eligibility asked for a bonded declaration: made");
      assert.equal(assent.applied, true, "the cell applied to the swarm under its current charter");
      const placement = assent.placementId;
      assert.equal((await swarms.memberStatus(swarmId, D.account)).statusName, "CANDIDATE");
      // the first assent makes ERC-8536 a covenant the cell uses: the manifest is committed again at once (the operator's key is here)
      const manifestOf = () => JSON.parse(readFileSync(join(D.dir, "completeness", "manifest.json"), "utf8"));
      const listed = (m: { entries: { protocol: { bindings: { standard: string }[] } } }, erc: string) => m.entries.protocol.bindings.some((b) => b.standard === erc);
      assert.ok(listed(manifestOf(), "ERC-8536"), "the manifest lists ERC-8536 after the first assent");
      assert.equal(ok(foga(RPC, ["accf", "status", "--as-json", "--config", D.configPath]), "accf status").output.manifest.inStep, true, "and is in step");

      // --- the declaration matures; the coordinator closes the intake, selects and delivers
      const maturity = Number(await k.world.contract("8447/ERC8004Eligibility").maturity());
      await plain.send("evm_increaseTime", [maturity + 5]);
      await plain.send("evm_mine", []);
      await k.blockNumber();
      await k.call("closeIntake.1", "E", str.registryAddress, str.registry().interface, "closeIntake", [round1]);
      await k.call("select.1", "E", str.registryAddress, str.registry().interface, "selectByModule", [round1]);
      await k.call("deliver.1", "E", str.registryAddress, str.registry().interface, "deliver", [placement]);
      assert.equal((await swarms.memberStatus(swarmId, D.account)).statusName, "ACTIVE", "the adapter admitted D");
      const st = ok(foga(RPC, ["recruitment", "status", "--config", D.configPath]), "recruitment status").output;
      const mine = st.placements.find((p: any) => p.placementId === placement);
      assert.equal(mine.state, "DELIVERED");
      assert.equal(mine.seat[FOGA_ACTIONS.candidate].authorized, true, "the seat authorizes a version");
      assert.equal(mine.seat[FOGA_ACTIONS.feedback].authorized, true);

      // --- the coordinator's session: D's blind draft, its reveal, the feedback it answers, its revision
      const charter = charterEnvelope({ question: `Draft the deliverable of task ${tokenId}`, participants: [{ address: E, roles: ["HOST", "REVIEW", "SELECT"] }, { address: D.account, roles: ["PROPOSE"] }, { address: C, roles: ["PROPOSE"] }], interactionProfile: "island-groups" });
      const objective = objectiveEnvelope({ goal: "one page", evaluationBasis: "the task's acceptance" });
      const s0 = await k.blockTimestamp();
      const config = { charterHash: materialHash(charter), objectiveHash: materialHash(objective), intakeMode: IntakeMode.ONCHAIN, carryMode: CarryMode.NONE, maxRounds: 4, intakeWindow: 0, minIntake: 0, openProposals: false, openFeedback: false, authorMaySelect: false, blindFirstRound: true, commitDeadline: s0 + 600, revealDeadline: s0 + 1200 };
      const opened = await k.call("session", "E", coev.address, coev.contract().interface, "openSession", [config]);
      const sessionId = coev.sessionIdFromReceipt(opened.receipt);
      await k.call("roles.D", "E", coev.address, coev.contract().interface, "grantRoles", [sessionId, D.account, COEV_ROLES.PROPOSE]);
      await k.call("roles.C", "E", coev.address, coev.contract().interface, "grantRoles", [sessionId, C, COEV_ROLES.PROPOSE]);
      const draftPath = join(dir, "draft.md");
      writeFileSync(draftPath, "# A note\n\nOpen one stream on your unit.\n");
      const committed = (await run(["coev", "commit", "--session", sessionId.toString(), "--material", draftPath, "--title", "D's draft", "--placement", placement, "--config", D.configPath], "coev commit")).output;
      assert.equal((await coev.commitmentOf(sessionId, D.account)).state, "COMMITTED");
      assert.ok(listed(manifestOf(), "ERC-8537"), "the first part in a session makes ERC-8537 a covenant the cell uses");
      const early = foga(RPC, ["coev", "reveal", "--session", sessionId.toString(), "--config", D.configPath], opKey);
      assert.notEqual(early.code, 0, "a reveal before the commit deadline is refused: the draft stays private");
      assert.match(early.stdout, /stay private/);
      await plain.send("evm_increaseTime", [610]);
      await plain.send("evm_mine", []);
      await k.blockNumber();
      const revealed = (await run(["coev", "reveal", "--session", sessionId.toString(), "--config", D.configPath], "coev reveal")).output;
      assert.equal(revealed.contentHash, committed.contentHash);
      const seed = BigInt(revealed.candidateId);
      const seedView = await coev.candidate(seed);
      assert.equal(seedView.derivation, "SEED");
      assert.equal(getAddress(seedView.author), getAddress(D.account));
      assert.ok(JSON.parse(readFileSync(join(D.dir, "coevolution", sessionId.toString(), "candidates", `${seed}.json`), "utf8")).body.includes("Open one stream"), "the revealed draft is published");
      await plain.send("evm_increaseTime", [610]);
      await plain.send("evm_mine", []);
      await k.blockNumber();
      await k.call("advance", "E", coev.address, coev.contract().interface, "advanceRound", [sessionId]);
      const fb = feedbackEnvelope({ claim: "Say what happens when the books and the chain disagree.", proposedResolution: "Add the reconciliation rule." });
      const filed = await k.call("feedback.C", "operator.C", coev.address, coev.contract().interface, "fileFeedback", [sessionId, seed, Severity.MATERIAL, materialHash(fb), "0x" + "00".repeat(32)]);
      const feedbackId = coev.statementIdFromReceipt(filed.receipt);
      const answered = (await run(["coev", "respond", "--session", sessionId.toString(), "--feedback", feedbackId.toString(), "--disposition", "adopted", "--answer", "The revision adds the reconciliation rule.", "--config", D.configPath], "coev respond")).output;
      assert.equal((await coev.statement(BigInt(answered.statementId))).kind, "RESPONSE");
      const twice = foga(RPC, ["coev", "propose", "--session", sessionId.toString(), "--material", draftPath, "--derivation", "recombination", "--parents", `${seed},${seed}`, "--config", D.configPath], opKey);
      assert.notEqual(twice.code, 0, "a parent named twice is refused");
      assert.match(twice.stdout, /named twice/);
      const v2Path = join(dir, "v2.md");
      writeFileSync(v2Path, "# A note\n\nOpen one stream on your unit. Reconcile the cash account to the chain at every close.\n");
      const proposed = (await run(["coev", "propose", "--session", sessionId.toString(), "--material", v2Path, "--derivation", "revision", "--parents", seed.toString(), "--influences", feedbackId.toString(), "--config", D.configPath], "coev propose")).output;
      const v2 = BigInt(proposed.candidateId);
      assert.equal((await coev.candidate(v2)).derivation, "REVISION");
      assert.deepEqual((await coev.parents(v2)).map((p) => p.candidateId), [seed]);
      assert.deepEqual(await coev.influences(v2), [feedbackId]);
      const cs = ok(foga(RPC, ["coev", "status", "--config", D.configPath]), "coev status").output;
      const session = cs.sessions.find((x: any) => x.sessionId === sessionId.toString());
      assert.equal(session.placementId, placement, "the session is bound to D's placement");
      assert.deepEqual(session.records.map((r: any) => r.kind).sort(), ["candidate", "commitment", "response", "seed"]);

      // --- a second round: an undelivered placement authorizes nothing, and is withdrawn
      await k.call("closeRound.1", "E", str.registryAddress, str.registry().interface, "closeRound", [round1]);
      const round2 = await openRound("2");
      const assent2 = (await run(["recruitment", "assent", "--round", round2, "--role", "author", "--bid", "900", "--terms", termsPath, "--config", D.configPath], "recruitment assent 2")).output;
      assert.equal(assent2.declared, false, "the declaration stands");
      assert.equal(assent2.applied, false, "D is a member already");
      const s1 = await k.blockTimestamp();
      const opened2 = await k.call("session2", "E", coev.address, coev.contract().interface, "openSession", [{ ...config, blindFirstRound: false, commitDeadline: 0, revealDeadline: 0, charterHash: materialHash({ ...charter, question: "another" }), maxRounds: 2 }]);
      const session2 = coev.sessionIdFromReceipt(opened2.receipt);
      await k.call("roles2.D", "E", coev.address, coev.contract().interface, "grantRoles", [session2, D.account, COEV_ROLES.PROPOSE]);
      void s1;
      const unseated = foga(RPC, ["coev", "propose", "--session", session2.toString(), "--material", v2Path, "--derivation", "import", "--placement", assent2.placementId, "--config", D.configPath], opKey);
      assert.notEqual(unseated.code, 0, "an act under a placement that is not delivered is refused (D9)");
      assert.match(unseated.stdout, /does not authorize/);
      const withdrawn = (await run(["recruitment", "withdraw", "--placement", assent2.placementId, "--config", D.configPath], "recruitment withdraw")).output;
      assert.equal(withdrawn.state, "WITHDRAWN");
    } finally {
      k.close();
    }
  } finally {
    plain.destroy();
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
