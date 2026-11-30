import { ZeroAddress, ZeroHash, getAddress } from "ethers";
import {
  AAF_ACTIONS,
  DISPOSITION,
  IDENTITY_RULES,
  MODE,
  OUTCOME,
  POLARITY,
  REUSE,
  ROLE,
  bindingConfigHash,
  bindingIdOf,
  criteriaIdOf,
  listIdOf,
  scopeIdOf,
  type AssessmentRecord,
  type BindingConfig,
  type CriteriaRecord,
  type ListConfig,
  type Scope,
} from "./aaf.js";
import { accountRef, keccakJcs, keccakUtf8 } from "./canonical.js";

/**
 * FOGA's admission (ERC-8507, 2.0.3; docs/admission.md): who the cell takes tenders from. The cell is the consumer of one
 * binding in the world's guard, adopted by its account; the binding names two lists the account manages:
 *
 * - the allow list, PREDICATE: the demanders that hold an ERC-8004 identity — no entries; FOGA's evaluator answers from the
 *   world's identity registry and the demander's ERC-8434 anchor (`FogaIdentityEvaluator`, rule "registered");
 * - the deny list, ENUMERATED: the demanders the cell's owner has barred — an entry applies at once and until revoked.
 *
 * The rules: a denied demander is refused, identified or not (a conflict is a denial); an identified one proceeds; one that
 * presents no identity proceeds by default (`admission.unidentified: proceed`, the owner's choice of 2.0.3) or is refused
 * (`refuse`); an identity the evaluator cannot settle follows the same choice. The cell asks the guard before every new
 * commitment — a view: nothing is recorded, nothing is sent — and does not take a tender the guard does not let proceed;
 * what the cell has taken already is settled as agreed.
 *
 * Every identifier below is a pure function of the chain, the world's registry, guard and evaluator, the account and the
 * owner's choice, and every document is fixed text over the same inputs, so a second setup computes the same ids and the
 * same configuration hash and sends nothing.
 */
export const ADMISSION_SCHEMA = {
  scope: "foga.admission.scope/1",
  criteria: "foga.admission.criteria/1",
  list: "foga.admission.list/1",
  policy: "foga.admission.policy/1",
} as const;

/** The salts of the cell's two lists and its binding: one of each per account. */
export const ADMISSION_SALTS = {
  allow: keccakUtf8("foga.admission.allow.v1"),
  deny: keccakUtf8("foga.admission.deny.v1"),
  binding: keccakUtf8("foga.admission.binding.v1"),
} as const;

/**
 * The scope's context: zero, so the binding covers every request of the cell's service. A non-zero context would leave any
 * request under another context NOT_APPLICABLE — which proceeds — so the cell keeps one scope for all of its intake.
 */
export const ADMISSION_CONTEXT = ZeroHash;

/** The action a demander's tender is under: the demander invokes the cell's service. */
export const ADMISSION_ACTION = AAF_ACTIONS.invoke;

/** The reason codes the owner's deny list writes. */
export const ADMISSION_REASONS = { denied: "OWNER_DENIED", lifted: "OWNER_LIFTED" } as const;

export type Unidentified = "proceed" | "refuse";

export interface AdmissionDocuments {
  scope: Record<string, unknown>;
  criteria: Record<string, unknown>;
  allow: Record<string, unknown>;
  deny: Record<string, unknown>;
  policy: Record<string, unknown>;
}

/** The file names under `admission.dir`, served at /documents/admission/<name>. */
export const ADMISSION_FILES = { scope: "scope.json", criteria: "criteria.json", allow: "list-allow.json", deny: "list-deny.json", policy: "policy.json" } as const;

/** The criteria of the allow list: the same text in every world, so every cell of a world shares one criteria record. */
export function criteriaDocument(): Record<string, unknown> {
  return {
    schema: ADMISSION_SCHEMA.criteria,
    title: "An account that holds an ERC-8004 agent identity",
    rule: "registered",
    module: "FogaIdentityEvaluator.v1",
    member: "An account on this chain that presents an ERC-8004 agent it owns in the world's identity registry: by evidence (abi.encode(agentId)), or with none by the agent its ERC-8434 anchor is bound to in that registry.",
    results: {
      match: "the identity registry says the account owns the agent it presents",
      noMatch: "the account presents no agent, or the agent is another account's or nobody's",
      undetermined: "another kind of subject or chain, malformed evidence, or a registry that does not answer",
    },
    validity: "for the call that asked: an identity can be transferred and an anchor can change at any time",
  };
}

export function scopeDocument(chainId: number | bigint, account: string): Record<string, unknown> {
  return {
    schema: ADMISSION_SCHEMA.scope,
    consumer: accountRef(chainId, getAddress(account)),
    context: ADMISSION_CONTEXT,
    covers: "Every request a demander makes of this cell's services: a tender the cell would take (aaf.action.invoke), in every context.",
  };
}

export function allowListDocument(chainId: number | bigint, account: string): Record<string, unknown> {
  return {
    schema: ADMISSION_SCHEMA.list,
    list: "allow",
    consumer: accountRef(chainId, getAddress(account)),
    mode: "predicate",
    criteria: `${ADMISSION_SCHEMA.criteria}, rule registered`,
    meaning: "The demanders that hold an ERC-8004 identity. The list has no entries: FOGA's identity evaluator answers for each request.",
  };
}

export function denyListDocument(chainId: number | bigint, account: string): Record<string, unknown> {
  return {
    schema: ADMISSION_SCHEMA.list,
    list: "deny",
    consumer: accountRef(chainId, getAddress(account)),
    mode: "enumerated",
    manager: "the cell's account, written by its owner",
    meaning: "The demanders the cell's owner has barred. An entry applies from the block that adds it until it is revoked.",
  };
}

