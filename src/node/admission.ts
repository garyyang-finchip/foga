import { basename, join } from "node:path";
import { ZeroHash, getAddress } from "ethers";
import { BASIS, accountSubjectRef, reasonCode, subjectKeyOf, type AssessmentRecord, type EntryRecord } from "../core/aaf.js";
import { ADMISSION_ACTION, ADMISSION_CONTEXT, ADMISSION_FILES, ADMISSION_REASONS, ADMISSION_SALTS, admissionDesign, explainAssessment, proceeds, type AdmissionDesign, type Unidentified } from "../core/admission.js";
import { dataUriJcs, keccakJcs } from "../core/canonical.js";
import { ownerExecuteScope } from "../genesis/operator-scope.js";
import type { Cell } from "../kernel/cell.js";
import type { Confirmed } from "../kernel/tx.js";
import type { ActStep } from "../tools/types.js";
import { ensureDir, writeJson } from "../util/fs.js";
import { configPath } from "./config.js";
import type { Node } from "./node.js";
import { ok, refused, type Gate } from "./policy.js";

/**
 * ERC-8507 in the node (docs/admission.md): the cell's admission — one binding in the world's guard, adopted by the account
 * over the two lists the account manages (the identified, answered by FOGA's evaluator; the owner's deny list) — and the
 * gate that asks the guard before the cell takes a tender. Setting it up and writing the deny list are the owner's acts
 * through the account (the consumer and the lists' manager is the account); the gate is a view and sends nothing.
 */
export const ADMISSION_FACTS = { setup: "aaf.admission" } as const;

export interface AdmissionFact {
  bindingId: string;
  scopeId: string;
  criteriaId: string;
  allowListId: string;
  denyListId: string;
  configHash: string;
  unidentified: Unidentified;
  version: number;
  txHashes: string[];
}

// ------------------------------------------------------------------------------------------------ documents

export function admissionDir(node: Node): string {
  return configPath(node.loaded, node.config.admission.dir);
}

export function admissionUrl(node: Node, rel: string): string | null {
  const base = node.config.runtime.http.publicUrl;
  return base ? `${base.replace(/\/+$/, "")}/documents/admission/${rel}` : null;
}

/** The file behind `/documents/admission/<rel>`: the scope, the criteria, the two list documents, the current policy, or a policy by its hash (every version the binding was adopted or amended with). */
export function publicAdmissionFile(node: Node, rel: string): string | null {
  const parts = rel.split("/").filter(Boolean);
  if (parts.length === 2 && parts[0] === "policies" && /^0x[0-9a-f]{64}\.json$/.test(basename(parts[1]))) return join(admissionDir(node), "policies", basename(parts[1]));
  const name = basename(rel);
  if (rel !== name || !(Object.values(ADMISSION_FILES) as string[]).includes(name)) return null;
  return join(admissionDir(node), name);
}

/** A document's locator: the public URL when the node has one, a data: URI of its canonical form otherwise. */
function documentUri(node: Node, rel: string, doc: unknown): string {
  return admissionUrl(node, rel) ?? dataUriJcs(doc);
}

/**
 * Keep the admission documents where the node serves them; their locators. The policy is also kept by its hash, and that is
 * the locator the binding carries: an amendment changes the policy, and every version the binding was adopted or amended
 * with stays resolvable to exactly what it committed to.
 */
export function keepAdmissionDocuments(node: Node, d: AdmissionDesign): Record<keyof typeof ADMISSION_FILES, string> {
  const dir = admissionDir(node);
  ensureDir(join(dir, "policies"));
  const out = {} as Record<keyof typeof ADMISSION_FILES, string>;
  for (const [key, file] of Object.entries(ADMISSION_FILES) as [keyof typeof ADMISSION_FILES, string][]) {
    const doc = d.docs[key];
    writeJson(join(dir, file), doc);
    out[key] = documentUri(node, file, doc);
  }
  const byHash = `policies/${d.binding.documentHash}.json`;
  writeJson(join(dir, byHash), d.docs.policy);
  out.policy = documentUri(node, byHash, d.docs.policy);
  return out;
}

