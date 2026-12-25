import { readJson } from "../util/fs.js";

/**
 * Doctor layer 5 — semantic validation: the genesis scenario is the evidence. The doctor consumes a
 * `foga.genesis-evidence/1` file (docs/genesis.md), attributes every recorded check to the standards it
 * exercises and reports, per ERC, what the evidence establishes. It does not re-run anything: a check the
 * genesis recorded as skipped (proving material absent) counts as untested for the standard it belongs to,
 * never as a pass.
 */
export interface GenesisCheck {
  step: string;
  name: string;
  pass: boolean;
  detail: string;
}

export interface GenesisEvidenceFile {
  schema: string;
  worldId: string;
  chainId: number;
  until: string;
  ranAt: string;
  checks: GenesisCheck[];
  summary: { checks: number; passed: number; failed: number; operations: Record<string, number> };
  facts: Record<string, unknown>;
}

export interface Layer5Result {
  erc: string;
  verdict: "Pass" | "Fail" | "NotTested";
  checks: number;
  passed: number;
  failed: number;
  skipped: number;
  /** 3.0.0: checks the world cannot carry because two of its contracts do not recognize each other — said as known incompatibilities, neither passed nor untested. */
  knownIncompatible: number;
  /** 3.0.0 (D17): of the effective checks, how many establish that something works and how many that something is refused. */
  success: number;
  refusal: number;
  steps: string[];
  failing: string[];
  detail: string;
}

/**
 * Which standards a genesis check exercises, by the dotted tokens of its name; several may apply. A token matches
 * whole (`aid` does not match `unpaid`), so a name is attributed by what it names.
 */
const tok = (...words: string[]) => new RegExp(`(^|\\.)(${words.join("|")})(\\.|$)`);
const RULES: { test: RegExp; ercs: string[] }[] = [
  { test: tok("kya", "scheme", "zk", "S_att", "S_cred", "S_pred", "nullifier", "epoch", "predicate", "attest"), ercs: ["8419"] },
  { test: tok("aid", "anchor", "heartbeat", "document", "retire", "retired", "stale", "bind"), ercs: ["8434"] },
  { test: /^A\.active|^Aprime\.active/, ercs: ["8434"] },
  { test: tok("asf", "spec", "binding", "status", "suspend", "resume", "escape", "bypass", "derisk", "newrisk", "safety", "requirementId", "bindingId"), ercs: ["8468"] },
  { test: tok("skill", "tamper", "commitment", "finch-extract-verify", "foga-probe"), ercs: ["8338"] },
  { test: tok("tender", "submission", "submissions", "settle", "paid", "escrow", "completion", "copy", "answer", "fulfilment", "attribution", "withdraw", "accepted"), ercs: ["8414"] },
  { test: tok("council", "ballot", "round", "nd", "gov", "judgment", "decide", "finalize", "appeal", "judges", "execute"), ercs: ["8436"] },
  { test: tok("swarm", "roster", "join", "represent", "eligibility", "challenge", "charter", "members", "activate", "seat"), ercs: ["8447"] },
  { test: tok("unit", "resolver", "receipt", "method", "measurement", "value"), ercs: ["8454"] },
  { test: /^assertion\./, ercs: ["8454"] },
  { test: tok("ard", "record", "backed", "adopted", "discovery"), ercs: ["8444"] },
  { test: tok("dispute", "case", "ruling", "refund", "call1", "call2", "file", "finding", "service", "provider", "balances", "conforms", "released", "deposited", "charged", "held"), ercs: ["8471"] },
  { test: tok("8004", "identity", "histories", "inherit"), ercs: ["8004"] },
  { test: tok("meditation", "maintenance", "cycle", "amm", "pulse", "enrolled", "stateRoot", "checkpoint", "layerStatus", "controller", "floor", "demand"), ercs: ["8490"] },
  { test: tok("flow", "flows", "aifp", "paradigm", "channel", "admit", "admission", "anchored", "superseded", "disclosure", "disclosed", "redistribute", "market"), ercs: ["8489"] },
  { test: tok("accf"), ercs: ["8523"] },
  // 2.0.3: the admission (ERC-8507) and the object record (ERC-8501)
  { test: tok("aaf"), ercs: ["8507"] },
  { test: tok("geo"), ercs: ["8501"] },
  // 2.0.5: the metering of the model requests (ERC-8506)
  { test: tok("aito"), ercs: ["8506"] },
  // 2.1.0: a confidential interaction on the test-only profile (ERC-8525); the work it was paid for, an ERC-8414 tender
  { test: tok("fheif"), ercs: ["8525"] },
  { test: /^fheif\.settled$/, ercs: ["8414"] },
  // 3.0.0: one swarm's work across three covenants (T12) — the recruitment (ERC-8536), the coevolution record (ERC-8537),
  // the books (ERC-8548); the task's admission policy and the acceptance are ERC-8414's, the swarm ERC-8447's
  { test: tok("str"), ercs: ["8536"] },
  { test: tok("coev"), ercs: ["8537"] },
  { test: tok("atb"), ercs: ["8548"] },
  { test: tok("swarm12"), ercs: ["8447"] },
  { test: /^str\.members\.active$/, ercs: ["8447"] },
  { test: /^tender\.policy\./, ercs: ["8414"] },
  // 3.2.0: an agent's income stated and read (T13) — ERC-8458 on the ERC-8004 registries; the books' named assets and the
  // statements they cite are ERC-8548's; the wallet and the permissions are ERC-8004's
  { test: tok("income"), ercs: ["8458"] },
  { test: /^income\.(self|operator)\.refused$|^income\.wallet\./, ercs: ["8004"] },
  { test: /^atb\.assets\.cited$/, ercs: ["8458"] },
  { test: /^income\.economic\./, ercs: ["8523"] },
  // 4.0.0: two swarms measured and compared (T14) — ERC-8568 over the ERC-8447 swarms, with the evidence ERC-8536 and
  // ERC-8537 left; a walk (T15) — ERC-8584's walker and environments; the question asked through an ERC-8489 channel
  { test: tok("sef"), ercs: ["8568"] },
  { test: /^sef\.series\.(opened|unknownSwarm)$|^sef\.observation\.recorded$/, ercs: ["8447"] },
  { test: /^sef\.evidence\.associated$/, ercs: ["8447", "8536"] },
  { test: tok("arw", "walk", "walker", "environment", "entry", "place", "exits", "crossing"), ercs: ["8584"] },
  { test: /^arw\.ask\./, ercs: ["8489"] },
  { test: /^arw\.entry\.succession$/, ercs: ["8434"] },
];

