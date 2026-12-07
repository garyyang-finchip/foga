import { getAddress } from "ethers";
import { z } from "zod";
import { AXES, BASELINE, CONFLICT, MIXING, SCOPES, ZERO_BYTES32, dependencyClosure, kindName, maskOf, namesOf, scopeNames, type AxisName } from "../core/accf.js";
import { FOGA_PROFILE_NAME, FOGA_PROFILE_VERSION, fogaProfileCommitment, policyInputOf, requirementTitles, type PolicyDocument } from "../core/completeness.js";
import { mergeScope, operatorScope, ownerExecuteScope } from "../genesis/operator-scope.js";
import {
  COMPLETENESS_FACTS,
  COMPLETENESS_FILES,
  assessmentGasPerStep,
  assessmentPlan,
  assessmentSteps,
  cellPictureOf,
  evaluateSelf,
  evaluationFactOf,
  freezePlan,
  keepByCommitment,
  profileChoice,
  recordAssessment,
  recordReconcile,
  recordRegistration,
  reconcilePlan,
  recoverRegisteredUnit,
  registrationPlan,
  registrationSteps,
  thawPlan,
  unitIdOf,
  verifyProfile,
  type AssessmentPlan,
  type PolicyFact,
  type ReconcilePlan,
  type RegistrationPlan,
  type StatementsFact,
} from "../node/completeness.js";
import { ok, refused, safetyGate, type Gate } from "../node/policy.js";
import { derivedJobId, zAddress, zBytes32, zJobId } from "./common.js";
import { missingOf, oneKey } from "./meditation.js";
import type { ActCapability, ActStep, ReadCapability } from "./types.js";

/**
 * ERC-8523 as capabilities (docs/completeness.md). The status is a public read: the unit's record, whether the manifest is
 * in step with the cell, the account's grant and claim, the cell's statements and whether each still applies, and the
 * derived view under the cell's own policy and under any policy named. Registering the unit (with the profile, the
 * account's grant and claim, and the self policy) is the owner's act — the owner is the unit's controller; committing the
 * manifest again, the self-assessment (the account is the assessor) and a policy of the cell's own are the operator's acts
 * through the account: the operator key sends nothing anywhere else.
 */
const zAxes = z.array(z.enum(AXES)).min(1);

const EvaluationSchema = z.object({ policyId: z.string(), overall: z.string(), axes: z.array(z.string()), cellComplete: z.boolean(), flags: z.array(z.string()), open: z.array(z.number()), state: z.string(), timepoint: z.number(), receipt: z.string() });

