import { randomBytes } from "node:crypto";
import { getAddress, hexlify } from "ethers";
import { z } from "zod";
import { COEV_ROLES, Derivation, Response, Severity, candidateEnvelope, feedbackEnvelope, materialHash, seedCommitment, type ParentRef } from "../core/coevolution.js";
import { FOGA_ACTIONS } from "../core/str.js";
import { COEV_FACTS, addRecord, coevolutionUrl, keepCoevolutionDocument, loadDocument, loadText, noteSession, recordsOf, responseEnvelope, seatGate, sessionsOf, type DraftFact } from "../node/coevolution.js";
import type { Node } from "../node/node.js";
import { ok, refused, safetyGate, type Gate } from "../node/policy.js";
import { derivedJobId, zJobId, zUint } from "./common.js";
import type { ActCapability, ActPlan, ReadCapability } from "./types.js";

/**
 * ERC-8537 as capabilities, a participant's side (docs/coevolution.md). The status is a public read: the sessions the cell
 * takes part in, its roles and commitment in each, what it recorded and where the material is. Every act is the operator's
 * through the account (the `coevolution` scope), each asked of the placement the session is bound to first (D9): a blind
 * draft committed under a salt (the draft and the salt stay in the store until the reveal) and revealed; a version with its
 * lineage; feedback on a version; the author's response to feedback on its own version. The material is published as a
 * document of the cell once it may be seen. A host's, reviewer's and selector's acts are not part of the node's catalog in 3.0.0.
 */
const zBytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "a bytes32");
const ZERO32 = "0x" + "00".repeat(32);
const placementInput = zBytes32.optional().describe("the placement the cell takes part under, when the session belongs to a recruited swarm's work (kept for the session: every later act is asked of it)");

/** What every act checks of the session first: it exists, it is open, the cell's roles; the account's safety; the seat (D9). */
async function sessionGates(node: Node, sessionId: bigint, action: string, placement: string | undefined, role: number | null): Promise<{ gates: Gate[]; session: Awaited<ReturnType<Node["kernel"]["coev"]["session"]>> | null; roles: number; now: number }> {
  const k = node.kernel;
  const cell = node.body;
  const gates: Gate[] = [];
  const session = await k.coev.session(sessionId).catch(() => null);
  const now = await node.now();
  if (!session || /^0x0+$/.test(session.host)) {
    gates.push(refused("input", `session ${sessionId} does not exist`));
    return { gates, session: null, roles: 0, now };
  }
  if (session.state !== "OPEN") gates.push(refused("policy", `session ${sessionId} is ${session.state}`));
  const roles = await k.coev.rolesOf(sessionId, cell.address);
  if (role !== null && (roles & role) === 0) gates.push(refused("policy", `the cell holds no ${Object.entries(COEV_ROLES).find(([, v]) => v === role)?.[0] ?? role} role in session ${sessionId} (its roles: ${roles})`));
  const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
  gates.push(safetyGate(aidState, status, "plain"));
  gates.push(await seatGate(node, sessionId.toString(), action, placement ?? null));
  return { gates, session, roles, now };
}

function envelopeOf(input: { material: string; title?: string; mediaType?: string }): Record<string, unknown> {
  return candidateEnvelope({ title: input.title, mediaType: input.mediaType ?? "text/markdown", body: loadText(input.material) });
}

