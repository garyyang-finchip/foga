import { getAddress, parseEther } from "ethers";
import { AID, type AIDDocument } from "../core/aid.js";
import { agentDescriptor, kindId } from "../core/ard.js";
import { FOGA_CELL_SPEC_SALT_NAME, FOGA_CELL_SPEC_VERSION, FOGA_CELL_SPEC_VERSIONS, Rights, accountSubjectKey, cellEnforcement, cellProfile, fogaCellSpecification, oneClause, scopeKeyOf, specIdOf } from "../core/asf.js";
import { accountRef, dataUri, keccakJcs } from "../core/canonical.js";
import { cellUnitDefinition } from "../core/units.js";
import { NODE_SCOPE_GROUPS, applicableGroups, mergeScope, operatorScope, ownerExecuteScope } from "../genesis/operator-scope.js";
import { Cell } from "../kernel/cell.js";
import { AIFP, ROLES, ZERO32 } from "../core/aifp.js";
import { CELL_SOURCE } from "../core/paradigms.js";
import { cellSourceParadigmId, cellTransportBindings, channelMetadataUri, recordChannel } from "./flows.js";
import { admissionAvailable, setUpAdmission } from "./admission.js";
import { declareAtBirth, geoAvailable, nodeScopeGroups } from "./geo.js";
import { keepProfile, profilePlan, recordProfile } from "./confidential.js";
import { freezePlan, recordRegistration, registrationPlan, registrationSteps, runSteps, thawPlan, type RegistrationPlan } from "./completeness.js";
import { enrollmentPlan, recordEnrollment } from "./meditation.js";
import { openInput, openPlan, recordStream, streamFact, type OpenPlan } from "./ledger.js";
import type { Node } from "./node.js";
import { ROLE } from "./node.js";
import { version as programVersion } from "../util/version.js";

/**
 * The facts the birth records at its start and at its end (1.0.8). The account is saved the moment it is deployed — a
 * resume needs it — so an account alone says the birth began, not that it ended.
 */
export const INIT_STARTED_FACT = "init.started";
export const INIT_COMPLETE_FACT = "init.complete";

export type BirthState = "unborn" | "born" | "interrupted";

/**
 * Where a configuration's cell stands: `unborn` (no account), `born` (the birth ran to its end), or `interrupted` (this
 * store's birth began and did not reach its end — `cellInit` resumes it from the journal, sending nothing twice). A
 * birth under 1.0.8 or later leaves its start and its end on record; one that started and did not end is interrupted
 * whatever the configuration already holds. A cell born before 1.0.8 has neither fact and is read from the fields the
 * birth fills late (the agent id, the binding, the record, the unit). An account whose deployment this store never
 * journaled came from elsewhere (a configuration copied without its store): nothing here to resume, so it counts as born.
 */
export function birthState(node: Node): BirthState {
  const id = node.config.identity;
  if (!id.account) return "unborn";
  const k = node.kernel;
  if (k.fact(INIT_COMPLETE_FACT)) return "born";
  if (k.fact(INIT_STARTED_FACT)) return "interrupted";
  if (k.store.get("init.deploy")?.status !== "confirmed") return "born";
  if (id.agentId && id.bindingId && id.recordId && id.unitId) return "born";
  return "interrupted";
}

export { NODE_SCOPE_GROUPS } from "../genesis/operator-scope.js";

export interface InitOptions {
  /** Working capital the owner gives the account at birth (default 0.05 ETH on anvil, 0.005 ETH elsewhere). */
  capitalWei?: bigint;
  log?: (line: string) => void;
}

export interface InitResult {
  account: string;
  agentId: string;
  bindingId: string;
  recordId: string;
  unitId: string;
  documentDigest: string;
  specId: string;
  operations: string[];
  /** The ERC-8490 enrollment, on a world that has the registry; null on one that does not. */
  maintenance: { registry: string; root: string; stateVersion: string; controller: string; controllerRights: number } | null;
  /** The ERC-8489 channel, on a world whose maintainer registered the cell-source paradigm; null otherwise (and why). */
  flows: { channelId: string; paradigmId: string; grantBindingId: string } | { skipped: string } | null;
  /** The ERC-8523 unit, on a world that has the registries (2.0.1); null otherwise. */
  admission: { bindingId: string; allowListId: string; denyListId: string; unidentified: string } | null;
  geo: { declarationId: string; contentHash: string; subjectId: string } | null;
  /** ERC-8525 (2.1.0): the test-only profile the cell declares, and whether the account registered it or found it. */
  confidential: { profileId: string; registeredBy: "account" | "earlier" } | null;
  completeness: { unitId: string; profileId: string; profileSource: string; policyId: string | null } | null;
  /** ERC-8548 (3.0.0): the cell's books — the Self stream its account opened on its unit; null on a world without the registry. */
  ledger: { streamId: string; openedFrom: number; periodSeconds: number } | null;
}

