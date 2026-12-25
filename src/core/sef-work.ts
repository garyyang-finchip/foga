import { documentDigest, type MeasureDescriptor, type ObservationManifest } from "./sef-recompute.js";

/**
 * FOGA's measure over a swarm's work (ERC-8568, 4.0.0; docs/entropy.md) and the documents around it: the covenant × role
 * allocation table and the method histogram, the scope rules the genesis and a cell's node measure under, and the plan.
 * The genesis (T14) and the node (node/entropy.ts) build their manifests from the same definitions, so an observation of
 * either recomputes with the same client (sef-recompute.ts).
 */

/** The covenants a swarm's work may touch, as the `covenant` axis declares them; `other` holds an operation that emitted no world contract's event. */
export const WORK_COVENANTS = ["8004", "8338", "8414", "8419", "8434", "8436", "8444", "8447", "8454", "8458", "8468", "8471", "8489", "8490", "8501", "8506", "8507", "8523", "8525", "8536", "8537", "8548", "8568", "8584", "other"] as const;
export const WORK_ROLES = ["coordinator", "member"] as const;
export const WORK_METHODS = ["SEED", "REVISION", "RECOMBINATION", "IMPORT"] as const;
export type WorkCovenant = (typeof WORK_COVENANTS)[number];
export type WorkRole = (typeof WORK_ROLES)[number];

export const FOGA_MEASURE_TITLE = "x:foga:measure:swarm-work@1";

/**
 * FOGA's measure over a swarm's work: a covenant × role allocation table and a method histogram, six v1 standard metrics.
 * Content-addressed: its id is the same wherever it is registered and whatever URI the registration names.
 */
export function fogaSwarmWorkMeasure(): MeasureDescriptor {
  return {
    format: "sef:measure-descriptor/v1",
    title: FOGA_MEASURE_TITLE,
    version: 1,
    samplingUnit: "one confirmed operation a seated member sent through its account in the swarm's work, counted once at the covenant of the first world contract whose event it emitted and at the role of the member's seat; one candidate of the swarm's coevolution session, counted once at its derivation",
    axes: {
      covenant: { declaredLabels: [...WORK_COVENANTS], classification: "the ERC number of the world contract that emitted the operation's first event (FOGA's world file keys); `other` when none did" },
      role: { declaredLabels: [...WORK_ROLES], classification: "coordinator for the swarm's coordinator seat, member for every other seat" },
      method: { declaredLabels: [...WORK_METHODS], classification: "the derivation ERC-8537 records for a candidate" },
    },
    tables: {
      allocation: { axes: ["covenant", "role"], exclusions: "operations that reverted or were never confirmed are not counted", dedup: "one operation, one count", evidence: "the operations' transaction hashes" },
      methods: { axes: ["method"], exclusions: "a swarm that kept no session reports no methods table", evidence: "the candidates' identifiers in their session" },
    },
    precision: "values are multiplied by 1e6 and rounded to the nearest integer, ties to even; differences are computed before rounding",
    metrics: [
      { id: "sef:allocation/h-task/v1", algorithm: "sef:joint-counts/v1", unit: "MICROBIT", input: { table: "allocation", quantity: "h-rows" } },
      { id: "sef:allocation/h-role/v1", algorithm: "sef:joint-counts/v1", unit: "MICROBIT", input: { table: "allocation", quantity: "h-cols" } },
      { id: "sef:allocation/h-role-given-task/v1", algorithm: "sef:joint-counts/v1", unit: "MICROBIT", input: { table: "allocation", quantity: "h-cols-given-rows" } },
      { id: "sef:allocation/mi-task-role/v1", algorithm: "sef:joint-counts/v1", unit: "MICROBIT", input: { table: "allocation", quantity: "mi" } },
      { id: "sef:allocation/u-task-from-role/v1", algorithm: "sef:joint-counts/v1", unit: "PPM", input: { table: "allocation", quantity: "u-rows-from-cols" } },
      { id: "sef:diversity/h-method/v1", algorithm: "sef:joint-counts/v1", unit: "MICROBIT", input: { table: "methods", quantity: "h" } },
    ],
  };
}

/** The scope rule of the genesis's series (T14): every seated member's operations in the swarm's work. Its digest is the series' scopeRuleHash; the text is fixed. */
export const SWARM_WORK_SCOPE_RULE = {
  format: "foga:sef-scope-rule/v1",
  rule: "Every confirmed operation a seated member of the swarm sent through its account in the genesis steps the swarm's work spans, classified by the covenant of the first world contract whose event the operation emitted, at the role of the member's seat (coordinator, or member for every other role); one operation, one count. The methods table counts the derivation of each candidate of the swarm's ERC-8537 session, where the swarm kept one.",
  units: "operations of the swarm's members; candidates of its session",
};

/** The plan of the genesis's series (T14). */
export const SWARM_WORK_PLAN = { format: "foga:sef-plan/v1", windows: "one window per swarm: from the first to the last operation of its work", comparison: "the T12 swarm against the T4 swarm under FOGA's direct policy", recomputation: "any member from the controller's manifest" };

