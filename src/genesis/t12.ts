import { getAddress, keccak256, parseEther, solidityPacked, toUtf8Bytes, ZeroAddress } from "ethers";
import { accountRef, dataUriJcs, jcs, keccakJcs, sha256Hex } from "../core/canonical.js";
import { COEV_ROLES, Derivation, FOGA_SUBMISSION_PURPOSE, IntakeCode, IntakeMode, OutcomeResult, ReviewVerdict, Response, SelectionStatus, Severity, CarryMode, candidateEnvelope, charterEnvelope, derivationNote, feedbackEnvelope, materialHash, objectiveEnvelope, outcomeEnvelope, purposeOf, seedCommitment, selectionEnvelope } from "../core/coevolution.js";
import { FOGA_POLICY_ID, authorizationDocument, carryOverPosting, gasPosting, incomePosting, journalOf, periodBounds, periodOf, recomputationReport, resolveCellJournal, reviewInputOf, streamDescriptor, streamInput, unattributedPosting, closeReference, nativeDenomination, type StreamContext, type UnitBinding } from "../core/ledger.js";
import type { JournalPosting, CloseSpec } from "../core/atb-resolve.js";
import { FOGA_ACTION_LIST, FOGA_ACTIONS, Intake, Mandate, SelectorKind, actionRefOf, actionRoot, type TaskRef } from "../core/str.js";
import { Activation, Admission, Boundary, Contributions, ObjectiveKind, SwarmAccountRef, authorities, byAddress, byRole, bytes32Label, initiator, none, originKind, packHashes, roleId, specHashOf, taskOriginRef, term, type SwarmSpec } from "../core/swarm.js";
import { nativeTerms } from "../core/tenders.js";
import { Cell } from "../kernel/cell.js";
import { operatorScope, type ScopeGroup } from "./operator-scope.js";
import type { Genesis } from "./scenario.js";

export const ROLE_COORDINATOR12 = roleId("coordinator");
export const ROLE_AUTHOR = roleId("author");
/** ERC-8537 0.3.0: the session's minimum intake (s) — a candidate's intake cannot be closed earlier (coev.intake.early). */
export const COEV_MIN_INTAKE = 60;

/**
 * T12 — one swarm's work across three covenants (3.0.0; D16). The swarm delivers; its members' parts are recruited,
 * recorded and paid, and one member's books show what it earned.
 *  (0) The owners open what their cells' parts need on their accounts (D1, D18: the owner configures the calls).
 *  (1) A-prime's account opens a Self stream on its ERC-8454 unit as the unit's Definition Controller (ERC-8548, D1).
 *  (2) B forms a swarm whose ADMIT authority is ERC-8536's placement adapter, for the task W is about to mint; the swarm
 *      account is bound; every member declares its agent for the swarm (ERC8004Eligibility).
 *  (3) W mints the task with an admission policy that admits the swarm account alone (ERC-8414's admission slot).
 *  (4) W, the task's publisher, names B the task version's recruiter (a DELEGATED mandate); B opens the call into its
 *      swarm, authorizes the call in the adapter for one phase and one role, and opens a batch round selected by bid.
 *  (5) A-prime and C apply to join on the swarm themselves and assent to the round's terms through their accounts (D8);
 *      the intake closes, the module ranks the pool, B delivers both placements and the swarm reports them ACTIVE.
 *  (6) What a seat authorizes is read back for each action (D9); a lapse is reported and cured (D10).
 *  (7) B hosts a coevolution session bound to the task version and the swarm (ERC-8537, D11-D15): a salted blind first
 *      round, a third participant's commitment forfeited at the reveal deadline, C's material feedback on A-prime's
 *      version, A-prime's answer and a recombination of both versions with a new element prompted by the feedback, the
 *      review that closes the objection, and B's selection for the submission.
 *  (8) The submission passes FOGA's gate (D14) and goes from the swarm account; the task's policy refuses A-prime
 *      submitting itself; W accepts; B reports the outcome with the task's own transactions (D12).
 *  (9) The swarm account pays A-prime and C their shares.
 * (10) A member-direct test task: a policy that admits the swarm's seated authors; A-prime submits and is paid, a
 *      non-member and a member of another role are refused.
 * (11) A-prime's operator closes the first period through the account; C recomputes it from the published journal in
 *      the stream's own context and records a Recomputation review (D2); the close is cited with its context (D5).
 * (12) A-prime's owner rotates the operator: the old key's close is refused, the new key closes the next period; then the
 *      owner hands the cell back to its own operator key, so the world's roles stay what the steps before rely on.
 */