/**
 * The birth of one cell from its configuration (T1 of the genesis for a single cell, design memo Phase 3 section 5):
 * the owner deploys a revision-2 account naming the operator and guardian, funds it, opens the operator's scope,
 * sets the commitment and de-risk classes, adopts the FOGA-Cell-v2 binding (the owner's specification, versions 1 and 2), and — through the account, as owner —
 * registers the ERC-8004 identity, binds and heartbeats the anchor, publishes the AID document, the ARD agent record
 * and the AUF unit. Every step is a keyed operation in the cell's own store, so a stopped init resumes. Standing
 * (KYA) is not the cell's to give itself: an issuer attests it afterwards. The config is written back with what
 * the chain decided.
 */
export async function cellInit(node: Node, opts: InitOptions = {}): Promise<InitResult> {
  const k = node.kernel;
  const cfg = node.config;
  const log = opts.log ?? node.log;
  if (!node.hasKey("owner")) throw new Error("cell init is the owner's act: load the owner key (FOGA_OWNER_KEY or FOGA_OWNER_KEY_FILE)");
  if (cfg.identity.account && k.store.get("init.deploy")?.status !== "confirmed") throw new Error(`${node.loaded.path} already names account ${cfg.identity.account}; init runs on a config without one`);
  const chainId = node.chainId;
  const owner = cfg.identity.owner;
  const operator = cfg.identity.operator;
  const guardian = cfg.identity.guardian;
  const ownerSigner = ROLE.owner;
  const operations: string[] = [];
  const done = (key: string) => operations.push(key);
  // the start of the birth, on record once (a resume keeps the first): with the end recorded below, a later join or init
  // knows an account that is not the end of a birth from one that is
  if (!k.fact(INIT_STARTED_FACT)) k.setFact(INIT_STARTED_FACT, { program: programVersion, at: new Date().toISOString() });

  // 0. the specification the cell adopts: the owner's, published when the config names none. The registry derives
  // the id from the publisher and the salt, so an owner who has published the specification before (an earlier cell
  // of theirs on this chain) adopts it rather than registering it again; its versions are the documents of this
  // program — version 1 (the account's gates, 0.6.0) registered first, version 2 (FOGA-Cell-v2, 1.0.0) published
  // under it when missing — and the cell binds to version 2.
  let spec = cfg.identity.safety;
  if (!spec.specId || !spec.contentHash) {
    const ensured = await ensureCellSpecification(node, owner, ownerSigner, log, done);
    spec = { specId: ensured.specId, version: FOGA_CELL_SPEC_VERSION, contentHash: ensured.contentHash };
    cfg.identity.safety = spec;
    node.saveConfig();
  } else {
    const v = await k.asf.versionOf(spec.specId, spec.version);
    if (v.contentHash.toLowerCase() !== spec.contentHash.toLowerCase()) throw new Error(`specification ${spec.specId} v${spec.version} on chain has contentHash ${v.contentHash}, the config says ${spec.contentHash}`);
  }
  const specId = spec.specId!;
  const contentHash = spec.contentHash!;

  // 1. the body: deployed by the owner; the requirement names the account itself
  const safety = k.asf.bindingRegistryAddress;
  const recovery = cfg.identity.recovery ?? owner;
  const requirement = (predicted: string) =>
    oneClause({ specRegistry: k.asf.specRegistryAddress, specId, versions: [spec.version], adopter: predicted, subjectKey: accountSubjectKey(chainId, predicted), scopeKey: scopeKeyOf({ ref: accountRef(chainId, predicted) }), enforcement: cellEnforcement(spec.version), interveners: [{ account: guardian, rights: Rights.suspend | Rights.resume }] });
  let predictedFor: string | null = null;
  const { address } = await k.deploy("init.deploy", ownerSigner, "foga:FogaCellAccount", [], (predicted) => {
    predictedFor = predicted;
    return [safety, owner, operator, guardian, recovery, requirement(predicted)];
  });
  done("init.deploy");
  if (predictedFor && (predictedFor as string).toLowerCase() !== address.toLowerCase()) throw new Error(`deployed at ${address} but the requirement was built for ${predictedFor}; the owner's nonce moved between prediction and inclusion`);
  const cell = new Cell(k, cfg.name, address, { owner: ROLE.owner, operator: ROLE.operator, guardian, recovery });
  cfg.identity.account = getAddress(address);
  node.saveConfig();
  k.store.setMeta("cellAccount", address);
  log(`  account: ${address} (owner ${owner}, operator ${operator}, guardian ${guardian})`);

  // 2. working capital from the owner
  const capital = opts.capitalWei ?? (k.isLocalChain ? parseEther("0.05") : parseEther("0.005"));
  if (capital > 0n) {
    await k.transfer("init.fund", ownerSigner, address, capital);
    done("init.fund");
  }

  // 3. owner administration: the operator's key, scope and daily cap, the AID registry, the selector classes
  await cell.admin("init.setOperator", "setOperator", [operator, 0, BigInt(cfg.policy.budget.dailyValueWei)]);
  done("init.setOperator");
  const groups = nodeScopeGroups(node, { birth: true });
  // a one-key cell's owner is its operator, and the account scope-checks that address: the owner's acts through
  // `execute` (the ERC-8490 enrollment, policy and controller) are opened for such a cell alone (operator-scope.ts)
  const oneKey = getAddress(owner) === getAddress(operator);
  const ownerThrough = oneKey ? ownerExecuteScope(k) : { targets: [], selectors: [], names: [] };
  const scope = mergeScope(operatorScope(k, groups), ownerThrough);
  await cell.admin("init.scope", "setOperatorAllowedBatch", [scope.targets, scope.selectors, true]);
  done("init.scope");
  k.setFact("init.scope", { groups, entries: scope.names, ownerThroughOperator: ownerThrough.names });
  await cell.admin("init.setAIDRegistry", "setAIDRegistry", [k.aid.address]);
  done("init.setAIDRegistry");
  const sel = (id: string, fn: string) => node.world.iface(id).getFunction(fn)!.selector;
  const commitment: [string, string, string][] = [
    ["8414.submitFulfillment", k.tenders.address, sel("8414/TaskToken", "submitFulfillment")],
    ["8447.join", node.world.address("8447/SwarmRegistry"), sel("8447/SwarmRegistry", "join")],
    ["8447.applyToJoin", node.world.address("8447/SwarmRegistry"), sel("8447/SwarmRegistry", "applyToJoin")],
    ["8454.assertStatement", node.world.address("8454/AUFAssertionRegistry"), sel("8454/AUFAssertionRegistry", "assertStatement")],
    ["8436.castBallot", k.acdf.registryAddress, sel("8436/ACDFRegistry", "castBallot")],
  ];
  for (const [name, target, selector] of commitment) {
    await cell.admin(`init.class.${name}`, "setCommitmentClass", [target, selector, true]);
    done(`init.class.${name}`);
  }
  const derisk: [string, string, string][] = [
    ["8414.withdrawCredit", k.tenders.address, sel("8414/TaskToken", "withdrawCredit")],
    ["8414.reclaimEscrow", k.tenders.address, sel("8414/TaskToken", "reclaimEscrow")],
    ["8447.leave", node.world.address("8447/SwarmRegistry"), sel("8447/SwarmRegistry", "leave")],
    ["8471.withdrawBalance", k.adrf.escrowAddress, sel("8471/ADRFServiceEscrow", "withdrawBalance")],
  ];
  for (const [name, target, selector] of derisk) {
    await cell.admin(`init.derisk.${name}`, "setDeriskAllowed", [target, selector, true]);
    done(`init.derisk.${name}`);
  }

  // 4. the safety binding, adopted by the account and presented for clause 0
  const params = { profile: cellProfile(spec.version), cell: cfg.name, operatorScope: groups, deriskActions: derisk.map((d) => d[0]), commitmentActions: commitment.map((c) => c[0]) };
  const authority = { kind: "owner", owner: accountRef(chainId, owner), guardian: accountRef(chainId, guardian) };
  const input = k.asf.cellBindingInput({ chainId, cell: address, specId, version: spec.version, contentHash, guardian, params, authority });
  const { bindingId } = await cell.adoptBinding("init.adopt", input, 0);
  done("init.adopt");
  cfg.identity.bindingId = bindingId;
  node.saveConfig();

  // 5. identity: the ERC-8004 registration, made by the account (the owner executes; the operator's scope is for later)
  const registration = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: cfg.presence.name,
    description: cfg.presence.description,
    image: cfg.presence.image,
    services: [
      ...(cfg.presence.endpoints.mcp ? [{ name: "MCP", endpoint: cfg.presence.endpoints.mcp, version: "2026-07-28" }] : []),
      ...(cfg.presence.endpoints.a2a ? [{ name: "A2A", endpoint: cfg.presence.endpoints.a2a, version: "1.0" }] : []),
      ...(cfg.presence.endpoints.web ? [{ name: "web", endpoint: cfg.presence.endpoints.web }] : []),
    ],
    x402Support: false,
    active: true,
    supportedTrust: ["reputation"],
    "x-foga": { cell: cfg.name, anchor: accountRef(chainId, address), binding: bindingId },
  };
  const reg = await cell.execute("init.8004.register", k.identity.address, k.identity.encodeRegister(dataUri(registration)), { by: "owner" });
  done("init.8004.register");
  const agentId = k.identity.agentIdFromReceipt(reg.receipt);
  cfg.identity.agentId = agentId.toString();
  node.saveConfig();

  // 6. the anchor: bind and heartbeat in the reference registry, bind in the backing registry where there is one
  await cell.execute("init.aid.bind", k.aid.address, k.aid.encodeBind(k.identity.address, agentId), { by: "owner" });
  done("init.aid.bind");
  await cell.execute("init.aid.heartbeat", k.aid.address, k.aid.encodeHeartbeat(), { by: "owner" });
  done("init.aid.heartbeat");
  if (k.aid.backing) {
    await cell.execute("init.aid.backing.bind", k.aid.backing.address, k.aid.encodeBind(k.identity.address, agentId), { by: "owner" });
    done("init.aid.backing.bind");
  }
  if (cfg.identity.livenessWindow) {
    await cell.execute("init.aid.window", k.aid.address, k.aid.encodeSetLivenessWindow(cfg.identity.livenessWindow), { by: "owner" });
    done("init.aid.window");
  }

  // 7. the AID document: the identity facet (SELF); standing and skills facets follow when they exist
  const doc: AIDDocument = {
    version: "aid-document/v1",
    aid: accountRef(chainId, address),
    did: `did:aid:${accountRef(chainId, address)}`,
    binding: { registry: k.identity.address, agentId: Number(agentId) },
    livenessWindow: cfg.identity.livenessWindow ?? Number(node.world.file.params.aid.defaultLivenessWindow),
    facets: [{ facetType: "aid:core/identity/v1", provenance: "SELF", issuer: accountRef(chainId, address), validUntil: 0, digest: keccakJcs(registration), access: { mode: "PUBLIC" }, resolver: { kind: "erc8004-identity", chainId, registry: k.identity.address, agentId: Number(agentId) } }],
  };
  const commitment2 = AID.documentCommitment(doc);
  await cell.execute("init.aid.document", k.aid.address, k.aid.encodeSetDocumentURI(commitment2.uri, commitment2.digest), { by: "owner" });
  done("init.aid.document");
  cfg.identity.documentDigest = commitment2.digest;

  // 8. discovery: the ARD agent record, controlled by the anchor itself
  const descriptor = agentDescriptor({ chainId, anchor: address, slug: `cell-${cfg.name.toLowerCase()}`, name: cfg.presence.name, description: cfg.presence.description, url: cfg.presence.homepage, capabilities: ["erc8414:fulfiller", "erc8338:holder"], registration: { registry: `eip155:${chainId}:${k.identity.address.toLowerCase()}`, agentId: agentId.toString() } });
  const ard = await cell.execute("init.ard.register", k.ard.address, k.ard.encodeRegister(kindId("agent"), address, 0n, descriptor), { by: "owner" });
  done("init.ard.register");
  const recordId = k.ard.recordIdFromReceipt(ard.receipt);
  cfg.identity.recordId = recordId;

  // 9. the economic boundary: the cell's unit
  const unitDef = cellUnitDefinition({ chainId, cell: address, name: cfg.presence.name });
  const unit = await cell.execute("init.auf.unit", k.units.registryAddress, k.units.encodeRegisterUnit(address, unitDef, []), { by: "owner" });
  done("init.auf.unit");
  const unitId = k.units.unitIdFromReceipt(unit.receipt);
  cfg.identity.unitId = unitId.toString();
  node.saveConfig();

  // 10. maintenance (ERC-8490, an extension; docs/meditation.md): on a world that has the registry the cell enrolls
  // through its account — the subject is the account — with the commitments of its four layer documents as they are at
  // birth, the policy the configuration names and the guardian as controller. The documents and the policy are kept
  // so the commitments can be re-derived; the plan is memoized so a resumed init sends the same calldata.
  let maintenance: InitResult["maintenance"] = null;
  if (k.meditation.available) {
    const plan = await k.memo("init.amm.plan", () => enrollmentPlan(node));
    await cell.execute("init.amm.enroll", k.meditation.address, k.meditation.encodeEnroll(plan.committed.commitments, plan.policyStruct, plan.controller, plan.controllerRights), { by: "owner" });
    done("init.amm.enroll");
    recordEnrollment(node, plan);
    const head = await k.meditation.headOf(address);
    if (!head.enrolled || head.root.toLowerCase() !== plan.committed.root.toLowerCase()) throw new Error(`the cell enrolled in the maintenance registry but the registry holds root ${head.root} (enrolled ${head.enrolled}); the baseline was ${plan.committed.root}`);
    maintenance = { registry: k.meditation.address, root: head.root, stateVersion: head.stateVersion.toString(), controller: plan.controller, controllerRights: plan.controllerRights };
    log(`  maintenance: enrolled in ${k.meditation.address} at state version ${head.stateVersion}, root ${head.root.slice(0, 10)}…, controller ${plan.controllerRights ? `${plan.controller} (rights ${plan.controllerRights})` : "none"}`);
  }

  // 11. information flows (ERC-8489, an extension; docs/flows.md): on a world whose maintainer registered the cell-source
  // paradigm, the cell opens its own channel through its account — the authority is the account, the entrances are its
  // transport bindings — and grants itself SUBMIT in it; what it publishes is anchored there from the first docs_publish on.
  let flows: InitResult["flows"] = null;
  if (k.flows.available && cfg.flows.auto) {
    const paradigmId = cellSourceParadigmId(node);
    if (!(await k.flows.paradigmExists(paradigmId))) {
      flows = { skipped: `the paradigm ${CELL_SOURCE} (${paradigmId}) is not registered on this chain; the world's maintainer registers it (foga flow bootstrap), then foga cell extend --covenants 8489 opens the channel` };
      log(`  flows: ${flows.skipped}`);
    } else {
      const transports = cellTransportBindings(node);
      const metadataURI = await k.memo("init.flow.metadataURI", () => channelMetadataUri(node));
      const opened = await cell.execute("init.flow.open", k.flows.addressOf(AIFP.channels), k.flows.encodeOpenChannel(paradigmId, address, ZERO32, metadataURI, transports.map((t) => t.binding)), { by: "owner" });
      done("init.flow.open");
      const channelId = k.flows.channelIdFromReceipt(opened.receipt);
      const granted = await cell.execute("init.flow.grant", k.flows.addressOf(AIFP.participation), k.flows.encodeGrant(channelId, k.flows.subjectOf(address), ROLES.submit), { by: "owner" });
      done("init.flow.grant");
      const grantBindingId = k.flows.roleBindingIdFromReceipt(granted.receipt);
      const rec = await k.flows.channel(channelId);
      recordChannel(node, { channelId, paradigm: CELL_SOURCE, paradigmId, authority: rec.authority, openedAt: rec.openedAt, txHash: opened.txHash, metadataURI, bindingIds: k.flows.bindingIdsFromReceipt(opened.receipt), grant: { bindingId: grantBindingId, roles: ROLES.submit, txHash: granted.txHash } });
      flows = { channelId, paradigmId, grantBindingId };
      log(`  flows: channel ${channelId.slice(0, 10)}… opened (${CELL_SOURCE}, authority the account, ${transports.length} transport binding(s)); SUBMIT granted to the cell`);
    }
  }

  // 12. admission (ERC-8507, 2.0.3; docs/admission.md): on a world that has the registry, the guard and FOGA's identity
  // evaluator, the owner sets up who the cell takes tenders from, through the account — the identity criteria (once per world),
  // the scope, the two lists (the identified; the owner's deny list) and the binding. Before the completeness record, so the
  // manifest the cell is born with lists the covenant among those it uses.
  let admission: InitResult["admission"] = null;
  if (admissionAvailable(node) && cfg.admission.auto) {
    const r = await setUpAdmission(node, "init", done, cell);
    admission = { bindingId: r.fact.bindingId, allowListId: r.fact.allowListId, denyListId: r.fact.denyListId, unidentified: r.fact.unidentified };
    log(`  admission: binding ${r.fact.bindingId.slice(0, 10)}… adopted by the account (allow: the identified; deny: the owner's list; unidentified demanders ${r.fact.unidentified === "refuse" ? "refused" : "proceed"})${r.notes.length ? `; ${r.notes.join("; ")}` : ""}`);
  }

  // 13. discovery (ERC-8501, 2.0.3; docs/geo.md): on a world that has the GEOF registry, the owner declares the cell's Object
  // record through the account (the account is the declarant): what the cell is, where it is reached, the records that back
  // it. Later versions are the operator's, through the account, when that changes (the first after the first skill is minted).
  let geo: InitResult["geo"] = null;
  if (geoAvailable(node) && cfg.geo.auto) {
    const f = await declareAtBirth(node, "init", done, cell);
    if (f) {
      geo = { declarationId: f.declarationId, contentHash: f.contentHash, subjectId: f.subjectId };
      log(`  discovery: object record ${f.declarationId.slice(0, 10)}… declared by the account (content ${f.contentHash.slice(0, 10)}…, subject ${f.subjectId.slice(0, 10)}…)`);
    }
  }

  // 13b. confidential interactions (ERC-8525, 2.1.0; docs/confidential.md): on a world that has the registry, the ledger and the
  // authorizer, the owner declares the profile the cell's backend runs — the ERC's test-only profile, which protects nothing —
  // found on the registry, or registered through the account when no one did; the operator's part (the `confidential` group)
  // was opened with the account. No scope: a cell that takes part in no confidential interaction holds none.
  let confidential: InitResult["confidential"] = null;
  if (k.fheif.available && cfg.confidential.auto) {
    const uri = keepProfile(node);
    const plan = await profilePlan(k, uri);
    let txHash: string | null = null;
    if (plan.call) {
      const key = "init.fheif.profile";
      const c = await cell.execute(key, plan.call.target, plan.call.data, { by: "owner" });
      done(key);
      txHash = c.txHash;
    }
    const registered = await k.fheif.profileOf(plan.profileId);
    const f = recordProfile(node, plan, registered?.registrant ?? cell.address, txHash, uri, Math.floor(Date.now() / 1000));
    confidential = { profileId: f.profileId, registeredBy: f.registeredBy };
    log(`  confidential: the test-only profile ${f.profileId.slice(0, 10)}… ${txHash ? "registered by the account" : `found on the registry (registered by ${f.registrant})`} — it protects nothing; no scope opened`);
  }

  // 14. the books (ERC-8548, 3.0.0; docs/ledger.md): on a world that has the registry, the owner opens the cell's Self stream
  // through the account — the account issues it as the Definition Controller of the ERC-8454 unit registered above (step 9),
  // under FOGA's accounting policy; the operator's `ledger` pairs were opened with the account, and the node closes each
  // period once it ended. Before the completeness registration, so the manifest committed there lists the books. The
  // opening is fixed the first time, so a resumed init sends the same calldata.
  let ledger: InitResult["ledger"] = null;
  if (k.books.available && cfg.ledger.auto) {
    const fixed = k.fact<{ openedFrom: number; periodSeconds: number; unit: { unitRegistry: string; unitId: string; unitVersion: number; boundaryHash: string }; descriptor: Record<string, unknown>; authorization: Record<string, unknown> }>("init.atb.plan");
    let plan: OpenPlan;
    if (fixed) plan = { refusal: null, unit: { unitRegistry: fixed.unit.unitRegistry, unitId: BigInt(fixed.unit.unitId), unitVersion: fixed.unit.unitVersion, boundaryHash: fixed.unit.boundaryHash }, openedFrom: fixed.openedFrom, periodSeconds: fixed.periodSeconds, descriptor: fixed.descriptor, authorization: fixed.authorization, input: null };
    else {
      plan = await openPlan(node, address);
      if (plan.refusal && !streamFact(node)) throw new Error(`the cell's books cannot be opened: ${plan.refusal}`);
      if (!plan.refusal) k.setFact("init.atb.plan", { openedFrom: plan.openedFrom, periodSeconds: plan.periodSeconds, unit: { unitRegistry: plan.unit!.unitRegistry, unitId: plan.unit!.unitId.toString(), unitVersion: plan.unit!.unitVersion, boundaryHash: plan.unit!.boundaryHash }, descriptor: plan.descriptor, authorization: plan.authorization });
    }
    const have = streamFact(node);
    if (have) ledger = { streamId: have.streamId, openedFrom: have.openedFrom, periodSeconds: have.periodSeconds };
    else {
      const uris = openInput(node, plan, address);
      const opened = await cell.execute("init.atb.open", k.books.registryAddress, k.books.encodeOpenStream(uris.input), { by: "owner" });
      done("init.atb.open");
      const f = await recordStream(node, plan, uris, opened, address);
      ledger = { streamId: f.streamId, openedFrom: f.openedFrom, periodSeconds: f.periodSeconds };
    }
    log(`  books: stream ${ledger.streamId} opened by the account on unit ${cfg.identity.unitId} (FOGA's policy, periods of ${ledger.periodSeconds} s); the operator closes each period once it ended`);
  }

  // 15. completeness (ERC-8523, 2.0.1; docs/completeness.md): on a world that has the registries, the owner registers the cell's
  // unit — the owner is its controller, the subject is the account, its descriptor and manifest are committed — grants the
  // account the manifest scope, approves it, has it claim itself into the unit's boundary (through execute) and registers the
  // cell's own evaluation policy; the profile is the world's when its maintainer published one, the owner's otherwise
  // (published now when it does not exist). The plan is kept so a resumed init sends the same calldata. The first
  // self-assessment is the operator's, through the account: the node's watcher makes it at its first look.
  let completeness: InitResult["completeness"] = null;
  if (k.completeness.available) {
    const planKey = "init.accf.plan";
    const plan = thawPlan<RegistrationPlan>(node, planKey) ?? (await registrationPlan(node, { birth: true }));
    if (!thawPlan(node, planKey)) freezePlan(node, planKey, plan);
    const { steps } = await registrationSteps(node, plan);
    const confirmed = await runSteps(node, "init", steps, done, cell);
    const r = await recordRegistration(node, plan, confirmed);
    completeness = { unitId: r.unitId, profileId: r.profileId, profileSource: plan.profile.source, policyId: r.policyId };
    log(`  completeness: unit ${r.unitId.slice(0, 10)}… registered by the owner (manifest root ${plan.manifest.root.slice(0, 10)}…), the account inside its boundary and granted the manifest scope, profile ${r.profileId.slice(0, 10)}… (${plan.profile.source === "world" ? "the world's" : "the owner's"}), self policy ${r.policyId?.slice(0, 10) ?? "?"}…; the first self-assessment is the node's`);
  }

  k.evidence("init", cfg.name, { account: address, owner, operator, guardian, specId, bindingId, agentId: agentId.toString(), recordId, unitId: unitId.toString(), documentDigest: commitment2.digest, scope: scope.names, capital: capital.toString(), maintenance, flows, admission, geo, confidential, completeness, ledger });
  const state = await k.aid.stateName(address);
  const status = await cell.status();
  log(`  born: agent ${agentId}, anchor ${state}, binding ${status.verdictName}, record ${recordId.slice(0, 10)}…, unit ${unitId}`);
  if (state !== "ACTIVE" || status.verdictName !== "Satisfied") throw new Error(`the cell was born but is not ready: anchor ${state}, binding ${status.verdictName} [${status.reasonNames.join(",")}]`);
  // the end of the birth, on record: a join that finds the account later asks for this before it calls the cell born
  k.setFact(INIT_COMPLETE_FACT, { account: address, agentId: agentId.toString(), program: programVersion, at: new Date().toISOString() });
  return { account: address, agentId: agentId.toString(), bindingId, recordId, unitId: unitId.toString(), documentDigest: commitment2.digest, specId, operations, maintenance, flows, admission, geo, confidential, completeness, ledger };
}

