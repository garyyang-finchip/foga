import { getAddress } from "ethers";
import {
  AXES,
  KINDS,
  RESULT,
  STATE,
  ZERO_ADDRESS,
  ZERO_BYTES32,
  accountKey,
  accountUnitSubject,
  commit,
  coverageOf,
  descriptorCommitment,
  manifestEntries,
  manifestRelations,
  manifestRoot,
  maskHex,
  maskOf,
  methodIdOf,
  profileRequirements,
  recordId8490,
  scopeNames,
  type EconomicFigures,
  type StatementInput,
  type TransitionInput,
  type UnitInput,
} from "../core/accf.js";
import { policyStruct } from "../core/amm.js";
import { accountSubjectKey } from "../core/asf.js";
import { dataUriJcs, keccakUtf8 } from "../core/canonical.js";
import {
  DAY,
  FOGA_PROFILE_NAME,
  FOGA_PROFILE_VERSION,
  FOGA_SELF_METHOD,
  FOGA_SELF_METHOD_ID,
  ACCOUNT_GRANT_SCOPES,
  SELF_PREMISES,
  cellDescriptor,
  cellManifest,
  economicFigures,
  fogaProfile,
  fogaProfileCommitment,
  groupFindings,
  policyInputOf,
  registrationRecord,
  selfPolicyDocument,
  statementDocument,
  upgradeRecord,
  type CellPicture,
  type Finding,
  type PolicyDocument,
  type SelfFacts,
  type StatementGroup,
} from "../core/completeness.js";
import { accountSubject } from "../core/kya.js";
import type { Cell } from "../kernel/cell.js";
import { TWELVE_COVENANTS } from "../node/propagation.js";
import { PACKAGE_NAME, version as programVersion } from "../util/version.js";
import { CELL_GROUPS, applicableGroups, operatorScope } from "./operator-scope.js";
import type { Genesis } from "./scenario.js";
import { genesisPolicy } from "./twelve.js";

/**
 * ERC-8523 in the genesis (2.0.1, docs/genesis.md): W publishes the program's profile once (the world's profile, T0); every
 * cell's owner registers its unit at birth (the owner is the controller), grants the account the manifest scope and has it
 * claim itself into the unit's boundary (T1); A assesses
 * itself (T1) and commits its manifest again when its skills change (T2), so the statements that depended on the capability
 * stop applying; A-prime registers its own unit and the succession retires A's (T9); T10 runs the whole life on A-prime. The
 * documents are the program's (src/core/completeness.ts) built from the scenario's cells; the records, the statements, the
 * evaluations are the real ones, against the registries the world deployed.
 */
export const GENESIS_AUDIT_METHOD = { name: "FOGA genesis audit", version: "1", text: "FOGA genesis audit, version 1" } as const;
export const GENESIS_AUDIT_METHOD_ID = methodIdOf(GENESIS_AUDIT_METHOD.text);

export interface GenesisProfile {
  profileId: string;
  contentHash: string;
  publisher: string;
  uri: string;
}

export interface GenesisUnit {
  unitId: string;
  root: string;
  descriptorHash: string;
  entries: [number, string][];
  relations: [number, string][];
  policyId: string;
  manifestVersion: number;
}