export async function t12(g: Genesis): Promise<void> {
  const k = g.kernel;
  const W = "W";
  const names = [
    "atb.stream.opened", "swarm12.formed", "tender.policy.fixed", "str.mandate.registered", "str.mandate.stranger", "str.call.opened", "str.assent.wrongTerms", "str.assented",
    "str.pool.ranked", "str.placement.delivered", "str.members.active", "str.coverage.met", "str.selection.frozen", "str.terms.twoSided", "str.authorizedFor", "str.authorizedFor.outside", "str.lapse.cured", "coev.session.bound",
    "coev.seed.early", "coev.seed.wrongSalt", "coev.seed.revealed", "coev.seed.forfeited", "coev.intake.early", "coev.closure.open", "coev.crossover", "coev.mutation", "coev.intake.filed", "coev.closure.satisfied",
    "coev.selection.standing", "coev.gate.refused", "coev.gate.passed", "tender.policy.swarmOnly", "tender.accepted", "coev.outcome.reported", "swarm12.distributed", "tender.policy.member",
    "tender.policy.stranger", "tender.policy.otherRole", "atb.reconciled", "atb.close.hash", "atb.close.stranger", "atb.recompute.consistent", "atb.authorization.recorded", "atb.reference", "atb.rotation.oldRefused", "atb.rotation.newCloses", "atb.rotation.restored",
  ];
  if (!k.str.available || !k.coev.available || !k.books.available) {
    for (const n of names) g.skipped("T12", n, "the world has no ERC-8536 recruitment, ERC-8537 coevolution or ERC-8548 registry");
    return;
  }
  const primeAddress = k.fact<string>("T9.Aprime.address");
  if (!primeAddress) {
    for (const n of names) g.skipped("T12", n, "A-prime does not exist (T9 did not run)");
    return;
  }
  const chainId = g.chainId;
  const G = k.address("G");
  const A0 = g.cell("A");
  const A = new Cell(k, "A-prime", primeAddress, { owner: A0.roles.owner, operator: A0.roles.operator, guardian: G });
  const B = g.cell("B");
  const C = g.cell("C");
  const t = g.timing.t12;
  const tasks = k.tenders.address;
  const swarmsAddress = k.swarms.address;
  const swarmIface = k.swarms.contract().interface;
  const str = k.str;
  const coev = k.coev;
  const books = k.books;

  // --- (0) the owners open what each cell's part needs, the account's calls (D1, D18)
  const groupsOf: Record<string, ScopeGroup[]> = { Aprime: ["organization-member", "recruitment-member", "coevolution", "ledger"], B: ["recruitment-coordinator", "coevolution-host"], C: ["recruitment-member", "coevolution", "ledger"] };
  for (const [X, cell] of [["Aprime", A], ["B", B], ["C", C]] as const) {
    const scope = operatorScope(k, groupsOf[X]);
    await cell.admin(`T12.${X}.scope`, "setOperatorAllowedBatch", [scope.targets, scope.selectors, true]);
  }

  // --- (1) A-prime's books: a Self stream on its unit, the account the issuer (D1)
  const unitId = BigInt(k.requireFact<string>("T9.Aprime.unitId"));
  const unitVersion = await k.units.latestVersion(unitId);
  const boundaryHash = (await k.units.versionOf(unitId, unitVersion)).boundaryHash;
  const unit: UnitBinding = { unitRegistry: k.units.registryAddress, unitId, unitVersion, boundaryHash };
  const openedFrom = await k.memo<number>("T12.atb.openedFrom", async () => await k.blockTimestamp());
  const periodSeconds = t.ledgerPeriod;
  const descriptor = streamDescriptor({ chainId, issuer: A.address, unit, openedFrom, periodSeconds });
  const authDoc = authorizationDocument({ chainId, issuer: A.address, unit, validFrom: openedFrom });
  const opened = await A.execute("T12.Aprime.atb.open", books.registryAddress, books.encodeOpenStream(streamInput({ chainId, issuer: A.address, unit, openedFrom, periodSeconds, authorizationURI: dataUriJcs(authDoc), descriptorURI: dataUriJcs(descriptor) })), { by: "owner" });
  const streamId = books.streamIdFromReceipt(opened.receipt);
  k.setFact("T12.atb.streamId", streamId.toString());
  const stream = await books.stream(streamId);
  g.check("T12", "atb.stream.opened", getAddress(stream.issuer) === getAddress(A.address) && stream.basis === 1 && stream.measurement === 2 && stream.authorizationKind === 1 && stream.authorizationVerified && stream.policyId === FOGA_POLICY_ID && stream.unit.unitId === unitId && stream.journal === ZeroAddress, `stream ${streamId}: issuer the account ${A.address}, Self, Financial, authorization by the unit's Definition Controller verified on chain, FOGA's policy ${FOGA_POLICY_ID.slice(0, 10)}…, unit ${unitId} v${unitVersion}, commit-only (Tier A); periods of ${periodSeconds} s from ${openedFrom}`);
  const ctx: StreamContext = { chainId, issuer: A.address, streamId, unit, openedFrom, periodSeconds, authorizationHash: keccakJcs(authDoc) };

  // --- (2) the swarm, formed before its task exists: its objective names the token the task will be
  const composite = await k.deploy("T12.deploy.eligibility", W, "swarm-ai-framework:CompositeEligibility", [[g.world.address("8447/ERC8004Eligibility"), g.world.address("8447/IdentityStateEligibility")], true]);
  const predicted = BigInt(await k.memo<string>("T12.task.predictedId", async () => (await k.tenders.nextId()).toString()));
  const phase = { name: "drafting", payoff: "sai.payoff.shared", topology: "sai.topology.partitioned", coordination: "sai.coordination.collective", boundary: "OPEN", admission: "RECRUIT", inputWindow: 0, description: "The authors draft the deliverable in a coevolution session hosted by the coordinator; the coordinator submits the selected version from the swarm account." };
  const roles = [
    { roleId: ROLE_COORDINATOR12, name: "sai.role.coordinator", description: "Forms the swarm, recruits the authors under the publisher's mandate, hosts the session, selects, submits from the swarm account (REPRESENT) and distributes", eligibility: { module: composite.address, description: "an ERC-8004 agent declared for the swarm and matured; an ACTIVE anchor" } },
    { roleId: ROLE_AUTHOR, name: "sai.role.author", description: "Drafts versions of the deliverable; seated only through an ERC-8536 placement (the adapter admits)", eligibility: { module: composite.address, description: "an ERC-8004 agent declared for the swarm and matured; an ACTIVE anchor" } },
  ];
  const pack = {
    version: 1,
    origin: { kind: "sai.origin.task", ref: taskOriginRef(chainId, tasks, predicted), description: `Formed by cell B to deliver task ${predicted}, recruited under the publisher's mandate (ERC-8536)` },
    charter: { path: "charter.md", digest: `sha256:${sha256Hex("FOGA genesis T12 swarm charter v1: a coordinator and two recruited authors, one task, the work recorded in a coevolution session, the reward shared by the authors.").slice(2)}` },
    objective: { kind: "TERMINAL", goal: `Deliver the accepted fulfillment of task ${predicted}.`, successCriteria: ["The swarm account's submission is accepted by the task's acceptance authority"], acceptance: { kind: "obligation", authority: g.world.address("8447/SwarmTenderAdapter"), obligation: { chainId, target: tasks, id: predicted.toString() } } },
    commitment: { allocation: [{ phase: "drafting", rule: "authors-equal", description: "The reward is paid to the swarm account; the coordinator pays each author half of it." }], costs: ["Gas of each member's own transactions"], externalActions: ["The coordinator submits the selected version to the task from the swarm account"] },
    mode: { namedProfile: "cooperation", phases: [phase] },
    roles,
  };
  const spec: SwarmSpec = {
    roles: [
      { roleId: ROLE_COORDINATOR12, min: 1, max: 1, eligibility: composite.address, selfJoin: true },
      { roleId: ROLE_AUTHOR, min: 2, max: 2, eligibility: composite.address, selfJoin: false },
    ],
    phases: [{ name: bytes32Label("drafting"), payoff: term.payoff("shared"), topology: term.topology("partitioned"), coordination: term.coordination("collective"), boundary: Boundary.OPEN, admission: Admission.RECRUIT, inputWindow: 0, descriptorHash: sha256Hex(jcs(phase)) }],
    authorities: authorities({ ACTIVATE: none, ABORT: initiator, SUSPEND: initiator, RESUME: initiator, ADVANCE: none, CONCLUDE: initiator, DISSOLVE: initiator, SUCCEED: none, ADMIT: byAddress(str.adapterAddress), REMOVE: initiator, REINSTATE: initiator, AMEND: initiator, ATTACH: initiator, DETACH: initiator, SET_ACCOUNT: initiator, REPRESENT: byRole(ROLE_COORDINATOR12) }),
    activation: Activation.ROSTER_MET,
    contributions: Contributions.MEMBERS,
    minMembers: 3,
    maxMembers: 3,
    recruitmentWindow: 7 * 86400,
    maxDuration: 30 * 86400,
    inactivityTimeout: 0,
    ineligibleGrace: 86400,
    settlementWindow: 7 * 86400,
    amendmentExitWindow: 86400,
    descriptorHash: sha256Hex(jcs({ roles, mode: pack.mode })),
  };
  const specHash = specHashOf(spec);
  const hashes = packHashes({ ...pack, specHash });
  const form = await B.execute("T12.B.form", swarmsAddress, k.swarms.encodeForm(spec, hashes.charterHash, hashes.commitmentHash, hashes.charterURI, { kind: originKind("task"), ref: taskOriginRef(chainId, tasks, predicted) }, { objectiveHash: hashes.objectiveHash, kind: ObjectiveKind.TERMINAL, acceptanceAuthority: g.world.address("8447/SwarmTenderAdapter"), obligation: { chainId, target: tasks, id: predicted }, milestoneCount: 0 }));
  const swarmId = k.swarms.swarmIdFromReceipt(form.receipt);
  k.setFact("T12.swarmId", swarmId);
  const swarmAcc = await k.deploy("T12.deploy.swarmAccount", W, "swarm-ai-framework:SwarmAccount", [swarmsAddress, swarmId, B.address]);
  const swarmAccount = new SwarmAccountRef(g.world, swarmAcc.address);
  k.setFact("T12.swarmAccount", swarmAcc.address);
  await B.execute("T12.B.setAccount", swarmsAddress, k.swarms.encodeSetAccount(swarmId, swarmAcc.address));
  await B.admin("T12.B.scope.swarmAccount", "setOperatorAllowed", [swarmAcc.address, swarmAccount.executeSelector, true]);
  await B.admin("T12.B.class.swarmAccount", "setCommitmentClass", [swarmAcc.address, swarmAccount.executeSelector, true]);
  const erc8004Elig = g.world.contract("8447/ERC8004Eligibility");
  const [bond, maturity] = await Promise.all([erc8004Elig.bond().then(BigInt), erc8004Elig.maturity().then(Number)]);
  const agents = { Aprime: BigInt(k.requireFact<string>("T1.A.agentId")), B: BigInt(k.requireFact<string>("T1.B.agentId")), C: BigInt(k.requireFact<string>("T1.C.agentId")) };
  for (const [X, cell] of [["Aprime", A], ["B", B], ["C", C]] as const) {
    await cell.execute(`T12.${X}.declareAgent`, g.world.address("8447/ERC8004Eligibility"), erc8004Elig.interface.encodeFunctionData("declareAgent", [swarmId, agents[X]]), { value: bond });
  }
  const declaredAt = Math.max(...(await Promise.all([A, B, C].map(async (c) => Number((await erc8004Elig.declarationOf(swarmId, c.address)).declaredAt)))));
  const nowD = await k.blockTimestamp();
  if (nowD < declaredAt + maturity) await k.advanceTime(declaredAt + maturity - nowD, `the ERC8004Eligibility maturity of the T12 declarations (${maturity} s)`);
  await B.execute("T12.B.join", swarmsAddress, k.swarms.encodeJoin(swarmId, ROLE_COORDINATOR12, hashes.charterHash));
  const swarm = await k.swarms.getSwarm(swarmId);
  g.check("T12", "swarm12.formed", swarm.specHash === specHash && getAddress(swarm.account) === getAddress(swarmAcc.address) && ["FORMING", "ACTIVE", "CONCLUDING"].includes(swarm.stateName), `swarm ${swarmId.slice(0, 10)}…: ${swarm.stateName}, spec ${specHash.slice(0, 10)}…, ADMIT the placement adapter ${str.adapterAddress}, REPRESENT the coordinator role, account ${swarmAcc.address}; its objective names task ${predicted} before it is minted`);

  // --- (3) the task, with an admission policy that admits the swarm account alone (fixed at mint)
  const reward = parseEther("0.002");
  const deliverable = { schema: "foga.task/1", kind: "document", title: "A one-page operating note for agents that keep their own books", acceptance: { mode: "judge", authority: k.address(W) }, deliverable: "a coevolution/candidate/v1 envelope (text/markdown); resultHash = keccak256 of its JCS form", swarm: swarmId };
  const taskHash = sha256Hex(JSON.stringify(deliverable));
  const policy1 = await k.deploy("T12.deploy.policy.swarm", W, "foga:FogaSwarmAdmission", [tasks, 1, swarmAcc.address, ZeroAddress, "0x" + "00".repeat(32), "0x" + "00".repeat(32)]);
  const mint = await k.call("T12.D.mint", W, tasks, k.tenders.contract().interface, "mintTask", k.tenders.mintArgs({ to: k.address(W), updateAuthority: k.address(W), acceptanceAuthority: k.address(W), tdHash: keccakJcs({ td: "foga.task/1", kind: "document" }), taskHash, taskURI: dataUriJcs(deliverable), terms: nativeTerms(reward, { judgmentWindow: BigInt(t.judgmentWindow) }), admissionAuthority: policy1.address }));
  const tokenId = k.tenders.tokenIdFromReceipt(mint.receipt);
  k.setFact("T12.tokenId", tokenId.toString());
  await k.call("T12.D.fund", W, tasks, k.tenders.contract().interface, "fundTask", [tokenId, reward], reward);
  const binding = await k.tenders.contract().taskOf(tokenId);
  const fixedPolicy = await k.tenders.admissionAuthorityOf(tokenId);
  g.check("T12", "tender.policy.fixed", tokenId === predicted && getAddress(fixedPolicy) === getAddress(policy1.address) && k.tenders.hasAdmissionSlot, `task ${tokenId} (as the swarm's objective named it): admission authority ${fixedPolicy}, FOGA's policy admitting the swarm account ${swarmAcc.address} alone at task version ${binding.version}`);

  // --- (4) the mandate (D6), the call, the adapter's authorization, the round (D7)
  const task: TaskRef = { chainId, target: tasks, id: tokenId, version: BigInt(binding.version), taskHash: binding.taskHash };
  const scope = { kind: "recruitment-scope", task: { chainId, target: tasks, id: tokenId.toString(), version: Number(binding.version) }, roles: [{ role: "author", seats: 2 }], budget: "the swarm's reward, shared by the authors", exclusivity: "none" };
  const scopeHash = keccakJcs(scope);
  const until = (await k.memo<number>("T12.str.until", async () => (await k.blockTimestamp()) + 30 * 86400));
  // C's owner sends it through C's account, so the refusal is the registry's (C's operator holds no recruitment scope)
  const strangerMandate = await g.wouldRevert(C, str.registryAddress, str.encodeRegisterMandate(task, C.address, scopeHash, until), "owner");
  g.check("T12", "str.mandate.stranger", strangerMandate !== null && /NotPublisher/.test(strangerMandate), `C, not the task's publisher, naming a recruiter for it reverts: ${strangerMandate}`);
  const mandate = await k.call("T12.D.mandate", W, str.registryAddress, str.registry().interface, "registerMandate", [task, str.taskSourceAddress, B.address, scopeHash, until]);
  const mandateId = str.mandateIdFromReceipt(mandate.receipt);
  const m = await str.registry().getMandate(mandateId);
  g.check("T12", "str.mandate.registered", getAddress(m.recruiter) === getAddress(B.address) && BigInt(m.task.version) === task.version && m.task.taskHash === task.taskHash && !m.revoked, `mandate ${mandateId.slice(0, 10)}…: W, the task's update authority, names B the recruiter for task ${tokenId} at version ${task.version} (content ${task.taskHash.slice(0, 10)}…)`);
  const requirement = { kind: "composition-requirement", roles: [{ role: "author", roleId: ROLE_AUTHOR, min: 2 }], coordinator: { role: "coordinator", seated: "by joining" } };
  const callOpened = await B.execute("T12.B.call", str.registryAddress, str.encodeOpenCall({ task, source: str.taskSourceAddress, mandate: Mandate.DELEGATED, mandateId, sink: str.adapterAddress, swarmId, requirementHash: keccakJcs(requirement), requirement: [{ roleId: ROLE_AUTHOR, min: 2, max: 0 }], uri: dataUriJcs({ kind: "call-document", task: scope.task, requirement }) }));
  const callId = str.callIdFromReceipt(callOpened.receipt);
  k.setFact("T12.str.callId", callId);
  const swarmPhase = (await k.swarms.getSwarm(swarmId)).phase;
  await B.execute("T12.B.authorizeCall", str.adapterAddress, str.encodeSetCallAuthorization(swarmId, callId, swarmPhase, [ROLE_AUTHOR], true));
  const call = await str.call(callId);
  const callAuthorized = await str.callAuthorized(swarmId, callId, swarmPhase, ROLE_AUTHOR);
  g.check("T12", "str.call.opened", call.mandate === Mandate.DELEGATED && call.mandateId === mandateId && getAddress(call.sink) === getAddress(str.adapterAddress) && call.swarmId === swarmId && callAuthorized, `call ${callId.slice(0, 10)}…: DELEGATED under the mandate, sink the swarm placement adapter, roster the swarm; the swarm's initiator authorized the call in the adapter for phase ${swarmPhase}, role author only`);
  const roundStart = await k.memo<number>("T12.str.roundStart", async () => await k.blockTimestamp());
  const terms = { kind: "round-terms", duty: "draft versions of the deliverable in the swarm's coevolution session and answer material feedback within the cure window", pay: "half of the task's reward per author, paid by the swarm account after acceptance", actions: FOGA_ACTION_LIST };
  const termsHash = keccakJcs(terms);
  const policyDoc = { kind: "round-policy", intake: "BATCH", selection: "AscendingBidSelection: lowest bid first; ties in assent order; the role quota caps the seats", bond: "none: each member's ERC8004Eligibility declaration is bonded already", screening: "none" };
  const roundInput = { policyHash: keccakJcs(policyDoc), termsHash, intake: Intake.BATCH, selectorKind: SelectorKind.MODULE, selector: str.bidSelectionAddress, screen: ZeroAddress, bond: ZeroAddress, observer: B.address, assentUntil: roundStart + t.assentWindow, deliverUntil: roundStart + t.deliverWindow, cureWindow: t.cureWindow, phase: swarmPhase, roles: [{ roleId: ROLE_AUTHOR, min: 2, max: 2 }] };
  const roundOpened = await B.execute("T12.B.round", str.registryAddress, str.encodeOpenRound(callId, roundInput));
  const roundId = str.roundIdFromReceipt(roundOpened.receipt);
  k.setFact("T12.str.roundId", roundId);

  // --- (5) each author applies on the swarm, then assents through its account (D8: the account itself, no operator signature)
  const root = actionRoot(FOGA_ACTION_LIST.map(actionRefOf));
  const assentOf = (X: string, cell: Cell, bid: bigint) => ({ roundId, roleId: ROLE_AUTHOR, termsHash, dataHash: keccakJcs({ kind: "application", cell: accountRef(chainId, cell.address), agent: agents[X as "Aprime" | "C"].toString(), claim: "drafts and revises documents under the round's terms" }), actionRoot: root, bid, groupId: "0x" + "00".repeat(32), groupSize: 0, expiresAt: roundStart + t.deliverWindow + 86400, revocable: true, charterHash: "0x" + "00".repeat(32), charterDeadline: 0, charterSig: "0x" });
  const wrongTerms = await g.wouldRevert(A, str.registryAddress, str.encodeAssent({ ...assentOf("Aprime", A, 1000n), termsHash: keccakJcs({ other: "terms" }) }));
  g.check("T12", "str.assent.wrongTerms", wrongTerms !== null && /TermsMismatch/.test(wrongTerms), `an assent to other terms than the round's reverts: ${wrongTerms}`, ["T12.B.closeIntake"]);
  const placements: Record<"Aprime" | "C", string> = { Aprime: "", C: "" };
  for (const [X, cell, bid] of [["Aprime", A, 1000n], ["C", C, 1200n]] as const) {
    await cell.execute(`T12.${X}.applyToJoin`, swarmsAddress, swarmIface.encodeFunctionData("applyToJoin", [swarmId, ROLE_AUTHOR, hashes.charterHash]));
    const assented = await cell.execute(`T12.${X}.assent`, str.registryAddress, str.encodeAssent(assentOf(X, cell, bid)));
    placements[X] = str.placementIdFromReceipt(assented.receipt);
  }
  k.setFact("T12.str.placements", placements);
  const delivered = k.store.get("T12.B.deliver.C")?.status === "confirmed";
  if (!delivered) {
    const before = await Promise.all([A, C].map((c) => k.swarms.memberStatus(swarmId, c.address)));
    g.check("T12", "str.assented", before.every((s) => s.statusName === "CANDIDATE"), `A-prime and C applied on the swarm (accepting its current charter) and assented to the round's terms with bids 1000 and 1200: CANDIDATE on the swarm until delivered (${before.map((s) => s.statusName).join(", ")})`);
  } else g.skipped("T12", "str.assented", "replayed run: the placements were already delivered");
  await B.execute("T12.B.closeIntake", str.registryAddress, str.encodeCloseIntake(roundId));
  await B.execute("T12.B.select", str.registryAddress, str.encodeSelectByModule(roundId));
  const ranked = await Promise.all([placements.Aprime, placements.C].map((p) => str.placement(p)));
  g.check("T12", "str.pool.ranked", ranked.every((p) => p.selection === "DELIVERABLE" && p.ruleRef !== "0x" + "00".repeat(32)), `the frozen pool ranked by AscendingBidSelection: A-prime (1000) and C (1200) selected ${ranked.map((p) => p.selection).join(", ")} under rule ${ranked[0].ruleRef.slice(0, 10)}… (the module and the pool root)`);
  await B.execute("T12.B.deliver.Aprime", str.registryAddress, str.encodeDeliver(placements.Aprime));
  await B.execute("T12.B.deliver.C", str.registryAddress, str.encodeDeliver(placements.C));
  const receipts = await Promise.all([placements.Aprime, placements.C].map((p) => str.placement(p)));
  g.check("T12", "str.placement.delivered", receipts.every((p) => p.state === "DELIVERED" && p.kind === "SEATED" && p.method === "ADMIT" && p.termsVersion >= 1 && p.phase === swarmPhase), `placement receipts: ${receipts.map((p, i) => `${["A-prime", "C"][i]} ${p.state} ${p.kind} by ${p.method}, seat epoch ${p.seatEpoch}, phase ${p.phase}, terms v${p.termsVersion}`).join("; ")}`);
  const statuses = await Promise.all([A, B, C].map((c) => k.swarms.memberStatus(swarmId, c.address)));
  g.check("T12", "str.members.active", statuses.every((s) => s.statusName === "ACTIVE"), `the swarm reports A-prime, B, C ${statuses.map((s) => s.statusName).join(", ")} (read back after each delivery)`);
  if ((await k.swarms.getSwarm(swarmId)).stateName === "FORMING") await k.call("T12.activate", W, swarmsAddress, swarmIface, "activate", [swarmId]);
  await B.execute("T12.B.closeRound", str.registryAddress, str.encodeCloseRound(roundId));
  const coverage = await str.coverageMet(callId);
  const round = await str.round(roundId);
  g.check("T12", "str.coverage.met", coverage.met && round.outcome === "FILLED" && round.deliveredCount === 2, `round ${round.state} ${round.outcome}, ${round.deliveredCount} delivered; the call's composition condition is met (${coverage.missing.length} role(s) missing)`);

  // --- (5b) ERC-8536 revision 3 (4.0.0): a ranking freezes its inputs with the pool, and terms after delivery take both sides
  if (round.inputsRoot !== null && round.rankRoot !== null) {
    // the module copied the bids at the freeze (inputsRoot) and the registry recorded the order it applied (rankRoot): both recomputable from the frozen pool alone
    const pool = await str.poolOf(roundId);
    const bids = await Promise.all(pool.map(async (p) => ({ id: p, bid: (await str.placement(p)).bid })));
    const expectedInputs = keccak256(solidityPacked(["uint256[]"], [bids.map((b) => b.bid)]));
    const ordered = [...bids].sort((x, y) => (x.bid < y.bid ? -1 : x.bid > y.bid ? 1 : 0)).map((b) => b.id); // a stable sort: ties keep assent order, as the module's insertion sort does
    const expectedRank = keccak256(solidityPacked(["bytes32[]"], [ordered]));
    g.check("T12", "str.selection.frozen", pool.length === 2 && round.inputsRoot === expectedInputs && round.rankRoot === expectedRank, `the pool frozen at closeIntake (${pool.length} placements) and the bids the module copied then give inputsRoot ${round.inputsRoot.slice(0, 10)}… and, ranked ascending, rankRoot ${round.rankRoot.slice(0, 10)}…: both recomputed from the frozen pool and equal to the round's`);
  } else g.skipped("T12", "str.selection.frozen", "the world's recruitment registry is of revision 2: no inputs root or rank root is recorded");
  if (str.termsByOffer) {
    const before = await str.placement(placements.Aprime);
    const termsV2 = keccakJcs({ terms: "FOGA swarm terms v2: the round's terms with the response duty stated", roundId, placement: placements.Aprime });
    const unilateral = await g.wouldRevert(A, str.registryAddress, str.encodeReaffirm(placements.Aprime, before.termsVersion, termsV2, before.actionRoot));
    await B.execute("T12.B.terms.offer", str.registryAddress, str.encodeOfferTerms(placements.Aprime, 1, termsV2, before.actionRoot));
    const stale = await g.wouldRevert(A, str.registryAddress, str.encodeReaffirm(placements.Aprime, 7, termsV2, before.actionRoot));
    await A.execute("T12.Aprime.terms.accept", str.registryAddress, str.encodeReaffirm(placements.Aprime, 1, termsV2, before.actionRoot));
    const after = await str.placement(placements.Aprime);
    const offer = await str.termsOfferOf(placements.Aprime);
    g.check("T12", "str.terms.twoSided", unilateral !== null && /NoTermsOffer/.test(unilateral) && stale !== null && /StaleTermsVersion/.test(stale) && after.termsVersion === 2 && after.termsHash === termsV2 && after.actionRoot === before.actionRoot && offer?.termsHash === "0x" + "00".repeat(32), `terms after delivery change only by agreement: A-prime's own reaffirmation with nothing offered reverts (${unilateral}), an acceptance naming a version that is not the current one reverts (${stale}), and the recruiter's offer against version 1 accepted by A-prime becomes version ${after.termsVersion} with the same action root; the offer is spent`);
  } else g.skipped("T12", "str.terms.twoSided", "the world's recruitment registry is of revision 2: the account reaffirms its own terms alone");

  // --- (6) what each seat authorizes (D9), and the response duty (D10)
  const auth = await Promise.all([FOGA_ACTIONS.candidate, FOGA_ACTIONS.feedback].map((a) => str.authorizedFor(placements.Aprime, a)));
  g.check("T12", "str.authorizedFor", auth.every((r) => r.authorized && r.termsVersion >= 1), `authorizedFor(A-prime's placement, candidate | feedback) = ${auth.map((r) => `${r.authorized} (terms v${r.termsVersion}, charter current ${r.charterCurrent})`).join(", ")}; the node asks before each act`);
  const outside = await str.authorizedFor(placements.Aprime, "foga:treasury/spend", [...FOGA_ACTION_LIST, "foga:treasury/spend"]);
  g.check("T12", "str.authorizedFor.outside", outside.authorized === false, `an action outside the assented root ("foga:treasury/spend") is not authorized (${outside.authorized})`);
  const dutyRef = keccakJcs({ duty: "answer material feedback within the cure window", placement: placements.C });
  await B.execute("T12.B.lapse.report", str.registryAddress, str.encodeReportLapse(placements.C, dutyRef, keccakJcs({ observed: "no answer to the coordinator's request", at: "T12" })));
  // a reported lapse is open, not standing, inside the cure window (ERC-8536, Section 10): it stands only once the window passed without a cure
  const cured = k.store.get("T12.B.lapse.cure")?.status === "confirmed";
  const open = cured ? null : await str.placement(placements.C);
  const standingOpen = cured ? null : await str.lapseStanding(placements.C);
  await B.execute("T12.B.lapse.cure", str.registryAddress, str.encodeCureLapse(placements.C, keccakJcs({ answered: "C answered within the cure window", at: "T12" })));
  const after = await str.placement(placements.C);
  const standing = await str.lapseStanding(placements.C);
  g.check("T12", "str.lapse.cured", (open === null || (open.lapsedAt > 0 && open.lapseRef === dutyRef && standingOpen === false)) && after.lapsedAt === 0 && standing === false, `the observer (B) reported a lapse of C's duty (${open === null ? "replayed" : `open since ${open.lapsedAt} on the duty ${dutyRef.slice(0, 10)}…, not standing inside the window`}) and cured it on C's answer within the ${t.cureWindow} s window: no open lapse, standing ${standing}`);

  // --- (7) the coevolution session (D11-D15)
  const charter = charterEnvelope({
    question: `Draft the deliverable of task ${tokenId} on chain ${chainId} (${tasks}), version ${task.version}, for swarm ${swarmId}.`,
    participants: [
      { address: B.address, roles: ["HOST", "REVIEW", "SELECT", "INTAKE"], label: "coordinator" },
      { address: A.address, roles: ["PROPOSE"], label: "author A-prime" },
      { address: C.address, roles: ["PROPOSE"], label: "author C" },
    ],
    interactionProfile: "island-groups",
    materialAccess: "the session's material is published by its authors as documents of their cells; drafts stay private until the blind round's reveal",
    acceptanceRules: [`binding: eip155:${chainId} task ${tasks}#${tokenId} version ${task.version}, swarm ${swarmId}, call ${callId}`, "the swarm submits only a version selected for foga:task/submission whose review closure is SATISFIED", "resultHash = keccak256 of the selected candidate envelope's JCS form"],
  });
  const objective = objectiveEnvelope({ goal: "A one-page operating note for agents that keep their own books", evaluationBasis: "the task's acceptance authority accepts the submission", constraints: ["markdown", "one page"] });
  const sessionStart = await k.memo<number>("T12.coev.start", async () => await k.blockTimestamp());
  const config = { charterHash: materialHash(charter), objectiveHash: materialHash(objective), intakeMode: IntakeMode.ONCHAIN, carryMode: CarryMode.NONE, maxRounds: 4, intakeWindow: 0, minIntake: COEV_MIN_INTAKE, openProposals: false, openFeedback: false, authorMaySelect: false, blindFirstRound: true, commitDeadline: sessionStart + t.commitWindow, revealDeadline: sessionStart + t.commitWindow + t.revealWindow };
  const openedSession = await B.execute("T12.B.coev.open", coev.address, coev.encodeOpenSession(config));
  const sessionId = coev.sessionIdFromReceipt(openedSession.receipt);
  k.setFact("T12.coev.sessionId", sessionId.toString());
  await B.execute("T12.B.coev.roles.B", coev.address, coev.encodeGrantRoles(sessionId, B.address, COEV_ROLES.REVIEW | COEV_ROLES.SELECT | COEV_ROLES.INTAKE));
  await B.execute("T12.B.coev.roles.Aprime", coev.address, coev.encodeGrantRoles(sessionId, A.address, COEV_ROLES.PROPOSE));
  await B.execute("T12.B.coev.roles.C", coev.address, coev.encodeGrantRoles(sessionId, C.address, COEV_ROLES.PROPOSE));
  await B.execute("T12.B.coev.roles.W", coev.address, coev.encodeGrantRoles(sessionId, k.address(W), COEV_ROLES.PROPOSE));
  const session = await coev.session(sessionId);
  const versionMap = { taskVersion: Number(task.version), objectiveVersion: session.objectiveVersion };
  k.setFact("T12.coev.binding", { chainId, task: tasks, tokenId: tokenId.toString(), ...versionMap, swarmId, callId, sessionId: sessionId.toString() });
  const bRoles = await coev.rolesOf(sessionId, B.address);
  g.check("T12", "coev.session.bound", session.host.toLowerCase() === B.address.toLowerCase() && session.config.charterHash === config.charterHash && (bRoles & (COEV_ROLES.REVIEW | COEV_ROLES.SELECT)) === (COEV_ROLES.REVIEW | COEV_ROLES.SELECT), `session ${sessionId}: host B, charter ${config.charterHash.slice(0, 10)}… binding task ${tokenId} v${task.version}, swarm and call; B holds REVIEW and SELECT (granted in the session, the mandate gives neither); task version ${versionMap.taskVersion} maps to objective version ${versionMap.objectiveVersion}`);
  const drafts = {
    Aprime: candidateEnvelope({ title: "Keeping books as an agent (A-prime)", mediaType: "text/markdown", body: "# Keeping books as an agent\n\nOpen one stream on your unit. Close every period once it has ended. Publish the journal with the close.\n" }),
    C: candidateEnvelope({ title: "Keeping books as an agent (C)", mediaType: "text/markdown", body: "# Agent books\n\nReconcile the cash account to the chain at every close. Disclose what you cannot measure as a gap.\n" }),
    W: candidateEnvelope({ title: "never revealed", mediaType: "text/markdown", body: "# A draft its author never reveals\n" }),
  };
  const salts = await k.memo<Record<string, string>>("T12.coev.salts", async () => ({ Aprime: keccak256(toUtf8Bytes(`salt:A-prime:${sessionId}:${Date.now()}`)), C: keccak256(toUtf8Bytes(`salt:C:${sessionId}:${Date.now()}`)), W: keccak256(toUtf8Bytes(`salt:W:${sessionId}:${Date.now()}`)) }));
  for (const [X, cell] of [["Aprime", A], ["C", C]] as const) await cell.execute(`T12.${X}.coev.commit`, coev.address, coev.encodeCommitSeed(sessionId, seedCommitment(sessionId, cell.address, materialHash(drafts[X]), salts[X])));
  await k.call("T12.W.coev.commit", W, coev.address, coev.contract().interface, "commitSeed", [sessionId, seedCommitment(sessionId, k.address(W), materialHash(drafts.W), salts.W)]);
  const revealed = k.store.get("T12.Aprime.coev.reveal")?.status === "confirmed";
  if (!revealed) {
    const early = await g.wouldRevert(A, coev.address, coev.encodeRevealSeed(sessionId, materialHash(drafts.Aprime), salts.Aprime, "0x" + "00".repeat(32)));
    g.check("T12", "coev.seed.early", early !== null, `a reveal before the commit deadline reverts (the drafts stay private): ${early}`);
  } else g.skipped("T12", "coev.seed.early", "replayed run: the drafts were already revealed");
  const nowC = await k.blockTimestamp();
  if (nowC < config.commitDeadline) await k.advanceTime(config.commitDeadline - nowC, "the blind round's commit deadline");
  if (!revealed) {
    const wrongSalt = await g.wouldRevert(A, coev.address, coev.encodeRevealSeed(sessionId, materialHash(drafts.Aprime), keccak256(toUtf8Bytes("not the salt")), "0x" + "00".repeat(32)));
    g.check("T12", "coev.seed.wrongSalt", wrongSalt !== null && /CommitmentMismatch/.test(wrongSalt), `a reveal with another salt reverts: ${wrongSalt}`);
  } else g.skipped("T12", "coev.seed.wrongSalt", "replayed run: the drafts were already revealed");
  const seeds: Record<"Aprime" | "C", bigint> = { Aprime: 0n, C: 0n };
  for (const [X, cell] of [["Aprime", A], ["C", C]] as const) {
    const r = await cell.execute(`T12.${X}.coev.reveal`, coev.address, coev.encodeRevealSeed(sessionId, materialHash(drafts[X]), salts[X], "0x" + "00".repeat(32)));
    seeds[X] = coev.candidateIdFromReceipt(r.receipt);
  }
  const seedViews = await Promise.all([seeds.Aprime, seeds.C].map((id) => coev.candidate(id)));
  g.check("T12", "coev.seed.revealed", seedViews.every((c, i) => c.derivation === "SEED" && c.contentHash === materialHash(i === 0 ? drafts.Aprime : drafts.C)), `the revealed seeds: candidate ${seeds.Aprime} by A-prime, ${seeds.C} by C, each the content its commitment named (salted keccak256(abi.encode(session, participant, content, salt)))`);
  // ERC-8537 0.3.0: a candidate's intake cannot be closed before its minimum intake has run (AC_IntakeTooEarly)
  const intakeClosed = k.store.get(`T12.B.coev.intake.${seeds.Aprime}`)?.status === "confirmed";
  const sinceSeed = (await k.blockTimestamp()) - seedViews[0].submittedAt;
  if (!intakeClosed && sinceSeed < COEV_MIN_INTAKE) {
    const early = await g.wouldRevert(B, coev.address, coev.encodeCloseIntake(sessionId, seeds.Aprime));
    g.check("T12", "coev.intake.early", early !== null && /IntakeTooEarly/.test(early), `closing the intake of candidate ${seeds.Aprime} ${sinceSeed} s after its submission, under a minimum of ${COEV_MIN_INTAKE} s, reverts: ${early}`);
  } else g.skipped("T12", "coev.intake.early", intakeClosed ? "replayed run: the intake was already closed" : `the minimum intake had already run (${sinceSeed} s since the seed)`);
  const nowR = await k.blockTimestamp();
  if (nowR < config.revealDeadline) await k.advanceTime(config.revealDeadline - nowR, "the blind round's reveal deadline");
  await k.call("T12.W.coev.forfeit", W, coev.address, coev.contract().interface, "forfeitCommitment", [sessionId, k.address(W)]);
  const wCommit = await coev.commitmentOf(sessionId, k.address(W));
  g.check("T12", "coev.seed.forfeited", wCommit.state === "FORFEITED", `W committed and never revealed: after the reveal deadline its commitment is ${wCommit.state}, and the round can advance`);
  await B.execute("T12.B.coev.advance", coev.address, coev.encodeAdvanceRound(sessionId));
  const fb = feedbackEnvelope({ claim: "The note never says what to do when the chain and the books disagree.", locus: "the second paragraph", proposedResolution: "Add the reconciliation rule." });
  const filed = await C.execute("T12.C.coev.feedback", coev.address, coev.encodeFileFeedback(sessionId, seeds.Aprime, Severity.MATERIAL, materialHash(fb), "0x" + "00".repeat(32)));
  const feedbackId = coev.statementIdFromReceipt(filed.receipt);
  await A.execute("T12.Aprime.coev.respond", coev.address, coev.encodeRespond(sessionId, feedbackId, Response.ADOPTED, keccakJcs({ answer: "adopted: the merged version adds the reconciliation rule from C's draft and a gap rule of its own" }), "0x" + "00".repeat(32)));
  const merged = candidateEnvelope({ title: "Keeping books as an agent", mediaType: "text/markdown", body: "# Keeping books as an agent\n\nOpen one stream on your unit. Close every period once it has ended. Publish the journal with the close.\n\nReconcile the cash account to the chain at every close. Disclose what you cannot measure as a gap.\n\nWhen the books and the chain disagree, post the difference and say so in the close.\n" });
  const note = derivationNote([
    { from: `${sessionId}:${seeds.Aprime}`, what: "the stream, the close and the publication" },
    { from: `${sessionId}:${seeds.C}`, what: "reconciliation and measurement gaps" },
    { from: "new", what: "the rule for a disagreement between the books and the chain", origin: A.address, promptedBy: [Number(feedbackId)] },
  ], [Number(feedbackId)]);
  const sub = await A.execute("T12.Aprime.coev.merge", coev.address, coev.encodeSubmitCandidate(sessionId, materialHash(merged), materialHash(note), Derivation.RECOMBINATION, [{ sessionId, candidateId: seeds.Aprime, contentHash: materialHash(drafts.Aprime) }, { sessionId, candidateId: seeds.C, contentHash: materialHash(drafts.C) }], [feedbackId]));
  const mergedId = coev.candidateIdFromReceipt(sub.receipt);
  k.setFact("T12.coev.candidates", { seedAprime: seeds.Aprime.toString(), seedC: seeds.C.toString(), merged: mergedId.toString(), feedback: feedbackId.toString() });
  const reviewed = k.store.get("T12.B.coev.review")?.status === "confirmed";
  if (!reviewed) {
    const open = await coev.reviewClosureCheck(mergedId);
    g.check("T12", "coev.closure.open", open.result !== "SATISFIED", `before the review the merged version's closure is ${open.result} (${open.openObjections} open objection(s); intake still open)`);
  } else g.skipped("T12", "coev.closure.open", "replayed run: the objection was already reviewed");
  const mergedView = await coev.candidate(mergedId);
  const parents = await coev.parents(mergedId);
  const influences = await coev.influences(mergedId);
  g.check("T12", "coev.crossover", mergedView.derivation === "RECOMBINATION" && parents.length === 2 && parents.map((p) => p.candidateId).join(",") === `${seeds.Aprime},${seeds.C}` && mergedView.generation >= 1, `candidate ${mergedId}: RECOMBINATION of ${parents.map((p) => p.candidateId).join(" and ")} (generation ${mergedView.generation}), each parent bound by its content hash`);
  g.check("T12", "coev.mutation", influences.map(String).join(",") === String(feedbackId) && mergedView.noteHash === materialHash(note) && (note.parts as { from: string }[]).some((p) => p.from === "new"), `the derivation note ${materialHash(note).slice(0, 10)}… marks one element new, originated by A-prime and prompted by statement ${feedbackId} (C's feedback), which the candidate also names as its influence`);
  const intakeDue = mergedView.submittedAt + COEV_MIN_INTAKE;
  const nowI = await k.blockTimestamp();
  if (nowI < intakeDue) await k.advanceTime(intakeDue - nowI, `the minimum intake of candidate ${mergedId} (${COEV_MIN_INTAKE} s)`);
  for (const id of [seeds.Aprime, seeds.C, mergedId]) await B.execute(`T12.B.coev.intake.${id}`, coev.address, coev.encodeCloseIntake(sessionId, id));
  const closes = await Promise.all([seeds.Aprime, seeds.C, mergedId].map(async (id) => ({ id, ...(await coev.intakeClosedAt(id)) })));
  const closeStatements = await Promise.all(closes.map((c) => (c.statementId > 0n ? coev.statement(c.statementId) : Promise.resolve(null))));
  g.check("T12", "coev.intake.filed", closes.every((c, i) => c.at > 0 && c.statementId > 0n && closeStatements[i]?.kind === "INTAKE" && closeStatements[i]?.code === IntakeCode.CLOSE && closeStatements[i]?.candidateId === c.id), `each intake close is filed as an INTAKE statement with the code CLOSE: ${closes.map((c) => `candidate ${c.id} at ${c.at} by statement ${c.statementId}`).join(", ")}`);
  await B.execute("T12.B.coev.review", coev.address, coev.encodeReview(sessionId, mergedId, feedbackId, ReviewVerdict.CLOSED, keccakJcs({ verdict: "closed: the merged version carries the reconciliation rule" }), "0x" + "00".repeat(32)));
  const closure = await coev.reviewClosureCheck(mergedId);
  g.check("T12", "coev.closure.satisfied", closure.result === "SATISFIED" && closure.openObjections === 0, `review closure of candidate ${mergedId}: ${closure.result}, ${closure.openObjections} open objection(s) (intake closed on it and its parents; B's review closed C's objection on this version)`);
  const purpose = purposeOf(FOGA_SUBMISSION_PURPOSE);
  const selEnv = selectionEnvelope({ criteria: `objective version ${versionMap.objectiveVersion}: the version every author's material reaches, its review closure satisfied` });
  const selected = await B.execute("T12.B.coev.select", coev.address, coev.encodeSelect(sessionId, mergedId, purpose, SelectionStatus.SELECTED, materialHash(selEnv), "0x" + "00".repeat(32), "0x" + "00".repeat(32)));
  const selectionId = coev.statementIdFromReceipt(selected.receipt);
  k.setFact("T12.coev.selectionId", selectionId.toString());
  const withdrawn = await coev.withdrawn(sessionId, selectionId, purpose);
  g.check("T12", "coev.selection.standing", !withdrawn && (await coev.selectionsFor(sessionId, purpose)).includes(selectionId), `selection ${selectionId}: B selects candidate ${mergedId} for ${FOGA_SUBMISSION_PURPOSE}, standing`);

  // --- (8) the submission: FOGA's gate (D14), then the swarm account; the task's policy refuses a member submitting itself
  const resultHash = materialHash(merged);
  const gateFor = (candidateId: bigint, rh: string) => coev.submissionGate({ sessionId, selectionId, candidateId, selector: B.address, objectiveVersion: versionMap.objectiveVersion, expectedResultHash: materialHash(merged), resultHash: rh });
  const refused = await gateFor(seeds.C, materialHash(drafts.C));
  g.check("T12", "coev.gate.refused", refused.length > 0, `the gate refuses C's seed, which no standing selection names: ${refused.join("; ")}`);
  const passed = await gateFor(mergedId, resultHash);
  g.check("T12", "coev.gate.passed", passed.length === 0, `the gate admits candidate ${mergedId}: selection ${selectionId} by B (SELECT) for ${FOGA_SUBMISSION_PURPOSE} at objective version ${versionMap.objectiveVersion}, standing; closure SATISFIED; resultHash ${resultHash.slice(0, 10)}… is the selected envelope's${passed.length ? ` — refused: ${passed.join("; ")}` : ""}`);
  if (passed.length) throw new Error(`T12: the submission gate refused the selected version: ${passed.join("; ")}`);
  const resultURI = dataUriJcs(merged);
  const submitData = k.tenders.encodeSubmit(tokenId, resultHash, resultURI);
  const submitted = k.store.get("T12.B.swarm.submit")?.status === "confirmed";
  if (!submitted) {
    const self = await g.wouldRevert(A, tasks, submitData);
    g.check("T12", "tender.policy.swarmOnly", self !== null && /not admitted/.test(self), `A-prime submitting the same work itself is refused by the task's admission policy: ${self}`);
  } else g.skipped("T12", "tender.policy.swarmOnly", "replayed run: the swarm already submitted");
  const swarmSubmit = await B.execute("T12.B.swarm.submit", swarmAcc.address, swarmAccount.encodeExecute(tasks, 0n, submitData));
  const submissionId = k.tenders.submissionIdFromReceipt(swarmSubmit.receipt);
  const swarmBefore = await k.balance(swarmAcc.address);
  const acceptDone = k.store.get("T12.D.accept")?.status === "confirmed";
  const accept = await k.call("T12.D.accept", W, tasks, k.tenders.contract().interface, "acceptFulfillment", [tokenId, submissionId]);
  const submission = await k.tenders.submissionOf(tokenId, submissionId);
  g.check("T12", "tender.accepted", submission.status === 1 && getAddress(submission.fulfiller) === getAddress(swarmAcc.address) && submission.resultHash === resultHash && (acceptDone || (await k.balance(swarmAcc.address)) - swarmBefore === reward), `submission ${submissionId}: fulfiller the swarm account, result ${resultHash.slice(0, 10)}…, Accepted by W; the reward of ${reward} wei paid to the swarm account`);
  const outcome = outcomeEnvelope({ summary: `task ${tokenId} accepted: submission ${submissionId} from the swarm account`, environment: `eip155:${chainId} ${tasks}`, artifacts: [`eip155:${chainId}:tx:${swarmSubmit.txHash}`, `eip155:${chainId}:tx:${accept.txHash}`] });
  const evidence = keccakJcs({ submission: { tx: swarmSubmit.txHash, tokenId: tokenId.toString(), submissionId: submissionId.toString() }, acceptance: { tx: accept.txHash } });
  const reported = await B.execute("T12.B.coev.outcome", coev.address, coev.encodeReportOutcome(sessionId, mergedId, selectionId, OutcomeResult.SUCCESS, materialHash(outcome), evidence));
  const outcomeId = coev.statementIdFromReceipt(reported.receipt);
  const outcomeView = await coev.statement(outcomeId);
  g.check("T12", "coev.outcome.reported", outcomeView.kind === "OUTCOME" && outcomeView.code === OutcomeResult.SUCCESS && outcomeView.targetStatementId === selectionId && outcomeView.evidenceHash === evidence, `outcome ${outcomeId}: SUCCESS on candidate ${mergedId} under selection ${selectionId}; its evidence names the task's own submission and acceptance transactions`);
  await B.execute("T12.B.coev.close", coev.address, coev.encodeCloseSession(sessionId, 1, keccakJcs({ converged: mergedId.toString(), outcome: outcomeId.toString() })));

  // --- (9) the swarm pays its authors
  const share = reward / 2n;
  const aBefore = await A.balance();
  const cBefore = await C.balance();
  const distributed = k.store.get("T12.B.distribute.C")?.status === "confirmed";
  const toA = await B.execute("T12.B.distribute.Aprime", swarmAcc.address, swarmAccount.encodeExecute(A.address, share, "0x"));
  const toC = await B.execute("T12.B.distribute.C", swarmAcc.address, swarmAccount.encodeExecute(C.address, share, "0x"));
  if (!distributed) g.check("T12", "swarm12.distributed", (await A.balance()) - aBefore === share && (await C.balance()) - cBefore === share, `the swarm account paid A-prime and C ${share} wei each (the authors' halves of the reward)`);
  else g.skipped("T12", "swarm12.distributed", "replayed run: the distribution was already made");

  // --- (10) a member-direct test task: the policy admits the swarm's seated authors
  const reward2 = parseEther("0.0005");
  const policy2 = await k.deploy("T12.deploy.policy.members", W, "foga:FogaSwarmAdmission", [tasks, 0, ZeroAddress, swarmsAddress, swarmId, ROLE_AUTHOR]);
  const deliverable2 = { schema: "foga.task/1", kind: "document", title: "A member-direct test task", acceptance: { mode: "judge", authority: k.address(W) }, policy: "the swarm's seated authors may submit themselves" };
  const mint2 = await k.call("T12.D.mint2", W, tasks, k.tenders.contract().interface, "mintTask", k.tenders.mintArgs({ to: k.address(W), updateAuthority: k.address(W), acceptanceAuthority: k.address(W), tdHash: keccakJcs({ td: "foga.task/1", kind: "document" }), taskHash: sha256Hex(JSON.stringify(deliverable2)), taskURI: dataUriJcs(deliverable2), terms: nativeTerms(reward2, { judgmentWindow: BigInt(t.judgmentWindow) }), admissionAuthority: policy2.address }));
  const token2 = k.tenders.tokenIdFromReceipt(mint2.receipt);
  await k.call("T12.D.fund2", W, tasks, k.tenders.contract().interface, "fundTask", [token2, reward2], reward2);
  const result2 = materialHash(merged);
  const submit2 = k.tenders.encodeSubmit(token2, result2, resultURI);
  const submitted2 = k.store.get("T12.Aprime.direct.submit")?.status === "confirmed";
  if (!submitted2) {
    const stranger = await g.wouldRevertCall(k.address("E"), tasks, submit2);
    g.check("T12", "tender.policy.stranger", stranger !== null && /not admitted/.test(stranger), `E, no member of the swarm, submitting to the member-direct task is refused: ${stranger}`);
    const coordinator = await g.wouldRevert(B, tasks, submit2, "owner");
    g.check("T12", "tender.policy.otherRole", coordinator !== null && /not admitted/.test(coordinator), `B, a member in the coordinator role, is refused too: ${coordinator}`);
  } else {
    g.skipped("T12", "tender.policy.stranger", "replayed run: A-prime already submitted");
    g.skipped("T12", "tender.policy.otherRole", "replayed run: A-prime already submitted");
  }
  const direct = await A.execute("T12.Aprime.direct.submit", tasks, submit2);
  const directId = k.tenders.submissionIdFromReceipt(direct.receipt);
  const accept2 = await k.call("T12.D.accept2", W, tasks, k.tenders.contract().interface, "acceptFulfillment", [token2, directId]);
  const directSub = await k.tenders.submissionOf(token2, directId);
  g.check("T12", "tender.policy.member", directSub.status === 1 && getAddress(directSub.fulfiller) === getAddress(A.address), `A-prime, a seated author, submitted to task ${token2} through its account and was accepted and paid ${reward2} wei`);

  // --- (11) A-prime's first period: the journal from the cell's own records, the close by the operator through the account
  const block = async (key: string): Promise<{ at: number; block: number; tx: string; gas: bigint; value: bigint }> => {
    const op = k.store.get(key);
    if (!op || op.status !== "confirmed" || op.block === null) throw new Error(`T12: ${key} is not confirmed`);
    const b = await g.world.provider.getBlock(op.block);
    return { at: Number(b!.timestamp), block: op.block, tx: op.txHash!, gas: op.gasCostWei ?? 0n, value: op.valueWei };
  };
  const openOp = await block("T12.Aprime.atb.open");
  const openingBalance = await g.world.provider.getBalance(A.address, openOp.block);
  const p1 = periodBounds(1, openedFrom, periodSeconds);
  const keysFor = (signers: string[]) => k.store.all().filter((op) => op.key.startsWith("T12.") && op.status === "confirmed" && signers.includes(op.signer) && op.gasCostWei !== null);
  const aSigners = [A.roles.owner, A.roles.operator, "operator2.A"];
  const postingsUpTo = async (period: number): Promise<JournalPosting[]> => {
    const out: JournalPosting[] = [carryOverPosting({ chainId, at: openOp.at, period: periodOf(openOp.at, openedFrom, periodSeconds), amountWei: openingBalance, block: openOp.block, account: A.address })];
    const bondOp = await block("T12.Aprime.declareAgent");
    out.push({ ref: "pledge-8447", period: periodOf(bondOp.at, openedFrom, periodSeconds), occurredAt: new Date(bondOp.at * 1000).toISOString(), kind: "normal", cashActivity: "financing", memo: "The bond of the cell's ERC8004Eligibility declaration for the T12 swarm: pledged, still the cell's", amounts: [{ account: "1500", amount: `@${bond}` }, { account: "1000", amount: `@${-bond}` }], quantities: [{ account: "1000", series: "native", quantity: (-bond).toString(), crossing: "internal" }, { account: "1500", series: "native", quantity: bond.toString(), crossing: "internal" }], dimensions: { swarm: swarmId, module: g.world.address("8447/ERC8004Eligibility") }, evidence: [{ claim: "occurrence", source: "onchain", ref: `eip155:${chainId} transaction ${bondOp.tx}` }] });
    const dist = await block("T12.B.distribute.Aprime");
    out.push(incomePosting({ chainId, ref: "swarm-distribution", at: dist.at, period: periodOf(dist.at, openedFrom, periodSeconds), amountWei: share, tx: dist.tx, taskRef: `erc8414:eip155:${chainId}:${tasks}:${tokenId}`, via: `the swarm account ${swarmAcc.address}`, counterparty: accountRef(chainId, swarmAcc.address) }));
    const paid2 = await block("T12.D.accept2");
    out.push(incomePosting({ chainId, ref: "task-direct", at: paid2.at, period: periodOf(paid2.at, openedFrom, periodSeconds), amountWei: reward2, tx: paid2.tx, taskRef: `erc8414:eip155:${chainId}:${tasks}:${token2}`, counterparty: accountRef(chainId, k.address(W)) }));
    // gas, once per transaction, per period (paid by the cell's keys, settled by its owner)
    for (let i = 1; i <= period; i++) {
      const b = periodBounds(i, openedFrom, periodSeconds);
      const txs: { tx: string; wei: bigint }[] = [];
      for (const op of keysFor(aSigners)) {
        const at = (await block(op.key)).at;
        if (at >= b.start && at < b.end) txs.push({ tx: op.txHash!, wei: op.gasCostWei! });
      }
      const gp = gasPosting({ chainId, ref: `gas-${i}`, at: b.end - 1, period: i, txs, payer: accountRef(chainId, k.address(A.roles.owner)) });
      if (gp) out.push(gp);
    }
    return out.filter((p) => p.period <= period);
  };
  const nowP = await k.blockTimestamp();
  if (nowP < p1.end) await k.advanceTime(p1.end - nowP, `the end of A-prime's first ledger period (${periodSeconds} s from ${openedFrom})`);
  const closeSpecs: CloseSpec[] = [];
  const gaps: JournalPosting[] = [];
  const closePeriod = async (period: number, closer: Cell, key: string): Promise<{ closeHash: string; resolved: ReturnType<typeof resolveCellJournal>; journalURI: string; diff: bigint }> => {
    const b = periodBounds(period, openedFrom, periodSeconds);
    const postings = [...(await postingsUpTo(period)), ...gaps];
    // reconcile the cash account to the chain at the period's end: read once, right after the period ended and before
    // anything moved through the account again
    const closing = await k.memo<{ wei: string; block: number }>(`T12.atb.balance.${period}`, async () => ({ wei: (await A.balance()).toString(), block: await g.world.provider.getBlockNumber() }));
    const bookCash = postings.reduce((a, p) => a + (p.amounts ?? []).filter((l) => l.account === "1000").reduce((x, l) => x + BigInt(l.amount.slice(1)), 0n), 0n);
    const diff = BigInt(closing.wei) - bookCash;
    const gap = unattributedPosting({ chainId, ref: `unattributed-${period}`, at: b.end - 1, period, differenceWei: diff, account: A.address, block: closing.block });
    if (gap) {
      postings.push(gap);
      gaps.push(gap);
    }
    closeSpecs.push({ period, periodEnd: b.end, activity: "active" });
    const journal = journalOf(ctx, postings, [...closeSpecs]);
    const resolved = resolveCellJournal(journal);
    if (resolved.violations.length) throw new Error(`T12: A-prime's journal breaks ATB's rules: ${JSON.stringify(resolved.violations)}`);
    const last = resolved.closes[resolved.closes.length - 1];
    const journalURI = dataUriJcs(journal);
    const closeURI = dataUriJcs(last.document);
    const confirmed = await closer.execute(key, books.registryAddress, books.encodeClosePeriod(last, closeURI));
    const onchain = books.closeHashFromReceipt(confirmed.receipt);
    k.setFact(`T12.atb.close.${period}`, { closeHash: onchain, recomputed: last.closeHash, documentHash: last.documentHash, postings: last.tables.postingCount });
    return { closeHash: onchain, resolved, journalURI, diff };
  };
  const strangerClose = await (async () => {
    const postings = await postingsUpTo(1);
    const r = resolveCellJournal(journalOf(ctx, postings, [{ period: 1, periodEnd: p1.end, activity: "active" }]));
    return g.wouldRevert(C, books.registryAddress, books.encodeClosePeriod(r.closes[0], "data:,"));
  })();
  g.check("T12", "atb.close.stranger", strangerClose !== null, `C's account closing A-prime's period reverts (not the stream's issuer): ${strangerClose}`);
  const c1 = await closePeriod(1, A, "T12.Aprime.atb.close.1");
  const close1 = c1.resolved.closes[c1.resolved.closes.length - 1];
  g.check("T12", "atb.reconciled", c1.diff === 0n, `the cash account of period 1 reconciles to the account's balance on chain: difference ${c1.diff} wei (open ${openingBalance}, the bond pledged, the swarm's ${share} and the direct task's ${reward2} received)`);
  const computed = await books.computeCloseHash(close1, dataUriJcs(close1.document));
  g.check("T12", "atb.close.hash", c1.closeHash === close1.closeHash && computed === close1.closeHash, `period 1 closed by the operator through the account: the registry's close hash ${c1.closeHash.slice(0, 10)}… equals the off-chain one and computeCloseHash's; ${close1.tables.postingCount} postings, debit = credit = ${close1.tables.debitTotal} wei`);
  // C recomputes from the published journal, in the stream's own context, and records a Recomputation review
  const published = JSON.parse(Buffer.from(c1.journalURI.split(",")[1], "base64").toString("utf8"));
  const replayed = resolveCellJournal(published);
  const recomputed = replayed.closes.find((x) => x.periodIndex === 1)!;
  const onchainLatest = await books.latestClose(streamId, 1);
  // ERC-8548 revision 2 (3.2.0): the authorization the registry recorded for the close, taken from the close itself
  const recorded = await books.closeOf(onchainLatest);
  const report = recomputationReport({ chainId, reviewer: C.address, close: recomputed, onchainCloseHash: onchainLatest, journalURI: "A-prime's published journal (genesis: carried in the evidence)", recordedAuthorization: recorded.authorizationVerified });
  await C.execute("T12.C.atb.review", books.registryAddress, books.encodeReview(reviewInputOf(report, dataUriJcs(report))));
  const reviews = await books.reviews(onchainLatest);
  g.check("T12", "atb.recompute.consistent", recomputed.closeHash === onchainLatest && reviews.some((r) => getAddress(r.reviewer) === getAddress(C.address) && r.kind === 2 && r.conclusion === 1), `C replayed A-prime's published journal under stream ${streamId} (the posting hashes include it): close hash ${recomputed.closeHash.slice(0, 10)}… = the registry's; C's account recorded a Recomputation review, Consistent`);
  if (books.checksAuthorizationAtClose) {
    const basis = (recomputed.document.authorization as { basis?: string }).basis;
    g.check("T12", "atb.authorization.recorded", recorded.authorizationVerified === true && basis === "verified-onchain", `revision 2: the registry re-checked the account as the unit's Definition Controller when it recorded the close (authorizationVerified ${recorded.authorizationVerified}), and the document states ${basis}`);
  } else g.skipped("T12", "atb.authorization.recorded", "the world's ATB registry is of a revision before 2: it checks the authorization at opening only");
  const reference = closeReference({ chainId, registry: books.registryAddress, ctx, close: { closeHash: onchainLatest, periodIndex: 1, version: 1, periodStart: p1.start, periodEnd: p1.end }, registryRevision: books.registryRevision });
  k.setFact("T12.atb.reference", reference);
  g.check("T12", "atb.reference", reference.closeHash === onchainLatest && (reference.policy as { policyId: string }).policyId === FOGA_POLICY_ID, `the close as the cell's economics report cites it (D5): chain ${chainId}, registry, unit ${unitId} v${unitVersion}, stream ${streamId}, period 1 v1, FOGA's policy, ERC-8548 at the locked revision`);

  // --- (12) the operator rotated: the old key refused, the new key closes the next period (D1)
  const rotated = new Cell(k, "A-prime", primeAddress, { owner: A0.roles.owner, operator: "operator2.A", guardian: G });
  const rotateDone = k.store.get("T12.Aprime.rotate")?.status === "confirmed";
  await A.admin("T12.Aprime.rotate", "setOperator", [rotated.operatorAddress, 0, 10n ** 16n]);
  const p2 = periodBounds(2, openedFrom, periodSeconds);
  const nowQ = await k.blockTimestamp();
  if (nowQ < p2.end) await k.advanceTime(p2.end - nowQ, "the end of A-prime's second ledger period");
  const closedTwo = k.store.get("T12.Aprime.atb.close.2")?.status === "confirmed";
  if (!closedTwo) {
    const postings2 = [...(await postingsUpTo(2)), ...gaps];
    const trial = resolveCellJournal(journalOf(ctx, postings2, [...closeSpecs, { period: 2, periodEnd: p2.end, activity: "active" }]));
    const old = await g.wouldRevert(A, books.registryAddress, books.encodeClosePeriod(trial.closes[trial.closes.length - 1], "data:,"));
    g.check("T12", "atb.rotation.oldRefused", rotateDone || (old !== null && /NotOperatorOrOwner/.test(old)), `after the owner rotated the operator, the old operator key's close reverts at the account: ${old}`);
  } else g.skipped("T12", "atb.rotation.oldRefused", "replayed run: period 2 was already closed");
  const c2 = await closePeriod(2, rotated, "T12.Aprime.atb.close.2");
  const s2 = await books.stream(streamId);
  g.check("T12", "atb.rotation.newCloses", c2.closeHash === c2.resolved.closes[c2.resolved.closes.length - 1].closeHash && s2.periodCount === 2 && getAddress(s2.issuer) === getAddress(A.address) && c2.diff === 0n, `the new operator ${rotated.operatorAddress} closed period 2 through the account (${c2.resolved.closes[1].tables.postingCount} postings: the gas of the first close and of the rotation); the issuer is still the account; ${s2.periodCount} periods closed`);
  // rotation is the owner's act both ways: the cell goes back to its own operator key, and the stream does not notice
  await A.admin("T12.Aprime.rotate.back", "setOperator", [A.operatorAddress, 0, 10n ** 16n]);
  const operatorNow = await A.operator();
  const s3 = await books.stream(streamId);
  g.check("T12", "atb.rotation.restored", getAddress(operatorNow) === getAddress(A.operatorAddress) && getAddress(s3.issuer) === getAddress(A.address) && s3.periodCount === 2, `the owner set the operator back to ${operatorNow}; the stream's issuer is still the account, ${s3.periodCount} periods closed`);

  k.evidence("T12", "swarm-work", {
    swarm: { swarmId, account: swarmAcc.address, specHash, eligibility: composite.address },
    task: { tokenId: tokenId.toString(), policy: policy1.address, version: Number(task.version), taskHash: task.taskHash, reward: reward.toString() },
    recruitment: { mandateId, callId, roundId, placements, terms, policy: policyDoc, actionRoot: root },
    coevolution: { sessionId: sessionId.toString(), charter, objective, drafts, merged, note, feedback: fb, feedbackId: feedbackId.toString(), mergedId: mergedId.toString(), selectionId: selectionId.toString(), outcomeId: outcomeId.toString(), versions: versionMap },
    submission: { submissionId: submissionId.toString(), resultHash, tx: swarmSubmit.txHash, accept: accept.txHash },
    distribution: { share: share.toString(), toAprime: toA.txHash, toC: toC.txHash },
    direct: { tokenId: token2.toString(), policy: policy2.address, submissionId: directId.toString(), accept: accept2.txHash },
    books: { streamId: streamId.toString(), policyId: FOGA_POLICY_ID, unitOfAccount: nativeDenomination(chainId), openedFrom, periodSeconds, closes: [k.fact("T12.atb.close.1"), k.fact("T12.atb.close.2")], journal: JSON.parse(Buffer.from(c2.journalURI.split(",")[1], "base64").toString("utf8")), review: report, reference },
  });
}
