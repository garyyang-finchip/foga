import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ZeroHash, getAddress, type TransactionReceipt } from "ethers";
import { dataUriJcs, keccakJcs, parseDataUri } from "../core/canonical.js";
import { EVAL, MECH, PROP, REASON, TEST_ONLY_BANNER, nameOfIdentifier, type OperationRecord } from "../core/fheif.js";
import { isTestOnlyObject, objectCommitmentOf, programByHash, testOnlyExecute, testOnlyProfile, testOnlyProfileId, testOnlyRelease, type ProgramName, type TestOnlyObject } from "../core/fheif-testonly.js";
import { applicableGroups, mergeScope, operatorScope, ownerExecuteScope } from "../genesis/operator-scope.js";
import type { Kernel } from "../kernel/kernel.js";
import { ensureDir, writeJson } from "../util/fs.js";
import { configPath } from "./config.js";
import type { Node } from "./node.js";

/**
 * ERC-8525 in the node (2.1.0, docs/confidential.md): the cell's part in a confidential interaction, through its account.
 *
 * - **The profile it declares.** The ERC's own test-only profile (plain bits; it protects nothing and says so), found on
 *   the registry or registered by the account — the profile id does not name its registrant, so a second registration
 *   would revert and is never sent. Declaring it opens no scope: a cell that takes part in no confidential interaction
 *   holds none (FOGA-Cell-v3).
 * - **The executor.** An admitted operation that names the account as its executor is carried out by the program's own
 *   backend for the test-only class — the inputs checked against their commitments first — and its result submitted;
 *   an operation the backend cannot carry out is reported as failed with the ERC's reason (`unsupported`,
 *   `incompatible`), never answered with a guess. A homomorphic backend is an external executor (not in the package).
 * - **The re-execution.** Any cell can run an operation's program again and, when the bytes agree, record the evidence
 *   (`operation-correct` by `re-execution`); evidence changes no state, and a result that does not agree records nothing.
 * - **The holder.** A holder asks the ledger whether a release still stands immediately before it attests, and attests
 *   only then; a refusal sends nothing. Under the test-only profile the release decrypts nothing: the record of what it
 *   made available says so.
 */
export const CONFIDENTIAL_FACTS = { profile: "fheif.profile", acts: "fheif.acts" } as const;

export interface ProfileFact {
  profileId: string;
  descriptorHash: string;
  evaluationClass: "test-only";
  registrant: string;
  registeredBy: "account" | "earlier";
  txHash: string | null;
  uri: string;
  declaredAt: number;
}

export interface ConfidentialAct {
  kind: "executed" | "failed" | "re-executed" | "attested" | "contributed" | "refused";
  id: string;
  at: number;
  detail: Record<string, unknown>;
  txHash: string | null;
}

export function confidentialAvailable(node: { kernel: Kernel }): boolean {
  return node.kernel.fheif.available;
}

export function profileFact(node: { store: Node["store"] }): ProfileFact | null {
  return node.store.getFact<ProfileFact>(CONFIDENTIAL_FACTS.profile) ?? null;
}

export function confidentialActs(node: { store: Node["store"] }): ConfidentialAct[] {
  return node.store.getFact<ConfidentialAct[]>(CONFIDENTIAL_FACTS.acts) ?? [];
}

function recordAct(store: Node["store"], act: ConfidentialAct): void {
  const acts = store.getFact<ConfidentialAct[]>(CONFIDENTIAL_FACTS.acts) ?? [];
  store.setFact(CONFIDENTIAL_FACTS.acts, [...acts.filter((a) => !(a.kind === act.kind && a.id === act.id)), act].slice(-200));
}

// ------------------------------------------------------------------------------------------------ documents

export type ConfidentialDir = "profile" | "objects" | "evidence" | "releases";

export function confidentialDir(node: Node): string {
  return configPath(node.loaded, node.config.confidential.dir);
}

export function confidentialUrl(node: Node, rel: string): string | null {
  const base = node.config.runtime.http.publicUrl;
  return base ? `${base.replace(/\/+$/, "")}/documents/confidential/${rel}` : null;
}

/** The file behind `/documents/confidential/<rel>`: the profile, an object, an evidence report or a release record, by its id. */
export function publicConfidentialFile(node: Node, rel: string): string | null {
  const parts = rel.split("/").filter(Boolean);
  if (parts.length === 2 && ["profile", "objects", "evidence", "releases"].includes(parts[0]) && /^0x[0-9a-f]{64}\.json$/.test(basename(parts[1]))) return join(confidentialDir(node), parts[0], basename(parts[1]));
  return null;
}

