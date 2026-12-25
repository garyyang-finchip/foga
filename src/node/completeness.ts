import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { getAddress } from "ethers";
import { endpointsOf } from "../a2a/card.js";
import {
  AXES,
  KINDS,
  RESULT,
  SCOPES,
  STATE,
  ZERO_ADDRESS,
  ZERO_BYTES32,
  accountUnitSubject,
  commit,
  computeProfileId,
  coverageOf,
  descriptorCommitment,
  indicesOf,
  manifestEntries,
  manifestRelations,
  manifestRoot,
  maskHex,
  maskOf,
  profileRequirements,
  recordId8490,
  scopeNames,
  subjectKey,
  type Evaluation,
  type ManifestDocument,
  type StatementInput,
  type TransitionInput,
  type UnitInput,
} from "../core/accf.js";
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
  assessSelf,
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
  type SelfFacts,
  type StatementGroup,
} from "../core/completeness.js";
import { accountSubject } from "../core/kya.js";
import { NODE_SCOPE_GROUPS, applicableGroups, operatorScope } from "../genesis/operator-scope.js";
import type { Cell } from "../kernel/cell.js";
import type { Kernel } from "../kernel/kernel.js";
import type { Confirmed } from "../kernel/tx.js";
import type { ActStep } from "../tools/types.js";
import { ensureDir, writeJson } from "../util/fs.js";
import { PACKAGE_NAME, version as programVersion } from "../util/version.js";
import { admissionFact } from "./admission.js";
import { ECONOMICS_FILE, economicsReport, replenishmentRules } from "./economics.js";
import { geoFact, nodeScopeGroups } from "./geo.js";
import { inferenceAvailable, meteredRequests, seriesFacts, seriesName } from "./inference.js";
import { usesIncome } from "./income.js";
import { profileFact } from "./confidential.js";
import { placementsOf, sessionsOf } from "./coevolution.js";
import { comparisonFacts, recomputationFacts, seriesFacts as seriesFacts8568 } from "./entropy.js";
import { entryFact } from "./environment.js";
import { FOGA_POLICY_V1_ID, LEDGER_FILES, ledgerUrl, streamFact } from "./ledger.js";
import { configPath } from "./config.js";
import { readPolicy, readState } from "./meditation.js";
import { readModelKey } from "./model/adapters.js";
import { modelIdentity } from "./model/identity.js";
import type { Node } from "./node.js";
import { ROLE } from "./node.js";
import { TWELVE_COVENANTS } from "./propagation.js";

/**
 * ERC-8523 in the node (docs/completeness.md): the cell's unit record and what keeps it true. The owner registers the
 * unit (the owner is its controller), grants the account the manifest scope and approves it, the account claims itself
 * into the unit's boundary, and the owner registers the cell's own evaluation policy; the profile is the world's when its
 * maintainer published one, the owner's otherwise. The operator then keeps the record in step with the cell — through the
 * account, under the account's grant: an upgrade transition when a manifest entry changed (the model, the program, the
 * skills, the scope, the binding) — and keeps the self-assessment current: the statements that stopped applying, or near
 * their end, are issued again through the account, which is the assessor. The operator key sends nothing anywhere but to
 * the account. Every act is a keyed operation; the documents are kept under `completeness.dir` and served at
 * /documents/completeness/.
 */
export const COMPLETENESS_FACTS = {
  unit: "accf.unit",
  profile: "accf.profile",
  policy: "accf.policy.self",
  manifest: "accf.manifest",
  statements: "accf.statements",
  evaluation: "accf.evaluation.self",
  watch: "watch.completeness",
} as const;

export interface UnitFact {
  unitId: string;
  registeredAt: number;
  txHash: string;
  descriptorHash: string;
  descriptorURI: string;
  subjectKey: string;
}

export interface ProfileFact {
  profileId: string;
  contentHash: string;
  publisher: string;
  source: "world" | "owner";
  uri: string;
  txHash: string | null;
}

export interface PolicyFact {
  policyId: string;
  contentHash: string;
  uri: string;
  txHash: string;
}

export interface ManifestFact {
  version: number;
  root: string;
  entries: [number, string][];
  relations: [number, string][];
  uri: string;
  at: number;
  txHash: string | null;
}

export interface StatementGroupFact {
  key: string;
  axis: string;
  result: string;
  indices: number[];
  statementId: string;
  validUntil: number;
  evidenceHash: string;
  uri: string;
  digest: string;
}

export interface StatementsFact {
  assessedAt: number;
  factsCommitment: string;
  groups: StatementGroupFact[];
}

export interface EvaluationFact {
  policyId: string;
  overall: string;
  axes: [string, string, string];
  cellComplete: boolean;
  flags: string[];
  open: number[];
  state: string;
  timepoint: number;
  receipt: string;
}

// ------------------------------------------------------------------------------------------------ documents

export const COMPLETENESS_FILES = { descriptor: "descriptor.json", manifest: "manifest.json", profile: "profile.json", policy: "policy-self.json", economics: "economics.json", transitions: "transitions", statements: "statements", facts: "facts", policies: "policies" } as const;

export function completenessDir(node: Node): string {
  return configPath(node.loaded, node.config.completeness.dir);
}

export function completenessUrl(node: Node, rel: string): string | null {
  const base = node.config.runtime.http.publicUrl;
  return base ? `${base.replace(/\/+$/, "")}/documents/completeness/${rel}` : null;
}

/** The file behind `/documents/completeness/<rel>`: the descriptor, manifest, profile, self policy, economics report, or a transition record, statement, facts or policy document by its commitment. */
export function publicCompletenessFile(node: Node, rel: string): string | null {
  const dir = completenessDir(node);
  const parts = rel.split("/").filter(Boolean);
  const singles: string[] = [COMPLETENESS_FILES.descriptor, COMPLETENESS_FILES.manifest, COMPLETENESS_FILES.profile, COMPLETENESS_FILES.policy, COMPLETENESS_FILES.economics];
  if (parts.length === 1 && singles.includes(parts[0])) return join(dir, parts[0]);
  const dirs: string[] = [COMPLETENESS_FILES.transitions, COMPLETENESS_FILES.statements, COMPLETENESS_FILES.facts, COMPLETENESS_FILES.policies];
  if (parts.length === 2 && dirs.includes(parts[0]) && /^0x[0-9a-f]{64}\.json$/.test(basename(parts[1]))) return join(dir, parts[0], basename(parts[1]));
  return null;
}

/** A document's locator: the public URL when the node has one, a data: URI of its canonical form otherwise. */
export function documentUri(node: Node, rel: string, doc: unknown): string {
  return completenessUrl(node, rel) ?? dataUriJcs(doc);
}

/** Keep a document where the node serves it and return its locator. */
export function keepDocument(node: Node, rel: string, doc: unknown): string {
  const file = join(completenessDir(node), rel);
  ensureDir(dirname(file));
  writeJson(file, doc);
  return documentUri(node, rel, doc);
}

