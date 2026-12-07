import { getAddress } from "ethers";
import { ENTRY_INDEX, indicesOf, type StatementInput } from "../core/accf.js";
import { dataUriJcs } from "../core/canonical.js";
import { FOGA_PROFILE_NAME, FOGA_PROFILE_VERSION, assessSelf, fogaProfileCommitment, policyInputOf, type PolicyDocument } from "../core/completeness.js";
import { Cell } from "../kernel/cell.js";
import { requirementsReaching } from "../tools/completeness.js";
import { applicabilityOf, auditFindings, genesisFacts, genesisPicture, issueGenesisStatements, reconcileGenesisCell, type GenesisProfile, type GenesisUnit, type IssuedGroup } from "./accf.js";
import type { Genesis } from "./scenario.js";

/**
 * T10 — completeness (ERC-8523, 2.0.1; docs/genesis.md, docs/completeness.md), on A-prime, the successor of T9:
 *  (10a) A-prime assesses itself through its account: an honest self view — infrastructure and protocol satisfied, the
 *        economic axis not (no executable replenishment path of its own; the surplus and solvency undetermined).
 *  (10b) W audits A-prime as a rehearsal auditor, its economic figures simulated and said to be; under an independent policy
 *        (A-prime for infrastructure and protocol, W for the economic axis, per axis, active state, live evidence) A-prime is
 *        cell-complete. Self view and independent view are computed separately, from the same registry.
 *  (10c) An upgrade (the runner's capacity doubles: the intelligence section) is an upgrade transition by A-prime's operator
 *        through the account, under the account's grant: exactly the requirements whose dependencies reach the intelligence
 *        section open — classes 2, 4,
 *        14, 21, 23 — the statements that do not reach it stand.
 *  (10d) A rollback commits the earlier section again: the root returns, the revision does not, and nothing revives.
 *  (10e) A statement prepared for a state that has moved on is refused by the registry (StateChanged): a snapshot never
 *        stands for a later state.
 *  (10f) The reassessment issues exactly what lapsed, and the independent view is complete again.
 */