export const accf_status: ReadCapability = {
  name: "accf_status",
  title: "Completeness status (ERC-8523)",
  description: "The cell's ERC-8523 unit as the registry holds it (state, versions, manifest root, descriptor) and whether the manifest is in step with the cell as it is now; the profile it states itself under and whether that profile is the program's (content, array, order, dependencies, id); the account's grant and whether the account is inside the unit's boundary; the cell's own statements and whether each still applies under live evidence; the derived view under the cell's own policy, and under the policy named. Cell completeness is computed on every read from statements, the unit's record and a policy; nothing stores it.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8523],
  input: z.object({ policy: zBytes32.optional().describe("a policy id to evaluate under, besides the cell's own"), unit: zBytes32.optional().describe("another unit (default: this cell's)"), verify: z.coerce.boolean().default(true).describe("verify the profile against the program's (reads its requirements array)"), history: z.coerce.number().int().min(0).max(100).default(10) }),
  output: z
    .object({
      available: z.boolean(),
      meaning: z.string(),
      registries: z.object({ units: z.string(), profiles: z.string(), statements: z.string() }).nullable(),
      unit: z.unknown().nullable(),
      manifest: z.object({ inStep: z.boolean().nullable(), changed: z.array(z.string()), root: z.string().nullable(), local: z.string().nullable() }).nullable(),
      profile: z.object({ profileId: z.string(), source: z.string(), publisher: z.string(), name: z.string(), version: z.string(), verified: z.boolean().nullable(), problems: z.array(z.string()) }).nullable(),
      grant: z.object({ holder: z.string(), scopes: z.array(z.string()), validUntil: z.number(), claimed: z.boolean() }).nullable(),
      statements: z.array(z.object({ key: z.string(), axis: z.string(), result: z.string(), indices: z.array(z.number()), statementId: z.string(), validUntil: z.number(), applicable: z.boolean().nullable(), flags: z.array(z.string()) })),
      self: EvaluationSchema.nullable(),
      policy: EvaluationSchema.nullable(),
      history: z.array(z.object({ transitionId: z.string(), kind: z.string(), at: z.number(), actor: z.string(), counterpart: z.string(), changed: z.array(z.string()), manifestVersion: z.number() })),
    })
    .passthrough(),
  async handler({ node }, input) {
    const k = node.kernel;
    const meaning = "Cell completeness is derived, never stored: a policy names the profile, the assessors it accepts and how they combine; each statement applies only while the unit's state it depended on (entries, revisions, boundary, control, authorization) is unchanged and its dynamic evidence still holds. The self view is the cell's own statements under its own policy — not an independent assessment.";
    if (!k.completeness.available) return { available: false, meaning: "this world has no ERC-8523 registries (foga cell extend --covenants 8523 adds them where the chain has them)", registries: null, unit: null, manifest: null, profile: null, grant: null, statements: [], self: null, policy: null, history: [] };
    const registries = { units: k.completeness.unitsAddress, profiles: k.completeness.profilesAddress, statements: k.completeness.statementsAddress };
    const mine = !input.unit;
    const unitId = input.unit ?? unitIdOf(node);
    if (!unitId || !(await k.completeness.exists(unitId))) return { available: true, meaning, registries, unit: null, manifest: null, profile: null, grant: null, statements: [], self: null, policy: null, history: [] };
    const u = await k.completeness.unitOf(unitId);
    const unit = { unitId, state: u.stateName, controller: u.controller, subjectKey: u.subjectKey, boundaryVersion: u.boundaryVersion, controlVersion: u.controlVersion, authorizationRevision: u.authorizationRevision, authorizationExpiry: u.authorizationExpiry, manifestVersion: u.manifestVersion, manifestRoot: u.manifestRoot, descriptorHash: u.descriptorHash, entries: namesOf(u.entries), registeredAt: u.registeredAt, generation: u.generation };
    let manifest: { inStep: boolean | null; changed: string[]; root: string | null; local: string | null } | null = null;
    let grant: { holder: string; scopes: string[]; validUntil: number; claimed: boolean } | null = null;
    let profile = null;
    let statements: { key: string; axis: string; result: string; indices: number[]; statementId: string; validUntil: number; applicable: boolean | null; flags: string[] }[] = [];
    let self = null;
    if (mine && node.cell) {
      const plan = await reconcilePlan(node, { persist: false });
      const local = plan ? plan.manifest.root : u.manifestRoot;
      manifest = { inStep: plan === null, changed: plan?.changed ?? [], root: u.manifestRoot, local };
      const g = await k.completeness.operatorOf(unitId, node.cell.address);
      grant = { holder: getAddress(node.cell.address), scopes: scopeNames(g.scopes), validUntil: g.validUntil, claimed: await k.completeness.isAccountOf(unitId, node.cell.address) };
      const choice = profileChoice(node);
      const v = input.verify ? await verifyProfile(node, choice.profileId) : null;
      profile = { profileId: choice.profileId, source: choice.source, publisher: choice.publisher, name: FOGA_PROFILE_NAME, version: FOGA_PROFILE_VERSION, verified: v ? v.ok : null, problems: v?.problems ?? [] };
      const kept = node.store.getFact<StatementsFact>(COMPLETENESS_FACTS.statements);
      for (const s of kept?.groups ?? []) {
        let applicable: boolean | null = null;
        let flags: string[] = [];
        try {
          const a = await k.completeness.applicability(s.statementId, true);
          applicable = a.applicable;
          flags = a.flagNames;
        } catch {
          applicable = null;
        }
        statements.push({ key: s.key, axis: s.axis, result: s.result, indices: s.indices, statementId: s.statementId, validUntil: s.validUntil, applicable, flags });
      }
      self = await evaluateSelf(node);
    }
    const policy = input.policy ? evaluationFactOf(input.policy, await k.completeness.evaluate(unitId, input.policy)) : null;
    const history = (await k.completeness.history(unitId, input.history)).map((t) => ({ transitionId: t.transitionId, kind: t.kindName, at: t.at, actor: t.actor, counterpart: t.counterpart, changed: namesOf(t.changed), manifestVersion: t.manifestVersion }));
    return { available: true, meaning, registries, unit, manifest, profile, grant, statements, self, policy, history };
  },
};