/** The scenario's cell as the program's documents describe a cell. */
export function genesisPicture(g: Genesis, X: string, cell: Cell, o: { model?: Partial<CellPicture["model"]>; skills?: CellPicture["skills"]; agentId?: string | null; recordId?: string | null; economicUnit?: string | null; inherited?: CellPicture["inherited"]; bindingId?: string | null } = {}): CellPicture {
  const k = g.kernel;
  const spec = k.requireFact<{ specId: string; version: number; contentHash: string }>("T0.asf.spec");
  const groups = applicableGroups(k, CELL_GROUPS[X as keyof typeof CELL_GROUPS] ?? []);
  const inWorld = g.world.covenants();
  return {
    name: `FOGA cell ${X}`,
    chainId: g.chainId,
    network: g.world.file.network,
    account: cell.address,
    accountRevision: 2,
    owner: cell.ownerAddress,
    operator: cell.operatorAddress,
    guardian: k.address("G"),
    recovery: cell.ownerAddress,
    program: { package: PACKAGE_NAME, version: programVersion },
    model: { provider: "stub", model: null, dailyCalls: 20, maxToolCallsPerTick: 12, maxActsPerTick: 2, ...(o.model ?? {}) },
    skills: o.skills ?? [],
    offered: (o.skills ?? []).map((s) => s.name),
    maintenance: k.meditation.available ? { registry: k.meditation.address, policyHash: policyStruct(genesisPolicy(X)).policyHash, requiredLayers: 15, controller: "guardian" } : { registry: null, policyHash: null, requiredLayers: null, controller: "guardian" },
    // the covenants the cell uses: since 2.0.3 also ERC-8501 once it declared its object record and ERC-8507 once its admission is set up
    covenants: [...TWELVE_COVENANTS.filter((c) => inWorld.includes(c)), ...(k.fact(`geo.${X}`) ? ["ERC-8501"] : []), ...(k.fact(`admission.${X}`) ? ["ERC-8507"] : []), "ERC-8523"],
    specification: { specId: spec.specId, version: spec.version, contentHash: spec.contentHash, bindingId: o.bindingId ?? k.fact<string>(`T1.${X}.bindingId`) ?? null, adopted: null },
    budget: { dailyValueWei: "10000000000000000", perOperationValueWei: "1000000000000000", dailyGasWei: "5000000000000000" },
    scopeGroups: groups,
    grant: { scopes: ACCOUNT_GRANT_SCOPES, days: 365 },
    identity: { agentId: o.agentId ?? k.fact<string>(`T1.${X}.agentId`) ?? null, identityRegistry: k.identity.address, anchorRegistry: k.aid.address, recordId: o.recordId ?? k.fact<string>(`T1.${X}.recordId`) ?? null, economicUnit: o.economicUnit ?? k.fact<string>(`T1.${X}.unitId`) ?? null },
    inherited: o.inherited ?? null,
  };
}

/** T0: W publishes the program's profile, the world's profile every genesis cell states itself under. */
export async function publishGenesisProfile(g: Genesis): Promise<GenesisProfile> {
  const k = g.kernel;
  const doc = fogaProfile();
  const contentHash = commit(doc);
  const uri = dataUriJcs(doc);
  const reqs = profileRequirements(doc);
  const done = await k.call("T0.accf.profile", "W", k.completeness.profilesAddress, k.completeness.profiles().interface, "publish", [contentHash, uri, true, ZERO_BYTES32, reqs]);
  const profileId = k.completeness.profileIdFromReceipt(done.receipt);
  const rec: GenesisProfile = { profileId, contentHash, publisher: k.address("W"), uri };
  k.setFact("T0.accf.profile", rec);
  return rec;
}

/**
 * A cell's owner registers its unit (the owner is the controller), grants the account the manifest scope and approves it,
 * the account claims itself into the unit's boundary (its own call, by the owner through execute), and the owner registers
 * the cell's own policy. The inputs are fixed the first time (a resumed run sends what the first sent).
 */