/** Keep a document where the node serves it; its URL when the node has a public one, else null (the caller inlines it). */
export function keepConfidential(node: Node, dir: ConfidentialDir, id: string, doc: unknown): string | null {
  const file = join(confidentialDir(node), dir, `${id}.json`);
  ensureDir(dirname(file));
  writeJson(file, doc);
  return confidentialUrl(node, `${dir}/${id}.json`);
}

/** Read a document by its locator: a JSON data URI, an http(s) URL, or one of this node's own documents. */
export async function resolveLocator(locator: string, own?: (dir: ConfidentialDir, id: string) => unknown | null): Promise<unknown | null> {
  if (locator.startsWith("data:")) return parseDataUri(locator);
  const m = /\/documents\/confidential\/(profile|objects|evidence|releases)\/(0x[0-9a-f]{64})\.json$/.exec(locator);
  if (m && own) {
    const local = own(m[1] as ConfidentialDir, m[2]);
    if (local) return local;
  }
  if (/^https?:\/\//.test(locator)) {
    const res = await fetch(locator, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  }
  return null;
}

export function readConfidential(node: Node, dir: ConfidentialDir, id: string): unknown | null {
  const file = join(confidentialDir(node), dir, `${id}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

// ------------------------------------------------------------------------------------------------ the profile (the owner's act)

export interface ProfilePlan {
  profileId: string;
  descriptorHash: string;
  registered: { registrant: string; registeredAt: number } | null;
  /** The call through the account that registers it, when no one did. */
  call: { name: string; target: string; data: string; label: string } | null;
}

export async function profilePlan(k: Kernel, uri: string): Promise<ProfilePlan> {
  const { descriptorHash, profileId } = testOnlyProfileId();
  const onChain = await k.fheif.profileOf(profileId);
  if (onChain && onChain.evaluationClass.toLowerCase() !== EVAL["test-only"].toLowerCase()) throw new Error(`profile ${profileId} is registered with another evaluation class (${onChain.evaluationClassName})`);
  return {
    profileId,
    descriptorHash,
    registered: onChain ? { registrant: onChain.registrant, registeredAt: onChain.registeredAt } : null,
    call: onChain ? null : { name: "fheif.profile", target: k.fheif.registryAddress, data: k.fheif.encodeRegisterProfile(descriptorHash, EVAL["test-only"], uri), label: "FHEIFRegistry.registerProfile(test-only-plain-bits)" },
  };
}

export function recordProfile(node: { store: Node["store"] }, plan: ProfilePlan, registrant: string, txHash: string | null, uri: string, at: number): ProfileFact {
  const fact: ProfileFact = { profileId: plan.profileId, descriptorHash: plan.descriptorHash, evaluationClass: "test-only", registrant: getAddress(registrant), registeredBy: txHash ? "account" : "earlier", txHash, uri, declaredAt: at };
  node.store.setFact(CONFIDENTIAL_FACTS.profile, fact);
  return fact;
}

/** The profile document, kept where the node serves it; its locator (a URL, or the document inline). */
export function keepProfile(node: Node): string {
  const doc = testOnlyProfile();
  return keepConfidential(node, "profile", keccakJcs(doc), doc) ?? dataUriJcs(doc);
}

/** The pairs the operator's part needs (the `confidential` group), and the owner's for a one-key account before revision 3. */
export async function confidentialScopeMissing(node: Node): Promise<{ targets: string[]; selectors: string[]; names: string[] }> {
  const out = { targets: [] as string[], selectors: [] as string[], names: [] as string[] };
  if (!applicableGroups(node.kernel, ["confidential"]).length) return out;
  const oneKeyBefore3 = getAddress(node.config.identity.owner) === getAddress(node.config.identity.operator) && (await node.accountVersion()) < 3;
  const scope = mergeScope(operatorScope(node.kernel, ["confidential"]), oneKeyBefore3 ? ownerExecuteScope(node.kernel) : { targets: [], selectors: [], names: [] });
  for (let i = 0; i < scope.targets.length; i++) {
    if (!scope.names[i].startsWith("8525/")) continue;
    if (await node.body.contract().operatorAllowed(scope.targets[i], scope.selectors[i])) continue;
    out.targets.push(scope.targets[i]);
    out.selectors.push(scope.selectors[i]);
    out.names.push(scope.names[i]);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ the cell's part

/** What the executor, the re-execution and the holder need: the kernel, the account and how a call goes through it. */
export interface ConfidentialContext {
  k: Kernel;
  account: string;
  execute: (key: string, target: string, data: string) => Promise<{ txHash: string; receipt: TransactionReceipt }>;
  /** Keep a document where it can be read again; its locator, or null to inline it. */
  keep?: (dir: ConfidentialDir, id: string, doc: unknown) => string | null;
  /** Read one of this cell's own documents by id. */
  own?: (dir: ConfidentialDir, id: string) => unknown | null;
  store?: Node["store"];
  /** Where an object's event is searched from (a public endpoint may refuse a long range). */
  fromBlock?: number;
  log: (line: string) => void;
}

/** Why the backend cannot carry an operation out, or null: the class must be test-only and the program one it runs. */
export async function unsupportedReason(k: Kernel, op: OperationRecord): Promise<{ reason: keyof typeof REASON; detail: string } | null> {
  const context = await k.fheif.keyContextOf(op.request.keyContextId);
  if (!context) return { reason: "incompatible", detail: `key context ${op.request.keyContextId.slice(0, 10)}… is unknown` };
  const profile = await k.fheif.profileOf(context.profileId);
  if (!profile) return { reason: "unsupported", detail: `profile ${context.profileId.slice(0, 10)}… is unknown` };
  if (profile.evaluationClass.toLowerCase() !== EVAL["test-only"].toLowerCase()) return { reason: "unsupported", detail: `the profile's evaluation class is ${profile.evaluationClassName}; this backend runs the test-only class only (a homomorphic executor is external)` };
  if (profile.descriptorHash.toLowerCase() !== testOnlyProfileId().descriptorHash.toLowerCase()) return { reason: "unsupported", detail: "a test-only profile this backend does not know" };
  if (!programByHash(op.request.programHash)) return { reason: "unsupported", detail: `program ${op.request.programHash.slice(0, 10)}… is not one this backend runs` };
  return null;
}

/** The input objects of an operation, each checked against the commitment the ledger holds; or why they cannot be used. */
export async function loadInputs(ctx: ConfidentialContext, op: OperationRecord, given?: TestOnlyObject[]): Promise<{ ok: true; inputs: TestOnlyObject[] } | { ok: false; reason: keyof typeof REASON; detail: string }> {
  const inputs: TestOnlyObject[] = [];
  for (let i = 0; i < op.request.inputs.length; i++) {
    const objectId = op.request.inputs[i];
    const record = await ctx.k.fheif.objectOf(objectId);
    if (!record || record.statusName !== "ACCEPTED") return { ok: false, reason: "incompatible", detail: `input ${objectId.slice(0, 10)}… is not an accepted object` };
    let doc: unknown = given?.[i] ?? null;
    if (!doc) {
      const locator = await ctx.k.fheif.locatorOf(objectId, ctx.fromBlock ?? 0);
      doc = locator ? await resolveLocator(locator, ctx.own).catch(() => null) : null;
    }
    if (!doc) return { ok: false, reason: "undeterminable", detail: `input ${objectId.slice(0, 10)}… cannot be obtained from its locator` };
    if (!isTestOnlyObject(doc)) return { ok: false, reason: "incompatible", detail: `input ${objectId.slice(0, 10)}… is not an object of the test-only profile` };
    if (objectCommitmentOf(doc).toLowerCase() !== record.commitment.toLowerCase()) return { ok: false, reason: "incompatible", detail: `input ${objectId.slice(0, 10)}… does not match the commitment the ledger holds` };
    inputs.push(doc);
  }
  return { ok: true, inputs };
}

export interface ExecuteResult {
  operationId: string;
  phase: "submitted" | "failed" | "not-ours";
  program: ProgramName | null;
  outputs: { objectId: string; commitment: string; locator: string }[];
  reason: string | null;
  multiplications: number;
  txHash: string | null;
}

/** Carry out an admitted operation that names the account as its executor (or any authorized executor), and submit its result. */
export async function executeOperation(ctx: ConfidentialContext, operationId: string, o: { inputs?: TestOnlyObject[]; key?: string } = {}): Promise<ExecuteResult> {
  const k = ctx.k;
  const op = await k.fheif.operationOf(operationId);
  if (!op) throw new Error(`operation ${operationId.slice(0, 10)}… is unknown`);
  const executor = op.request.executor;
  if (executor !== "0x0000000000000000000000000000000000000000" && getAddress(executor) !== getAddress(ctx.account)) return { operationId, phase: "not-ours", program: null, outputs: [], reason: `the operation names ${executor} as its executor`, multiplications: 0, txHash: null };
  if (op.statusName !== "ADMITTED") throw new Error(`operation ${operationId.slice(0, 10)}… is ${op.statusName}, not ADMITTED`);
  const key = o.key ?? `fheif:${operationId}`;
  const fail = async (reason: keyof typeof REASON, detail: string): Promise<ExecuteResult> => {
    const r = await ctx.execute(`${key}:fail`, k.fheif.ledgerAddress, k.fheif.encodeFailOperation(operationId, REASON[reason]));
    ctx.log(`  confidential: operation ${operationId.slice(0, 10)}… reported failed (${reason}): ${detail}`);
    if (ctx.store) recordAct(ctx.store, { kind: "failed", id: operationId, at: Math.floor(Date.now() / 1000), detail: { reason, detail }, txHash: r.txHash });
    return { operationId, phase: "failed", program: null, outputs: [], reason: `${reason}: ${detail}`, multiplications: 0, txHash: r.txHash };
  };
  const unsupported = await unsupportedReason(k, op);
  if (unsupported) return fail(unsupported.reason, unsupported.detail);
  const program = programByHash(op.request.programHash)!;
  const loaded = await loadInputs(ctx, op, o.inputs);
  if (!loaded.ok) return fail(loaded.reason, loaded.detail);
  let result: ReturnType<typeof testOnlyExecute>;
  try {
    result = testOnlyExecute(program, loaded.inputs, op.request.outputEpoch);
  } catch (e) {
    return fail("incompatible", (e as Error).message);
  }
  const commitment = objectCommitmentOf(result.output);
  const locator = ctx.keep?.("objects", commitment, result.output) ?? dataUriJcs(result.output);
  const r = await ctx.execute(`${key}:result`, k.fheif.ledgerAddress, k.fheif.encodeSubmitResult(operationId, [{ commitment, locator }]));
  const outputs = k.fheif.outputsFromReceipt(r.receipt);
  ctx.log(`  confidential: operation ${operationId.slice(0, 10)}… (${program}) carried out on the test-only backend: ${outputs.length} output(s) proposed (${TEST_ONLY_BANNER})`);
  if (ctx.store) recordAct(ctx.store, { kind: "executed", id: operationId, at: Math.floor(Date.now() / 1000), detail: { program, outputs: outputs.map((x) => x.objectId) }, txHash: r.txHash });
  return { operationId, phase: "submitted", program, outputs, reason: null, multiplications: result.multiplications, txHash: r.txHash };
}

export interface ReexecuteResult {
  operationId: string;
  program: ProgramName | null;
  equal: boolean;
  expected: string[];
  submitted: string[];
  payloadHash: string | null;
  recorded: boolean;
  reason: string | null;
  txHash: string | null;
}

/** Run an operation's program again on its inputs; when the output bytes agree with what was submitted, record the evidence. */
export async function reexecuteOperation(ctx: ConfidentialContext, operationId: string, o: { inputs?: TestOnlyObject[]; key?: string } = {}): Promise<ReexecuteResult> {
  const k = ctx.k;
  const op = await k.fheif.operationOf(operationId);
  if (!op) throw new Error(`operation ${operationId.slice(0, 10)}… is unknown`);
  if (!["RESULT_SUBMITTED", "ACCEPTED"].includes(op.statusName)) throw new Error(`operation ${operationId.slice(0, 10)}… is ${op.statusName}: there is no result to re-execute`);
  const empty = { operationId, program: null, equal: false, expected: [], submitted: [], payloadHash: null, recorded: false, txHash: null };
  const unsupported = await unsupportedReason(k, op);
  if (unsupported) return { ...empty, reason: `${unsupported.reason}: ${unsupported.detail}` };
  const program = programByHash(op.request.programHash)!;
  const loaded = await loadInputs(ctx, op, o.inputs);
  if (!loaded.ok) return { ...empty, program, reason: `${loaded.reason}: ${loaded.detail}` };
  const expected = [objectCommitmentOf(testOnlyExecute(program, loaded.inputs, op.request.outputEpoch).output)];
  const submitted: string[] = [];
  for (const id of op.outputs) submitted.push((await k.fheif.objectOf(id))?.commitment ?? ZeroHash);
  const equal = expected.length === submitted.length && expected.every((c, i) => c.toLowerCase() === submitted[i].toLowerCase());
  if (!equal) return { operationId, program, equal, expected, submitted, payloadHash: null, recorded: false, reason: "the result does not agree with the program run again: no evidence recorded", txHash: null };
  const report = { fheif: "foga/re-execution/1", warning: TEST_ONLY_BANNER, operationId, program, programHash: op.request.programHash, inputs: op.request.inputs, comparison: "the object bytes (keccak256 of the canonical form)", expected, submitted, equal };
  const payloadHash = keccakJcs(report);
  const uri = ctx.keep?.("evidence", payloadHash, report) ?? dataUriJcs(report);
  const r = await ctx.execute(o.key ?? `fheif:${operationId}:reexecute`, k.fheif.ledgerAddress, k.fheif.encodeRecordEvidence(operationId, PROP["operation-correct"], MECH["re-execution"], payloadHash, uri));
  ctx.log(`  confidential: operation ${operationId.slice(0, 10)}… re-executed (${program}): the bytes agree; evidence recorded (operation-correct by re-execution)`);
  if (ctx.store) recordAct(ctx.store, { kind: "re-executed", id: operationId, at: Math.floor(Date.now() / 1000), detail: { program, payloadHash }, txHash: r.txHash });
  return { operationId, program, equal, expected, submitted, payloadHash, recorded: true, reason: null, txHash: r.txHash };
}

export interface AttestResult {
  disclosureId: string;
  /**
   * attested: this holder's attestation is in, the quorum not yet, nothing contributed; released: its attestation
   * completed the quorum and it contributed; contributed: it had attested before, the disclosure is RELEASED now and it
   * contributed; already: it attested before and either contributed then or the disclosure is not RELEASED.
   */
  phase: "attested" | "released" | "contributed" | "refused" | "already" | "not-a-holder";
  reason: string | null;
  attestations: number;
  quorum: number;
  status: string;
  release: string | null;
  txHash: string | null;
}

/**
 * A holder's contribution to a released disclosure (ERC-8525 0.2.0, 2.1.3): made only once the disclosure is RELEASED —
 * after the attestation that completes the quorum is included — and never to one that is REFUSED or EXPIRED, so a
 * revocation between the first and the last attestation leaves nothing with the audience. Under the test-only profile it
 * decrypts nothing; the record says what the release made available: the plain bits, which were never hidden. Keeping
 * the record again is harmless (it is kept by its content), so a second call contributes nothing new.
 */
async function contribute(ctx: ConfidentialContext, disclosureId: string, d: NonNullable<Awaited<ReturnType<Kernel["fheif"]["disclosureOf"]>>>): Promise<string | null> {
  const k = ctx.k;
  const object = await k.fheif.objectOf(d.request.objectId);
  if (!object) return null;
  const locator = await k.fheif.locatorOf(d.request.objectId, ctx.fromBlock ?? 0);
  const doc = locator ? await resolveLocator(locator, ctx.own).catch(() => null) : null;
  const record = {
    fheif: "foga/release/1",
    warning: TEST_ONLY_BANNER,
    disclosureId,
    objectId: d.request.objectId,
    viewId: d.request.viewId,
    audience: d.request.audience,
    holder: getAddress(ctx.account),
    contribution: "none: under the test-only profile there is nothing to decrypt; the object's bits were never hidden",
    bits: isTestOnlyObject(doc) && objectCommitmentOf(doc).toLowerCase() === object.commitment.toLowerCase() ? testOnlyRelease(doc) : null,
  };
  const id = keccakJcs(record);
  return ctx.keep?.("releases", id, record) ?? null;
}

function contributedBefore(ctx: ConfidentialContext, disclosureId: string): boolean {
  return Boolean(ctx.store && confidentialActs({ store: ctx.store }).some((a) => a.kind === "contributed" && a.id === disclosureId));
}

/**
 * Attest a release as a holder of the object's epoch — after asking the ledger whether the release stands now — and
 * contribute only once the disclosure is RELEASED (ERC-8525 0.2.0): by the attestation that completes the quorum, or by
 * a later call of a holder that attested before. A refusal (not releasable, not a holder) sends nothing.
 */
export async function attestRelease(ctx: ConfidentialContext, disclosureId: string, o: { key?: string } = {}): Promise<AttestResult> {
  const k = ctx.k;
  const d = await k.fheif.disclosureOf(disclosureId);
  if (!d) throw new Error(`disclosure ${disclosureId.slice(0, 10)}… is unknown`);
  const epoch = await k.fheif.epochOf(d.request.keyContextId, d.request.keyEpoch);
  const quorum = epoch?.releaseQuorum ?? 0;
  const base = { disclosureId, attestations: d.attestations, quorum, status: d.statusName, release: null, txHash: null };
  if (!(await k.fheif.isHolder(d.request.keyContextId, d.request.keyEpoch, ctx.account))) return { ...base, phase: "not-a-holder", reason: `${ctx.account} holds nothing of epoch ${d.request.keyEpoch} of key context ${d.request.keyContextId.slice(0, 10)}…` };
  if (await k.fheif.hasAttested(disclosureId, ctx.account)) {
    // the holder attested before: it contributes now if the disclosure has been RELEASED since and it has not contributed yet
    if (d.statusName === "RELEASED" && !contributedBefore(ctx, disclosureId)) {
      const release = await contribute(ctx, disclosureId, d);
      ctx.log(`  confidential: release of ${disclosureId.slice(0, 10)}… is RELEASED (${d.attestations}/${quorum}); this holder, which attested before, contributes now`);
      if (ctx.store) recordAct(ctx.store, { kind: "contributed", id: disclosureId, at: Math.floor(Date.now() / 1000), detail: { attestations: d.attestations, status: d.statusName }, txHash: null });
      return { ...base, phase: "contributed", reason: null, release };
    }
    return { ...base, phase: "already", reason: d.statusName === "RELEASED" ? "this holder attested and contributed before" : `this holder attested before; the disclosure is ${d.statusName}: a holder contributes only once it is RELEASED` };
  }
  const now = await k.fheif.isReleasable(disclosureId);
  if (!now.releasable || d.statusName !== "AUTHORIZED") {
    const reason = d.statusName !== "AUTHORIZED" ? `the disclosure is ${d.statusName}` : `the release does not stand now (${now.reasonName})`;
    ctx.log(`  confidential: release of ${disclosureId.slice(0, 10)}… not attested: ${reason}; nothing sent`);
    if (ctx.store) recordAct(ctx.store, { kind: "refused", id: disclosureId, at: Math.floor(Date.now() / 1000), detail: { reason }, txHash: null });
    return { ...base, phase: "refused", reason };
  }
  const r = await ctx.execute(o.key ?? `fheif:${disclosureId}:attest`, k.fheif.ledgerAddress, k.fheif.encodeAttestRelease(disclosureId));
  const after = await k.fheif.disclosureOf(disclosureId);
  // ERC-8525 0.2.0: the contribution waits for RELEASED; until 0.1.x a holder contributed after its own attestation
  const released = after?.statusName === "RELEASED";
  const release = released && after ? await contribute(ctx, disclosureId, after) : null;
  ctx.log(`  confidential: release of ${disclosureId.slice(0, 10)}… attested (${after?.attestations ?? "?"}/${quorum}${released ? ", released: this holder contributes" : ": nothing contributed until the disclosure is RELEASED"}); the release was checked again first`);
  if (ctx.store) recordAct(ctx.store, { kind: "attested", id: disclosureId, at: Math.floor(Date.now() / 1000), detail: { attestations: after?.attestations ?? null, status: after?.statusName ?? null }, txHash: r.txHash });
  if (released && ctx.store) recordAct(ctx.store, { kind: "contributed", id: disclosureId, at: Math.floor(Date.now() / 1000), detail: { attestations: after?.attestations ?? null, status: after?.statusName ?? null }, txHash: null });
  return { disclosureId, phase: released ? "released" : "attested", reason: null, attestations: after?.attestations ?? d.attestations + 1, quorum, status: after?.statusName ?? "?", release, txHash: r.txHash };
}

/** The node's context for its own account (the operator through `execute`). */
export function nodeConfidentialContext(node: Node, log: (line: string) => void = () => {}): ConfidentialContext {
  return {
    k: node.kernel,
    account: node.body.address,
    execute: (key, target, data) => node.body.execute(key, target, data, { by: "operator" }),
    keep: (dir, id, doc) => keepConfidential(node, dir, id, doc),
    own: (dir, id) => readConfidential(node, dir, id),
    store: node.store,
    fromBlock: node.config.confidential.fromBlock ?? undefined,
    log,
  };
}

export { nameOfIdentifier };