export const coev_status: ReadCapability = {
  name: "coev_status",
  title: "The cell's coevolution sessions (ERC-8537)",
  description: "The sessions the cell takes part in (or the one named): the session's state, round and host, its minimum intake (null on a registry before 0.3.0), the cell's roles and its blind-round commitment, the placement the session is bound to and what it authorizes, and every record the cell made — commitments, seeds, versions, feedback, responses — with the material's hash and where it is served.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8537],
  input: z.object({ session: zUint.optional() }),
  output: z.object({ available: z.boolean(), meaning: z.string(), sessions: z.array(z.record(z.string(), z.unknown())) }).passthrough(),
  async handler({ node }, input) {
    const meaning = "The registry keeps who recorded what, when and with which material hash; the material itself is published by its authors. A blind draft is private until its reveal. A version is submitted for a task only when a standing selection for that purpose names it and its review closure is satisfied.";
    const k = node.kernel;
    if (!k.coev.available || !node.cell) return { available: false, meaning: k.coev.available ? "the cell has not been born" : "this world has no ERC-8537 registry (foga cell extend --covenants 8537 adds it where the chain has it)", sessions: [] };
    const known = sessionsOf(node);
    const ids = input.session ? [input.session] : Object.keys(known);
    const sessions: Record<string, unknown>[] = [];
    for (const id of ids) {
      const sid = BigInt(id);
      const s = await k.coev.session(sid).catch(() => null);
      if (!s) continue;
      const [roles, commitment] = await Promise.all([k.coev.rolesOf(sid, node.body.address), k.coev.commitmentOf(sid, node.body.address)]);
      const placementId = known[id]?.placementId ?? null;
      const seat = placementId ? Object.fromEntries(await Promise.all([FOGA_ACTIONS.candidate, FOGA_ACTIONS.feedback].map(async (a) => [a, await k.str.authorizedFor(placementId, a)] as const))) : null;
      sessions.push({ sessionId: id, state: s.state, round: s.round, host: s.host, objectiveVersion: s.objectiveVersion, blind: s.config.blindFirstRound ? { commitDeadline: s.config.commitDeadline, revealDeadline: s.config.revealDeadline } : null, minIntake: s.config.minIntake ?? null, roles: Object.entries(COEV_ROLES).filter(([n, v]) => n !== "ALL" && (roles & v) !== 0).map(([n]) => n), commitment: commitment.state, placementId, seat, records: recordsOf(node, id).map((r) => ({ ...r, uri: r.uri?.startsWith("data:") ? "kept by the node" : r.uri })) });
    }
    return { available: true, meaning, sessions };
  },
};

export const coev_commit: ActCapability = {
  name: "coev_commit",
  title: "Commit a blind draft (ERC-8537)",
  description: "In a session whose first round is blind, before its commit deadline: the operator commits through the account to a draft without showing it — keccak256(abi.encode(session, the account, the draft's material hash, a fresh salt)). The draft and the salt are kept in the store and served to no one until coev_reveal. Asked of the session's placement first (D9: the candidate action).",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8537],
  input: z.object({ session: zUint, material: z.string().min(1).describe("the draft: a file, or the text itself"), title: z.string().max(200).optional(), mediaType: z.string().max(100).optional(), placement: placementInput, jobId: zJobId }),
  output: z.object({ sessionId: z.string(), commitment: z.string(), contentHash: z.string(), revealFrom: z.number(), revealUntil: z.number(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.coev.available) throw new Error("this world has no ERC-8537 registry");
    const sid = BigInt(input.session);
    const account = getAddress(node.body.address);
    const { gates, session, now } = await sessionGates(node, sid, FOGA_ACTIONS.candidate, input.placement, COEV_ROLES.PROPOSE);
    if (session) {
      if (!session.config.blindFirstRound) gates.push(refused("policy", `session ${sid} has no blind first round: a version is proposed (coev_propose)`));
      else if (now > session.config.commitDeadline) gates.push(refused("policy", `the commit deadline passed at ${new Date(session.config.commitDeadline * 1000).toISOString()}`));
      const c = await k.coev.commitmentOf(sid, account);
      if (c.state !== "NONE") gates.push(refused("policy", `the cell's commitment in session ${sid} is ${c.state} already`));
    }
    const envelope = envelopeOf(input);
    const contentHash = materialHash(envelope);
    const had = node.store.getFact<DraftFact>(COEV_FACTS.draft(input.session));
    const salt = had && had.contentHash === contentHash ? had.salt : hexlify(randomBytes(32));
    const commitment = seedCommitment(sid, account, contentHash, salt);
    if (!gates.some((g) => !g.ok)) {
      node.store.setFact(COEV_FACTS.draft(input.session), { envelope, contentHash, salt, commitment } satisfies DraftFact);
      gates.push(ok("policy", `commit to a draft of ${contentHash.slice(0, 10)}… (salted; kept private until the reveal)`));
    }
    const jobId = input.jobId ?? derivedJobId("coev-commit", { session: input.session, account, commitment });
    return {
      job: { id: jobId, kind: "coevolution", input: { commit: input.session, commitment } },
      gates,
      valueWei: 0n,
      gasPerStep: 300_000n,
      steps: gates.some((g) => !g.ok) ? [] : [{ name: "commit", kind: "plain", build: () => ({ target: k.coev.address, value: 0n, data: k.coev.encodeCommitSeed(sid, commitment), label: `commitSeed(${sid}, ${commitment.slice(0, 10)}…)` }) }],
      output: (confirmed) => {
        if (confirmed[0] && session) {
          noteSession(node, input.session, session.config.charterHash, input.placement);
          addRecord(node, { sessionId: input.session, kind: "commitment", id: commitment, hash: commitment, uri: null, txHash: confirmed[0].txHash, at: new Date().toISOString() });
        }
        return { sessionId: input.session, commitment, contentHash, revealFrom: session?.config.commitDeadline ?? 0, revealUntil: session?.config.revealDeadline ?? 0, txHash: confirmed[0]?.txHash ?? "", jobId };
      },
    };
  },
};

