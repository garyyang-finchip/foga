/**
 * ERC-8507 Agent Allowlist Framework (AAF): lists of entries under declared scopes and criteria (the registry), and
 * admission policies an adopter binds a consumer to (the guard: adopt, amend, assess, enforce, admissionOf), with
 * evaluators and relation sources as extensions. 2.0.0-alpha.1 carries the world layer: the registry, the guard and
 * the bound-anchor relation source over the world's ERC-8434 AIDRegistry. The credential-history evaluator needs a
 * KYA scheme and a task ledger, so it is a genesis-level deployment, not a world contract (and it is not FOGA's
 * default admission: a cell's default policy rests on the ERC-8004 identity — the AAF batch, docs/world.md).
 */
export const AAF = {
  registry: "8507/AAFRegistry",
  guard: "8507/AAFGuard",
  boundAnchorRelation: "8507/AAFBoundAnchorRelation",
} as const;

/** As published in assets/erc-8507/vectors/interfaces.json. */
export const AAF_INTERFACE_IDS = {
  IAAFRegistry: "0x6ed07f52",
  IAAFGuard: "0x45d78aa2",
  IAAFEvaluator: "0x5adb69b7",
  IAAFRelationSource: "0x7d89fa6c",
  IAAFSubjectResolver: "0x190108dd",
} as const;