/** The `completeness` group's pairs the account does not allow yet (and, for a one-key cell, the owner's pairs through `execute`). */
async function missingScope(node: Parameters<typeof missingOf>[0]): Promise<{ scope: ReturnType<typeof operatorScope>; missing: number[] }> {
  const k = node.kernel;
  const scope = oneKey(node) ? mergeScope(operatorScope(k, ["completeness"]), ownerExecuteScope(k)) : operatorScope(k, ["completeness"]);
  return { scope, missing: await missingOf(node, scope) };
}

export const accf_register: ActCapability = {
  name: "accf_register",
  title: "Register the cell's unit (ERC-8523)",
  description: "The owner brings the cell's ERC-8523 setup to where it should be: the program's profile published (the owner's, when the world names none and it does not exist yet), the unit registered by the owner (its controller; subject the account, descriptor and manifest committed), the account granted the manifest scope (or the grant renewed when it nears its end), approved and claimed into the unit's boundary by its own call, the cell's own policy registered, and the operator's allow-list opened for the cell's transitions, statements and policies. What is done already is not sent again; nothing to do is refused with the state found.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8523],
  input: z.object({ jobId: zJobId }),
  output: z.object({ unitId: z.string(), profileId: z.string(), profileSource: z.string(), policyId: z.string().nullable(), grant: z.object({ holder: z.string(), scopes: z.array(z.string()), validUntil: z.number(), claimed: z.boolean() }), scopeOpened: z.array(z.string()), steps: z.array(z.string()), txHashes: z.array(z.string()), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.completeness.available) throw new Error("this world has no ERC-8523 registries: foga cell extend --covenants 8523 adds them to the cell's world file when the chain has them");
    const cell = node.body;
    const gates: Gate[] = [];
    const version = await node.accountVersion();
    if (version < 2) gates.push(refused("policy", `the account is a revision-${version} FogaCellAccount (no operator allow-list); migrate first`));
    const { scope, missing } = version >= 2 ? await missingScope(node) : { scope: { targets: [], selectors: [], names: [] }, missing: [] as number[] };
    // a unit an earlier run registered but did not keep (it stopped after the registration) is the cell's unit: never a second one
    const recovered = unitIdOf(node) ? null : await recoverRegisteredUnit(node);
    const draft = await registrationPlan(node, { birth: false });
    const { steps: regSteps, notes } = await registrationSteps(node, draft);
    const stepNames = [...(missing.length ? ["scope"] : []), ...regSteps.map((s) => s.name)];
    const jobId = input.jobId ?? derivedJobId("accf-register", { account: cell.address, steps: stepNames, root: draft.manifest.root, grant: regSteps.some((s) => s.name === "accf.grant") ? draft.grant.validUntil : null });
    // the plan is frozen under the job, so a resumed job sends what the first attempt planned
    const key = `accf.register.${jobId}`;
    const plan = thawPlan<RegistrationPlan>(node, key) ?? draft;
    if (!thawPlan(node, key)) freezePlan(node, key, plan);
    const { steps: frozenSteps } = plan === draft ? { steps: regSteps } : await registrationSteps(node, plan);
    if (recovered) notes.unshift(`unit ${recovered.slice(0, 10)}… recovered from an earlier registration of this cell that stopped before keeping it`);
    if (!stepNames.length && !gates.some((g) => !g.ok)) gates.push(refused("policy", `the cell's ERC-8523 setup is complete: ${notes.join("; ")}`));
    else if (!gates.some((g) => !g.ok)) gates.push(ok("policy", `${stepNames.join(", ")}${notes.length ? `; ${notes.join("; ")}` : ""}`));
    const steps: ActStep[] = [];
    if (missing.length) steps.push({ name: "scope", kind: "plain", by: "owner", route: "direct", build: () => ({ target: cell.address, value: 0n, data: cell.iface.encodeFunctionData("setOperatorAllowedBatch", [missing.map((i) => scope.targets[i]), missing.map((i) => scope.selectors[i]), true]), label: `setOperatorAllowedBatch(${missing.map((i) => scope.names[i]).join(", ")})` }) });
    steps.push(...frozenSteps);
    return {
      job: { id: jobId, kind: "completeness-admin", input: { register: cell.address, steps: stepNames, root: plan.manifest.root, profileId: plan.profile.profileId } },
      gates,
      valueWei: 0n,
      gasPerStep: 3_000_000n,
      steps,
      output: async (confirmed) => {
        const r = await recordRegistration(node, plan, confirmed);
        if (missing.length) {
          const have = node.store.getFact<{ groups: string[]; entries: string[] }>("extend.scope");
          node.store.setFact("extend.scope", { groups: [...new Set([...(have?.groups ?? []), "completeness"])], entries: [...new Set([...(have?.entries ?? []), ...missing.map((i) => scope.names[i])])] });
        }
        const g = await k.completeness.operatorOf(r.unitId, cell.address);
        return { unitId: r.unitId, profileId: r.profileId, profileSource: plan.profile.source, policyId: r.policyId, grant: { holder: getAddress(cell.address), scopes: scopeNames(g.scopes), validUntil: g.validUntil, claimed: await k.completeness.isAccountOf(r.unitId, cell.address) }, scopeOpened: missing.map((i) => scope.names[i]), steps: stepNames, txHashes: confirmed.map((c) => c.txHash), jobId };
      },
    };
  },
};