// ------------------------------------------------------------------------------------------------ design and state

/** Whether the world carries what the default admission needs: the registry, the guard and FOGA's evaluator. */
export function admissionAvailable(node: Node): boolean {
  return node.kernel.admission.identityAvailable;
}

/** The cell's account: the handle's, or — during the birth, before the node holds one — the configuration's. */
function accountOf(node: Node): string {
  const account = node.cell?.address ?? node.config.identity.account;
  if (!account) throw new Error(`cell ${node.config.name} has no account yet`);
  return getAddress(account);
}

export async function admissionDesignOf(node: Node, unidentified: Unidentified = node.config.admission.unidentified): Promise<AdmissionDesign> {
  const k = node.kernel;
  const pins = await k.admission.evaluatorPins();
  return admissionDesign({ chainId: node.chainId, registry: k.admission.registryAddress, guard: k.admission.guardAddress, account: accountOf(node), evaluator: k.admission.evaluatorAddress, moduleCodeHash: pins.moduleCodeHash, moduleConfig: pins.moduleConfig, unidentified });
}

export interface AdmissionState {
  criteria: boolean;
  scope: boolean;
  allow: boolean;
  deny: boolean;
  binding: { version: number; configHash: string; retired: boolean } | null;
}

export async function admissionStateOf(node: Node, d: AdmissionDesign): Promise<AdmissionState> {
  const a = node.kernel.admission;
  const [criteria, scope, allow, deny, binding] = await Promise.all([a.criteriaKnown(d.criteriaId), a.scopeOf(d.scopeId).then((s) => s.anchor !== "0x0000000000000000000000000000000000000000"), a.listOf(d.allowListId), a.listOf(d.denyListId), a.bindingOf(d.bindingId)]);
  return { criteria, scope, allow: Boolean(allow), deny: Boolean(deny), binding: binding ? { version: binding.info.version, configHash: binding.info.configHash, retired: binding.info.retired } : null };
}

/**
 * The owner's acts that bring the admission to the design, through the account: criteria registered when the world has none
 * like them yet (one record per world), the scope declared, the two lists created (the account their manager), the binding
 * adopted — or amended when the owner's choice changed. Nothing that is in place is sent again.
 */
export function admissionSteps(node: Node, d: AdmissionDesign, s: AdmissionState, uris: Record<keyof typeof ADMISSION_FILES, string>): { steps: ActStep[]; notes: string[] } {
  const a = node.kernel.admission;
  const steps: ActStep[] = [];
  const notes: string[] = [];
  if (!s.criteria) steps.push({ name: "aaf.criteria", kind: "plain", by: "owner", route: "execute", build: () => ({ target: a.registryAddress, value: 0n, data: a.encodeRegisterCriteria(d.criteria.documentHash, d.criteria.module, d.criteria.rule, d.criteria.fanout, uris.criteria), label: `registerCriteria(FOGA identity, rule registered, module ${d.criteria.module})` }) });
  else notes.push(`criteria ${d.criteriaId.slice(0, 10)}… registered already`);
  if (!s.scope) steps.push({ name: "aaf.scope", kind: "plain", by: "owner", route: "execute", build: () => ({ target: a.registryAddress, value: 0n, data: a.encodeDeclareScope(d.scope, uris.scope), label: `declareScope(the account, every context)` }) });
  if (!s.allow) steps.push({ name: "aaf.allow", kind: "plain", by: "owner", route: "execute", build: () => ({ target: a.registryAddress, value: 0n, data: a.encodeCreateList(d.allow, uris.allow), label: "createList(allow, predicate: the identified)" }) });
  if (!s.deny) steps.push({ name: "aaf.deny", kind: "plain", by: "owner", route: "execute", build: () => ({ target: a.registryAddress, value: 0n, data: a.encodeCreateList(d.deny, uris.deny), label: "createList(deny, enumerated: the owner's)" }) });
  if (!s.binding) steps.push({ name: "aaf.adopt", kind: "plain", by: "owner", route: "execute", build: () => ({ target: a.guardAddress, value: 0n, data: a.encodeAdopt(d.binding, ADMISSION_SALTS.binding, uris.policy), label: `adopt(binding, unidentified ${d.unidentified})` }) });
  else if (s.binding.retired) notes.push(`the binding ${d.bindingId.slice(0, 10)}… was retired: the cell takes tenders without admission until it is replaced (docs/admission.md)`);
  else if (s.binding.configHash.toLowerCase() !== d.configHash.toLowerCase()) steps.push({ name: "aaf.amend", kind: "plain", by: "owner", route: "execute", build: () => ({ target: a.guardAddress, value: 0n, data: a.encodeAmend(d.bindingId, d.binding, uris.policy), label: `amend(binding v${s.binding!.version} -> v${s.binding!.version + 1}, unidentified ${d.unidentified})` }) });
  else notes.push(`binding ${d.bindingId.slice(0, 10)}… v${s.binding.version} in force (unidentified ${d.unidentified})`);
  return { steps, notes };
}