export async function registerGenesisCell(g: Genesis, X: string, cell: Cell, picture: CellPicture, keyPrefix: string): Promise<GenesisUnit> {
  const k = g.kernel;
  const profile = k.requireFact<GenesisProfile>("T0.accf.profile");
  const plan = await k.memo(`${keyPrefix}.accf.plan`, async () => {
    const descriptor = cellDescriptor(picture);
    const manifest = cellManifest(picture);
    const entries = manifestEntries(manifest);
    const relations = manifestRelations(manifest);
    const root = manifestRoot(entries);
    const record = registrationRecord(picture, { root, actor: cell.ownerAddress, birth: true });
    const subject = accountUnitSubject(g.chainId, cell.address);
    const until = (await g.world.blockTimestamp()) + 365 * DAY;
    return {
      subject,
      descriptorHash: descriptorCommitment(descriptor as unknown as Record<string, unknown>),
      descriptorURI: dataUriJcs(descriptor),
      entries,
      relations: relations.map(([i, m]) => [i, maskHex(m)] as [number, string]),
      root,
      manifestURI: dataUriJcs(manifest),
      detailsHash: commit(record),
      detailsURI: dataUriJcs(record),
      grantUntil: until,
      policy: selfPolicyDocument(cell.address, { windowLimits: k.completeness.windowLimits }),
    };
  });
  const input: UnitInput = {
    subjectType: plan.subject.subjectType,
    subjectData: plan.subject.subjectData,
    kind: keccakUtf8("agent"),
    rank: 0,
    state: STATE.active,
    recovery: ZERO_ADDRESS,
    descriptorHash: plan.descriptorHash,
    descriptorURI: plan.descriptorURI,
    entries: plan.entries.map(([i]) => i),
    entryHashes: plan.entries.map(([, c]) => c),
    relationEntries: plan.relations.map(([i]) => i),
    relationMasks: plan.relations.map(([, m]) => BigInt(m)),
    manifestURI: plan.manifestURI,
    lineageCommitment: ZERO_BYTES32,
    detailsHash: plan.detailsHash,
    detailsURI: plan.detailsURI,
  };
  const units = k.completeness.units().interface;
  const reg = await k.call(`${keyPrefix}.accf.register`, cell.roles.owner, k.completeness.unitsAddress, units, "register", [input]);
  const unitId = k.completeness.unitIdFromReceipt(reg.receipt);
  await k.call(`${keyPrefix}.accf.grant`, cell.roles.owner, k.completeness.unitsAddress, units, "setOperator", [unitId, cell.address, ACCOUNT_GRANT_SCOPES, plan.grantUntil]);
  await k.call(`${keyPrefix}.accf.approve`, cell.roles.owner, k.completeness.unitsAddress, units, "approveAccount", [unitId, cell.address, true]);
  await cell.execute(`${keyPrefix}.accf.claim`, k.completeness.unitsAddress, k.completeness.encodeClaimAccount(unitId), { by: "owner" });
  const policyInput = policyInputOf(plan.policy as PolicyDocument, profile.profileId, dataUriJcs(plan.policy));
  const pol = await k.call(`${keyPrefix}.accf.policy`, cell.roles.owner, k.completeness.statementsAddress, k.completeness.statements().interface, "registerPolicy", [policyInput]);
  const policyId = k.completeness.policyIdFromReceipt(pol.receipt);
  const unit: GenesisUnit = { unitId, root: plan.root, descriptorHash: plan.descriptorHash, entries: plan.entries, relations: plan.relations, policyId, manifestVersion: 1 };
  k.setFact(`accf.${X}.unit`, unit);
  return unit;
}

/**
 * The registration checks of a cell: its record is the owner's, about the account, its root and descriptor the documents';
 * the account inside its boundary and granted the manifest scope, and nothing more — a retirement or a boundary change sent
 * by the account is refused by the registry, whatever the account's allow-list says. A replayed run remakes a check unless
 * a later operation changed what it reads: `until` names those of the record (an upgrade moves the root, a succession the
 * descriptor), `boundaryUntil` those of the claim, the grant and the refusals (a release, a retirement) — a manifest
 * upgrade leaves the latter standing, so a run resumed after it still remakes them.
 */