/**
 * The scope rule of a cell's own series over a swarm (node/entropy.ts): the issuer's own confirmed operations in that
 * swarm's work — a member sees its own records whole and nobody else's, so it measures what it can show. A series under
 * this rule and one under the swarm-wide rule are not DIRECT-comparable (the scope rules differ), as the registry enforces.
 */
export const MEMBER_WORK_SCOPE_RULE = {
  format: "foga:sef-scope-rule/v1",
  rule: "Every confirmed operation the issuer itself sent through its account in the swarm's work (its assents and seats under ERC-8536, its part in the swarm's ERC-8537 sessions, the swarm's tenders it fulfilled, its publications about the swarm), classified by the covenant of the first world contract whose event the operation emitted, at the role of the issuer's seat (coordinator, or member for every other role); one operation, one count. The methods table counts the derivation of each candidate the issuer contributed to the swarm's ERC-8537 sessions.",
  units: "the issuer's own operations in the swarm's work; the candidates it contributed",
};

/** The plan of a cell's own series. */
export const MEMBER_WORK_PLAN = { format: "foga:sef-plan/v1", windows: "one window per observation: from the issuer's first to its latest operation in the swarm's work at the time of the observation; a later observation of the same series widens the window", comparison: "any two observations of the same series under FOGA's direct policy; observations of other series under its restricted policy", recomputation: "anyone, from the manifest the issuer's node serves" };

export const SWARM_WORK_COMPARABILITY_LABEL = "foga:swarm-work";

/** The direct policy FOGA compares under: the subject, the window and the instance may change; the measure and the scope rule may not. */
export const DIRECT_POLICY = (question: string) => ({ format: "sef:comparison-policy/v1" as const, question, allowedToChange: ["subject", "window", "instance"], controls: ["measure", "scopeRule"], defaultMode: "DIRECT" as const });

export interface WorkTables {
  covenants: string[];
  roles: string[];
  /** Dense row-major counts over covenant × role. */
  counts: number[];
  operations: number;
  window: { start: number; end: number };
  source: { blockNumber: number; blockHash: string };
  evidence: { kind: string; digest: string }[];
  methods: { counts: number[]; evidence: { kind: string; digest: string }[] } | null;
}

/** A world's contracts by address, for classifying a receipt. */
export function contractsByAddress(contracts: Record<string, { address: string }>): Map<string, string> {
  const byAddress = new Map<string, string>();
  for (const [id, c] of Object.entries(contracts)) byAddress.set(c.address.toLowerCase(), id);
  return byAddress;
}

/** The covenant of an operation: the ERC number of the first world contract whose event its receipt carries, the accounts of the cells themselves not counted; `other` when none did. */
export function covenantOfReceipt(logs: readonly { address: string }[], byAddress: Map<string, string>, accounts: Set<string>): WorkCovenant {
  for (const log of logs) {
    const addr = log.address.toLowerCase();
    if (accounts.has(addr)) continue;
    const id = byAddress.get(addr);
    if (!id) continue;
    const m = /^(?:identity|reputation)?(\d{4})/.exec(id.split("/")[0]);
    if (m && (WORK_COVENANTS as readonly string[]).includes(m[1])) return m[1] as WorkCovenant;
  }
  return "other";
}

export function emptyCounts(): number[] {
  return new Array<number>(WORK_COVENANTS.length * WORK_ROLES.length).fill(0);
}

export function countAt(counts: number[], covenant: WorkCovenant, role: WorkRole): void {
  counts[WORK_COVENANTS.indexOf(covenant) * WORK_ROLES.length + WORK_ROLES.indexOf(role)] += 1;
}

/** The observation manifest of Section 6 over the work tables: the allocation table, the methods table where there is one, the evidence set in order. */
export function manifestOf(p: { measureId: string; scopeRuleHash: string; scopeInstance: Record<string, unknown>; context: Record<string, unknown>; tables: WorkTables; methods: WorkTables["methods"] }): ObservationManifest {
  const rows: number[][] = [];
  for (let i = 0; i < p.tables.covenants.length; i++) rows.push(p.tables.counts.slice(i * p.tables.roles.length, (i + 1) * p.tables.roles.length));
  const tables: ObservationManifest["tables"] = [{ name: "allocation", axes: ["covenant", "role"], counts: rows, unknown: 0 }];
  const evidence = [...p.tables.evidence];
  if (p.methods) {
    tables.push({ name: "methods", axes: ["method"], counts: p.methods.counts, unknown: 0 });
    evidence.push(...p.methods.evidence);
  }
  return {
    format: "sef:observation-manifest/v1",
    measureId: p.measureId,
    scopeRuleHash: p.scopeRuleHash,
    scopeInstanceHash: documentDigest(p.scopeInstance),
    contextHash: documentDigest(p.context),
    window: p.tables.window,
    source: p.tables.source,
    axes: { covenant: [...p.tables.covenants], role: [...p.tables.roles], method: [...WORK_METHODS] },
    tables,
    evidence,
  };
}