export const accf_reconcile: ActCapability = {
  name: "accf_reconcile",
  title: "Commit the manifest as the cell is now (ERC-8523)",
  description: "The operator compares the manifest the cell would commit now (its model, program, skills, maintenance policy, bindings, scope, budget) with the entries the registry holds and records an upgrade transition for the entries that changed — through the account, under the account's ERC-8523 grant (manifest). Every statement whose dependencies reach a changed entry stops applying at once; the others stand. A rollback is a new revision and revives nothing. Refused when the manifest is in step.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8523],
  input: z.object({ reason: z.string().max(400).optional().describe("why the cell changed, for the transition record"), jobId: zJobId }),
  output: z.object({ unitId: z.string(), changed: z.array(z.string()), root: z.string(), manifestVersion: z.number(), transitionId: z.string(), reopened: z.array(z.string()), txHash: z.string(), jobId: z.string() }),
  async plan({ node, mode }, input) {
    const k = node.kernel;
    if (!k.completeness.available) throw new Error("this world has no ERC-8523 registries");
    const cell = node.body;
    const unitId = unitIdOf(node);
    const gates: Gate[] = [];
    if (!unitId) gates.push(refused("policy", "the cell has no ERC-8523 unit (foga cell owner accf_register)"));
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "plain"));
    const transitionSel = k.completeness.units().interface.getFunction("transition")!.selector;
    if (!(await cell.contract().operatorAllowed(k.completeness.unitsAddress, transitionSel))) gates.push(refused("wallet", "the operator's allow-list lacks the unit registry's transition (foga cell owner scope_complete --groups completeness)"));
    const authorized = unitId ? await k.completeness.isAuthorized(unitId, cell.address, SCOPES.manifest) : false;
    if (unitId && !authorized) gates.push(refused("permission", `the account ${cell.address} holds no ERC-8523 grant with the manifest scope in force on ${unitId.slice(0, 10)}… (foga cell owner accf_register renews it)`));
    const draft = unitId ? await reconcilePlan(node, { reason: input.reason, persist: false }) : null;
    const jobId = input.jobId ?? derivedJobId("accf-reconcile", { unitId, root: draft?.manifest.root ?? null, from: draft?.from.manifestVersion ?? null });
    const key = `accf.reconcile.${jobId}`;
    let plan = thawPlan<ReconcilePlan>(node, key) ?? null;
    if (!plan && draft) {
      plan = mode === "act" ? await reconcilePlan(node, { reason: input.reason, persist: true }) : draft;
      if (plan && mode === "act") freezePlan(node, key, plan);
    }
    if (unitId && !plan) gates.push(refused("policy", "the manifest is in step with the cell: nothing to commit"));
    else if (plan && authorized) gates.push(ok("policy", `${plan.changed.join(", ")} changed: manifest v${plan.from.manifestVersion} ${plan.from.root.slice(0, 10)}… -> v${plan.manifest.version} ${plan.manifest.root.slice(0, 10)}…`));
    const steps: ActStep[] = plan ? [{ name: "transition", kind: "plain", by: "operator", route: "execute", build: () => ({ target: k.completeness.unitsAddress, value: 0n, data: k.completeness.encodeTransition(plan!.unitId, plan!.input), label: `transition(upgrade: ${plan!.changed.join(", ")}) through the account` }) }] : [];
    return {
      job: { id: jobId, kind: "completeness", input: { reconcile: unitId, changed: plan?.changed ?? [], root: plan?.manifest.root ?? null } },
      gates,
      valueWei: 0n,
      gasPerStep: 400_000n,
      steps,
      output: async (confirmed) => {
        const p = plan!;
        const titles = requirementTitles(reopenedIndices(p));
        if (!confirmed.length) return { unitId: p.unitId, changed: p.changed, root: p.manifest.root, manifestVersion: p.manifest.version, transitionId: "", reopened: titles, txHash: "", jobId };
        const at = (await k.world.provider.getBlock(confirmed[0].receipt.blockNumber))?.timestamp ?? 0;
        recordReconcile(node, p, confirmed[0].txHash, Number(at));
        // the watcher looks again at its next tick: the statements that depended on the change are to be issued anew
        node.store.setFact(COMPLETENESS_FACTS.watch, { checkedAt: 0, nextCheckAt: 0, lastAction: `transition: ${p.changed.join(", ")}` });
        return { unitId: p.unitId, changed: p.changed, root: p.manifest.root, manifestVersion: p.manifest.version, transitionId: k.completeness.transitionIdFromReceipt(confirmed[0].receipt, p.unitId), reopened: titles, txHash: confirmed[0].txHash, jobId };
      },
    };
  },
};