export const coev_reveal: ActCapability = {
  name: "coev_reveal",
  title: "Reveal the blind draft (ERC-8537)",
  description: "After the commit deadline and before the reveal deadline: the operator reveals through the account the draft the cell committed to (its material hash and salt); the registry records it as the cell's seed, and the draft is published as a document of the cell from then on.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8537],
  input: z.object({ session: zUint, jobId: zJobId }),
  output: z.object({ sessionId: z.string(), candidateId: z.string(), contentHash: z.string(), material: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.coev.available) throw new Error("this world has no ERC-8537 registry");
    const sid = BigInt(input.session);
    const account = getAddress(node.body.address);
    const { gates, session, now } = await sessionGates(node, sid, FOGA_ACTIONS.candidate, undefined, null);
    const draft = node.store.getFact<DraftFact>(COEV_FACTS.draft(input.session));
    if (!draft) gates.push(refused("policy", `the cell holds no draft for session ${sid} (coev_commit first)`));
    if (session && draft) {
      const c = await k.coev.commitmentOf(sid, account);
      if (c.state !== "COMMITTED" || c.commitment.toLowerCase() !== draft.commitment.toLowerCase()) gates.push(refused("policy", `the registry holds the cell's commitment ${c.commitment.slice(0, 10)}… (${c.state}); the draft kept is ${draft.commitment.slice(0, 10)}…`));
      if (now < session.config.commitDeadline) gates.push(refused("policy", `the reveal opens at the commit deadline, ${new Date(session.config.commitDeadline * 1000).toISOString()}: the drafts stay private until then`));
      else if (now > session.config.revealDeadline) gates.push(refused("policy", `the reveal deadline passed at ${new Date(session.config.revealDeadline * 1000).toISOString()}: the commitment can only be forfeited`));
    }
    if (!gates.some((g) => !g.ok)) gates.push(ok("policy", `reveal the draft ${draft!.contentHash.slice(0, 10)}…`));
    const jobId = input.jobId ?? derivedJobId("coev-reveal", { session: input.session, account, commitment: draft?.commitment ?? null });
    return {
      job: { id: jobId, kind: "coevolution", input: { reveal: input.session } },
      gates,
      valueWei: 0n,
      gasPerStep: 400_000n,
      steps: gates.some((g) => !g.ok) ? [] : [{ name: "reveal", kind: "plain", build: () => ({ target: k.coev.address, value: 0n, data: k.coev.encodeRevealSeed(sid, draft!.contentHash, draft!.salt, ZERO32), label: `revealSeed(${sid}, ${draft!.contentHash.slice(0, 10)}…)` }) }],
      output: (confirmed) => {
        if (!confirmed[0] || !draft) return { sessionId: input.session, candidateId: "0", contentHash: draft?.contentHash ?? "", material: "", txHash: "", jobId };
        const candidateId = k.coev.candidateIdFromReceipt(confirmed[0].receipt).toString();
        const uri = keepCoevolutionDocument(node, `${input.session}/candidates/${candidateId}.json`, draft.envelope);
        addRecord(node, { sessionId: input.session, kind: "seed", id: candidateId, hash: draft.contentHash, uri, txHash: confirmed[0].txHash, at: new Date().toISOString() });
        return { sessionId: input.session, candidateId, contentHash: draft.contentHash, material: uri.startsWith("data:") ? "kept by the node" : uri, txHash: confirmed[0].txHash, jobId };
      },
    };
  },
};