/** A document named by its commitment (transition records, statements, facts, policies): kept when `persist`, its locator either way. */
export function keepByCommitment(node: Node, dir: string, doc: unknown, persist = true): { commitment: string; uri: string } {
  const commitment = commit(doc);
  const rel = `${dir}/${commitment}.json`;
  return { commitment, uri: persist ? keepDocument(node, rel, doc) : documentUri(node, rel, doc) };
}

export function readKept<T = unknown>(node: Node, rel: string): T | null {
  const file = join(completenessDir(node), rel);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null;
}

// ------------------------------------------------------------------------------------------------ the picture

/** The cell as its descriptor and manifest describe it, read off the configuration, the world and what the node keeps. */
export async function cellPictureOf(node: Node): Promise<CellPicture> {
  const cfg = node.config;
  const k = node.kernel;
  const id = cfg.identity;
  // during the birth the node holds no cell handle yet (the account was saved to the configuration a moment ago)
  const account = node.cell?.address ?? id.account;
  if (!account) throw new Error(`cell ${cfg.name} has no account yet`);
  const inWorld = node.world.covenants();
  // the covenants the cell uses: the base set its world carries, ERC-8501 once it declared its object record and ERC-8507 once
  // its admission binding is adopted (2.0.3), ERC-8506 once it holds a series to meter its inference under (2.0.5), ERC-8525
  // once it declares the profile its backend runs (2.1.0), ERC-8523; ERC-8536 once it assented to a round, ERC-8537 once it
  // took part in a session, ERC-8548 once its books are open (3.0.0)
  const series = inferenceAvailable(node) ? seriesFacts(node) : [];
  const books = node.kernel.books.available ? streamFact(node) : null;
  const recruited = node.kernel.str.available && Object.keys(placementsOf(node)).length > 0;
  const coevolves = node.kernel.coev.available && Object.keys(sessionsOf(node)).length > 0;
  // ERC-8458 once it wrote a statement or its account named its agent's writer (3.2.0; reading uses nothing of the cell's);
  // ERC-8568 once it recorded a series, a recomputation or a comparison, ERC-8584 once its entry is published (4.0.0)
  const entropies = node.kernel.entropy.available && (Object.keys(seriesFacts8568(node)).length > 0 || recomputationFacts(node).length > 0 || comparisonFacts(node).length > 0);
  const environment = node.kernel.environments.available && Boolean(entryFact(node));
  const covenants = [...TWELVE_COVENANTS.filter((c) => inWorld.includes(c)), ...(node.kernel.income.available && usesIncome(node) ? ["ERC-8458"] : []), ...(entropies ? ["ERC-8568"] : []), ...(environment ? ["ERC-8584"] : []), ...(geoFact(node) ? ["ERC-8501"] : []), ...(series.length ? ["ERC-8506"] : []), ...(admissionFact(node) ? ["ERC-8507"] : []), "ERC-8523", ...(node.kernel.fheif.available && profileFact(node) ? ["ERC-8525"] : []), ...(recruited ? ["ERC-8536"] : []), ...(coevolves ? ["ERC-8537"] : []), ...(books ? ["ERC-8548"] : [])].sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
  const rules = replenishmentRules(node);
  const registry = k.meditation.available ? k.meditation.address : null;
  const policy = readPolicy(node);
  return {
    name: cfg.presence.name,
    chainId: node.chainId,
    network: node.world.file.network,
    account,
    accountRevision: node.cell ? await node.accountVersion() : Number(await node.world.at("foga:FogaCellAccount", account).ACCOUNT_VERSION().catch(() => 1)),
    owner: id.owner,
    operator: id.operator,
    guardian: id.guardian,
    recovery: id.recovery ?? id.owner,
    program: { package: PACKAGE_NAME, version: programVersion },
    // the manifest names the drill, or the label of the cell's own model — never the model itself (2.1.1)
    // the drill names no model; an endpoint's model goes by its label (a name left in the configuration is never read here)
    model: { provider: modelIdentity(node).provider, model: cfg.runtime.model.provider === "stub" ? null : modelIdentity(node).model, dailyCalls: cfg.runtime.model.dailyCalls, maxToolCallsPerTick: cfg.runtime.model.maxToolCallsPerTick, maxActsPerTick: cfg.runtime.model.maxActsPerTick },
    skills: Object.entries(cfg.skills.held).map(([name, h]) => ({ name, tokenId: String(h.tokenId), version: h.version ?? 1, packageHash: h.packageHash ?? ZERO_BYTES32 })),
    offered: [...cfg.skills.offered],
    maintenance: { registry, policyHash: registry ? (policy?.policyHash ?? null) : null, requiredLayers: registry ? cfg.maintenance.policy.requiredLayers : null, controller: cfg.maintenance.controller },
    covenants,
    specification: { specId: id.safety.specId ?? null, version: id.safety.version, contentHash: id.safety.contentHash ?? null, bindingId: id.bindingId ?? null, adopted: id.adopted ? { version: id.adopted.version, bindingId: id.adopted.bindingId } : null },
    budget: { dailyValueWei: String(cfg.policy.budget.dailyValueWei), perOperationValueWei: String(cfg.policy.budget.perOperationValueWei), dailyGasWei: String(cfg.policy.budget.dailyGasWei) },
    scopeGroups: nodeScopeGroups(node),
    grant: { scopes: ACCOUNT_GRANT_SCOPES, days: cfg.completeness.grantDays },
    identity: { agentId: id.agentId ?? null, identityRegistry: node.world.has("identity8004") ? k.identity.address : null, anchorRegistry: k.aid.address, recordId: id.recordId ?? null, economicUnit: id.unitId ?? null },
    inference: series.length ? { ledger: k.aito.ledgerAddress, consumer: getAddress(id.operator), series: series.map((x) => ({ model: seriesName(x), seriesId: x.seriesId, supply: x.supply, acceptance: x.acceptance })) } : null,
    economics: { windowDays: cfg.economics.windowDays, replenishment: rules ? { gas: rules.gas ?? null, inference: rules.inference, hosting: rules.hosting } : null },
    books: books ? { registry: books.registry, streamId: books.streamId, policyId: books.policyId ?? FOGA_POLICY_V1_ID, periodSeconds: books.periodSeconds, journal: ledgerUrl(node, LEDGER_FILES.journal) } : null,
    endpoints: endpointsOf(node),
  };
}

// ------------------------------------------------------------------------------------------------ the profile

/**
 * The profile the cell states itself under: the world's, when the world file names one whose content is the program's
 * profile; the owner's otherwise (published by the owner at registration when it does not exist yet). The choice of an
 * earlier registration is kept: a cell does not move to another profile by itself.
 */