/** The requirement indices whose dependencies reach what a transition changed (under the relations it leaves). */
function reopenedIndices(p: ReconcilePlan): number[] {
  const relations = p.manifest.relations.map(([i, m]) => [i, BigInt(m)] as [number, bigint]);
  return requirementsReaching(p.changed, relations);
}

export function requirementsReaching(changed: string[], relations: readonly (readonly [number, bigint])[]): number[] {
  const mask = maskOf(changed);
  return BASELINE.filter((c) => dependencyClosure(maskOf(c.deps), relations) & mask).map((c) => c.id - 1);
}

export const accf_assess: ActCapability = {
  name: "accf_assess",
  title: "Assess the cell against its profile (ERC-8523)",
  description: "The cell's self-assessment: the node reads the cell as it is (balances, model, store, skills, maintenance, binding, identity, standing, allow-list, grant, the window's income and gas), applies the program's rules to the 27 requirements, and issues through the account — the assessor — the statements that do not stand any more: a statement stops standing when it no longer applies (a dependency changed, a referenced record lapsed, it was revoked or expired), nears its end, or the result changed. Each statement is bound to the state it was made for and is refused by the registry if that state moved before it is mined. `force` issues every statement anew. The output is the self view afterwards.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8523],
  input: z.object({ force: z.coerce.boolean().default(false), jobId: zJobId }),
  output: z.object({ unitId: z.string(), issued: z.array(z.object({ axis: z.string(), result: z.string(), indices: z.array(z.number()), statementId: z.string(), uri: z.string() })), kept: z.number(), facts: z.string(), self: EvaluationSchema.nullable(), jobId: z.string() }).passthrough(),
  async plan({ node, mode }, input) {
    const k = node.kernel;
    if (!k.completeness.available) throw new Error("this world has no ERC-8523 registries");
    const cell = node.body;
    const unitId = unitIdOf(node);
    const gates: Gate[] = [];
    if (!unitId) throw new Error("the cell has no ERC-8523 unit (foga cell owner accf_register, or foga cell extend --covenants 8523)");
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "plain"));
    const issueSel = k.completeness.statements().interface.getFunction("issueBatch")!.selector;
    if (!(await cell.contract().operatorAllowed(k.completeness.statementsAddress, issueSel))) gates.push(refused("wallet", "the operator's allow-list lacks the statements registry (foga cell owner scope_complete --groups completeness, or foga cell owner accf_register)"));
    const draft = await assessmentPlan(node, { force: input.force, persist: false });
    const jobId = input.jobId ?? derivedJobId("accf-assess", { unitId, issue: draft.issue.map((p) => ({ key: p.group.key, digest: p.input.expectedDigest, supersedes: p.input.supersedes })), force: input.force });
    const key = `accf.assess.${jobId}`;
    let plan = thawPlan<AssessmentPlan>(node, key);
    if (!plan) {
      plan = mode === "act" && draft.issue.length ? await assessmentPlan(node, { force: input.force, persist: true }) : draft;
      if (mode === "act" && plan.issue.length) freezePlan(node, key, plan);
    }
    const p = plan;
    if (!p.issue.length) gates.push(refused("policy", `every statement stands (${p.groups.length} current)`));
    else gates.push(ok("policy", `${p.issue.length} statement(s) to issue: ${p.groups.filter((g) => !g.current).map((g) => `${g.group.axis} ${g.group.result} [${g.group.indices.join(",")}] (${g.reason})`).join("; ")}; ${p.groups.filter((g) => g.current).length} stand`));
    return {
      job: { id: jobId, kind: "completeness", input: { assess: unitId, issue: p.issue.map((x) => ({ axis: x.group.axis, result: x.group.result, indices: x.group.indices })) } },
      gates,
      valueWei: 0n,
      gasPerStep: assessmentGasPerStep(p),
      steps: assessmentSteps(node, p),
      output: async (confirmed) => {
        if (!confirmed.length) return { unitId: p.unitId, issued: p.issue.map((x) => ({ axis: x.group.axis, result: x.group.result, indices: x.group.indices, statementId: "", uri: x.document.uri })), kept: p.groups.filter((g) => g.current).length, facts: p.facts.commitment, self: null, jobId, findings: p.findings.map((f) => ({ index: f.index, key: f.key, result: f.result, basis: f.basis })) };
        const fact = recordAssessment(node, p, confirmed);
        const self = await evaluateSelf(node);
        const issuedKeys = new Set(p.issue.map((x) => x.group.key));
        return { unitId: p.unitId, issued: fact.groups.filter((g) => issuedKeys.has(g.key)).map((g) => ({ axis: g.axis, result: g.result, indices: g.indices, statementId: g.statementId, uri: g.uri })), kept: p.groups.filter((g) => g.current).length, facts: p.facts.commitment, self, jobId };
      },
    };
  },
};

