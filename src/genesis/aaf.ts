import { ZeroHash, getAddress } from "ethers";
import { accountSubjectRef, reasonCode, subjectKeyOf, BASIS, type AssessmentRecord } from "../core/aaf.js";
import { ADMISSION_ACTION, ADMISSION_CONTEXT, ADMISSION_REASONS, ADMISSION_SALTS, admissionDesign, explainAssessment, proceeds, type AdmissionDesign } from "../core/admission.js";
import { dataUriJcs } from "../core/canonical.js";
import { DECLARATION_KIND, cellObjectRecord, contentHashOf, declarationIdOf, objectMaterial, objectProblems, type CellObjectInputs, type ObjectRecord } from "../core/geof.js";
import type { Cell } from "../kernel/cell.js";
import type { Genesis } from "./scenario.js";

/**
 * ERC-8507 and ERC-8501 in the genesis (2.0.3, docs/genesis.md): A sets its admission up at birth (T1) — the identity criteria,
 * its scope, its two lists and its binding, by its owner through the account — and declares its Object record (T1), declares
 * it again once its skills exist (T2); in T3 A's owner bars B, A's pre-check refuses B's tender for who B is and nothing is
 * sent, the lift restores B, and a denial made after A took the tender leaves its settlement as agreed; A-prime does the same
 * at its birth (T9). The documents and the record are the program's (src/core/admission.ts, src/core/geof.ts); the binding,
 * the lists, the entries and the declarations are the real ones, in the registries the world deployed.
 */
export interface GenesisAdmission {
  bindingId: string;
  scopeId: string;
  criteriaId: string;
  allowListId: string;
  denyListId: string;
  configHash: string;
}

export function genesisAdmissionAvailable(g: Genesis): boolean {
  return g.kernel.admission.identityAvailable;
}

export async function genesisAdmissionDesign(g: Genesis, cell: Cell): Promise<AdmissionDesign> {
  const k = g.kernel;
  const pins = await k.admission.evaluatorPins();
  return admissionDesign({ chainId: g.chainId, registry: k.admission.registryAddress, guard: k.admission.guardAddress, account: cell.address, evaluator: k.admission.evaluatorAddress, moduleCodeHash: pins.moduleCodeHash, moduleConfig: pins.moduleConfig, unidentified: "proceed" });
}

/** The owner sets the cell's admission up through the account; what exists is not sent again (a resumed or replayed run). */
export async function setUpGenesisAdmission(g: Genesis, X: string, cell: Cell, keyPrefix: string): Promise<{ design: AdmissionDesign; sent: string[] }> {
  const k = g.kernel;
  const a = k.admission;
  const d = await genesisAdmissionDesign(g, cell);
  const sent: string[] = [];
  const run = async (name: string, target: string, data: string) => {
    await cell.execute(`${keyPrefix}.aaf.${name}`, target, data, { by: "owner" });
    sent.push(name);
  };
  if (!(await a.criteriaKnown(d.criteriaId)) || k.store.get(`${keyPrefix}.aaf.criteria`)) await run("criteria", a.registryAddress, a.encodeRegisterCriteria(d.criteria.documentHash, d.criteria.module, d.criteria.rule, d.criteria.fanout, dataUriJcs(d.docs.criteria)));
  if ((await a.scopeOf(d.scopeId)).anchor === "0x0000000000000000000000000000000000000000" || k.store.get(`${keyPrefix}.aaf.scope`)) await run("scope", a.registryAddress, a.encodeDeclareScope(d.scope, dataUriJcs(d.docs.scope)));
  if (!(await a.listOf(d.allowListId)) || k.store.get(`${keyPrefix}.aaf.allow`)) await run("allow", a.registryAddress, a.encodeCreateList(d.allow, dataUriJcs(d.docs.allow)));
  if (!(await a.listOf(d.denyListId)) || k.store.get(`${keyPrefix}.aaf.deny`)) await run("deny", a.registryAddress, a.encodeCreateList(d.deny, dataUriJcs(d.docs.deny)));
  if (!(await a.bindingOf(d.bindingId)) || k.store.get(`${keyPrefix}.aaf.adopt`)) await run("adopt", a.guardAddress, a.encodeAdopt(d.binding, ADMISSION_SALTS.binding, dataUriJcs(d.docs.policy)));
  k.setFact(`admission.${X}`, { bindingId: d.bindingId, scopeId: d.scopeId, criteriaId: d.criteriaId, allowListId: d.allowListId, denyListId: d.denyListId, configHash: d.configHash } satisfies GenesisAdmission);
  return { design: d, sent };
}