export async function checkGenesisRegistration(g: Genesis, step: "T1" | "T9", X: string, cell: Cell, unit: GenesisUnit, until: string[] = [], boundaryUntil: string[] = []): Promise<void> {
  const k = g.kernel;
  const u = await k.completeness.unitOf(unit.unitId);
  const subject = accountUnitSubject(g.chainId, cell.address);
  const subjectKey = (await import("../core/accf.js")).subjectKey(subject.subjectType, subject.subjectData);
  g.check(step, `${X}.accf.registered`, getAddress(u.controller) === getAddress(cell.ownerAddress) && u.stateName === "active" && u.subjectKey.toLowerCase() === subjectKey.toLowerCase() && u.manifestRoot.toLowerCase() === unit.root.toLowerCase() && u.descriptorHash.toLowerCase() === unit.descriptorHash.toLowerCase(), `unitOf(${unit.unitId.slice(0, 10)}…): controller the owner, ${u.stateName}, subject key the account subject's (the one its KYA assertions are about), manifest root and descriptor hash equal the documents' (${unit.root.slice(0, 10)}…, ${unit.descriptorHash.slice(0, 10)}…)`, until);
  const rows = await k.completeness.entries(unit.unitId);
  const relationsOk = rows.every((r) => (unit.relations.find(([i]) => i === r.index)?.[1] ?? maskHex(0n)) === maskHex(r.relation));
  g.check(step, `${X}.accf.manifest`, rows.every((r) => r.commitment !== ZERO_BYTES32) && relationsOk, `twelve entries committed; the declared relations on chain are the manifest's (lineage on control and protocol; interaction and composition on protocol)`, until);
  const claimed = await k.completeness.isAccountOf(unit.unitId, cell.address);
  const claimant = await k.completeness.claimantOf(accountKey(cell.address));
  g.check(step, `${X}.accf.claimed`, claimed && claimant.toLowerCase() === unit.unitId.toLowerCase(), `isAccountOf(unit, ${cell.address}) = ${claimed}, claimantOf(the account's key) = ${claimant.slice(0, 10)}…: the account is inside the unit's boundary by its own claim — what the ERC-8468 and ERC-8490 adapters ask of a binding's adopter or a maintenance subject that is not the controller`, boundaryUntil);
  const grant = await k.completeness.operatorOf(unit.unitId, cell.address);
  const operatorGrant = await k.completeness.operatorOf(unit.unitId, cell.operatorAddress);
  g.check(step, `${X}.accf.grant`, grant.scopes === ACCOUNT_GRANT_SCOPES && operatorGrant.scopes === 0n, `operatorOf(unit, the account) = ${scopeNames(grant.scopes).join(", ")} until ${grant.validUntil}; the operator key holds none (${scopeNames(operatorGrant.scopes).join(", ") || "no scope"}): the operator commits the manifest only through the account`, boundaryUntil);
  const retire: TransitionInput = { kind: KINDS.retirement, entries: [], entryHashes: [], relationEntries: [], relationMasks: [], manifestURI: "", descriptorHash: ZERO_BYTES32, descriptorURI: "", state: STATE.retired, detailsHash: "0x" + "ab".repeat(32), detailsURI: "" };
  const boundary: TransitionInput = { ...retire, kind: KINDS["boundary-change"], state: STATE.none, descriptorHash: "0x" + "cd".repeat(32), descriptorURI: "data:," };
  const [byRetire, byBoundary] = await Promise.all([g.wouldRevertCall(cell.address, k.completeness.unitsAddress, k.completeness.encodeTransition(unit.unitId, retire)), g.wouldRevertCall(cell.address, k.completeness.unitsAddress, k.completeness.encodeTransition(unit.unitId, boundary))]);
  g.check(step, `${X}.accf.scoped`, byRetire !== null && /NotAuthorized/.test(byRetire) && byBoundary !== null && /NotAuthorized/.test(byBoundary), `a retirement and a boundary change sent by the account revert: ${byRetire}; ${byBoundary} — they are the owner's, the unit's controller`, boundaryUntil);
}