export const accf_policy: ActCapability = {
  name: "accf_policy",
  title: "Register an evaluation policy (ERC-8523)",
  description: "The operator registers, through the account, an immutable evaluation policy over the cell's profile (or another): the assessors accepted and for which axes (in priority order), the methods accepted, the maximum age, the window limits (ERC-8523 0.1.3 onwards: for the requirements named, how long ago a statement's observation window may have ended and how short it may be), how assessors combine (single assessor, per axis, per requirement), how contradictions resolve, the operating states accepted, and whether dynamic evidence is read at evaluation. A relying party fixes the policy id before it relies on a view; the policy document is kept and served.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8523],
  input: z.object({
    assessors: z.array(z.object({ assessor: zAddress, axes: zAxes.default(["infrastructure", "protocol", "economic"]) })).min(1).max(16),
    profile: zBytes32.optional().describe("the profile id (default: the cell's)"),
    methods: z.array(zBytes32).max(16).default([]),
    maxAge: z.coerce.number().int().min(0).default(0),
    windowLimits: z
      .array(z.object({ requirements: z.array(z.coerce.number().int().min(0).max(255)).min(1), maxAge: z.coerce.number().int().min(1).optional(), minDuration: z.coerce.number().int().min(1).optional() }))
      .max(8)
      .default([])
      .describe("ERC-8523 0.1.3 onwards: per group of requirements (indices in the profile), the longest time in seconds since a statement's observation window ended, the shortest window, or both"),
    mixing: z.enum(Object.keys(MIXING) as [keyof typeof MIXING, ...(keyof typeof MIXING)[]]).default("single-assessor"),
    conflictRule: z.enum(Object.keys(CONFLICT) as [keyof typeof CONFLICT, ...(keyof typeof CONFLICT)[]]).default("undetermined"),
    acceptedStates: z.array(z.enum(["active", "degraded", "suspended", "maintenance"])).min(1).default(["active"]),
    liveEvidence: z.coerce.boolean().default(true),
    note: z.string().max(400).optional(),
    jobId: zJobId,
  }),
  output: z.object({ policyId: z.string(), contentHash: z.string(), uri: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.completeness.available) throw new Error("this world has no ERC-8523 registries");
    const profileId = input.profile ?? profileChoice(node).profileId;
    const gates: Gate[] = [];
    if (!(await k.completeness.profileExists(profileId))) gates.push(refused("input", `profile ${profileId} does not exist`));
    const registerSel = k.completeness.statements().interface.getFunction("registerPolicy")!.selector;
    if (!(await node.body.contract().operatorAllowed(k.completeness.statementsAddress, registerSel))) gates.push(refused("wallet", "the operator's allow-list lacks the statements registry's registerPolicy (foga cell owner scope_complete --groups completeness)"));
    const doc: PolicyDocument = {
      accf: "policy/1",
      profile: { name: FOGA_PROFILE_NAME, version: FOGA_PROFILE_VERSION, commitment: input.profile ? (await k.completeness.profileOf(profileId).catch(() => null))?.contentHash ?? ZERO_BYTES32 : fogaProfileCommitment() },
      assessors: input.assessors.map((a: { assessor: string; axes: string[] }) => ({ assessor: getAddress(a.assessor), axes: a.axes as AxisName[] })),
      methods: input.methods.map((m: string) => m.toLowerCase()),
      maxAge: input.maxAge,
      ...(input.windowLimits.length ? { windowLimits: input.windowLimits.map((w: { requirements: number[]; maxAge?: number; minDuration?: number }) => ({ requirements: [...new Set(w.requirements)].sort((a, b) => a - b), ...(w.maxAge ? { maxAge: w.maxAge } : {}), ...(w.minDuration ? { minDuration: w.minDuration } : {}) })) } : {}),
      mixing: input.mixing,
      conflictRule: input.conflictRule,
      acceptedStates: input.acceptedStates,
      liveEvidence: input.liveEvidence,
      ...(input.note ? { note: input.note } : {}),
    };
    if (doc.windowLimits?.length && !k.completeness.windowLimits) gates.push(refused("input", `the world's statements registry predates window limits (ERC-8523 0.1.2): a policy with ${doc.windowLimits.length} cannot be registered on it`));
    if (doc.windowLimits?.some((w) => !w.maxAge && !w.minDuration)) gates.push(refused("input", "a window limit names a maximum age, a minimum duration, or both"));
    if (input.mixing === "single-assessor" && !doc.assessors.some((a) => a.axes.length === 3)) gates.push(refused("input", "a single-assessor policy needs an assessor accepted for all three axes"));
    if (!gates.some((g) => !g.ok)) gates.push(ok("policy", `${doc.assessors.length} assessor(s), ${doc.mixing}, conflicts ${doc.conflictRule}, states ${doc.acceptedStates.join("/")}${doc.liveEvidence ? ", live evidence" : ""}`));
    const kept = keepByCommitment(node, COMPLETENESS_FILES.policies, doc, false);
    const jobId = input.jobId ?? derivedJobId("accf-policy", { profileId, contentHash: kept.commitment });
    return {
      job: { id: jobId, kind: "completeness", input: { policy: kept.commitment, profileId } },
      gates,
      valueWei: 0n,
      gasPerStep: 600_000n,
      steps: [{ name: "register", kind: "plain", by: "operator", route: "execute", build: () => ({ target: k.completeness.statementsAddress, value: 0n, data: k.completeness.encodeRegisterPolicy(policyInputOf(doc, profileId, keepByCommitment(node, COMPLETENESS_FILES.policies, doc, true).uri)), label: `registerPolicy(${doc.assessors.map((a) => a.assessor).join(", ")}) through the account` }) }],
      output: (confirmed) => ({ policyId: confirmed[0] ? k.completeness.policyIdFromReceipt(confirmed[0].receipt) : "", contentHash: kept.commitment, uri: kept.uri, txHash: confirmed[0]?.txHash ?? "", jobId }),
    };
  },
};