export async function t10(g: Genesis): Promise<void> {
  const k = g.kernel;
  if (!k.completeness.available || !k.fact("accf.A-prime.unit")) {
    g.skipped("T10", "accf", k.completeness.available ? "A-prime has no ERC-8523 unit (T9 ran on a build without it)" : "the world has no ERC-8523 registries");
    return;
  }
  const A = g.cell("A");
  const prime = new Cell(k, "A-prime", k.requireFact<string>("T9.Aprime.address"), { owner: A.roles.owner, operator: A.roles.operator, guardian: k.address("G") });
  const profile = k.requireFact<GenesisProfile>("T0.accf.profile");
  const unit0 = k.requireFact<GenesisUnit>("accf.A-prime.unit");
  const unitId = unit0.unitId;
  const skill = k.requireFact<{ tokenId: string }>("T2.skill.finch-extract-verify");
  const held = await k.skills.skillOf(BigInt(skill.tokenId));
  const pictureOf = (dailyCalls: number) => genesisPicture(g, "A-prime", prime, { agentId: k.requireFact<string>("T1.A.agentId"), recordId: k.requireFact<string>("T9.Aprime.recordId"), economicUnit: k.requireFact<string>("T9.Aprime.unitId"), bindingId: k.requireFact<string>("T9.Aprime.bindingId"), skills: [{ name: "finch-extract-verify", tokenId: skill.tokenId, version: Number(held.version), packageHash: held.packageHash }], model: { dailyCalls } });
  const base = pictureOf(20);
  const relations = unit0.relations.map(([i, m]) => [i, BigInt(m)] as [number, bigint]);
  const modelBound = requirementsReaching(["intelligence"], relations);
  const all27 = (1n << 27n) - 1n;

  // --- (10a) the honest self view
  const facts1 = await k.memo("T10.facts.1", () => genesisFacts(g, "A-prime", prime, base, unitId));
  const self1 = await issueGenesisStatements(g, { key: "T10.self.1", X: "A-prime", cell: prime, unitId, assessor: "self", findings: assessSelf(facts1), facts: facts1 });
  const selfView = await k.completeness.evaluate(unitId, unit0.policyId);
  g.check("T10", "self.honest", selfView.axisNames[0] === "satisfied" && selfView.axisNames[1] === "satisfied" && selfView.axisNames[2] === "not-satisfied" && !selfView.cellComplete && indicesOf(selfView.open).join(",") === "20,21,22", `A-prime's own ${self1.length} statements through its account: I ${selfView.axisNames[0]} · P ${selfView.axisNames[1]} · E ${selfView.axisNames[2]}; open ${indicesOf(selfView.open).join(",")} (surplus and solvency undetermined, replenishment not satisfied): not cell-complete`, ["T10.upgrade"]);

  // --- (10b) the rehearsal audit and the independent view
  const audit1 = await issueGenesisStatements(g, { key: "T10.audit.1", X: "A-prime", cell: prime, unitId, assessor: "W", findings: auditFindings() });
  const policyDoc: PolicyDocument = {
    accf: "policy/1",
    profile: { name: FOGA_PROFILE_NAME, version: FOGA_PROFILE_VERSION, commitment: fogaProfileCommitment() },
    assessors: [{ assessor: getAddress(prime.address), axes: ["infrastructure", "protocol"] }, { assessor: getAddress(k.address("W")), axes: ["economic"] }],
    methods: [],
    maxAge: 0,
    mixing: "per-axis",
    conflictRule: "undetermined",
    acceptedStates: ["active"],
    liveEvidence: true,
    note: "A rehearsal: the cell's own statements for infrastructure and protocol, the genesis auditor's for the economic axis (its figures simulated). Not a policy to rely on outside the genesis.",
  };
  const pol = await k.call("T10.policy", "W", k.completeness.statementsAddress, k.completeness.statements().interface, "registerPolicy", [policyInputOf(policyDoc, profile.profileId, dataUriJcs(policyDoc))]);
  const policyId = k.completeness.policyIdFromReceipt(pol.receipt);
  const view1 = await k.completeness.evaluate(unitId, policyId);
  // the first view's receipt is kept: a replayed run reads the end state only, and "computed on the read" compares two reads
  const receipt1 = await k.memo("T10.view1.receipt", async () => view1.receipt);
  g.check("T10", "independent.complete", view1.cellComplete && view1.open === 0n && view1.axisNames.every((a) => a === "satisfied"), `under the independent policy ${policyId.slice(0, 10)}… (A-prime for I and P, W for E, per axis, active, live evidence): ${view1.axisNames.join(" · ")} — cell-complete ${view1.cellComplete}; under A-prime's own policy it is not (${selfView.overallName}): two views of one record`, ["T10.upgrade"]);

  // --- (10c) the upgrade: the runner's capacity doubles
  const up = await reconcileGenesisCell(g, "A-prime", prime, pictureOf(40), "T10.upgrade", "the runner's capacity doubles: 40 model calls a day");
  const t = up.transitionId ? await k.completeness.transitionOf(up.transitionId) : null;
  g.check("T10", "upgrade.transition", up.changed.join(",") === "intelligence" && t?.kindName === "upgrade" && getAddress(t.actor) === getAddress(prime.address), `an upgrade transition by A-prime's operator through the account (the actor ${t?.actor}), under the account's grant, changed ${up.changed.join(", ")} (manifest v${up.manifestVersion})`);
  const view2 = await k.completeness.evaluate(unitId, policyId);
  const statements = [...self1, ...audit1];
  const app2 = await applicabilityOf(g, statements);
  const reaching = (s: { indices: number[] }) => s.indices.some((i) => modelBound.includes(i));
  const exact = app2.every((a) => a.applicable === !reaching(a));
  // T12 waits through chain time (an eligibility maturity, a blind round, two ledger periods) and rotates A-prime's operator:
  // a replayed run after it reads live evidence and an account that have moved on, and cannot remake the checks that read them
  const t12 = ["T12.B.join", "T12.Aprime.atb.close.1", "T12.Aprime.rotate"];
  // what the upgrade and the rollback leave open is closed again by the reassessment below: a replayed run after it cannot remake these two
  const reassessment = ["T10.self.2.infrastructure", "T10.self.2.protocol", "T10.self.2.economic", "T10.audit.2.infrastructure", "T10.audit.2.protocol", "T10.audit.2.economic"];
  g.check("T10", "upgrade.reopened", indicesOf(view2.open).join(",") === modelBound.join(",") && modelBound.join(",") === "1,3,13,20,22" && !view2.cellComplete, `open under the independent policy: ${indicesOf(view2.open).join(",")} = the requirements reaching the intelligence section (classes 2, 4, 14, 21, 23); not cell-complete`, reassessment);
  g.check("T10", "upgrade.retained", exact, `${app2.filter((a) => !a.applicable).length} statement(s) stopped applying (${app2.filter((a) => !a.applicable).map((a) => `[${a.indices.join(",")}] ${a.flags.join("+")}`).join(" ")}); the ${app2.filter((a) => a.applicable).length} that do not reach the change stand`, t12);
  // the digests the upgraded state had, for the snapshot test below
  const atUpgrade = await k.memo("T10.digests.upgrade", async () => {
    const out: Record<string, string> = {};
    for (const s of statements.filter(reaching)) out[s.key] = await k.completeness.dependencyDigest(unitId, (await k.completeness.statementOf(s.statementId)).dependencies);
    return out;
  });

  // --- (10d) the rollback: the same commitment again, a new revision
  const back = await reconcileGenesisCell(g, "A-prime", prime, base, "T10.rollback", "the capacity goes back to 20 model calls a day");
  const u3 = await k.completeness.unitOf(unitId);
  const rev = await k.completeness.revisionOf(unitId, ENTRY_INDEX.intelligence);
  const view3 = await k.completeness.evaluate(unitId, policyId);
  const app3 = await applicabilityOf(g, statements);
  g.check("T10", "rollback.revivesNothing", back.changed.join(",") === "intelligence" && u3.manifestRoot.toLowerCase() === unit0.root.toLowerCase() && rev === 3 && indicesOf(view3.open).join(",") === modelBound.join(",") && app3.every((a, i) => a.applicable === app2[i].applicable), `the rollback restores the root ${u3.manifestRoot.slice(0, 10)}… (the registration's) at revision ${rev} of the intelligence section; open still ${indicesOf(view3.open).join(",")}: no statement made before the upgrade applies again`, reassessment);

  // --- (10e) a snapshot of the upgraded state is refused now
  const selfPlan = k.requireFact<{ group: { key: string }; input: Record<string, unknown> }[]>("T10.self.1.plan");
  const stale = selfPlan.find((p) => atUpgrade[p.group.key]);
  if (stale) {
    const input = { ...stale.input, coverage: BigInt(stale.input.coverage as string), dependencies: BigInt(stale.input.dependencies as string), expectedDigest: atUpgrade[stale.group.key], supersedes: "0x" + "00".repeat(32) } as unknown as StatementInput;
    const refused = await g.wouldRevert(prime, k.completeness.statementsAddress, k.completeness.encodeIssueBatch([input]));
    g.check("T10", "snapshot.refused", refused !== null && /StateChanged/.test(refused), `a statement prepared for the upgraded state, issued after the rollback: ${refused}`, t12);
  } else g.check("T10", "snapshot.refused", false, "no statement of A-prime reached the intelligence section");

  // --- (10f) the reassessment issues exactly what lapsed
  const lapsed = new Set(app3.filter((a) => !a.applicable).map((a) => a.statementId));
  const lapsedSelf = self1.filter((s) => lapsed.has(s.statementId));
  const lapsedAudit = audit1.filter((s) => lapsed.has(s.statementId));
  const facts2 = await k.memo("T10.facts.2", () => genesisFacts(g, "A-prime", prime, base, unitId));
  const self2 = await issueGenesisStatements(g, { key: "T10.self.2", X: "A-prime", cell: prime, unitId, assessor: "self", findings: assessSelf(facts2), facts: facts2, only: (gr) => lapsedSelf.some((s) => s.key === gr.key), supersede: Object.fromEntries(lapsedSelf.map((s) => [s.key, s.statementId])) });
  const audit2 = await issueGenesisStatements(g, { key: "T10.audit.2", X: "A-prime", cell: prime, unitId, assessor: "W", findings: auditFindings(), only: (gr) => lapsedAudit.some((s) => s.key === gr.key), supersede: Object.fromEntries(lapsedAudit.map((s) => [s.key, s.statementId])) });
  const view4 = await k.completeness.evaluate(unitId, policyId);
  const self4 = await k.completeness.evaluate(unitId, unit0.policyId);
  g.check("T10", "reassessed.restored", view4.cellComplete && view4.open === 0n && self2.length === lapsedSelf.length && audit2.length === lapsedAudit.length && self4.axisNames.join(",") === selfView.axisNames.join(",") && self4.open === selfView.open, `${self2.length} statement(s) of A-prime and ${audit2.length} of W issued again — exactly those that lapsed; the independent view is cell-complete again (${view4.axisNames.join(" · ")}); A-prime's own view is what it was (${self4.axisNames.join(" · ")})`, t12);
  g.check("T10", "views.derived", view4.receipt !== receipt1 && selfView.open !== all27, `every view is computed on the read (receipts ${receipt1.slice(0, 10)}… then ${view4.receipt.slice(0, 10)}…); nothing stores a completeness result`);

  k.evidence("T10", "completeness", {
    unit: unitId,
    profile: profile.profileId,
    selfPolicy: unit0.policyId,
    independentPolicy: policyId,
    selfView: { axes: selfView.axisNames, open: indicesOf(selfView.open), complete: selfView.cellComplete },
    independent: { before: { axes: view1.axisNames, complete: view1.cellComplete }, afterUpgrade: { open: indicesOf(view2.open) }, afterRollback: { open: indicesOf(view3.open), root: u3.manifestRoot, intelligenceRevision: rev }, reassessed: { complete: view4.cellComplete, receipt: view4.receipt } },
    statements: { self: self1.map(brief), audit: audit1.map(brief), reissuedSelf: self2.map(brief), reissuedAudit: audit2.map(brief) },
    transitions: { upgrade: up.transitionId, rollback: back.transitionId },
    note: "W's economic figures are simulated for the rehearsal and say so in their premises; the independent policy is the genesis's, not one to rely on",
  });
}

function brief(s: IssuedGroup): { id: string; axis: string; result: string; coverage: number[] } {
  return { id: s.statementId, axis: s.axis, result: s.result, coverage: s.indices };
}