export function profileChoice(node: Node): ProfileFact {
  const kept = node.store.getFact<ProfileFact>(COMPLETENESS_FACTS.profile);
  if (kept) return kept;
  const contentHash = fogaProfileCommitment();
  const w = node.world.file.completeness?.profile;
  if (w && w.contentHash.toLowerCase() === contentHash.toLowerCase()) return { profileId: w.profileId, contentHash, publisher: getAddress(w.publisher), source: "world", uri: w.uri, txHash: w.txHash ?? null };
  const k = node.kernel;
  const publisher = getAddress(node.config.identity.owner);
  return { profileId: computeProfileId(node.chainId, k.completeness.profilesAddress, publisher, contentHash), contentHash, publisher, source: "owner", uri: "", txHash: null };
}

/**
 * A published profile is the program's when its content hash, its publisher-derived id, its Baseline flag and its whole
 * requirements array (order, axes, classes, dependencies) are the program's. The profile's content hash alone proves
 * nothing about what the registry checks statements against.
 */
export async function verifyProfile(node: Node, profileId: string): Promise<{ ok: boolean; problems: string[] }> {
  return verifyProfileWith(node.kernel, profileId);
}

/** `verifyProfile` over a kernel (the genesis, the doctor). */
export async function verifyProfileWith(k: Kernel, profileId: string): Promise<{ ok: boolean; problems: string[] }> {
  const problems: string[] = [];
  if (!(await k.completeness.profileExists(profileId))) return { ok: false, problems: [`profile ${profileId} does not exist`] };
  const p = await k.completeness.profileOf(profileId);
  const contentHash = fogaProfileCommitment();
  if (p.contentHash.toLowerCase() !== contentHash.toLowerCase()) problems.push(`content hash ${p.contentHash} is not the program's ${contentHash}`);
  const expectedId = computeProfileId(k.chainId, k.completeness.profilesAddress, p.publisher, p.contentHash);
  if (expectedId.toLowerCase() !== profileId.toLowerCase()) problems.push(`the id is not keccak256(chainid, registry, publisher, contentHash)`);
  if (!p.baseline) problems.push("the profile does not claim the Baseline");
  if (p.deprecated) problems.push("the profile is deprecated by its publisher");
  const want = profileRequirements(fogaProfile());
  const have = await k.completeness.requirementsOf(profileId);
  if (have.length !== want.length) problems.push(`${have.length} requirements on chain, ${want.length} in the program's profile`);
  else have.forEach((r, i) => {
    const w = want[i];
    if (r.axis !== w.axis || r.baselineClass !== w.baselineClass || r.conditional !== w.conditional || r.dependencies !== w.dependencies) problems.push(`requirement ${i} differs (axis ${r.axis}/${w.axis}, class ${r.baselineClass}/${w.baselineClass}, dependencies ${maskHex(r.dependencies)}/${maskHex(w.dependencies)})`);
  });
  return { ok: problems.length === 0, problems };
}

// ------------------------------------------------------------------------------------------------ registration (the owner's acts)

/** What the registration sends, frozen under a key so a resumed run sends the same calldata (masks as hex: the store keeps JSON). */
export interface RegistrationPlan {
  account: string;
  profile: ProfileFact & { publish: boolean; requirements: { axis: number; baselineClass: number; conditional: boolean; dependencies: string }[] };
  descriptor: { hash: string; uri: string };
  manifest: { root: string; entries: [number, string][]; relations: [number, string][]; uri: string };
  details: { commitment: string; uri: string };
  subject: { subjectType: string; subjectData: string; subjectKey: string };
  /** The account's grant on the unit (the operator uses it through the account). */
  grant: { holder: string; scopes: string; validUntil: number };
  policy: { contentHash: string; uri: string };
}

export async function registrationPlan(node: Node, o: { birth: boolean }): Promise<RegistrationPlan> {
  const k = node.kernel;
  const picture = await cellPictureOf(node);
  const descriptor = cellDescriptor(picture);
  const manifest = cellManifest(picture);
  const entries = manifestEntries(manifest);
  const relations = manifestRelations(manifest);
  const root = manifestRoot(entries);
  const profile = profileChoice(node);
  const profileExists = await k.completeness.profileExists(profile.profileId);
  const profileDoc = fogaProfile();
  const profileUri = profile.source === "world" ? profile.uri : keepDocument(node, COMPLETENESS_FILES.profile, profileDoc);
  if (profile.source === "world") keepDocument(node, COMPLETENESS_FILES.profile, profileDoc);
  const record = registrationRecord(picture, { root, actor: node.config.identity.owner, birth: o.birth });
  const details = keepByCommitment(node, COMPLETENESS_FILES.transitions, record);
  const subject = accountUnitSubject(node.chainId, picture.account);
  const now = await k.completeness.clock();
  // the self view as the world's statements registry takes it: with the surplus window on 0.1.3 onwards, without on a 0.1.2 registry attached before 2.1.3 (the document such a cell registered)
  const policyDoc = selfPolicyDocument(picture.account, { windowLimits: k.completeness.windowLimits });
  const policyUri = keepDocument(node, COMPLETENESS_FILES.policy, policyDoc);
  return {
    account: getAddress(picture.account),
    profile: { ...profile, uri: profileUri, publish: profile.source === "owner" && !profileExists, requirements: profileRequirements(profileDoc).map((r) => ({ ...r, dependencies: maskHex(r.dependencies) })) },
    descriptor: { hash: descriptorCommitment(descriptor as unknown as Record<string, unknown>), uri: keepDocument(node, COMPLETENESS_FILES.descriptor, descriptor) },
    manifest: { root, entries, relations: relations.map(([i, m]) => [i, maskHex(m)]), uri: keepDocument(node, COMPLETENESS_FILES.manifest, manifest) },
    details,
    subject: { ...subject, subjectKey: subjectKey(subject.subjectType, subject.subjectData) },
    grant: { holder: getAddress(picture.account), scopes: maskHex(ACCOUNT_GRANT_SCOPES), validUntil: now + node.config.completeness.grantDays * DAY },
    policy: { contentHash: commit(policyDoc), uri: policyUri },
  };
}

export function unitInputOf(plan: RegistrationPlan): UnitInput {
  return {
    subjectType: plan.subject.subjectType,
    subjectData: plan.subject.subjectData,
    kind: keccakUtf8("agent"),
    rank: 0,
    state: STATE.active,
    recovery: ZERO_ADDRESS,
    descriptorHash: plan.descriptor.hash,
    descriptorURI: plan.descriptor.uri,
    entries: plan.manifest.entries.map(([i]) => i),
    entryHashes: plan.manifest.entries.map(([, c]) => c),
    relationEntries: plan.manifest.relations.map(([i]) => i),
    relationMasks: plan.manifest.relations.map(([, m]) => BigInt(m)),
    manifestURI: plan.manifest.uri,
    lineageCommitment: ZERO_BYTES32,
    detailsHash: plan.details.commitment,
    detailsURI: plan.details.uri,
  };
}

/** The unit id the node knows, or null. */
export function unitIdOf(node: Node): string | null {
  return node.store.getFact<UnitFact>(COMPLETENESS_FACTS.unit)?.unitId ?? null;
}

