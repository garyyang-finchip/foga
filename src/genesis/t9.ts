import { CELL_GROUPS, operatorScope } from "./operator-scope.js";
import { getAddress } from "ethers";
import { AID, type AIDDocument } from "../core/aid.js";
import { agentDescriptor, kindId, recordIdOf } from "../core/ard.js";
import { Rights, accountSubjectKey, cellEnforcement, cellProfile, oneClause, scopeKeyOf } from "../core/asf.js";
import { accountRef, dataUri, keccakJcs } from "../core/canonical.js";
import { accountSubject } from "../core/kya.js";
import { cellUnitDefinition } from "../core/units.js";
import { Cell } from "../kernel/cell.js";
import { SUCCESSOR_CAPITAL } from "./funding.js";
import type { Genesis } from "./scenario.js";

/**
 * T9 — succession: an identity moves to a new body while the old one is still in full possession of its keys.
 *  (9a) The owner deploys A-prime and configures it as a cell (operator, AID registry, classes); nothing executes
 *       before A-prime presents its own safety binding (the old binding is A's). A transfers its ERC-8004 agent to
 *       A-prime through its account; A's anchor turns STALE (the binding predicate no longer holds); A-prime binds
 *       (takeover: the stale binding does not hold the agent hostage) and is ACTIVE; A retires naming A-prime as
 *       successor; A-prime publishes a new ARD agent record and its own AID document. Failure cases: A-prime
 *       binding before it holds the identity; a retirement acts only on its sender (no delegated form).
 *  (9b) A transfers its finch-extract-verify skill token to A-prime; the ARD skill record's controller follows the
 *       token, the record is no longer adopted (committed by a former controller) until A-prime recommits the
 *       same descriptor hash.
 *  (9c) Nothing else is inherited: A-prime has no KYA standing (A's assertions are A's), no swarm seat, no unit,
 *       no binding of A's; A cannot make commitment-class calls once RETIRED; the successor pointer links the two
 *       histories without merging them.
 *  (9d) Key loss is documented, not demonstrated: with the guarded profile the owner rotates the operator and the
 *       anchor stays; a lost anchor key under a lite profile cannot retire and the address stays STALE forever.
 */
