import { requirementTitles } from "../core/completeness.js";

/** The status of `accf_status` as lines a person reads (the CLI's default; `--as-json` prints the object). */
export interface CompletenessStatusView {
  available: boolean;
  meaning: string;
  registries: { units: string; profiles: string; statements: string } | null;
  unit: { unitId: string; state: string; controller: string; manifestVersion: number; manifestRoot: string; boundaryVersion: number; controlVersion: number; authorizationRevision: number; authorizationExpiry: number } | null;
  manifest: { inStep: boolean | null; changed: string[]; root: string | null; local: string | null } | null;
  profile: { profileId: string; source: string; publisher: string; name: string; version: string; verified: boolean | null; problems: string[] } | null;
  grant: { holder: string; scopes: string[]; validUntil: number; claimed: boolean } | null;
  statements: { axis: string; result: string; indices: number[]; statementId: string; validUntil: number; applicable: boolean | null; flags: string[] }[];
  self: { overall: string; axes: string[]; cellComplete: boolean; flags: string[]; open: number[]; state: string } | null;
  policy: { policyId: string; overall: string; axes: string[]; cellComplete: boolean; flags: string[]; open: number[] } | null;
  history: { kind: string; at: number; actor: string; changed: string[]; manifestVersion: number }[];
}

const when = (t: number) => (t ? new Date(t * 1000).toISOString() : "never");

export function formatCompletenessStatus(s: CompletenessStatusView): string {
  const lines: string[] = [];
  if (!s.available) return `completeness: ${s.meaning}`;
  if (!s.unit) return `completeness: no ERC-8523 unit for this cell (foga cell extend --covenants 8523, or foga accf register with the owner's key)\n  registries ${s.registries?.units} / ${s.registries?.profiles} / ${s.registries?.statements}`;
  const u = s.unit;
  lines.push(`completeness: unit ${u.unitId} — ${u.state}, controller ${u.controller}`);
  lines.push(`  manifest   v${u.manifestVersion} root ${u.manifestRoot.slice(0, 18)}…${s.manifest ? (s.manifest.inStep ? " — in step with the cell" : ` — the cell has changed since: ${s.manifest.changed.join(", ")} (the watcher commits it; foga accf reconcile)`) : ""}`);
  lines.push(`  versions   boundary ${u.boundaryVersion}, control ${u.controlVersion}, authorization ${u.authorizationRevision}${u.authorizationExpiry ? ` (earliest grant ends ${when(u.authorizationExpiry)})` : ""}`);
  if (s.profile) lines.push(`  profile    ${s.profile.name} ${s.profile.version}, ${s.profile.profileId.slice(0, 18)}… (${s.profile.source === "world" ? "the world's" : "the owner's"}, publisher ${s.profile.publisher})${s.profile.verified === null ? "" : s.profile.verified ? " — the program's (content, array, order, dependencies, id)" : ` — NOT the program's: ${s.profile.problems.join("; ")}`}`);
  if (s.grant) lines.push(`  account    ${s.grant.holder}: ${s.grant.claimed ? "inside the unit's boundary (its claim)" : "NOT claimed by the unit (foga accf register with the owner's key)"}; grant ${s.grant.scopes.length ? `${s.grant.scopes.join(", ")} until ${when(s.grant.validUntil)}` : "none (foga accf register with the owner's key)"}`);
  if (s.statements.length) {
    lines.push("  statements (the cell's own)");
    for (const st of s.statements) lines.push(`    ${st.applicable === null ? "?" : st.applicable ? "applies " : "lapsed  "} ${st.axis.padEnd(14)} ${st.result.padEnd(13)} [${st.indices.join(",")}] ${requirementTitles(st.indices).join("; ").slice(0, 120)}${st.flags.length ? ` — ${st.flags.join(", ")}` : ""}`);
  } else lines.push("  statements none yet (the watcher assesses; foga accf assess)");
  const view = (label: string, e: NonNullable<CompletenessStatusView["self"]>) => `  ${label} I ${e.axes[0]} · P ${e.axes[1]} · E ${e.axes[2]} → ${e.cellComplete ? "cell-complete" : `not cell-complete (overall ${e.overall})`}${e.open.length ? `; open: ${e.open.length} (${requirementTitles(e.open).slice(0, 4).join("; ")}${e.open.length > 4 ? "; …" : ""})` : ""}${e.flags.length ? `; ${e.flags.join(", ")}` : ""}`;
  if (s.self) lines.push(view("self view ", { ...s.self }));
  if (s.policy) lines.push(view(`policy ${s.policy.policyId.slice(0, 10)}…`, { ...s.policy, state: "" }));
  if (s.history.length) {
    lines.push("  history");
    for (const h of s.history) lines.push(`    ${when(h.at)} ${h.kind.padEnd(16)} by ${h.actor}${h.changed.length ? ` — ${h.changed.join(", ")}` : ""} (manifest v${h.manifestVersion})`);
  }
  lines.push(`  ${s.meaning}`);
  return lines.join("\n");
}