/**
 * The owner's steps that bring the cell's ERC-8523 setup to where it should be: the profile published (the owner's, when
 * the world names none and it does not exist yet), the unit registered by the owner (its controller), the account's grant
 * set or renewed (when missing, of other scopes, or with less than a fifth of its term left), the account approved and its
 * own claim made through it (the account inside the unit's boundary: what the ERC-8468 and ERC-8490 adapters check), the
 * self policy registered. A step already done is not planned; an empty list means the setup is complete.
 */
export async function registrationSteps(node: Node, plan: RegistrationPlan): Promise<{ steps: ActStep[]; notes: string[] }> {
  const k = node.kernel;
  const steps: ActStep[] = [];
  const notes: string[] = [];
  const known = unitIdOf(node);
  const unitExists = known ? await k.completeness.exists(known) : false;
  const account = plan.account;
  const unitOf = (prior: Confirmed[]) => (unitExists ? known! : unitIdFromPrior(node, prior));
  if (plan.profile.publish) {
    steps.push({ name: "accf.profile", kind: "plain", by: "owner", route: "direct", build: () => ({ target: k.completeness.profilesAddress, value: 0n, data: k.completeness.encodePublish(plan.profile.contentHash, plan.profile.uri, true, ZERO_BYTES32, plan.profile.requirements.map((r) => ({ ...r, dependencies: BigInt(r.dependencies) }))), label: `publish(${FOGA_PROFILE_NAME} ${FOGA_PROFILE_VERSION}, ${plan.profile.contentHash.slice(0, 10)}…) by the owner` }) });
  } else notes.push(`profile ${plan.profile.profileId.slice(0, 10)}… (${plan.profile.source === "world" ? "the world's" : "the owner's"}) exists`);
  if (!unitExists) {
    steps.push({ name: "accf.register", kind: "plain", by: "owner", route: "direct", build: () => ({ target: k.completeness.unitsAddress, value: 0n, data: k.completeness.encodeRegister(unitInputOf(plan)), label: `register(account subject, root ${plan.manifest.root.slice(0, 10)}…, descriptor ${plan.descriptor.hash.slice(0, 10)}…) by the owner, the unit's controller` }) });
  } else notes.push(`unit ${known!.slice(0, 10)}… is registered`);
  // the account's grant: needed when the unit is new, or when it is missing, of other scopes or near its end
  let grantNeeded = !unitExists;
  if (unitExists) {
    const g = await k.completeness.operatorOf(known!, account);
    const now = await k.completeness.clock();
    const term = node.config.completeness.grantDays * DAY;
    grantNeeded = g.scopes !== ACCOUNT_GRANT_SCOPES || g.validUntil < now + Math.floor(term / 5);
    if (!grantNeeded) notes.push(`the account's grant (${scopeNames(g.scopes).join(", ")}) runs until ${g.validUntil}`);
  }
  if (grantNeeded) {
    steps.push({ name: "accf.grant", kind: "plain", by: "owner", route: "direct", build: (prior: Confirmed[]) => ({ target: k.completeness.unitsAddress, value: 0n, data: k.completeness.encodeSetOperator(unitOf(prior), account, BigInt(plan.grant.scopes), plan.grant.validUntil), label: `setOperator(unit, the account ${account}, manifest, until ${plan.grant.validUntil}) by the owner` }) });
  }
  // the account inside the boundary: the owner approves it, the account claims itself (its own call, made by the owner through execute)
  const claimed = unitExists ? await k.completeness.isAccountOf(known!, account) : false;
  if (!claimed) {
    // the registry keeps no readable approval: approving again before a claim is harmless (the same control version)
    steps.push({ name: "accf.approve", kind: "plain", by: "owner", route: "direct", build: (prior: Confirmed[]) => ({ target: k.completeness.unitsAddress, value: 0n, data: k.completeness.encodeApproveAccount(unitOf(prior), account, true), label: `approveAccount(unit, the account ${account}) by the owner` }) });
    steps.push({ name: "accf.claim", kind: "plain", by: "owner", route: "execute", build: (prior: Confirmed[]) => ({ target: k.completeness.unitsAddress, value: 0n, data: k.completeness.encodeClaimAccount(unitOf(prior)), label: "claimAccount(unit) through the account: the account inside the unit's boundary" }) });
  } else notes.push("the account is inside the unit's boundary (its claim)");
  const policy = node.store.getFact<PolicyFact>(COMPLETENESS_FACTS.policy);
  if (!policy || policy.contentHash.toLowerCase() !== plan.policy.contentHash.toLowerCase()) {
    steps.push({ name: "accf.policy", kind: "plain", by: "owner", route: "direct", build: () => ({ target: k.completeness.statementsAddress, value: 0n, data: k.completeness.encodeRegisterPolicy(policyInputOf(selfPolicyDocument(plan.account, { windowLimits: k.completeness.windowLimits }), plan.profile.profileId, plan.policy.uri)), label: "registerPolicy(the cell's self view) by the owner" }) });
  } else notes.push(`the self policy ${policy.policyId.slice(0, 10)}… is registered`);
  return { steps, notes };
}

function unitIdFromPrior(node: Node, prior: Confirmed[]): string {
  for (const c of prior) {
    try {
      return node.kernel.completeness.unitIdFromReceipt(c.receipt);
    } catch {
      /* not this one */
    }
  }
  const known = unitIdOf(node);
  if (known) return known;
  throw new Error("the unit id is not known: no UnitRegistered event in the steps before");
}

/** What the registration steps' receipts say, kept as facts (also for steps done in an earlier run, read back from the chain). */
export async function recordRegistration(node: Node, plan: RegistrationPlan, confirmed: Confirmed[]): Promise<{ unitId: string; profileId: string; policyId: string | null }> {
  const k = node.kernel;
  let unitId = unitIdOf(node);
  let unitTx: string | null = null;
  let policyId: string | null = node.store.getFact<PolicyFact>(COMPLETENESS_FACTS.policy)?.policyId ?? null;
  for (const c of confirmed) {
    try {
      unitId = k.completeness.unitIdFromReceipt(c.receipt);
      unitTx = c.txHash;
    } catch {
      /* not the registration */
    }
    try {
      policyId = k.completeness.policyIdFromReceipt(c.receipt);
      node.store.setFact(COMPLETENESS_FACTS.policy, { policyId, contentHash: plan.policy.contentHash, uri: plan.policy.uri, txHash: c.txHash } satisfies PolicyFact);
    } catch {
      /* not the policy */
    }
    try {
      const profileId = k.completeness.profileIdFromReceipt(c.receipt);
      if (profileId.toLowerCase() !== plan.profile.profileId.toLowerCase()) throw new Error(`the registry published profile ${profileId}; expected ${plan.profile.profileId}`);
      plan.profile.txHash = c.txHash;
    } catch (e) {
      if ((e as Error).message.startsWith("the registry published")) throw e;
    }
  }
  if (!unitId) throw new Error("the registration left no unit id");
  const { publish: _p, requirements: _r, ...profileFact } = plan.profile;
  node.store.setFact(COMPLETENESS_FACTS.profile, profileFact satisfies ProfileFact);
  if (unitTx) {
    const unit = await k.completeness.unitOf(unitId);
    node.store.setFact(COMPLETENESS_FACTS.unit, { unitId, registeredAt: unit.registeredAt, txHash: unitTx, descriptorHash: plan.descriptor.hash, descriptorURI: plan.descriptor.uri, subjectKey: plan.subject.subjectKey } satisfies UnitFact);
    node.store.setFact(COMPLETENESS_FACTS.manifest, { version: 1, root: plan.manifest.root, entries: plan.manifest.entries, relations: plan.manifest.relations, uri: plan.manifest.uri, at: unit.registeredAt, txHash: unitTx } satisfies ManifestFact);
  }
  return { unitId, profileId: plan.profile.profileId, policyId };
}