/** Steps and the standards they are about, used when a check name says nothing. */
const STEP_ERCS: Record<string, string[]> = {
  T0: ["8419", "8468", "8436", "8471", "8489", "8490"],
  T1: ["8004", "8434", "8468", "8419", "8444", "8454", "8489", "8490"],
  T2: ["8338", "8444", "8454", "8434", "8489", "8490"],
  T3: ["8414", "8444", "8338", "8489"],
  T4: ["8447", "8436", "8414", "8454"],
  T5: ["8436", "8447", "8414"],
  T6: ["8471", "8436", "8338"],
  T7: ["8468", "8414", "8434", "8489", "8490"],
  T8: ["8454"],
  T9: ["8434", "8004", "8444", "8338", "8419", "8447", "8489", "8490"],
  T10: ["8523"],
  T11: ["8525"],
  T12: ["8536", "8537", "8548", "8414", "8447"],
  T13: ["8458", "8004", "8548"],
  T14: ["8568", "8447", "8536", "8537"],
  T15: ["8584", "8489", "8434"],
};

export function ercsOf(check: GenesisCheck): string[] {
  const out = new Set<string>();
  for (const r of RULES) if (r.test.test(check.name)) for (const e of r.ercs) out.add(e);
  if (out.size === 0) for (const e of STEP_ERCS[check.step] ?? []) out.add(e);
  return [...out];
}

export function loadGenesisEvidence(path: string): GenesisEvidenceFile {
  const e = readJson<GenesisEvidenceFile>(path);
  if (e.schema !== "foga.genesis-evidence/1") throw new Error(`${path} is not a genesis evidence file (schema ${e.schema})`);
  return e;
}

const REFUSAL_TOKEN = /(refused|denied)$|^stranger$|^wrong|^early$|^outside$|^otherRole$|^swarmOnly$|^ineligible|^enforced$|^cannot|^planted$/i;

/**
 * A refusal case: the check establishes that something is refused (a revert, a policy saying no, a key that no longer
 * works), by its name or by what it recorded. Every other check is a success case.
 */
export function isRefusalCase(check: GenesisCheck): boolean {
  return check.name.split(".").some((t) => REFUSAL_TOKEN.test(t)) || /\b(reverts?|reverted|refused)\b/.test(check.detail);
}

/** Layer-5 verdicts per ERC from one evidence file. `ercs` are the standards present in the world. */
export function semanticVerdicts(evidence: GenesisEvidenceFile, ercs: string[]): Layer5Result[] {
  const per = new Map<string, { checks: GenesisCheck[] }>();
  for (const e of ercs) per.set(e, { checks: [] });
  for (const c of evidence.checks) for (const e of ercsOf(c)) per.get(e)?.checks.push(c);
  const out: Layer5Result[] = [];
  for (const erc of ercs) {
    const checks = per.get(erc)!.checks;
    const skipped = checks.filter((c) => /^skipped:/.test(c.detail));
    const known = checks.filter((c) => /^known incompatibility:/.test(c.detail));
    const effective = checks.filter((c) => !/^skipped:/.test(c.detail) && !/^known incompatibility:/.test(c.detail));
    const failed = effective.filter((c) => !c.pass);
    const refusal = effective.filter(isRefusalCase).length;
    // in the scenario's order (T2 before T10), not the strings'
    const steps = [...new Set(checks.map((c) => c.step))].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)) || a.localeCompare(b));
    let verdict: Layer5Result["verdict"] = "NotTested";
    if (effective.length > 0) verdict = failed.length ? "Fail" : "Pass";
    out.push({
      erc,
      verdict,
      checks: checks.length,
      passed: effective.length - failed.length,
      failed: failed.length,
      skipped: skipped.length,
      knownIncompatible: known.length,
      success: effective.length - refusal,
      refusal,
      steps,
      failing: failed.map((c) => `${c.step} ${c.name}`),
      detail: effective.length === 0 ? `no genesis check exercises ERC-${erc} in this evidence (until ${evidence.until})` : `${effective.length - failed.length}/${effective.length} checks pass over ${steps.join(", ")} (${effective.length - refusal} success, ${refusal} refusal)${skipped.length ? `; ${skipped.length} skipped` : ""}${known.length ? `; ${known.length} known incompatibility (${known.map((c) => `${c.step} ${c.name}`).join(", ")}: ${known[0].detail.replace(/^known incompatibility: /, "").replace(/ of 0x[0-9a-fA-F]{40}/, "")})` : ""}${failed.length ? `; failing: ${failed.map((c) => `${c.step} ${c.name}`).join(", ")}` : ""}`,
    });
  }
  return out;
}