/** What the genesis reads about a scenario cell for its self-assessment (the same facts the node reads about itself). */
export async function genesisFacts(g: Genesis, X: string, cell: Cell, picture: CellPicture, unitId: string): Promise<SelfFacts> {
  const k = g.kernel;
  const account = getAddress(cell.address);
  const asOf = await k.completeness.clock();
  const [operatorBalance, accountBalance, status, anchor] = await Promise.all([k.balance(cell.operatorAddress), k.balance(account), cell.status(), k.aid.stateName(account)]);
  let maintenance: SelfFacts["maintenance"] = { available: k.meditation.available, enrolled: false, stateVersion: null, root: null, overdue: [], registry: k.meditation.available ? k.meditation.address : null };
  if (k.meditation.available) {
    const head = await k.meditation.headOf(account);
    if (head.enrolled) {
      const [req, layers] = await Promise.all([k.meditation.requirementsOf(account), k.meditation.layerStatuses(account)]);
      maintenance = { ...maintenance, enrolled: true, stateVersion: head.stateVersion.toString(), root: head.root, overdue: layers.filter((l) => (req.requiredLayers >> l.layer) & 1 && l.statusName === "OVERDUE").map((l) => l.name) };
    }
  }
  const agentId = picture.identity.agentId;
  const identityOwner = agentId ? await k.identity.ownerOf(BigInt(agentId)).then(String).catch(() => null) : null;
  const sAtt = k.fact<{ schemeId: string }>("T0.kya.S_att")?.schemeId;
  let standing: SelfFacts["standing"] = null;
  if (sAtt) {
    const r = await k.kya.resolve(accountSubject(g.chainId, account), sAtt, [k.address("W")]);
    if (r.level > 0) standing = { registry: k.kya.registryAddress, assertionId: String(r.assertionId), schemeId: sAtt, level: r.level, active: Number(r.expiresAt) === 0 || Number(r.expiresAt) > asOf };
  }
  const scope = operatorScope(k, picture.scopeGroups as never);
  const missing: string[] = [];
  for (let i = 0; i < scope.targets.length; i++) if (!(await cell.contract().operatorAllowed(scope.targets[i], scope.selectors[i]))) missing.push(scope.names[i]);
  const gr = await k.completeness.operatorOf(unitId, account);
  const control: SelfFacts["control"] = { owner: getAddress(cell.ownerAddress), controller: getAddress((await k.completeness.unitOf(unitId)).controller), claimed: await k.completeness.isAccountOf(unitId, account) };
  const adapters = { 8419: k.completeness.adapter(8419), 8468: k.completeness.adapter(8468), 8490: k.completeness.adapter(8490) };
  const bindingId = picture.specification.bindingId;
  const probes: SelfFacts["probes"] = { 8419: null, 8468: null, 8490: null };
  if (adapters[8490] && maintenance.enrolled) probes[8490] = (await k.completeness.probe(8490, unitId, maintenance.registry!, recordId8490(account, BigInt(maintenance.stateVersion!)), maintenance.root!)).status;
  if (adapters[8468] && status.verdictName === "Satisfied" && bindingId) probes[8468] = (await k.completeness.probe(8468, unitId, k.asf.bindingRegistryAddress, bindingId, accountSubjectKey(g.chainId, account))).status;
  if (adapters[8419] && standing?.active) probes[8419] = (await k.completeness.probe(8419, unitId, standing.registry, standing.assertionId, standing.schemeId)).status;
  const registeredAt = (await k.completeness.unitOf(unitId)).registeredAt;
  const windowFrom = Math.min(asOf, Math.max(asOf - 30 * DAY, registeredAt));
  const books = k.store.budgetBooks(cell.roles.operator, new Date(windowFrom * 1000).toISOString());
  return {
    schema: "foga.assessment-facts/1",
    asOf,
    chainId: g.chainId,
    account,
    rpc: { ok: true, detail: `the RPC serves chain ${g.chainId}` },
    operator: { address: getAddress(cell.operatorAddress), balanceWei: operatorBalance.toString(), gasFloorWei: (5_000_000_000_000_000n / 4n).toString() },
    accountBalanceWei: accountBalance.toString(),
    model: { provider: picture.model.provider, model: picture.model.model, credential: null },
    store: { ok: true, detail: "the genesis's operation store is open and written" },
    skills: { held: picture.skills.map((s) => ({ name: s.name, tokenId: s.tokenId, packageHash: s.packageHash })), packagesOk: true, problem: null, offered: picture.offered, notHeld: [], noExecutor: picture.offered.filter((s) => !["foga-probe", "finch-extract-verify"].includes(s)) },
    maintenance,
    binding: { verdict: status.verdictName, reasons: status.reasonNames, bindingId, registry: k.asf.bindingRegistryAddress, subjectKey: accountSubjectKey(g.chainId, account), guardian: getAddress(k.address("G")) },
    identity: { agentId, identityOwner, anchor, recordId: picture.identity.recordId, economicUnit: picture.identity.economicUnit },
    standing,
    scope: { groups: picture.scopeGroups, missing, dailyCapWei: picture.budget.dailyValueWei },
    control,
    grant: gr.scopes === 0n ? null : { scopes: scopeNames(gr.scopes), validUntil: gr.validUntil },
    world: { tenders: g.world.has("8414/TaskToken"), disputes: g.world.has("8471/ADRFDisputeRegistry"), swarms: g.world.has("8447/SwarmRegistry") },
    adapters,
    probes,
    economic: { windowFrom, windowTo: asOf, withdrawnWei: "0", withdrawals: 0, gasWei: books.gasWei.toString() },
    commitments: { open: 0 },
  };
}

/** The figures W states in its audit statements on the economic axis: simulated, and said to be. */
export const SIMULATED_FIGURES: EconomicFigures = {
  denomination: "ETH",
  inflows: [{ class: "service-revenue", amount: "0.05", basis: "simulated for the genesis: settlements a working cell of this kind would withdraw in the window" }],
  costs: [
    { class: "inference", amount: "0.004", basis: "simulated" },
    { class: "compute-and-hosting", amount: "0.006", basis: "simulated" },
    { class: "network-fees", amount: "0.01", basis: "simulated" },
  ],
  noCost: { maintenance: "counted under network-fees", labor: "none billed", depreciation: "no owned equipment", obligations: "none outside the tasks" },
  activityInflow: "0.05",
  fullCost: "0.02",
  surplus: "0.03",
  disposable: "0.05",
  due: "0.01",
  minimumReplenishment: "0.02",
  replenishment: { executor: "fiduciary", authorization: "simulated: a mandate to buy the next period's gas, inference and hosting from the cell's settlements", fundedFrom: "unit" },
  sharedResources: [],
};