const DERIVATIONS = { seed: Derivation.SEED, revision: Derivation.REVISION, recombination: Derivation.RECOMBINATION, import: Derivation.IMPORT } as const;
const idList = (s?: string): bigint[] => (s ? s.split(",").map((x) => x.trim()).filter(Boolean).map((x) => BigInt(x)) : []);

export const coev_propose: ActCapability = {
  name: "coev_propose",
  title: "Propose a version (ERC-8537)",
  description: "The operator submits a version through the account with its lineage: a revision of one version, a recombination of two or more distinct versions (each parent bound by its content hash), an import or a seed; the statements that influenced it (the feedback it answers), and a derivation note naming what each part came from (an element marked new names its origin and what prompted it). The material and the note are published as documents of the cell. Asked of the session's placement first (D9: the candidate action).",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8537],
  input: z.object({
    session: zUint,
    material: z.string().min(1).describe("the version: a file, or the text itself"),
    title: z.string().max(200).optional(),
    mediaType: z.string().max(100).optional(),
    derivation: z.enum(["revision", "recombination", "import", "seed"]).default("revision"),
    parents: z.string().optional().describe("the parent candidate ids, comma-separated"),
    influences: z.string().optional().describe("the statement ids that influenced it, comma-separated"),
    note: z.string().optional().describe("the derivation note: inline JSON, a URL, a data: URI or a file"),
    placement: placementInput,
    jobId: zJobId,
  }),
  output: z.object({ sessionId: z.string(), candidateId: z.string(), contentHash: z.string(), noteHash: z.string(), material: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.coev.available) throw new Error("this world has no ERC-8537 registry");
    const sid = BigInt(input.session);
    const { gates, session, roles } = await sessionGates(node, sid, FOGA_ACTIONS.candidate, input.placement, null);
    // a session open to proposals takes a version from anyone it lets in; otherwise the PROPOSE role is asked
    if (session && !session.config.openProposals && (roles & COEV_ROLES.PROPOSE) === 0) gates.push(refused("policy", `the cell holds no PROPOSE role in session ${sid} and its proposals are not open (its roles: ${roles})`));
    const parents = idList(input.parents);
    const influences = idList(input.influences);
    if (new Set(parents.map(String)).size !== parents.length) gates.push(refused("input", "a parent is named twice: each parent of a version is distinct"));
    const derivation = input.derivation as keyof typeof DERIVATIONS;
    const need = ({ revision: [1, 1], recombination: [2, 64], import: [0, 0], seed: [0, 0] } as const)[derivation];
    if (parents.length < need[0] || parents.length > need[1]) gates.push(refused("input", `a ${input.derivation} names ${need[0] === need[1] ? need[0] : `${need[0]} or more`} parent(s); ${parents.length} given`));
    const refs: ParentRef[] = [];
    for (const p of parents) {
      const c = await k.coev.candidate(p).catch(() => null);
      if (!c || c.sessionId === 0n) gates.push(refused("input", `candidate ${p} does not exist`));
      else refs.push({ sessionId: c.sessionId, candidateId: p, contentHash: c.contentHash });
    }
    let note: Record<string, unknown> | null = null;
    if (input.note) {
      try {
        note = (await loadDocument(input.note)) as Record<string, unknown>;
      } catch (e) {
        gates.push(refused("input", `the derivation note could not be read: ${(e as Error).message}`));
      }
    }
    const envelope = envelopeOf(input);
    const contentHash = materialHash(envelope);
    const noteHash = note ? materialHash(note) : ZERO32;
    if (!gates.some((g) => !g.ok)) gates.push(ok("policy", `${input.derivation} ${contentHash.slice(0, 10)}…${parents.length ? ` of ${parents.join(", ")}` : ""}${influences.length ? `, influenced by ${influences.join(", ")}` : ""}`));
    const jobId = input.jobId ?? derivedJobId("coev-propose", { session: input.session, contentHash, parents: parents.map(String) });
    return proposalPlan(node, { jobId, sid, session, gates, contentHash, noteHash, derivation: DERIVATIONS[derivation], refs, influences, envelope, note, placement: input.placement });
  },
};