export const COMPLETENESS_CAPABILITIES = [accf_status, accf_register, accf_reconcile, accf_assess, accf_policy];

/**
 * The follow-up of the acts that change what the manifest describes (the skills, the binding, the maintenance policy, the
 * allow-list, the covenants the cell uses — its admission binding and its object record, 2.0.3; its books, its first assent
 * and its first part in a session, 3.0.0): when the node holds the operator's key and the cell has a unit, the manifest is committed again at once, so
 * the statements that depend on the change stop applying now rather than at the watcher's next look.
 */
export const RECONCILE_AFTER = ["skill_mint", "skill_update", "spec_adopt", "meditate_enroll", "meditate_policy", "scope_complete", "flow_open", "admission_setup", "geo_declare", "inference_series_issue", "inference_bind", "confidential_profile", "ledger_open", "str_assent", "coev_commit", "coev_propose", "coev_feedback"];

export function reconcileFollowUp(): import("./catalog.js").AfterAct {
  return async (node, caller, catalog) => {
    if (!node.kernel.completeness.available || !node.config.completeness.auto || !node.hasKey("operator") || !unitIdOf(node)) return;
    if (!(await reconcilePlan(node, { persist: false }))) return;
    const r = await catalog.invoke(node, "accf_reconcile", { reason: "an act of the cell changed what its manifest describes" }, caller, { mode: "act" });
    node.store.journal("accf-follow-up", { ok: r.ok, ...(r.ok ? { output: r.output } : { gate: r.gate, reason: r.reason }) });
  };
}

export type { PolicyFact };
export { kindName };