export async function t9(g: Genesis): Promise<void> {
  const k = g.kernel;
  const A = g.cell("A");
  const chainId = g.chainId;
  const G = k.address("G");
  const spec = k.requireFact<{ specId: string; version: number; contentHash: string }>("T0.asf.spec");
  const sAtt = k.requireFact<{ schemeId: string }>("T0.kya.S_att").schemeId;
  const agentId = BigInt(k.requireFact<string>("T1.A.agentId"));
  const skill = k.requireFact<{ tokenId: string; recordId: string; packageHash: string }>("T2.skill.finch-extract-verify");
  const swarmId = k.requireFact<string>("T4.swarmId");
  const roles = { owner: A.roles.owner, operator: A.roles.operator, guardian: G };

  // --- (9a) the new body
  const prime = await Cell.deploy(k, {
    key: "T9.Aprime.deploy",
    name: "A-prime",
    roles,
    requirement: (predicted) =>
      oneClause({
        specRegistry: k.asf.specRegistryAddress,
        specId: spec.specId,
        versions: [spec.version],
        adopter: predicted,
        subjectKey: accountSubjectKey(chainId, predicted),
        scopeKey: scopeKeyOf({ ref: accountRef(chainId, predicted) }),
        enforcement: cellEnforcement(spec.version),
        interveners: [{ account: G, rights: Rights.suspend | Rights.resume }],
      }),
  });
  k.setFact("T9.Aprime.address", prime.address);
  g.log(`  A-prime: account ${prime.address} (same owner and operator keys as A)`);
  await k.transfer("T9.Aprime.fund", "W", prime.address, k.isLocalChain ? SUCCESSOR_CAPITAL.local : SUCCESSOR_CAPITAL.public);
  await prime.admin("T9.Aprime.setOperator", "setOperator", [prime.operatorAddress, 0, 10n ** 16n]);
  const primeScope = operatorScope(k, CELL_GROUPS["A-prime"]);
  await prime.admin("T9.Aprime.scope", "setOperatorAllowedBatch", [primeScope.targets, primeScope.selectors, true]);
  await prime.admin("T9.Aprime.setAIDRegistry", "setAIDRegistry", [k.aid.address]);
  const tasks = k.tenders.contract().interface;
  await prime.admin("T9.Aprime.class.8414.submitFulfillment", "setCommitmentClass", [k.tenders.address, g.selector(tasks, "submitFulfillment"), true]);

  // the binding is A's, not A-prime's: nothing executes before A-prime presents its own
  const bindCall = k.aid.encodeBind(k.identity.address, agentId);
  const adopted = k.store.get("T9.Aprime.adopt")?.status === "confirmed";
  if (!adopted) {
    const unbound = await g.wouldRevert(prime, k.aid.address, bindCall);
    g.check("T9", "inherit.binding.refused", unbound !== null && /BindingsNotPresented/.test(unbound), `A-prime executing before presenting a binding reverts: ${unbound}`);
  } else g.skipped("T9", "inherit.binding.refused", "replayed run: A-prime already presents its binding");
  const params = { profile: cellProfile(spec.version), cell: "A-prime", successorOf: accountRef(chainId, A.address) };
  const authority = { kind: "owner", owner: accountRef(chainId, prime.ownerAddress), guardian: accountRef(chainId, G) };
  const input = k.asf.cellBindingInput({ chainId, cell: prime.address, specId: spec.specId, version: spec.version, contentHash: spec.contentHash, guardian: G, params, authority });
  const { bindingId: primeBinding } = await prime.adoptBinding("T9.Aprime.adopt", input, 0);
  k.setFact("T9.Aprime.bindingId", primeBinding);
  const primeStatus = await prime.status();
  g.check("T9", "Aprime.binding", primeStatus.verdictName === "Satisfied", `A-prime adopted its own binding ${primeBinding.slice(0, 10)}…: status() = ${primeStatus.verdictName}`);

  // before the identity moves: A-prime cannot bind what it does not hold
  const transferred = k.store.get("T9.A.8004.transfer")?.status === "confirmed";
  if (!transferred) {
    const premature = await g.wouldRevert(prime, k.aid.address, bindCall);
    g.check("T9", "bind.premature.refused", premature !== null && /NotAgentOfAnchor/.test(premature), `A-prime binding agent ${agentId} before holding it reverts: ${premature}`);
    const stateBefore = await k.aid.stateName(A.address);
    g.check("T9", "A.active.before", stateBefore === "ACTIVE", `state(A) = ${stateBefore} before the transfer`);
  } else {
    g.skipped("T9", "bind.premature.refused", "replayed run: the identity was already transferred");
    g.skipped("T9", "A.active.before", "replayed run: the identity was already transferred");
  }

  // the identity moves through A's own account
  // moving the identity is the owner's act: the account refuses transfer selectors to the operator (revision 2)
  const transfer = await A.execute("T9.A.8004.transfer", k.identity.address, k.identity.encodeTransfer(A.address, prime.address, agentId), { by: "owner" });
  const ownerNow = await k.identity.contract().ownerOf(agentId);
  const taken = k.store.get("T9.Aprime.aid.bind")?.status === "confirmed";
  if (!taken) {
    const stale = await k.aid.stateName(A.address);
    g.check("T9", "A.stale", getAddress(ownerNow) === getAddress(prime.address) && stale === "STALE", `ownerOf(${agentId}) = A-prime; state(A) = ${stale}: the binding predicate no longer holds`);
  } else g.skipped("T9", "A.stale", "replayed run: A-prime already took the binding over");

  // takeover: the stale binding does not hold the agent hostage (in the backing registry too, where there is one)
  const bind = await prime.execute("T9.Aprime.aid.bind", k.aid.address, bindCall);
  if (k.aid.backing) await prime.execute("T9.Aprime.aid.backing.bind", k.aid.backing.address, bindCall);
  const anchorNow: string = await k.aid.contract().anchorOf(k.identity.address, agentId);
  const primeState = await k.aid.stateName(prime.address);
  const aBinding = await k.aid.bindingOf(A.address);
  g.check("T9", "Aprime.active", getAddress(anchorNow) === getAddress(prime.address) && primeState === "ACTIVE" && aBinding.registry === "0x0000000000000000000000000000000000000000", `anchorOf(agent ${agentId}) = A-prime, state(A-prime) = ${primeState}; A's binding record is cleared by the takeover`);
  if (k.aid.backing) {
    const primeBacking = await k.aid.stateName(prime.address, k.aid.backing.address);
    const aBacking = await k.aid.stateName(A.address, k.aid.backing.address);
    g.check("T9", "Aprime.backing.active", primeBacking === "ACTIVE" && aBacking !== "ACTIVE", `in the backing registry ${k.aid.backing.address}: state(A-prime) = ${primeBacking}, state(A) = ${aBacking}`, "T9.A.aid.backing.retire");
  }

  // retirement: only the anchor itself, naming its successor
  const retireFn = k.aid.contract().interface.getFunction("retire");
  g.check("T9", "retire.noDelegate", retireFn !== null && retireFn.inputs.length === 1 && retireFn.inputs[0].name === "successor", `retire(successor) acts on msg.sender only: there is no form by which a third party retires A`);
  await A.execute("T9.A.aid.retire", k.aid.address, k.aid.encodeRetire(prime.address));
  if (k.aid.backing) await A.execute("T9.A.aid.backing.retire", k.aid.backing.address, k.aid.encodeRetire(prime.address));
  const aState = await k.aid.stateName(A.address);
  const successor: string = await k.aid.contract().successorOf(A.address);
  g.check("T9", "A.retired", aState === "RETIRED" && getAddress(successor) === getAddress(prime.address), `state(A) = ${aState}, successorOf(A) = ${successor}`);
  const afterRetire = await g.wouldRevert(A, k.aid.address, k.aid.encodeHeartbeat());
  g.check("T9", "A.retired.final", afterRetire !== null, `a retired anchor cannot heartbeat again: ${afterRetire}`);

  // the new record and document of A-prime: a new agent, linked to the old one by the successor pointer only
  const registration = { type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", name: "FOGA cell A-prime", description: "The successor body of cell A of the Finch OG Agent genesis; the ERC-8004 agent moved here from A", services: [], supportedTrust: ["reputation"], "x-foga": { cell: "A-prime", anchor: accountRef(chainId, prime.address), predecessor: accountRef(chainId, A.address), binding: primeBinding } };
  const descriptor = agentDescriptor({ chainId, anchor: prime.address, slug: "cell-a-prime", name: "FOGA cell A-prime", description: registration.description, capabilities: ["erc8414:fulfiller", "erc8338:holder"], registration: { registry: `eip155:${chainId}:${k.identity.address.toLowerCase()}`, agentId: agentId.toString() } });
  const ard = await prime.execute("T9.Aprime.ard.register", k.ard.address, k.ard.encodeRegister(kindId("agent"), prime.address, 0n, descriptor));
  const primeRecord = k.ard.recordIdFromReceipt(ard.receipt);
  k.setFact("T9.Aprime.recordId", primeRecord);
  const oldRecord = k.requireFact<string>("T1.A.recordId");
  const [newBacked, oldBacked] = await Promise.all([k.ard.backed(primeRecord), k.ard.backed(oldRecord)]);
  g.check("T9", "Aprime.record", newBacked && primeRecord !== oldRecord && primeRecord === recordIdOf(chainId, prime.address, 0n), `A-prime's agent record ${primeRecord.slice(0, 10)}… (anchor (${chainId}, A-prime, 0)) is backed; A's record ${oldRecord.slice(0, 10)}… is a different record, backed = ${oldBacked} (its anchor is retired)`);
  const doc: AIDDocument = {
    version: "aid-document/v1",
    aid: accountRef(chainId, prime.address),
    did: `did:aid:${accountRef(chainId, prime.address)}`,
    binding: { registry: k.identity.address, agentId: Number(agentId) },
    livenessWindow: Number(g.world.file.params.aid.defaultLivenessWindow),
    facets: [{ facetType: "aid:core/identity/v1", provenance: "SELF", issuer: accountRef(chainId, prime.address), validUntil: 0, digest: keccakJcs(registration), access: { mode: "PUBLIC" }, resolver: { kind: "erc8004-identity", chainId, registry: k.identity.address, agentId: Number(agentId) } }],
  };
  const commitment = AID.documentCommitment(doc);
  await prime.execute("T9.Aprime.aid.document", k.aid.address, k.aid.encodeSetDocumentURI(commitment.uri, commitment.digest));
  const published = await k.aid.documentURI(prime.address);
  g.check("T9", "Aprime.document", published.digest === commitment.digest, `documentURI(A-prime).digest = ${commitment.digest.slice(0, 10)}… (its own document; A's standing facet is not carried over)`);

  // --- (9b) the skill moves; its record follows the token and is adopted again by recommitment
  const tokenId = BigInt(skill.tokenId);
  await A.execute("T9.A.skill.transfer", k.skills.address, k.skills.encodeSafeTransfer(A.address, prime.address, tokenId), { by: "owner" });
  const skillOwner = await k.skills.ownerOf(tokenId);
  const controller = await k.ard.controllerOf(skill.recordId);
  const adoptedNow = await k.ard.isAdopted(skill.recordId);
  const recommitted = k.store.get("T9.Aprime.skill.adopt")?.status === "confirmed";
  g.check("T9", "skill.transferred", getAddress(skillOwner) === getAddress(prime.address) && getAddress(controller) === getAddress(prime.address) && (recommitted || adoptedNow === false), `ownerOf(${tokenId}) = A-prime; the ARD skill record's controller follows the token (${controller}); adopted = ${adoptedNow}${recommitted ? " (already recommitted in an earlier run)" : " until the new controller recommits"}`);
  const rec = await k.ard.recordOf(skill.recordId);
  await prime.execute("T9.Aprime.skill.adopt", k.ard.address, k.ard.encodeRecommit(skill.recordId, rec));
  const adoptedAfter = await k.ard.isAdopted(skill.recordId);
  const recAfter = await k.ard.recordOf(skill.recordId);
  g.check("T9", "skill.adopted", adoptedAfter && getAddress(recAfter.attestor) === getAddress(prime.address) && recAfter.descriptorHash === rec.descriptorHash, `A-prime recommitted the same descriptor hash ${rec.descriptorHash.slice(0, 10)}…: attestor = controller = A-prime, adopted = ${adoptedAfter}`);

  // --- (9c) nothing else is inherited
  const standing = await k.kya.check(accountSubject(chainId, prime.address), sAtt, 2, [k.address("W")]);
  const standingA = await k.kya.check(accountSubject(chainId, A.address), sAtt, 2, [k.address("W")]);
  g.check("T9", "inherit.kya.none", standing === false && standingA === true, `check({account, A-prime}, S_att, 2, [W]) = ${standing}; A's own assertion still resolves for A (${standingA}): standing is the subject's, not the agent's`);
  const seat = await k.swarms.memberStatus(swarmId, prime.address);
  const seatA = await k.swarms.memberStatus(swarmId, A.address);
  g.check("T9", "inherit.swarm.none", seat.statusName === "NONE" && seatA.statusName !== "NONE", `swarm seat: A-prime ${seat.statusName}, A ${seatA.statusName}: the seat stays with the account that joined`);
  const primeUnits = (await Promise.all([k.units.controllerOf(BigInt(k.requireFact<string>("T1.A.unitId")))])).map((c) => getAddress(c));
  g.check("T9", "inherit.unit.none", primeUnits[0] === getAddress(A.address), `A's unit ${k.requireFact<string>("T1.A.unitId")} is still controlled by A; A-prime registers its own`);
  const unitDef = cellUnitDefinition({ chainId, cell: prime.address, name: "FOGA cell A-prime" });
  const unit = await prime.execute("T9.Aprime.auf.unit", k.units.registryAddress, k.units.encodeRegisterUnit(prime.address, unitDef, []));
  const primeUnit = k.units.unitIdFromReceipt(unit.receipt);
  k.setFact("T9.Aprime.unitId", primeUnit.toString());
  // --- the two covenants of 1.0.0 across the succession: A-prime enrolls fresh in the meditation registry (A's state stays A's),
  //     opens its own channel naming A's as its parent and anchors its first document with a reference to A's last one; A, retiring,
  //     closes its channel — two histories, one pointer, in the flows and the upkeep as in the identity
  let primeUpkeep: { stateVersion: string; root: string } | null = null;
  if (k.world.has("8490/AgentMeditationRegistry") && k.fact("amm.A.state")) {
    const { enrollGenesisCell } = await import("./twelve.js");
    primeUpkeep = await enrollGenesisCell(g, "A-prime", prime, "T9.Aprime");
    const [headA, headPrime] = await Promise.all([k.meditation.headOf(A.address), k.meditation.headOf(prime.address)]);
    g.check("T9", "inherit.maintenance.none", headPrime.enrolled && headPrime.stateVersion === 1n && headA.enrolled && headA.stateVersion >= 2n && headA.root.toLowerCase() !== headPrime.root.toLowerCase(), `A-prime enrolled at state version ${headPrime.stateVersion} (root ${headPrime.root.slice(0, 10)}…); A's registration stays at version ${headA.stateVersion}: the maintenance history is the subject's, not the agent's`);
  }
  let primeChannel: { channelId: string } | null = null;
  const aChannel = k.fact<{ channelId: string }>("flows.A.channel");
  if (k.flows.available && aChannel) {
    const { openGenesisChannel, anchorGenesisObject, channelState } = await import("./twelve.js");
    const { RELATIONS } = await import("../core/aifp.js");
    primeChannel = await openGenesisChannel(g, "A-prime", prime, { parent: aChannel.channelId, agentId: agentId.toString(), keyPrefix: "T9.Aprime" });
    const rec = await k.flows.channel(primeChannel.channelId);
    g.check("T9", "Aprime.channel.parent", rec.parent.toLowerCase() === aChannel.channelId.toLowerCase() && getAddress(rec.authority) === getAddress(prime.address), `A-prime's channel ${primeChannel.channelId.slice(0, 10)}… names A's ${aChannel.channelId.slice(0, 10)}… as its parent; authority A-prime`);
    const lastOfA = k.fact<string>("flows.A.lastAnchored");
    const anchored = await anchorGenesisObject(g, "A-prime", prime, "T9.Aprime.flows.anchor", commitment.digest, lastOfA ? [{ kind: RELATIONS.references, objectRef: lastOfA }] : []);
    const by = await k.flows.anchoredBy(commitment.digest);
    g.check("T9", "Aprime.flows.anchored", anchored.action === "publish" && by.toLowerCase() === k.flows.subjectOf(prime.address).toLowerCase(), `A-prime's document ${commitment.digest.slice(0, 10)}… anchored as ${anchored.action} in its own channel${lastOfA ? `, referencing A's last object ${lastOfA.slice(0, 10)}…` : ""}`);
    const { CHANNEL_STATE } = await import("../core/aifp.js");
    await A.execute("T9.A.flow.close", k.flows.addressOf("8489/AIFPChannelRegistry"), k.flows.encodeSetState(aChannel.channelId, CHANNEL_STATE.indexOf("Closed")), { by: "owner" });
    const aState2 = await channelState(g, aChannel.channelId);
    g.check("T9", "A.channel.closed", aState2 === "Closed", `A's channel ${aChannel.channelId.slice(0, 10)}… is ${aState2}: the archive stays readable, nothing more is anchored there`);
  }

  // --- ERC-8507 and ERC-8501 at A-prime's birth (2.0.3): its own admission (criteria found registered, its scope, its two lists,
  //     its binding — by its owner through the account) and its own object record, naming the skill it took over; before its
  //     completeness record, so its manifest names both covenants
  let primeAaf: { bindingId: string } | null = null;
  let primeGeo: { declarationId: string } | null = null;
  {
    const { genesisAdmissionAvailable, setUpGenesisAdmission, genesisAdmissionHolds, declareGenesisObject } = await import("./aaf.js");
    if (genesisAdmissionAvailable(g)) {
      const r = await setUpGenesisAdmission(g, "A-prime", prime, "T9.Aprime");
      primeAaf = { bindingId: r.design.bindingId };
      const holds = await genesisAdmissionHolds(g, r.design);
      g.check("T9", "Aprime.aaf.set", holds.ok && !r.sent.includes("criteria"), `${holds.detail}; the identity criteria were found registered (one record per world)${r.sent.length ? `; sent: ${r.sent.join(", ")}` : ""}`);
    }
    if (k.geo.available) {
      const o = await declareGenesisObject(g, "A-prime", prime, "T9.Aprime.geo.declare", [{ tokenId: skill.tokenId }], "owner");
      primeGeo = { declarationId: o.declarationId };
      const held = await k.geo.declarationOf(o.declarationId);
      g.check("T9", "Aprime.geo.declared", Boolean(held) && getAddress(held!.declarant) === getAddress(prime.address) && o.supersedes === "0x" + "00".repeat(32) && o.problems.length === 0, held ? `A-prime declared its own record ${o.declarationId.slice(0, 10)}… (subject ${o.record.canonicalSubject}; it supersedes nothing: A's records are A's)` : `no declaration ${o.declarationId}`);
    }
  }

  // --- ERC-8523 across the succession (2.0.1): A-prime's owner registers its unit (its own descriptor, manifest, claim and
  //     grant, no statement); A's old body leaves A's boundary (the owner releases its claim: a retired unit leaves nothing
  //     without a bearer), the owner, controller of both units, offers the succession on A's and accepts it on A-prime's,
  //     which retires A's unit and moves A-prime's boundary to a descriptor naming the identity it took over; nothing A's
  //     statements said is about A-prime
  let accf: Record<string, unknown> | null = null;
  if (k.completeness.available && k.fact("accf.A.unit")) {
    const { genesisPicture, registerGenesisCell, checkGenesisRegistration } = await import("./accf.js");
    const { cellDescriptor } = await import("../core/completeness.js");
    const { commit, descriptorCommitment, ZERO_BYTES32 } = await import("../core/accf.js");
    const { dataUriJcs } = await import("../core/canonical.js");
    const held = await k.skills.skillOf(tokenId);
    const primeSkills = [{ name: "finch-extract-verify", tokenId: skill.tokenId, version: Number(held.version), packageHash: held.packageHash }];
    const picture = genesisPicture(g, "A-prime", prime, { agentId: agentId.toString(), recordId: primeRecord, economicUnit: primeUnit.toString(), bindingId: primeBinding, skills: primeSkills });
    const unitPrime = await registerGenesisCell(g, "A-prime", prime, picture, "T9.Aprime");
    await checkGenesisRegistration(g, "T9", "A-prime", prime, unitPrime, ["T9.Aprime.accf.accept"]);
    const unitA = k.requireFact<import("./accf.js").GenesisUnit>("accf.A.unit");
    const plan = await k.memo("T9.accf.succession", async () => {
      const successor = { ...picture, inherited: { from: accountRef(chainId, A.address), agentId: agentId.toString() } };
      const descriptor = cellDescriptor(successor);
      const record = {
        accf: "transition/1",
        kind: "succession",
        unit: accountRef(chainId, A.address),
        counterpart: accountRef(chainId, prime.address),
        authorization: { source: "the owners of both cells, the controllers of both units", actor: getAddress(A.ownerAddress), rule: "the lineage scheme" },
        reason: "Cell A's identity moved to a new body (T9): the successor takes the ERC-8004 identity and the skill, A retires.",
        source: { unit: accountRef(chainId, A.address), state: "active" },
        target: { unit: accountRef(chainId, prime.address), predecessorState: "retired" },
        changed: ["boundary"],
        retained: ["nothing of A's: its statements are about its own unit and stay with it"],
        invalidated: ["every conclusion about A as a live unit (its record is retired)"],
        obligations: "A's open commitments were settled or reclaimed before the succession; the successor starts with none.",
        postConditions: ["A's unit is retired", "A-prime's boundary names the identity it took over", "no statement of A applies to A-prime"],
      };
      const expiry = (await g.world.blockTimestamp()) + 7 * 86_400;
      return { terms: { claims: [] as string[], retirePredecessor: true, predecessorDescriptorHash: ZERO_BYTES32, predecessorDescriptorURI: "", detailsHash: commit(record), detailsURI: dataUriJcs(record), expiry }, descriptorHash: descriptorCommitment(descriptor as unknown as Record<string, unknown>), descriptorURI: dataUriJcs(descriptor) };
    });
    const units = k.completeness.units().interface;
    const { accountKey } = await import("../core/accf.js");
    await k.call("T9.A.accf.release", A.roles.owner, k.completeness.unitsAddress, units, "release", [unitA.unitId, accountKey(A.address)]);
    const proposed = await k.call("T9.A.accf.propose", A.roles.owner, k.completeness.unitsAddress, units, "proposeSuccession", [unitA.unitId, unitPrime.unitId, plan.terms]);
    const proposalId = k.completeness.proposalIdFromReceipt(proposed.receipt);
    const accepted = await k.call("T9.Aprime.accf.accept", prime.roles.owner, k.completeness.unitsAddress, units, "acceptSuccession", [proposalId, plan.terms, plan.descriptorHash, plan.descriptorURI]);
    const [uA, uPrime] = await Promise.all([k.completeness.unitOf(unitA.unitId), k.completeness.unitOf(unitPrime.unitId)]);
    // the succession records wherever they are in the histories: A-prime's goes on (T10 upgrades it), so a replayed run finds it among later records
    const [hA, hPrime] = await Promise.all([k.completeness.history(unitA.unitId), k.completeness.history(unitPrime.unitId)]);
    const sA = hA.find((h) => h.kindName === "succession");
    const sPrime = hPrime.find((h) => h.kindName === "succession");
    g.check("T9", "accf.succession", uA.stateName === "retired" && hA.at(-1)?.kindName === "succession" && sA?.counterpart.toLowerCase() === unitPrime.unitId.toLowerCase() && sPrime?.counterpart.toLowerCase() === unitA.unitId.toLowerCase() && uPrime.boundaryVersion === 3 && uPrime.descriptorHash.toLowerCase() === plan.descriptorHash.toLowerCase() && !(await k.completeness.isAccountOf(unitA.unitId, A.address)), `A's unit ${uA.stateName}, A's old body released from its boundary; a succession record on each side naming the other; A-prime's boundary at version ${uPrime.boundaryVersion} (registration, its account's claim, the succession) with the descriptor naming the identity it took over`);
    const primeSelf = await k.completeness.evaluate(unitPrime.unitId, unitPrime.policyId);
    const underA = await k.completeness.evaluate(unitPrime.unitId, unitA.policyId);
    const aView = await k.completeness.evaluate(unitA.unitId, unitA.policyId);
    const all = (1n << 27n) - 1n;
    // A-prime's own statements arrive in T10: a replayed run after them cannot remake "all 27 open under its own policy"
    g.check("T9", "accf.inherit.none", primeSelf.open === all && underA.open === all && !aView.stateAccepted && aView.flagNames.includes("state"), `A-prime under its own policy: ${primeSelf.overallName}, all 27 open; under A's policy (A's statements): all 27 open — A's statements are about A's unit; A under its own policy: state ${aView.stateName}, not accepted`, ["T10.self.1.infrastructure", "T10.self.1.protocol", "T10.self.1.economic"]);
    const late = await g.wouldRevertCall(A.address, k.completeness.unitsAddress, k.completeness.encodeTransition(unitA.unitId, { kind: 5, entries: [1], entryHashes: ["0x" + "12".repeat(32)], relationEntries: [], relationMasks: [], manifestURI: "", descriptorHash: ZERO_BYTES32, descriptorURI: "", state: 0, detailsHash: "0x" + "34".repeat(32), detailsURI: "" }));
    g.check("T9", "accf.unitRetired.final", late !== null && /Retired/.test(late), `a transition on A's retired unit reverts: ${late}`);
    accf = { unitA: unitA.unitId, unitPrime: unitPrime.unitId, proposalId, accepted: accepted.txHash, primeBoundaryVersion: uPrime.boundaryVersion };
  }

  const retiredGate = await g.wouldRevert(A, k.tenders.address, k.tenders.encodeSubmit(BigInt(k.requireFact<string>("T7.tokenId")), "0x" + "11".repeat(32), "retired"));
  g.check("T9", "A.retired.gate", retiredGate !== null && /AnchorNotActive/.test(retiredGate), `a commitment-class call by the retired A reverts at the gate: ${retiredGate}`);
  const primeBindings = await prime.presentedBindings();
  const aBindings = await A.presentedBindings();
  g.check("T9", "histories.separate", getAddress(successor) === getAddress(prime.address) && !primeBindings.includes(aBindings[0]) && primeRecord !== oldRecord, `successorOf(A) points at A-prime; A-prime's bindings, record and unit are its own: two histories, one pointer`);

  k.evidence("T9", "succession", {
    A: { account: A.address, state: aState, successor, record: oldRecord, bindings: aBindings, backingState: k.aid.backing ? await k.aid.stateName(A.address, k.aid.backing.address) : null },
    Aprime: { account: prime.address, owner: prime.ownerAddress, operator: prime.operatorAddress, state: primeState, binding: primeBinding, record: primeRecord, unitId: primeUnit.toString(), documentDigest: commitment.digest },
    agentId: agentId.toString(),
    skill: { tokenId: skill.tokenId, recordId: skill.recordId, owner: skillOwner, adopted: adoptedAfter },
    notInherited: ["KYA assertions (S_att level of A)", "swarm seat", "AUF unit", "ASF binding", "AID document facets", "the maintenance registration (ERC-8490)", "the channel and its anchors (ERC-8489; the successor's channel names the predecessor's as parent)", "the completeness statements (ERC-8523: about A's unit, which the succession retired; A-prime's unit has its own record)"],
    accf,
    aaf: primeAaf,
    geo: primeGeo,
    upkeep: primeUpkeep,
    flows: primeChannel ? { channel: primeChannel.channelId, parent: aChannel?.channelId ?? null, predecessorClosed: true } : null,
    keyLoss: "documented in docs/genesis.md (9d): guarded profile rotates the operator under the same anchor; a lost anchor key under a lite profile cannot retire and stays STALE",
    txs: { deploy: k.store.get("T9.Aprime.deploy")?.txHash, adopt: k.store.get("T9.Aprime.adopt")?.txHash, transfer: transfer.txHash, bind: bind.txHash, retire: k.store.get("T9.A.aid.retire")?.txHash, record: ard.txHash, skillTransfer: k.store.get("T9.A.skill.transfer")?.txHash, skillAdopt: k.store.get("T9.Aprime.skill.adopt")?.txHash, unit: unit.txHash },
  });
}