/** The owner-through-account pairs a one-key cell of an account before revision 3 needs opened for the steps (later accounts ask their owner first). */
export async function admissionScopeMissing(node: Node): Promise<{ targets: string[]; selectors: string[]; names: string[] }> {
  const empty = { targets: [] as string[], selectors: [] as string[], names: [] as string[] };
  if (getAddress(node.config.identity.owner) !== getAddress(node.config.identity.operator)) return empty;
  if ((await node.accountVersion()) >= 3) return empty;
  const scope = ownerExecuteScope(node.kernel);
  const out = { ...empty };
  for (let i = 0; i < scope.targets.length; i++) {
    if (!scope.names[i].startsWith("8507/")) continue;
    if (await node.body.contract().operatorAllowed(scope.targets[i], scope.selectors[i])) continue;
    out.targets.push(scope.targets[i]);
    out.selectors.push(scope.selectors[i]);
    out.names.push(scope.names[i]);
  }
  return out;
}

export async function recordAdmission(node: Node, d: AdmissionDesign, confirmed: Confirmed[]): Promise<AdmissionFact> {
  const b = await node.kernel.admission.bindingOf(d.bindingId);
  if (!b) throw new Error(`the guard holds no binding ${d.bindingId} after the setup`);
  if (b.info.configHash.toLowerCase() !== d.configHash.toLowerCase()) throw new Error(`the guard holds configuration ${b.info.configHash} for ${d.bindingId}; the setup computed ${d.configHash}`);
  const before = node.store.getFact<AdmissionFact>(ADMISSION_FACTS.setup);
  const fact: AdmissionFact = { bindingId: d.bindingId, scopeId: d.scopeId, criteriaId: d.criteriaId, allowListId: d.allowListId, denyListId: d.denyListId, configHash: d.configHash, unidentified: d.unidentified, version: b.info.version, txHashes: [...(before?.bindingId === d.bindingId ? before.txHashes : []), ...confirmed.map((c) => c.txHash)] };
  node.store.setFact(ADMISSION_FACTS.setup, fact);
  return fact;
}

export function admissionFact(node: Node): AdmissionFact | null {
  return node.store.getFact<AdmissionFact>(ADMISSION_FACTS.setup) ?? null;
}

/** Run the setup as keyed operations outside the catalog (the birth, which passes its cell handle): the same routes the catalog uses. */
export async function setUpAdmission(node: Node, keyPrefix: string, done: (key: string) => void = () => {}, cell?: Cell): Promise<{ fact: AdmissionFact; sent: string[]; notes: string[] }> {
  const d = await admissionDesignOf(node);
  const s = await admissionStateOf(node, d);
  const uris = keepAdmissionDocuments(node, d);
  const { steps, notes } = admissionSteps(node, d, s, uris);
  const confirmed: Confirmed[] = [];
  for (const step of steps) {
    const intent = await step.build(confirmed);
    const key = `${keyPrefix}.${step.name}`;
    confirmed.push(await (cell ?? node.body).execute(key, intent.target, intent.data, { value: intent.value, by: "owner" }));
    done(key);
  }
  return { fact: await recordAdmission(node, d, confirmed), sent: steps.map((x) => x.name), notes };
}