/**
 * The unit an earlier registration of this cell left on chain when its run stopped before keeping it (a failure after
 * the registration, a crash, an endpoint that showed the receipt late): read back from the store's own `accf.register`
 * operation — its receipt, and the plan frozen under its job — and kept as the cell's unit, together with what the same
 * job's other confirmed steps established (the self policy), so the setup goes on with that unit instead of registering
 * a second one for the same account. The unit must be live, controlled by the owner and about this account. Returns the
 * unit id the node knows afterwards, or null.
 */
export async function recoverRegisteredUnit(node: Node): Promise<string | null> {
  const known = unitIdOf(node);
  if (known) return known;
  const k = node.kernel;
  const owner = getAddress(node.config.identity.owner);
  const all = node.store.all();
  const registrations = all.filter((o) => o.txHash && o.key.startsWith("job:") && o.key.endsWith(":accf.register")).reverse();
  for (const op of registrations) {
    const jobId = op.key.slice("job:".length, -":accf.register".length);
    const plan = thawPlan<RegistrationPlan>(node, `accf.register.${jobId}`);
    if (!plan) continue;
    const confirmed: Confirmed[] = [];
    for (const o of all.filter((x) => x.key.startsWith(`job:${jobId}:`) && x.txHash)) {
      try {
        const c = await k.tx.resolveSent(o.key);
        if (c) confirmed.push(c);
      } catch {
        /* reverted, or not settled on chain: not part of what the job established */
      }
    }
    const reg = confirmed.find((c) => c.key === op.key);
    if (!reg) continue;
    let unitId: string;
    try {
      unitId = k.completeness.unitIdFromReceipt(reg.receipt);
    } catch {
      continue;
    }
    const u = await k.completeness.unitOf(unitId);
    if (getAddress(u.controller) !== owner || u.subjectKey.toLowerCase() !== plan.subject.subjectKey.toLowerCase() || u.stateName === "retired") continue;
    await recordRegistration(node, plan, confirmed);
    node.store.journal("accf-unit-recovered", { unitId, txHash: reg.txHash, jobId });
    return unitId;
  }
  return null;
}

/** Run steps as keyed operations outside the catalog (the birth, the genesis): the same routes the catalog uses. */
export async function runSteps(node: Node, keyPrefix: string, steps: ActStep[], done: (key: string) => void = () => {}, cell?: Cell): Promise<Confirmed[]> {
  const confirmed: Confirmed[] = [];
  for (const step of steps) {
    const intent = await step.build(confirmed);
    const key = `${keyPrefix}.${step.name}`;
    const by = step.by ?? "operator";
    const c = (step.route ?? "execute") === "execute"
      ? await (cell ?? node.body).execute(key, intent.target, intent.data, { value: intent.value, by: by === "owner" ? "owner" : "operator" })
      : await node.kernel.tx.send({ key, signer: node.signerOf(by), kind: "direct", build: () => ({ to: intent.target, data: intent.data, value: intent.value }) });
    confirmed.push(c);
    done(key);
  }
  return confirmed;
}

// ------------------------------------------------------------------------------------------------ the manifest in step (the operator's transition)

export interface ReconcilePlan {
  unitId: string;
  changed: string[];
  input: TransitionInput;
  manifest: { root: string; entries: [number, string][]; relations: [number, string][]; uri: string; version: number };
  record: { hash: string; uri: string };
  from: { manifestVersion: number; root: string };
}

/** The manifest the cell would commit now against the one the registry holds: null when they agree. The documents are kept only when `persist`. */
export async function reconcilePlan(node: Node, o: { reason?: string; persist?: boolean } = {}): Promise<ReconcilePlan | null> {
  const persist = o.persist ?? true;
  const reason = o.reason;
  const k = node.kernel;
  const unitId = unitIdOf(node);
  if (!unitId) return null;
  const picture = await cellPictureOf(node);
  const manifest = cellManifest(picture);
  const entries = manifestEntries(manifest);
  const relations = manifestRelations(manifest);
  const onchain = await k.completeness.entries(unitId);
  const unit = await k.completeness.unitOf(unitId);
  const want = new Map(entries);
  const wantRel = new Map(relations);
  const changedEntries: number[] = [];
  const changedRelations: number[] = [];
  for (const row of onchain) {
    const c = want.get(row.index) ?? ZERO_BYTES32;
    if (c.toLowerCase() !== row.commitment.toLowerCase()) changedEntries.push(row.index);
    const r = wantRel.get(row.index) ?? 0n;
    if (r !== row.relation) changedRelations.push(row.index);
  }
  if (!changedEntries.length && !changedRelations.length) return null;
  const names = [...new Set([...changedEntries, ...changedRelations])].sort((a, b) => a - b).map((i) => onchain.find((r) => r.index === i)!.name);
  const root = manifestRoot(entries);
  const manifestUri = persist ? keepDocument(node, COMPLETENESS_FILES.manifest, manifest) : documentUri(node, COMPLETENESS_FILES.manifest, manifest);
  const record = upgradeRecord(picture, { kind: "upgrade", actor: picture.account, reason: reason ?? `the cell's configuration changed: ${names.join(", ")}`, from: { manifestVersion: unit.manifestVersion, root: unit.manifestRoot }, to: { root }, changed: names, relations });
  const kept = keepByCommitment(node, COMPLETENESS_FILES.transitions, record, persist);
  return {
    unitId,
    changed: names,
    input: {
      kind: KINDS.upgrade,
      entries: changedEntries,
      entryHashes: changedEntries.map((i) => want.get(i) ?? ZERO_BYTES32),
      relationEntries: changedRelations,
      relationMasks: changedRelations.map((i) => wantRel.get(i) ?? 0n),
      manifestURI: manifestUri,
      descriptorHash: ZERO_BYTES32,
      descriptorURI: "",
      state: STATE.none,
      detailsHash: kept.commitment,
      detailsURI: kept.uri,
    },
    manifest: { root, entries, relations: relations.map(([i, m]) => [i, maskHex(m)]), uri: manifestUri, version: unit.manifestVersion + 1 },
    record: { hash: kept.commitment, uri: kept.uri },
    from: { manifestVersion: unit.manifestVersion, root: unit.manifestRoot },
  };
}