/** The guard's view of a demander under a cell's binding (nothing recorded, nothing sent). */
export async function genesisAssess(g: Genesis, bindingId: string, demander: string): Promise<AssessmentRecord> {
  const who = getAddress(demander);
  return g.kernel.admission.assess(bindingId, accountSubjectRef(g.chainId, who), who, ADMISSION_ACTION, ADMISSION_CONTEXT, []);
}

/** The admission problem of a demander for a cell's pre-check, or null when the guard lets it proceed (or the cell has no binding). */
export async function genesisAdmissionProblem(g: Genesis, X: string, demander: string): Promise<string | null> {
  const fact = g.kernel.fact<GenesisAdmission>(`admission.${X}`);
  if (!fact || !g.kernel.admission.available) return null;
  try {
    const a = await genesisAssess(g, fact.bindingId, demander);
    return proceeds(a.disposition) ? null : `admission: ${explainAssessment(a, getAddress(demander))}`;
  } catch (e) {
    return `the demander's admission could not be read (${(e as Error).message.slice(0, 80)}): not a verdict, the tender is not taken now`;
  }
}

/** The binding as the guard holds it against the design: present, the configuration the program computes, both lists there. */
export async function genesisAdmissionHolds(g: Genesis, d: AdmissionDesign): Promise<{ ok: boolean; detail: string }> {
  const a = g.kernel.admission;
  const [b, allow, deny] = await Promise.all([a.bindingOf(d.bindingId), a.listOf(d.allowListId), a.listOf(d.denyListId)]);
  const ok = Boolean(b && !b.info.retired && b.info.configHash.toLowerCase() === d.configHash.toLowerCase() && getAddress(b.info.consumer) === getAddress(d.scope.anchor) && allow && deny && getAddress(allow.manager) === getAddress(d.scope.anchor) && getAddress(deny.manager) === getAddress(d.scope.anchor));
  return { ok, detail: b ? `binding ${d.bindingId.slice(0, 10)}… v${b.info.version}, consumer ${b.info.consumer}, configuration ${b.info.configHash.slice(0, 10)}… (the program's ${d.configHash.slice(0, 10)}…); lists allow ${allow ? `rev ${allow.revision}` : "MISSING"}, deny ${deny ? `rev ${deny.revision}` : "MISSING"}, managed by the account` : `no binding ${d.bindingId}` };
}

/** The owner's deny-list entry for a demander (through the account), and the revocation. */
export function denyCall(g: Genesis, fact: GenesisAdmission, demander: string): { target: string; data: string } {
  const a = g.kernel.admission;
  return { target: a.registryAddress, data: a.encodeAddEntry(fact.denyListId, accountSubjectRef(g.chainId, demander), { validFrom: 0, validUntil: 0, basis: BASIS.designation, basisHash: ZeroHash, reason: reasonCode(ADMISSION_REASONS.denied), controller: "0x0000000000000000000000000000000000000000", codeHash: ZeroHash }, "") };
}

export function liftCall(g: Genesis, fact: GenesisAdmission, demander: string): { target: string; data: string } {
  const a = g.kernel.admission;
  return { target: a.registryAddress, data: a.encodeRevokeEntry(fact.denyListId, subjectKeyOf(accountSubjectRef(g.chainId, demander)), reasonCode(ADMISSION_REASONS.lifted)) };
}