export function policyDocument(chainId: number | bigint, account: string, unidentified: Unidentified): Record<string, unknown> {
  return {
    schema: ADMISSION_SCHEMA.policy,
    consumer: accountRef(chainId, getAddress(account)),
    action: "aaf.action.invoke",
    rules: {
      denied: "refuse",
      identified: "proceed",
      unidentified: unidentified === "refuse" ? "refuse" : "proceed",
      undetermined: unidentified === "refuse" ? "defer: the cell does not take the tender" : "proceed",
    },
    enforcement: "The cell asks the guard before every new commitment (a view: nothing is recorded, nothing is sent) and does not take a tender the guard does not let proceed. What the cell has taken already is settled as agreed.",
  };
}

export function admissionDocuments(chainId: number | bigint, account: string, unidentified: Unidentified): AdmissionDocuments {
  return { scope: scopeDocument(chainId, account), criteria: criteriaDocument(), allow: allowListDocument(chainId, account), deny: denyListDocument(chainId, account), policy: policyDocument(chainId, account, unidentified) };
}

export interface AdmissionInputs {
  chainId: number | bigint;
  registry: string;
  guard: string;
  account: string;
  evaluator: string;
  /** What criteria registered now pin: the evaluator's code hash and its configHash(). */
  moduleCodeHash: string;
  moduleConfig: string;
  unidentified: Unidentified;
}

/** Everything the cell's admission is, computed: documents, scope, criteria, lists, binding and their ids. */
export interface AdmissionDesign {
  docs: AdmissionDocuments;
  scope: Scope;
  scopeId: string;
  criteria: CriteriaRecord;
  criteriaId: string;
  allow: ListConfig;
  allowListId: string;
  deny: ListConfig;
  denyListId: string;
  binding: BindingConfig;
  bindingId: string;
  configHash: string;
  unidentified: Unidentified;
}

export function admissionDesign(p: AdmissionInputs): AdmissionDesign {
  const account = getAddress(p.account);
  const registry = getAddress(p.registry);
  const docs = admissionDocuments(p.chainId, account, p.unidentified);
  const scope: Scope = { anchor: account, context: ADMISSION_CONTEXT, documentHash: keccakJcs(docs.scope) };
  const scopeId = scopeIdOf(p.chainId, scope);
  const criteria: CriteriaRecord = { documentHash: keccakJcs(docs.criteria), module: getAddress(p.evaluator), moduleCodeHash: p.moduleCodeHash, moduleConfig: p.moduleConfig, rule: IDENTITY_RULES.registered, fanout: 0 };
  const criteriaId = criteriaIdOf(p.chainId, criteria);
  const allow: ListConfig = { polarity: POLARITY.allow, mode: MODE.predicate, scopeId, criteriaId, noticePeriod: 0, source: ZeroHash, sourcePin: ZeroHash, salt: ADMISSION_SALTS.allow };
  const deny: ListConfig = { polarity: POLARITY.deny, mode: MODE.enumerated, scopeId, criteriaId: ZeroHash, noticePeriod: 0, source: ZeroHash, sourcePin: ZeroHash, salt: ADMISSION_SALTS.deny };
  const allowListId = listIdOf(p.chainId, registry, account, allow);
  const denyListId = listIdOf(p.chainId, registry, account, deny);
  const strict = p.unidentified === "refuse";
  const binding: BindingConfig = {
    scope,
    role: ROLE.actor,
    actions: [{ action: ADMISSION_ACTION, reuse: REUSE.none }],
    allow: [{ registry, listId: allowListId, pin: ZeroHash }],
    allowThreshold: 1,
    deny: [{ registry, listId: denyListId, pin: ZeroHash }],
    denyThreshold: 1,
    onConflict: OUTCOME.deny,
    onNoMatch: strict ? OUTCOME.deny : OUTCOME.notApplicable,
    onIndeterminate: strict ? DISPOSITION.defer : DISPOSITION.proceed,
    onNotApplicable: DISPOSITION.proceed,
    resolver: ZeroAddress,
    documentHash: keccakJcs(docs.policy),
  };
  const bindingId = bindingIdOf(p.chainId, p.guard, account, scopeId, ADMISSION_SALTS.binding);
  return { docs, scope, scopeId, criteria, criteriaId, allow, allowListId, deny, denyListId, binding, bindingId, configHash: bindingConfigHash(binding), unidentified: p.unidentified };
}

/** Whether a disposition lets the cell take the tender. */
export function proceeds(disposition: string): boolean {
  return disposition === "proceed" || disposition === "proceed-restricted";
}

/** A sentence for a gate: what the guard decided about the demander, and why, from its findings (allow list first, then deny). */
export function explainAssessment(a: AssessmentRecord, demander: string): string {
  const allow = a.findings[0];
  const deny = a.findings[1];
  const identity = allow ? (allow.resultName === "match" ? "identified" : allow.resultName === "no-match" ? `no identity (${allow.reasonText})` : `identity undetermined (${allow.reasonText})`) : "no allow list";
  const barred = deny ? (deny.resultName === "match" ? "on the owner's deny list" : deny.resultName === "no-match" ? "not denied" : `deny list undetermined (${deny.reasonText})`) : "no deny list";
  return `the demander ${demander}: ${identity}, ${barred} -> ${a.outcome}, ${a.disposition} (${a.reason}; binding v${a.bindingVersion})`;
}