function proposalPlan(node: Node, p: { jobId: string; sid: bigint; session: Awaited<ReturnType<Node["kernel"]["coev"]["session"]>> | null; gates: Gate[]; contentHash: string; noteHash: string; derivation: number; refs: ParentRef[]; influences: bigint[]; envelope: Record<string, unknown>; note: Record<string, unknown> | null; placement?: string }): ActPlan {
  const k = node.kernel;
  const sid = p.sid.toString();
  return {
    job: { id: p.jobId, kind: "coevolution", input: { propose: sid, contentHash: p.contentHash } },
    gates: p.gates,
    valueWei: 0n,
    gasPerStep: 600_000n,
    steps: p.gates.some((g) => !g.ok) ? [] : [{ name: "propose", kind: "plain", build: () => ({ target: k.coev.address, value: 0n, data: k.coev.encodeSubmitCandidate(p.sid, p.contentHash, p.noteHash, p.derivation, p.refs, p.influences), label: `submitCandidate(${sid}, ${p.contentHash.slice(0, 10)}…)` }) }],
    output: (confirmed) => {
      if (!confirmed[0]) return { sessionId: sid, candidateId: "0", contentHash: p.contentHash, noteHash: p.noteHash, material: "", txHash: "", jobId: p.jobId };
      const candidateId = k.coev.candidateIdFromReceipt(confirmed[0].receipt).toString();
      if (p.session) noteSession(node, sid, p.session.config.charterHash, p.placement);
      const uri = keepCoevolutionDocument(node, `${sid}/candidates/${candidateId}.json`, p.envelope);
      if (p.note) keepCoevolutionDocument(node, `${sid}/notes/${p.noteHash.toLowerCase()}.json`, p.note);
      addRecord(node, { sessionId: sid, kind: "candidate", id: candidateId, hash: p.contentHash, uri, txHash: confirmed[0].txHash, at: new Date().toISOString() });
      return { sessionId: sid, candidateId, contentHash: p.contentHash, noteHash: p.noteHash, material: uri.startsWith("data:") ? "kept by the node" : uri, txHash: confirmed[0].txHash, jobId: p.jobId };
    },
  };
}

const SEVERITIES = { material: Severity.MATERIAL, minor: Severity.MINOR, suggestion: Severity.SUGGESTION } as const;
const DISPOSITIONS = { adopted: Response.ADOPTED, partial: Response.PARTIAL, rejected: Response.REJECTED, deferred: Response.DEFERRED } as const;

export const coev_feedback: ActCapability = {
  name: "coev_feedback",
  title: "File feedback on a version (ERC-8537)",
  description: "The operator files feedback on a version through the account: its severity (material, minor, suggestion) and the claim, with where it applies and a proposed resolution; the registry keeps the claim's hash and a material objection stays open until a review closes it. The claim is published as a document of the cell. Asked of the session's placement first (D9: the feedback action).",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8537],
  input: z.object({ session: zUint, candidate: zUint, severity: z.enum(["material", "minor", "suggestion"]), claim: z.string().min(1).max(4000), locus: z.string().max(400).optional(), resolution: z.string().max(2000).optional(), placement: placementInput, jobId: zJobId }),
  output: z.object({ sessionId: z.string(), statementId: z.string(), claimHash: z.string(), material: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.coev.available) throw new Error("this world has no ERC-8537 registry");
    const sid = BigInt(input.session);
    const { gates, session } = await sessionGates(node, sid, FOGA_ACTIONS.feedback, input.placement, null);
    const c = await k.coev.candidate(BigInt(input.candidate)).catch(() => null);
    if (!c || c.sessionId !== sid) gates.push(refused("input", `candidate ${input.candidate} is not a version of session ${sid}`));
    const envelope = feedbackEnvelope({ claim: input.claim, locus: input.locus, proposedResolution: input.resolution });
    const claimHash = materialHash(envelope);
    if (!gates.some((g) => !g.ok)) gates.push(ok("policy", `${input.severity} feedback on candidate ${input.candidate}: ${claimHash.slice(0, 10)}…`));
    const jobId = input.jobId ?? derivedJobId("coev-feedback", { session: input.session, candidate: input.candidate, claimHash });
    return statementPlan(node, { jobId, sid, session, gates, kind: "feedback", hash: claimHash, envelope, placement: input.placement, data: () => k.coev.encodeFileFeedback(sid, BigInt(input.candidate), SEVERITIES[input.severity as keyof typeof SEVERITIES], claimHash, ZERO32), label: `fileFeedback(${sid}, ${input.candidate}, ${input.severity})` });
  },
};