// ------------------------------------------------------------------------------------------------ the object record

export interface GenesisObject {
  declarationId: string;
  contentHash: string;
  subjectId: string;
  supersedes: string;
  material: string;
  record: ObjectRecord;
}

export function genesisObjectInputs(g: Genesis, X: string, cell: Cell, skills: { tokenId: string }[], declaredAt: number): CellObjectInputs {
  const k = g.kernel;
  const prefix = X === "A-prime" ? "T9.Aprime" : `T1.${X}`;
  return {
    chainId: g.chainId,
    account: cell.address,
    // A-prime holds A's agent from T9 on (the transfer)
    agentId: k.fact<string>(`${prefix}.agentId`) ?? (X === "A-prime" ? (k.fact<string>("T1.A.agentId") ?? null) : null),
    identityRegistry: k.identity.address,
    aidRegistry: k.aid.address,
    ardRecordId: k.fact<string>(`${prefix}.recordId`) ?? null,
    specBindingId: k.fact<string>(`${prefix}.bindingId`) ?? null,
    skills: skills.map((s) => ({ token: k.skills.address, tokenId: s.tokenId })),
    urls: [],
    description: `FOGA genesis cell ${X}`,
    declaredAt,
  };
}

/**
 * The cell's record as it is now, declared by the account when the registry lacks it (by the owner at birth, the operator
 * afterwards). Its declaredAt is fixed per material and the whole plan is kept under the operation's key, so a replay sends
 * the same calldata — or, finding the declaration held, nothing.
 */
export async function declareGenesisObject(g: Genesis, X: string, cell: Cell, key: string, skills: { tokenId: string }[], by: "owner" | "operator"): Promise<GenesisObject & { sent: boolean; problems: string[] }> {
  const k = g.kernel;
  const plan = await k.memo<GenesisObject>(`${key}.plan`, async () => {
    const material = objectMaterial(cellObjectRecord(genesisObjectInputs(g, X, cell, skills, 0)));
    const declaredAt = await k.memo(`geo.${X}.declaredAt.${material}`, () => k.geo.clock());
    const record = cellObjectRecord(genesisObjectInputs(g, X, cell, skills, declaredAt));
    const contentHash = contentHashOf(record);
    const declarationId = declarationIdOf(DECLARATION_KIND.object, cell.address, contentHash);
    const last = k.fact<GenesisObject>(`geo.${X}`);
    return { declarationId, contentHash, subjectId: record.subjectId, supersedes: last && last.declarationId !== declarationId ? last.declarationId : ZeroHash, material, record };
  });
  const held = await k.geo.declarationOf(plan.declarationId);
  let sent = false;
  if (!held || k.store.get(key)) {
    await cell.execute(key, k.geo.address, k.geo.encodeDeclareObject(plan.subjectId, plan.contentHash, plan.supersedes, dataUriJcs(plan.record)), { by });
    sent = !held;
  }
  k.setFact(`geo.${X}`, plan);
  return { ...plan, sent, problems: objectProblems(plan.record as unknown as Record<string, unknown>) };
}

/** What the cell would declare now, recomputed: the same content hash as the version held means a second declaration would send nothing. */
export async function genesisObjectNow(g: Genesis, X: string, cell: Cell, skills: { tokenId: string }[]): Promise<{ contentHash: string; declarationId: string; held: boolean }> {
  const k = g.kernel;
  const material = objectMaterial(cellObjectRecord(genesisObjectInputs(g, X, cell, skills, 0)));
  const declaredAt = await k.memo(`geo.${X}.declaredAt.${material}`, () => k.geo.clock());
  const contentHash = contentHashOf(cellObjectRecord(genesisObjectInputs(g, X, cell, skills, declaredAt)));
  const declarationId = declarationIdOf(DECLARATION_KIND.object, cell.address, contentHash);
  return { contentHash, declarationId, held: Boolean(await k.geo.declarationOf(declarationId)) };
}