export function recordReconcile(node: Node, plan: ReconcilePlan, txHash: string, at: number): void {
  node.store.setFact(COMPLETENESS_FACTS.manifest, { version: plan.manifest.version, root: plan.manifest.root, entries: plan.manifest.entries, relations: plan.manifest.relations, uri: plan.manifest.uri, at, txHash } satisfies ManifestFact);
  node.store.journal("accf-transition", { kind: "upgrade", changed: plan.changed, root: plan.manifest.root, version: plan.manifest.version, txHash });
}

// ------------------------------------------------------------------------------------------------ the self-assessment (the operator through the account)

/**
 * What the node reads about the cell for its self-assessment (the evidence document every self statement commits to).
 * `keepEconomics` keeps the economics report the figures come from where the node serves it (an assessment that issues).
 */
export async function gatherFacts(node: Node, o: { keepEconomics?: boolean } = {}): Promise<SelfFacts> {
  const k = node.kernel;
  const cfg = node.config;
  const cell = node.body;
  const account = getAddress(cell.address);
  const asOf = await k.completeness.clock();
  let rpc = { ok: true, detail: "" };
  try {
    const net = await k.world.provider.getNetwork();
    rpc = { ok: Number(net.chainId) === node.chainId, detail: `the RPC serves chain ${net.chainId}${Number(net.chainId) === node.chainId ? "" : `, not the world's ${node.chainId}`}` };
  } catch (e) {
    rpc = { ok: false, detail: `the RPC did not answer: ${(e as Error).message}` };
  }
  const [operatorBalance, accountBalance] = await Promise.all([k.balance(cfg.identity.operator), k.balance(account)]);
  // skills: held on chain, packages here and matching, offered ones held and executable
  let packagesOk = true;
  let problem: string | null = null;
  let held: { name: string; tokenId: string; packageHash: string }[] = [];
  try {
    held = (await node.heldSkills()).map((h) => ({ name: h.name, tokenId: h.tokenId.toString(), packageHash: h.packageHash }));
  } catch (e) {
    packagesOk = false;
    problem = (e as Error).message;
  }
  const executors = ["foga-probe", "finch-extract-verify"];
  // maintenance
  let maintenance: SelfFacts["maintenance"] = { available: k.meditation.available, enrolled: false, stateVersion: null, root: null, overdue: [], registry: k.meditation.available ? k.meditation.address : null };
  if (k.meditation.available) {
    const head = await k.meditation.headOf(account);
    if (head.enrolled) {
      const [req, layers] = await Promise.all([k.meditation.requirementsOf(account), k.meditation.layerStatuses(account)]);
      maintenance = { ...maintenance, enrolled: true, stateVersion: head.stateVersion.toString(), root: head.root, overdue: layers.filter((l) => (req.requiredLayers >> l.layer) & 1 && l.statusName === "OVERDUE").map((l) => l.name) };
    }
  }
  const status = await cell.status();
  const anchor = await k.aid.stateName(account);
  let identityOwner: string | null = null;
  if (cfg.identity.agentId) identityOwner = await k.identity.ownerOf(BigInt(cfg.identity.agentId)).then(String).catch(() => null);
  let standing: SelfFacts["standing"] = null;
  if (cfg.identity.standing) {
    try {
      const r = await k.kya.resolve(accountSubject(node.chainId, account), cfg.identity.standing.schemeId, cfg.identity.standing.issuers);
      standing = { registry: k.kya.registryAddress, assertionId: String(r.assertionId), schemeId: cfg.identity.standing.schemeId, level: r.level, active: r.level > 0 && (Number(r.expiresAt) === 0 || Number(r.expiresAt) > asOf) && String(r.assertionId) !== ZERO_BYTES32 };
    } catch {
      standing = null;
    }
  }
  // the operator's allow-list against the node's groups
  const groups = nodeScopeGroups(node);
  const scope = operatorScope(k, groups);
  const missing: string[] = [];
  if ((await node.accountVersion()) >= 2) for (let i = 0; i < scope.targets.length; i++) if (!(await cell.contract().operatorAllowed(scope.targets[i], scope.selectors[i]))) missing.push(scope.names[i]);
  const unitId = unitIdOf(node);
  let grant: SelfFacts["grant"] = null;
  const control: SelfFacts["control"] = { owner: getAddress(cfg.identity.owner), controller: null, claimed: false };
  if (unitId) {
    const g = await k.completeness.operatorOf(unitId, account);
    if (g.scopes !== 0n) grant = { scopes: scopeNames(g.scopes), validUntil: g.validUntil };
    control.controller = getAddress((await k.completeness.unitOf(unitId)).controller);
    control.claimed = await k.completeness.isAccountOf(unitId, account);
  }
  // what each adapter answers for the cell's records, read as the statement registry reads them at evaluation: a reference is
  // attached to a statement only when its adapter supports it (an adapter written for another version of a record's registry
  // reverts, and a statement carrying it would never apply)
  const adapters = { 8419: k.completeness.adapter(8419), 8468: k.completeness.adapter(8468), 8490: k.completeness.adapter(8490) };
  const probes: SelfFacts["probes"] = { 8419: null, 8468: null, 8490: null };
  if (unitId) {
    if (adapters[8490] && maintenance.enrolled && maintenance.registry && maintenance.stateVersion && maintenance.root) probes[8490] = (await k.completeness.probe(8490, unitId, maintenance.registry, recordId8490(account, BigInt(maintenance.stateVersion)), maintenance.root)).status;
    if (adapters[8468] && status.verdictName === "Satisfied" && cfg.identity.bindingId) probes[8468] = (await k.completeness.probe(8468, unitId, k.asf.bindingRegistryAddress, cfg.identity.bindingId, accountSubjectKey(node.chainId, account))).status;
    if (adapters[8419] && standing?.active) probes[8419] = (await k.completeness.probe(8419, unitId, standing.registry, standing.assertionId, standing.schemeId)).status;
  }
  // the economic window: the configured days (thirty by default), or since the unit was registered; the figures are the
  // economics report's (src/node/economics.ts): every settlement branch, the gas, the priced inference, the declared costs
  const registeredAt = node.store.getFact<UnitFact>(COMPLETENESS_FACTS.unit)?.registeredAt ?? asOf;
  const windowFrom = Math.min(asOf, Math.max(asOf - cfg.economics.windowDays * DAY, registeredAt));
  const sinceIso = new Date(windowFrom * 1000).toISOString();
  const withdrawals = node.store.jobs(null, 5000).filter((j) => j.kind === "withdraw" && j.status === "done" && j.updatedAt >= sinceIso);
  const withdrawnWei = withdrawals.reduce((sum, j) => sum + BigInt((j.result as { withdrawnWei?: string } | null)?.withdrawnWei ?? "0"), 0n);
  const books = node.store.budgetBooks(ROLE.operator, sinceIso);
  const report = await economicsReport(node, { asOf });
  if (o.keepEconomics) keepDocument(node, ECONOMICS_FILE, report);
  const requests = meteredRequests(node.store).filter((r) => r.openedAt >= sinceIso);
  return {
    schema: "foga.assessment-facts/1",
    asOf,
    chainId: node.chainId,
    account,
    rpc,
    operator: { address: getAddress(cfg.identity.operator), balanceWei: operatorBalance.toString(), gasFloorWei: (BigInt(cfg.policy.budget.dailyGasWei) / 4n).toString() },
    accountBalanceWei: accountBalance.toString(),
    model: { provider: modelIdentity(node).provider, model: cfg.runtime.model.provider === "stub" ? null : modelIdentity(node).model, credential: cfg.runtime.model.provider === "stub" ? null : Boolean(cfg.runtime.model.keyless) || readModelKey(node.loaded).key !== null },
    store: { ok: true, detail: `the operation store ${basename(node.storePath)} is open and written` },
    skills: { held, packagesOk, problem, offered: [...cfg.skills.offered], notHeld: cfg.skills.offered.filter((s) => !(s in cfg.skills.held)), noExecutor: cfg.skills.offered.filter((s) => !executors.includes(s)) },
    maintenance,
    binding: { verdict: status.verdictName, reasons: status.reasonNames, bindingId: cfg.identity.bindingId ?? null, registry: k.asf.bindingRegistryAddress, subjectKey: accountSubjectKey(node.chainId, account), guardian: getAddress(cfg.identity.guardian) },
    identity: { agentId: cfg.identity.agentId ?? null, identityOwner, anchor, recordId: cfg.identity.recordId ?? null, economicUnit: cfg.identity.unitId ?? null },
    standing,
    scope: { groups, missing, dailyCapWei: String(cfg.policy.budget.dailyValueWei) },
    control,
    grant,
    world: { tenders: node.world.has("8414/TaskToken"), disputes: node.world.has("8471/ADRFDisputeRegistry"), swarms: node.world.has("8447/SwarmRegistry") },
    adapters,
    probes,
    economic: { windowFrom, windowTo: asOf, withdrawnWei: withdrawnWei.toString(), withdrawals: withdrawals.length, gasWei: books.gasWei.toString(), figures: report.figures, inference: { metered: report.inference.metered, series: seriesFacts(node).map(seriesName), receipts: requests.filter((r) => r.phase === "settled").length, unreported: requests.filter((r) => r.phase === "released").length } },
    commitments: { open: node.store.countJobs("tender", ["accepted", "running"]) },
  };
}

export interface PlannedStatement {
  group: StatementGroup;
  input: StatementInput;
  document: { commitment: string; uri: string };
}

export interface AssessmentPlan {
  unitId: string;
  profileId: string;
  asOf: number;
  facts: { commitment: string; uri: string };
  findings: Finding[];
  groups: { group: StatementGroup; current: { statementId: string; validUntil: number } | null; reason: string }[];
  issue: PlannedStatement[];
}

/** The statement ids of an assessor covering each index of a group, read from the registry. */
async function latestFor(node: Node, unitId: string, profileId: string, assessor: string, indices: number[]): Promise<string[]> {
  return Promise.all(indices.map((i) => node.kernel.completeness.latestOf(unitId, profileId, assessor, i)));
}

/**
 * The self-assessment: the facts read now, the 27 findings, the statements they group into, and for each group whether
 * the cell's current statement still stands (same coverage and result, applicable under live evidence, not near its end,
 * the same records referenced) — only the groups that do not are issued again. `force` re-issues every group.
 */
export async function assessmentPlan(node: Node, o: { force?: boolean; persist?: boolean } = {}): Promise<AssessmentPlan> {
  const persist = o.persist ?? true;
  const k = node.kernel;
  const cfg = node.config.completeness;
  const unitId = unitIdOf(node);
  if (!unitId) throw new Error("the cell has no ERC-8523 unit yet (foga cell owner accf_register, or foga cell extend --covenants 8523)");
  const profile = profileChoice(node);
  const assessor = getAddress(node.body.address);
  const facts = await gatherFacts(node, { keepEconomics: persist });
  const findings = assessSelf(facts);
  const view = await k.completeness.digestView(unitId);
  const profileDoc = fogaProfile();
  const groups = groupFindings(findings, profileDoc, view.view.relations);
  const kept = keepByCommitment(node, COMPLETENESS_FILES.facts, facts, false);
  const economic = economicFigures(facts);
  const planned: AssessmentPlan["groups"] = [];
  const issue: PlannedStatement[] = [];
  const renewBy = facts.asOf + cfg.renewBeforeDays * DAY;
  for (const g of groups) {
    const ids = await latestFor(node, unitId, profile.profileId, assessor, g.indices);
    let current: { statementId: string; validUntil: number } | null = null;
    let reason = "no statement yet";
    if (ids[0] !== ZERO_BYTES32 && ids.every((x) => x === ids[0])) {
      const s = await k.completeness.statementOf(ids[0]);
      const a = await k.completeness.applicability(ids[0], true);
      const refs = await k.completeness.evidenceOf(ids[0]);
      const sameRefs = refs.length === g.refs.length && g.refs.every((r) => refs.some((x) => x.recordId.toLowerCase() === r.recordId.toLowerCase() && x.commitment.toLowerCase() === r.commitment.toLowerCase()));
      if (s.coverage !== coverageOf(g.indices)) reason = "the requirements group differently now";
      else if (s.result !== RESULT[g.result]) reason = `the result changed (${s.resultName} -> ${g.result})`;
      else if (!a.applicable) reason = `the statement no longer applies (${a.flagNames.join(", ")})`;
      else if (s.validUntil <= renewBy) reason = `the statement ends at ${s.validUntil}, within ${cfg.renewBeforeDays} day(s)`;
      else if (!sameRefs) reason = "the records it references moved on";
      else {
        current = { statementId: ids[0], validUntil: s.validUntil };
        reason = "current";
      }
    } else if (ids.some((x) => x !== ZERO_BYTES32)) reason = "the requirements are covered by different statements";
    if (o.force && current) {
      reason = "re-issued on request";
      current = null;
    }
    planned.push({ group: g, current, reason });
    if (current) continue;
    const mask = maskOf(g.dependencies);
    const digest = await k.completeness.dependencyDigest(unitId, mask);
    const supersedes = ids.find((x) => x !== ZERO_BYTES32) ?? ZERO_BYTES32;
    const window = g.axis === "economic" ? { from: facts.economic.windowFrom, to: facts.asOf } : { from: facts.asOf, to: facts.asOf };
    const validUntil = facts.asOf + cfg.validityDays * DAY;
    const doc = statementDocument({
      chainId: node.chainId,
      unitsRegistry: k.completeness.unitsAddress,
      unitId,
      profile: { name: FOGA_PROFILE_NAME, version: FOGA_PROFILE_VERSION, commitment: profile.contentHash },
      group: g,
      findings,
      digest,
      boundaryVersion: view.unit.boundaryVersion,
      manifest: { version: view.unit.manifestVersion, root: view.unit.manifestRoot },
      method: { id: FOGA_SELF_METHOD_ID, name: FOGA_SELF_METHOD.name, version: FOGA_SELF_METHOD.version },
      window,
      validUntil,
      facts: { commitment: kept.commitment, scope: "every finding" },
      premises: [...SELF_PREMISES],
      supersedes: supersedes === ZERO_BYTES32 ? null : supersedes,
      economic,
      asOf: facts.asOf,
    });
    const document = keepByCommitment(node, COMPLETENESS_FILES.statements, doc, persist);
    issue.push({
      group: g,
      document,
      input: {
        unitId,
        profileId: profile.profileId,
        axis: AXES.indexOf(g.axis),
        result: RESULT[g.result],
        coverage: coverageOf(g.indices),
        dependencies: mask,
        expectedDigest: digest,
        methodId: FOGA_SELF_METHOD_ID,
        observedFrom: window.from,
        observedTo: window.to,
        validUntil,
        evidenceHash: document.commitment,
        evidenceURI: document.uri,
        supersedes,
        refs: g.refs.map((r) => ({ adapter: getAddress(r.adapter), source: getAddress(r.source), recordId: r.recordId, commitment: r.commitment, dynamic: true })),
      },
    });
  }
  // the facts document is kept only when something is issued that commits to it
  if (persist && issue.length) keepByCommitment(node, COMPLETENESS_FILES.facts, facts, true);
  return { unitId, profileId: profile.profileId, asOf: facts.asOf, facts: kept, findings, groups: planned, issue };
}

/** The issue steps of a plan: one `issueBatch` per axis through the account (the account is the assessor). */
export function assessmentSteps(node: Node, plan: AssessmentPlan): ActStep[] {
  const k = node.kernel;
  const steps: ActStep[] = [];
  for (const axis of AXES) {
    const batch = plan.issue.filter((p) => p.group.axis === axis);
    if (!batch.length) continue;
    steps.push({ name: `issue.${axis}`, kind: "plain", build: () => ({ target: k.completeness.statementsAddress, value: 0n, data: k.completeness.encodeIssueBatch(batch.map((p) => p.input)), label: `issueBatch(${batch.length} ${axis} statement(s): ${batch.map((p) => `${p.group.result}[${p.group.indices.join(",")}]`).join(" ")})` }) });
  }
  return steps;
}

/** The gas one issue step is expected to burn (the fee reserve): per statement its storage, per covered requirement its pointer, per byte its calldata and log. */
export function assessmentGasPerStep(plan: AssessmentPlan): bigint {
  let worst = 0n;
  for (const axis of AXES) {
    const batch = plan.issue.filter((p) => p.group.axis === axis);
    if (!batch.length) continue;
    const gas = batch.reduce((g, p) => g + 320_000n + 25_000n * BigInt(p.group.indices.length) + 24n * BigInt(p.input.evidenceURI.length) + 60_000n * BigInt(p.input.refs.length), 60_000n);
    if (gas > worst) worst = gas;
  }
  return worst || 100_000n;
}

/** What the issue receipts say, kept: every group's current statement (the ones kept from before and the ones just issued). */
export function recordAssessment(node: Node, plan: AssessmentPlan, confirmed: Confirmed[]): StatementsFact {
  const k = node.kernel;
  const ids: string[] = [];
  for (const c of confirmed) ids.push(...k.completeness.statementIdsFromReceipt(c.receipt));
  // the receipts are in axis order, and so is plan.issue (AXES order, each axis's batch in plan order)
  const ordered = AXES.flatMap((axis) => plan.issue.filter((p) => p.group.axis === axis));
  if (ids.length !== ordered.length) throw new Error(`${ids.length} statement(s) issued; ${ordered.length} planned`);
  const issued = new Map(ordered.map((p, i) => [p.group.key, { p, id: ids[i] }]));
  const groups: StatementGroupFact[] = plan.groups.map(({ group, current }) => {
    const fresh = issued.get(group.key);
    if (fresh) return { key: group.key, axis: group.axis, result: group.result, indices: group.indices, statementId: fresh.id, validUntil: fresh.p.input.validUntil, evidenceHash: fresh.p.document.commitment, uri: fresh.p.document.uri, digest: fresh.p.input.expectedDigest };
    return { key: group.key, axis: group.axis, result: group.result, indices: group.indices, statementId: current!.statementId, validUntil: current!.validUntil, evidenceHash: "", uri: "", digest: "" };
  });
  const fact: StatementsFact = { assessedAt: plan.asOf, factsCommitment: plan.facts.commitment, groups };
  node.store.setFact(COMPLETENESS_FACTS.statements, fact);
  node.store.journal("accf-assessed", { issued: ordered.map((p, i) => ({ id: ids[i], axis: p.group.axis, result: p.group.result, coverage: p.group.indices })), kept: plan.groups.filter((g) => g.current).length });
  return fact;
}

// ------------------------------------------------------------------------------------------------ the view

export function evaluationFactOf(policyId: string, e: Evaluation): EvaluationFact {
  return { policyId, overall: e.overallName, axes: e.axisNames, cellComplete: e.cellComplete, flags: e.flagNames, open: indicesOf(e.open), state: e.stateName, timepoint: e.timepoint, receipt: e.receipt };
}

/** The derived view under the cell's own policy, read now and kept for the card (null before the policy exists). */
export async function evaluateSelf(node: Node): Promise<EvaluationFact | null> {
  const unitId = unitIdOf(node);
  const policy = node.store.getFact<PolicyFact>(COMPLETENESS_FACTS.policy);
  if (!unitId || !policy) return null;
  const e = await node.kernel.completeness.evaluate(unitId, policy.policyId);
  const fact = evaluationFactOf(policy.policyId, e);
  node.store.setFact(COMPLETENESS_FACTS.evaluation, fact);
  return fact;
}

/** One line for the card and the logs: the three axes, completeness, what is open. */
export function formatEvaluation(e: EvaluationFact): string {
  const [i, p, x] = e.axes;
  return `I ${i} · P ${p} · E ${x} — ${e.cellComplete ? "cell-complete" : `not cell-complete (overall ${e.overall}${e.open.length ? `; open: ${e.open.length} requirement(s)` : ""}${e.flags.length ? `; ${e.flags.join(", ")}` : ""})`}`;
}

export { maskOf, SCOPES };

// ------------------------------------------------------------------------------------------------ plans kept across a resume

/** Keep a plan under a key so a resumed job sends the same calldata (bigints survive as `{ "$bigint": "…" }`). */
export function freezePlan(node: Node, key: string, value: unknown): void {
  node.store.setFact(key, JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v))));
}

export function thawPlan<T>(node: Node, key: string): T | undefined {
  const v = node.store.getFact(key);
  if (v === undefined) return undefined;
  return JSON.parse(JSON.stringify(v), (_k, x) => (x && typeof x === "object" && !Array.isArray(x) && Object.keys(x).length === 1 && "$bigint" in x ? BigInt((x as { $bigint: string }).$bigint) : x)) as T;
}