export const coev_respond: ActCapability = {
  name: "coev_respond",
  title: "Answer feedback on the cell's version (ERC-8537)",
  description: "The author answers feedback on its own version through the account: adopted, partial, rejected or deferred, with the answer (FOGA's response envelope, published as a document of the cell). Refused for feedback on a version the cell did not author. Asked of the session's placement first (D9: the feedback action).",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8537],
  input: z.object({ session: zUint, feedback: zUint.describe("the feedback's statement id"), disposition: z.enum(["adopted", "partial", "rejected", "deferred"]), answer: z.string().min(1).max(4000), placement: placementInput, jobId: zJobId }),
  output: z.object({ sessionId: z.string(), statementId: z.string(), claimHash: z.string(), material: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.coev.available) throw new Error("this world has no ERC-8537 registry");
    const sid = BigInt(input.session);
    const { gates, session } = await sessionGates(node, sid, FOGA_ACTIONS.feedback, input.placement, null);
    const st = await k.coev.statement(BigInt(input.feedback)).catch(() => null);
    if (!st || st.sessionId !== sid || st.kind !== "FEEDBACK") gates.push(refused("input", `statement ${input.feedback} is not feedback in session ${sid}`));
    else {
      const c = await k.coev.candidate(st.candidateId);
      if (getAddress(c.author) !== getAddress(node.body.address)) gates.push(refused("policy", `the feedback is on candidate ${st.candidateId}, authored by ${c.author}: only its author answers it`));
    }
    const envelope = responseEnvelope({ answer: input.answer });
    const claimHash = materialHash(envelope);
    if (!gates.some((g) => !g.ok)) gates.push(ok("policy", `${input.disposition}: ${claimHash.slice(0, 10)}…`));
    const jobId = input.jobId ?? derivedJobId("coev-respond", { session: input.session, feedback: input.feedback, claimHash });
    return statementPlan(node, { jobId, sid, session, gates, kind: "response", hash: claimHash, envelope, placement: input.placement, data: () => k.coev.encodeRespond(sid, BigInt(input.feedback), DISPOSITIONS[input.disposition as keyof typeof DISPOSITIONS], claimHash, ZERO32), label: `respond(${sid}, ${input.feedback}, ${input.disposition})` });
  },
};

function statementPlan(node: Node, p: { jobId: string; sid: bigint; session: Awaited<ReturnType<Node["kernel"]["coev"]["session"]>> | null; gates: Gate[]; kind: "feedback" | "response"; hash: string; envelope: Record<string, unknown>; placement?: string; data: () => string; label: string }): ActPlan {
  const k = node.kernel;
  const sid = p.sid.toString();
  return {
    job: { id: p.jobId, kind: "coevolution", input: { [p.kind]: sid, hash: p.hash } },
    gates: p.gates,
    valueWei: 0n,
    gasPerStep: 400_000n,
    steps: p.gates.some((g) => !g.ok) ? [] : [{ name: p.kind, kind: "plain", build: () => ({ target: k.coev.address, value: 0n, data: p.data(), label: p.label }) }],
    output: (confirmed) => {
      if (!confirmed[0]) return { sessionId: sid, statementId: "0", claimHash: p.hash, material: "", txHash: "", jobId: p.jobId };
      const statementId = k.coev.statementIdFromReceipt(confirmed[0].receipt).toString();
      if (p.session) noteSession(node, sid, p.session.config.charterHash, p.placement);
      const uri = keepCoevolutionDocument(node, `${sid}/statements/${statementId}.json`, p.envelope);
      addRecord(node, { sessionId: sid, kind: p.kind, id: statementId, hash: p.hash, uri, txHash: confirmed[0].txHash, at: new Date().toISOString() });
      return { sessionId: sid, statementId, claimHash: p.hash, material: uri.startsWith("data:") ? "kept by the node" : uri, txHash: confirmed[0].txHash, jobId: p.jobId };
    },
  };
}

export const COEVOLUTION_CAPABILITIES = [coev_status, coev_commit, coev_reveal, coev_propose, coev_feedback, coev_respond];

export { coevolutionUrl };