/** W's audit findings: every requirement satisfied, by the genesis audit; the economic ones on the simulated figures. */
export function auditFindings(): Finding[] {
  return fogaProfile().requirements.map((r) => ({
    index: r.index,
    key: r.baselineClass as string,
    axis: r.axis,
    result: "satisfied" as const,
    basis: r.axis === "economic" ? "the simulated figures of this statement meet the rule (a genesis rehearsal, not the cell's accounts)" : "checked by the genesis audit against the scenario's records",
    refs: [],
  }));
}

export interface IssuedGroup {
  key: string;
  axis: string;
  result: string;
  indices: number[];
  statementId: string;
  digest: string;
}

/**
 * Statements about a cell, grouped as the program groups them, issued by `assessor`: the cell itself (through its account,
 * the operator signing) or W (its own transactions). Only `groups` named are issued when given (a reassessment). The inputs —
 * the digests, the clock — are fixed the first time.
 */
export async function issueGenesisStatements(g: Genesis, o: { key: string; X: string; cell: Cell; unitId: string; assessor: "self" | "W"; findings: Finding[]; facts?: SelfFacts; only?: (group: StatementGroup) => boolean; supersede?: Record<string, string> }): Promise<IssuedGroup[]> {
  const k = g.kernel;
  const profile = k.requireFact<GenesisProfile>("T0.accf.profile");
  const plan = await k.memo(`${o.key}.plan`, async () => {
    const view = await k.completeness.digestView(o.unitId);
    const groups = groupFindings(o.findings, fogaProfile(), view.view.relations).filter((gr) => !o.only || o.only(gr));
    const asOf = await k.completeness.clock();
    const self = o.assessor === "self";
    const method = self ? { id: FOGA_SELF_METHOD_ID, name: FOGA_SELF_METHOD.name, version: FOGA_SELF_METHOD.version } : { id: GENESIS_AUDIT_METHOD_ID, name: GENESIS_AUDIT_METHOD.name, version: GENESIS_AUDIT_METHOD.version };
    const economic = self && o.facts ? economicFigures(o.facts) : SIMULATED_FIGURES;
    const facts = o.facts ? { commitment: commit(o.facts), scope: "every finding" } : null;
    const premises = self ? [...SELF_PREMISES] : ["a rehearsal audit by the genesis's world maintainer: the infrastructure and protocol findings rest on the scenario's records, the economic figures are simulated"];
    const out = [] as { group: StatementGroup; input: Record<string, unknown> }[];
    for (const gr of groups) {
      const mask = maskOf(gr.dependencies);
      const digest = await k.completeness.dependencyDigest(o.unitId, mask);
      const validUntil = asOf + 30 * DAY;
      const window = gr.axis === "economic" ? { from: Math.max(asOf - 30 * DAY, view.unit.registeredAt), to: asOf } : { from: asOf, to: asOf };
      const supersedes = o.supersede?.[gr.key] ?? ZERO_BYTES32;
      const doc = statementDocument({ chainId: g.chainId, unitsRegistry: k.completeness.unitsAddress, unitId: o.unitId, profile: { name: FOGA_PROFILE_NAME, version: FOGA_PROFILE_VERSION, commitment: fogaProfileCommitment() }, group: gr, findings: o.findings, digest, boundaryVersion: view.unit.boundaryVersion, manifest: { version: view.unit.manifestVersion, root: view.unit.manifestRoot }, method, window, validUntil, facts, premises, supersedes: supersedes === ZERO_BYTES32 ? null : supersedes, economic, asOf });
      out.push({
        group: gr,
        input: { unitId: o.unitId, profileId: profile.profileId, axis: AXES.indexOf(gr.axis), result: RESULT[gr.result], coverage: maskHex(coverageOf(gr.indices)), dependencies: maskHex(mask), expectedDigest: digest, methodId: method.id, observedFrom: window.from, observedTo: window.to, validUntil, evidenceHash: commit(doc), evidenceURI: dataUriJcs(doc), supersedes, refs: gr.refs.map((r) => ({ adapter: getAddress(r.adapter), source: getAddress(r.source), recordId: r.recordId, commitment: r.commitment, dynamic: true })) },
      });
    }
    return out;
  });
  const inputs = (axis: string) => plan.filter((p) => p.group.axis === axis).map((p) => ({ ...p.input, coverage: BigInt(p.input.coverage as string), dependencies: BigInt(p.input.dependencies as string) }) as unknown as StatementInput);
  const issued: IssuedGroup[] = [];
  for (const axis of AXES) {
    const batch = inputs(axis);
    if (!batch.length) continue;
    const data = k.completeness.encodeIssueBatch(batch);
    const key = `${o.key}.${axis}`;
    const done = o.assessor === "self" ? await o.cell.execute(key, k.completeness.statementsAddress, data) : await k.tx.send({ key, signer: "W", kind: "call", build: () => ({ to: k.completeness.statementsAddress, data }) });
    const ids = k.completeness.statementIdsFromReceipt(done.receipt);
    plan.filter((p) => p.group.axis === axis).forEach((p, i) => issued.push({ key: p.group.key, axis: p.group.axis, result: p.group.result, indices: p.group.indices, statementId: ids[i], digest: p.input.expectedDigest as string }));
  }
  return issued;
}