// ------------------------------------------------------------------------------------------------ the gate

/** The guard's assessment of a demander under the cell's binding: a view, nothing recorded and nothing sent. */
export async function assessDemander(node: Node, demander: string, bindingId: string): Promise<AssessmentRecord> {
  const who = getAddress(demander);
  return node.kernel.admission.assess(bindingId, accountSubjectRef(node.chainId, who), who, ADMISSION_ACTION, ADMISSION_CONTEXT, []);
}

/**
 * The admission gate of the taking of a tender: none when the cell has no binding (a cell without ERC-8507 takes tenders as
 * before); passed when the guard lets the demander proceed; refused when it refuses or defers, with the guard's reason; a
 * read that fails is a failed call, not a verdict on the demander — and the cell does not take the tender on it.
 */
export async function admissionGate(node: Node, demander: string): Promise<Gate | null> {
  const fact = admissionFact(node);
  if (!fact || !node.kernel.admission.available) return null;
  try {
    const a = await assessDemander(node, demander, fact.bindingId);
    const why = explainAssessment(a, getAddress(demander));
    return proceeds(a.disposition) ? ok("admission", why) : refused("admission", why);
  } catch (e) {
    return refused("admission", `the demander's admission could not be read (call failed: ${(e as Error).message.split("\n")[0]}); not a verdict on the demander`);
  }
}

// ------------------------------------------------------------------------------------------------ the deny list

export interface DenialDocument {
  schema: "foga.admission.denial/1";
  consumer: string;
  demander: string;
  note: string;
}

export async function denyEntryOf(node: Node, fact: AdmissionFact, demander: string): Promise<{ subjectKey: string; entry: EntryRecord; active: boolean }> {
  const ref = accountSubjectRef(node.chainId, demander);
  const subjectKey = subjectKeyOf(ref);
  const entry = await node.kernel.admission.entryOf(fact.denyListId, subjectKey);
  const now = await node.now();
  const active = entry.statusName === "active" && (entry.validUntil === 0 || now < entry.validUntil);
  return { subjectKey, entry, active };
}

/** The owner's denial of a demander: an entry in the deny list, by designation, with the note behind it when one is given. */
export function denyStep(node: Node, fact: AdmissionFact, demander: string, o: { until?: number; note?: string }): ActStep {
  const a = node.kernel.admission;
  const who = getAddress(demander);
  const note: DenialDocument | null = o.note ? { schema: "foga.admission.denial/1", consumer: `eip155:${node.chainId}:${node.body.address}`, demander: `eip155:${node.chainId}:${who}`, note: o.note } : null;
  const input = { validFrom: 0, validUntil: o.until ?? 0, basis: BASIS.designation, basisHash: note ? keccakJcs(note) : ZeroHash, reason: reasonCode(ADMISSION_REASONS.denied), controller: "0x0000000000000000000000000000000000000000", codeHash: ZeroHash };
  return { name: "aaf.entry.add", kind: "plain", by: "owner", route: "execute", build: () => ({ target: a.registryAddress, value: 0n, data: a.encodeAddEntry(fact.denyListId, accountSubjectRef(node.chainId, who), input, note ? dataUriJcs(note) : ""), label: `addEntry(deny, ${who}${o.until ? `, until ${o.until}` : ""})` }) };
}

export function liftStep(node: Node, fact: AdmissionFact, subjectKey: string, demander: string): ActStep {
  const a = node.kernel.admission;
  return { name: "aaf.entry.revoke", kind: "plain", by: "owner", route: "execute", build: () => ({ target: a.registryAddress, value: 0n, data: a.encodeRevokeEntry(fact.denyListId, subjectKey, reasonCode(ADMISSION_REASONS.lifted)), label: `revokeEntry(deny, ${getAddress(demander)})` }) };
}