/**
 * The owner's FOGA cell specification on this chain, with every version this build knows present: version 1 registered when
 * the owner never published (an owner who did adopts it by its content hash), versions 2 and 3 published under it in order
 * when missing. Returns the specification id and the content hash of this build's version (FOGA-Cell-v4 since 3.0.0).
 * Shared by the birth, the migration and `spec_adopt`.
 */
export async function ensureCellSpecification(node: Node, owner: string, ownerSigner: string, log: (line: string) => void, done: (key: string) => void = () => {}): Promise<{ specId: string; contentHash: string; v1ContentHash: string; registered: boolean; published: boolean }> {
  const k = node.kernel;
  const chainId = node.chainId;
  const v1 = k.asf.specificationCommitment(fogaCellSpecification(1));
  const salt = keccakJcs({ spec: FOGA_CELL_SPEC_SALT_NAME, publisher: owner.toLowerCase() });
  const expected = specIdOf(chainId, k.asf.specRegistryAddress, owner, salt);
  const published1 = await k.asf.versionOf(expected, 1).catch(() => null);
  let registered = false;
  if (published1) {
    if (published1.contentHash.toLowerCase() !== v1.contentHash.toLowerCase()) throw new Error(`the owner published specification ${expected} before with contentHash ${published1.contentHash}; this build's FOGA-Cell-v1 hashes to ${v1.contentHash}. Name the specification to adopt in identity.safety.`);
    log(`  spec: the owner's FOGA cell specification ${expected} exists (version 1 published before)`);
  } else {
    const reg = await k.call("init.spec.register", ownerSigner, k.asf.specRegistryAddress, k.asf.specs().interface, "registerSpecification", [salt, v1.contentHash, v1.locator, []]);
    done("init.spec.register");
    const specId = k.asf.specIdFromReceipt(reg.receipt);
    if (specId.toLowerCase() !== expected.toLowerCase()) throw new Error(`the registry assigned ${specId}; expected ${expected}`);
    registered = true;
    log(`  spec: FOGA-Cell-v1 registered by the owner as ${specId} (version 1)`);
  }
  let published = false;
  let contentHash = v1.contentHash;
  for (const version of FOGA_CELL_SPEC_VERSIONS.filter((v) => v > 1 && v <= FOGA_CELL_SPEC_VERSION)) {
    const commitment = k.asf.specificationCommitment(fogaCellSpecification(version));
    const onChain = await k.asf.versionOf(expected, version).catch(() => null);
    if (onChain) {
      if (onChain.contentHash.toLowerCase() !== commitment.contentHash.toLowerCase()) throw new Error(`the owner published version ${version} of ${expected} with contentHash ${onChain.contentHash}; this build's FOGA-Cell-v${version} hashes to ${commitment.contentHash}. Name the specification to adopt in identity.safety.`);
      log(`  spec: FOGA-Cell-v${version} is version ${version} of ${expected} already`);
    } else {
      await k.call(`init.spec.publish${version}`, ownerSigner, k.asf.specRegistryAddress, k.asf.specs().interface, "publishVersion", [expected, commitment.contentHash, commitment.locator, []]);
      done(`init.spec.publish${version}`);
      if (version === FOGA_CELL_SPEC_VERSION) published = true;
      log(`  spec: FOGA-Cell-v${version} published by the owner as version ${version} of ${expected}`);
    }
    contentHash = commitment.contentHash;
  }
  return { specId: expected, contentHash, v1ContentHash: v1.contentHash, registered, published };
}