/**
 * The cell commits its manifest as the picture now describes it: an upgrade transition by its operator through the account,
 * under the account's grant. Returns what changed and the new root; nothing is sent when nothing changed.
 */
export async function reconcileGenesisCell(g: Genesis, X: string, cell: Cell, picture: CellPicture, key: string, reason: string): Promise<{ changed: string[]; root: string; transitionId: string | null; manifestVersion: number }> {
  const k = g.kernel;
  const unit = k.requireFact<GenesisUnit>(`accf.${X}.unit`);
  const plan = await k.memo(`${key}.plan`, async () => {
    const manifest = cellManifest(picture);
    const entries = manifestEntries(manifest);
    const relations = manifestRelations(manifest);
    const onchain = await k.completeness.entries(unit.unitId);
    const u = await k.completeness.unitOf(unit.unitId);
    const want = new Map(entries);
    const changed = onchain.filter((r) => (want.get(r.index) ?? ZERO_BYTES32).toLowerCase() !== r.commitment.toLowerCase()).map((r) => r.index);
    const root = manifestRoot(entries);
    const record = upgradeRecord(picture, { kind: "upgrade", actor: cell.address, reason, from: { manifestVersion: u.manifestVersion, root: u.manifestRoot }, to: { root }, changed: changed.map((i) => onchain[i].name), relations });
    return { changed, names: changed.map((i) => onchain[i].name), hashes: changed.map((i) => want.get(i)!), root, entries, relations: relations.map(([i, m]) => [i, maskHex(m)] as [number, string]), manifestURI: dataUriJcs(manifest), detailsHash: commit(record), detailsURI: dataUriJcs(record), version: u.manifestVersion + 1 };
  });
  if (!plan.changed.length) return { changed: [], root: plan.root, transitionId: null, manifestVersion: plan.version - 1 };
  const input: TransitionInput = { kind: KINDS.upgrade, entries: plan.changed, entryHashes: plan.hashes, relationEntries: [], relationMasks: [], manifestURI: plan.manifestURI, descriptorHash: ZERO_BYTES32, descriptorURI: "", state: STATE.none, detailsHash: plan.detailsHash, detailsURI: plan.detailsURI };
  const done = await cell.execute(key, k.completeness.unitsAddress, k.completeness.encodeTransition(unit.unitId, input));
  const transitionId = k.completeness.transitionIdFromReceipt(done.receipt, unit.unitId);
  k.setFact(`accf.${X}.unit`, { ...unit, root: plan.root, entries: plan.entries, relations: plan.relations, manifestVersion: plan.version } satisfies GenesisUnit);
  return { changed: plan.names, root: plan.root, transitionId, manifestVersion: plan.version };
}

/** The applicability of each issued statement under live evidence. */
export async function applicabilityOf(g: Genesis, issued: IssuedGroup[]): Promise<{ statementId: string; indices: number[]; applicable: boolean; flags: string[] }[]> {
  return Promise.all(issued.map(async (s) => {
    const a = await g.kernel.completeness.applicability(s.statementId, true);
    return { statementId: s.statementId, indices: s.indices, applicable: a.applicable, flags: a.flagNames };
  }));
}

export { ACCOUNT_GRANT_SCOPES };
