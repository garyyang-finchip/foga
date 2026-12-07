import { readFileSync } from "node:fs";
import { getAddress } from "ethers";
import { z } from "zod";
import type { Journal } from "../core/atb-resolve.js";
import { REVIEW_CONCLUSION } from "../core/atb-resolve.js";
import { mergeScope, operatorScope, ownerExecuteScope } from "../genesis/operator-scope.js";
import { LEDGER_FILES, closePlan, closesOf, duePeriod, keepCloseDocument, latestCloseReference, ledgerUrl, openInput, openPlan, recordClose, recordStream, reviewInput, reviewPlan, streamFact, type OpenPlan } from "../node/ledger.js";
import { ok, refused, safetyGate, type Gate } from "../node/policy.js";
import { derivedJobId, zJobId } from "./common.js";
import { missingOf, oneKey } from "./meditation.js";
import type { ActCapability, ActStep, ReadCapability } from "./types.js";

/**
 * ERC-8548 as capabilities (docs/ledger.md). The status is a public read: the cell's stream, its closes and what the next
 * one is waiting for, the journal's locator, how the latest close is cited. Opening the stream is the owner's act through
 * the account (the account is the issuer, as the unit's Definition Controller); each close is the operator's act through
 * the account once its period ended; a review of another cell's close is recorded by the operator through the account.
 */
const CONCLUSION_NAME = Object.fromEntries(Object.entries(REVIEW_CONCLUSION).map(([k, v]) => [v, k])) as Record<number, string>;

export const ledger_status: ReadCapability = {
  name: "ledger_status",
  title: "The cell's books (ERC-8548)",
  description: "The cell's Self stream (its id, unit and version, the policy, the period length, when it opened), every close the operator made (period, close hash, postings, what the reconciliation left unexplained), the period the next close waits for, the journal the node publishes for anyone to recompute the closes, and the latest close as a report cites it (chain, registry, unit, stream, period, policy, revision).",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8548],
  input: z.object({}),
  output: z
    .object({
      available: z.boolean(),
      meaning: z.string(),
      stream: z.object({ streamId: z.string(), registry: z.string(), issuer: z.string(), unitId: z.string(), unitVersion: z.number(), policyId: z.string(), openedFrom: z.number(), periodSeconds: z.number(), periodsClosed: z.number() }).nullable(),
      closes: z.array(z.object({ period: z.number(), closeHash: z.string(), postings: z.number(), gapWei: z.string(), closeURI: z.string(), txHash: z.string().nullable() })),
      due: z.object({ period: z.number(), endedAt: z.number() }).nullable(),
      next: z.object({ period: z.number(), endsAt: z.number() }).nullable(),
      journal: z.string().nullable(),
      reference: z.record(z.string(), z.unknown()).nullable(),
    })
    .passthrough(),
  async handler({ node }) {
    const meaning = "The account issues the cell's books as the Definition Controller of its ERC-8454 unit, under FOGA's content-addressed accounting policy (the chain's native currency, in wei). The operator closes each period through the account once it has ended; the journal is published with every close, so anyone can rebuild the close hash from it. A close says what the cell's records show, reconciled to the account's balance on chain — what the records do not explain is disclosed as a measurement gap — not that the cell is solvent.";
    const k = node.kernel;
    if (!k.books.available || !node.cell) return { available: false, meaning: k.books.available ? "the cell has not been born" : "this world has no ERC-8548 registry (foga cell extend --covenants 8548 adds it where the chain has it)", stream: null, closes: [], due: null, next: null, journal: null, reference: null };
    const s = streamFact(node);
    if (!s) return { available: true, meaning: `${meaning} The cell has no stream yet (foga cell extend --covenants 8548 opens it).`, stream: null, closes: [], due: null, next: null, journal: null, reference: null };
    const onchain = await k.books.stream(BigInt(s.streamId));
    const closes = closesOf(node).sort((a, b) => a.period - b.period);
    const now = await node.now();
    const due = duePeriod(node, now);
    const nextPeriod = (closes.length ? closes[closes.length - 1].period : 0) + 1;
    const nextEnd = s.openedFrom + nextPeriod * s.periodSeconds;
    return {
      available: true,
      meaning,
      stream: { streamId: s.streamId, registry: s.registry, issuer: getAddress(onchain.issuer), unitId: s.unit.unitId, unitVersion: s.unit.unitVersion, policyId: onchain.policyId, openedFrom: s.openedFrom, periodSeconds: s.periodSeconds, periodsClosed: onchain.periodCount },
      closes: closes.map((c) => ({ period: c.period, closeHash: c.closeHash, postings: c.postings, gapWei: c.gapWei, closeURI: c.closeURI.startsWith("data:") ? `data: (${c.closeURI.length} bytes)` : c.closeURI, txHash: c.txHash })),
      due: due ? { period: due, endedAt: s.openedFrom + due * s.periodSeconds } : null,
      next: due ? null : { period: nextPeriod, endsAt: nextEnd },
      journal: closes.length ? ledgerUrl(node, LEDGER_FILES.journal) ?? "kept by the node, not served (runtime.http.publicUrl is not set)" : null,
      reference: latestCloseReference(node),
    };
  },
};

interface OpeningFact {
  openedFrom: number;
  periodSeconds: number;
  unit: { unitRegistry: string; unitId: string; unitVersion: number; boundaryHash: string };
  descriptor: Record<string, unknown>;
  authorization: Record<string, unknown>;
}

export const ledger_open: ActCapability = {
  name: "ledger_open",
  title: "Open the cell's books (ERC-8548)",
  description: "The owner opens the cell's Self stream through the account: bound to the latest version of the cell's ERC-8454 unit, whose Definition Controller the account is (so the registry verifies the reporting authorization on chain), under FOGA's accounting policy, periods of the configured length from now (ledger.periodSeconds, 30 days by default), commit-only (the journal is published with every close). The operator's `ledger` pairs (closePeriod, review) are opened first when missing. Refused when the stream is open already.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8548, 8454],
  input: z.object({ jobId: zJobId }),
  output: z.object({ streamId: z.string(), openedFrom: z.number(), periodSeconds: z.number(), unitId: z.string(), unitVersion: z.number(), descriptorURI: z.string(), scopeOpened: z.array(z.string()), txHashes: z.array(z.string()), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.books.available) throw new Error("this world has no ERC-8548 registry: foga cell extend --covenants 8548 adds it to the cell's world file when the chain has it");
    const cell = node.body;
    const gates: Gate[] = [];
    // the opening is fixed the first time it is planned: a resumed job sends what the first plan said
    const fixed = node.store.getFact<OpeningFact>("ledger.opening");
    let plan: OpenPlan;
    if (fixed && !streamFact(node)) plan = { refusal: null, unit: { unitRegistry: fixed.unit.unitRegistry, unitId: BigInt(fixed.unit.unitId), unitVersion: fixed.unit.unitVersion, boundaryHash: fixed.unit.boundaryHash }, openedFrom: fixed.openedFrom, periodSeconds: fixed.periodSeconds, descriptor: fixed.descriptor, authorization: fixed.authorization, input: null };
    else plan = await openPlan(node);
    if (plan.refusal) gates.push(refused("policy", plan.refusal));
    const version = await node.accountVersion();
    if (version < 2) gates.push(refused("policy", `the account is a revision-${version} FogaCellAccount (no operator allow-list); migrate first`));
    // a one-key cell on an account before revision 3 is scope-checked as the operator even for the owner's own call through
    // `execute` — the opening of the stream among them — so the owner's pairs are opened with the operator's (3.0.1)
    const scope = oneKey(node) && version < 3 ? mergeScope(operatorScope(k, ["ledger"]), ownerExecuteScope(k)) : operatorScope(k, ["ledger"]);
    const missing: number[] = version >= 2 ? await missingOf(node, scope) : [];
    if (!gates.some((g) => !g.ok)) gates.push(ok("policy", `open the stream on unit ${plan.unit!.unitId} v${plan.unit!.unitVersion} from ${new Date(plan.openedFrom * 1000).toISOString()}, periods of ${plan.periodSeconds} s${missing.length ? `; ${missing.length} allow-list pair(s) to open first (${missing.map((i) => scope.names[i]).join(", ")})` : ""}`));
    // 3.0.1: an attempt that failed before its opening was ever broadcast (refused by the account at the dry run, say) is
    // not the last word: the next attempt is a new job, derived from the failed one; an attempt whose opening went out
    // keeps its job, so nothing can open a second stream
    let derived = derivedJobId("ledger-open", { account: cell.address, unitId: node.config.identity.unitId ?? null });
    for (let i = 0; i < 16; i++) {
      const prior = node.store.getJob(derived);
      if (!prior || prior.status !== "failed" || prior.operations.some((o) => o.endsWith(":open"))) break;
      derived = derivedJobId("ledger-open", { account: cell.address, unitId: node.config.identity.unitId ?? null, after: derived });
    }
    const jobId = input.jobId ?? derived;
    let uris: { input: unknown[]; descriptorURI: string; authorizationURI: string } | null = null;
    if (!gates.some((g) => !g.ok)) {
      if (!fixed) node.store.setFact("ledger.opening", { openedFrom: plan.openedFrom, periodSeconds: plan.periodSeconds, unit: { unitRegistry: plan.unit!.unitRegistry, unitId: plan.unit!.unitId.toString(), unitVersion: plan.unit!.unitVersion, boundaryHash: plan.unit!.boundaryHash }, descriptor: plan.descriptor!, authorization: plan.authorization! } satisfies OpeningFact);
      uris = openInput(node, plan);
    }
    const steps: ActStep[] = [];
    if (missing.length) steps.push({ name: "scope", kind: "plain", by: "owner", route: "direct", build: () => ({ target: cell.address, value: 0n, data: cell.iface.encodeFunctionData("setOperatorAllowedBatch", [missing.map((i) => scope.targets[i]), missing.map((i) => scope.selectors[i]), true]), label: `setOperatorAllowedBatch(${missing.map((i) => scope.names[i]).join(", ")})` }) });
    if (uris) steps.push({ name: "open", kind: "plain", by: "owner", route: "execute", build: () => ({ target: k.books.registryAddress, value: 0n, data: k.books.encodeOpenStream(uris!.input), label: `openStream(unit ${plan.unit!.unitId} v${plan.unit!.unitVersion}, FOGA's policy)` }) });
    return {
      job: { id: jobId, kind: "admin", input: { ledgerOpen: cell.address, unitId: node.config.identity.unitId ?? null } },
      gates,
      valueWei: 0n,
      gasPerStep: 700_000n,
      steps: gates.some((g) => !g.ok) ? [] : steps,
      output: async (confirmed) => {
        const scopeOpened = missing.map((i) => scope.names[i]);
        const open = confirmed.find((c) => c.key.endsWith(":open"));
        if (!open) return { streamId: "0", openedFrom: plan.openedFrom, periodSeconds: plan.periodSeconds, unitId: plan.unit?.unitId.toString() ?? "", unitVersion: plan.unit?.unitVersion ?? 0, descriptorURI: uris?.descriptorURI ?? "", scopeOpened, txHashes: [], jobId };
        const fact = await recordStream(node, plan, uris!, open);
        if (missing.length) {
          const had = node.store.getFact<{ groups: string[]; entries: string[] }>("extend.scope");
          node.store.setFact("extend.scope", { groups: [...new Set([...(had?.groups ?? []), "ledger"])], entries: [...new Set([...(had?.entries ?? []), ...scopeOpened])] });
        }
        return { streamId: fact.streamId, openedFrom: fact.openedFrom, periodSeconds: fact.periodSeconds, unitId: fact.unit.unitId, unitVersion: fact.unit.unitVersion, descriptorURI: fact.descriptorURI, scopeOpened, txHashes: confirmed.map((c) => c.txHash), jobId };
      },
    };
  },
};

export const ledger_close: ActCapability = {
  name: "ledger_close",
  title: "Close a period of the cell's books (ERC-8548)",
  description: "The operator closes the first ended period that has no close yet, through the account: the postings from the cell's records (the balance carried in, the rewards that reached the account, the deposits, the sweeps and replenishments, the gas its keys paid), the cash account reconciled to the account's balance on chain at the period's end — a difference the records do not explain posted and disclosed as a measurement gap — resolved under FOGA's policy and checked against the registry's own close hash before anything is sent. The journal is published again with the new close. Refused before the period ends, or when a posting would break the ERC's rules.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8548],
  input: z.object({ period: z.coerce.number().int().min(1).optional().describe("the period to close (default: the first ended one without a close)"), jobId: zJobId }),
  output: z.object({ period: z.number(), closeHash: z.string(), postings: z.number(), gapWei: z.string(), closeURI: z.string(), journal: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.books.available) throw new Error("this world has no ERC-8548 registry");
    const cell = node.body;
    const s = streamFact(node);
    const gates: Gate[] = [];
    if (!s) gates.push(refused("policy", "the cell has no stream yet (foga cell extend --covenants 8548 opens it)"));
    const now = await node.now();
    const due = duePeriod(node, now);
    const closed = closesOf(node).map((c) => c.period);
    const next = (closed.length ? Math.max(...closed) : 0) + 1;
    const period = input.period ?? due ?? next;
    if (s && period !== next) gates.push(refused("policy", closed.includes(period) ? `period ${period} is closed already` : `periods close in order: period ${next} comes first`));
    const end = s ? s.openedFrom + period * s.periodSeconds : 0;
    if (s && end > now) gates.push(refused("policy", `period ${period} ends at ${new Date(end * 1000).toISOString()}; it is ${new Date(now * 1000).toISOString()} on chain`));
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "plain"));
    if (s && !(await cell.contract().operatorAllowed(k.books.registryAddress, k.books.closePeriodSelector))) gates.push(refused("wallet", "the operator's allow-list lacks 8548/ATBRegistry.closePeriod (foga cell owner scope_complete --groups ledger)"));
    const jobId = input.jobId ?? derivedJobId("ledger-close", { stream: s?.streamId ?? null, period });
    let plan: Awaited<ReturnType<typeof closePlan>> | null = null;
    let closeURI = "";
    if (!gates.some((g) => !g.ok)) {
      plan = await closePlan(node, period);
      if (plan.violations.length) gates.push(refused("input", `the journal would break the ERC's posting rules: ${JSON.stringify(plan.violations).slice(0, 400)}`));
      else {
        closeURI = keepCloseDocument(node, plan);
        const registryHash = await k.books.computeCloseHash(plan.close, closeURI);
        if (registryHash.toLowerCase() !== plan.close.closeHash.toLowerCase()) gates.push(refused("input", `the registry computes close hash ${registryHash} for this close; FOGA's resolver ${plan.close.closeHash}: nothing is sent`));
        else gates.push(ok("policy", `period ${period}: ${plan.close.tables.postingCount} postings, debit = credit = ${plan.close.tables.debitTotal} wei, close hash ${plan.close.closeHash.slice(0, 10)}…${plan.gapWei !== 0n ? `; ${plan.gapWei} wei the records do not explain (disclosed)` : "; reconciled"}`));
      }
    }
    return {
      job: { id: jobId, kind: "ledger", input: { close: s?.streamId ?? null, period } },
      gates,
      valueWei: 0n,
      gasPerStep: 900_000n,
      steps: plan && !gates.some((g) => !g.ok) ? [{ name: "close", kind: "plain", build: () => ({ target: k.books.registryAddress, value: 0n, data: k.books.encodeClosePeriod(plan!.close, closeURI), label: `closePeriod(stream ${s!.streamId}, period ${period})` }) }] : [],
      output: (confirmed) => {
        if (!plan) return { period, closeHash: "", postings: 0, gapWei: "0", closeURI: "", journal: "", txHash: "", jobId };
        if (!confirmed.length) return { period, closeHash: plan.close.closeHash, postings: plan.close.tables.postingCount, gapWei: plan.gapWei.toString(), closeURI, journal: "", txHash: "", jobId };
        const closeHash = k.books.closeHashFromReceipt(confirmed[0].receipt);
        const fact = recordClose(node, plan, closeURI, closeHash, confirmed[0]);
        return { period, closeHash, postings: fact.postings, gapWei: fact.gapWei, closeURI: fact.closeURI.startsWith("data:") ? `data: (${fact.closeURI.length} bytes)` : fact.closeURI, journal: fact.journalURI.startsWith("data:") ? "kept by the node, not served" : fact.journalURI, txHash: confirmed[0].txHash, jobId };
      },
    };
  },
};

/** A journal from a URL the operator names (http or https) or a file on this machine. */
async function loadJournal(ref: string): Promise<Journal> {
  if (/^https?:\/\//.test(ref)) {
    const res = await fetch(ref, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`${ref} answered ${res.status}`);
    return (await res.json()) as Journal;
  }
  if (ref.startsWith("data:")) {
    const body = ref.slice(ref.indexOf(",") + 1);
    return JSON.parse(ref.includes(";base64,") ? Buffer.from(body, "base64").toString("utf8") : decodeURIComponent(body)) as Journal;
  }
  return JSON.parse(readFileSync(ref, "utf8")) as Journal;
}

export const ledger_review: ActCapability = {
  name: "ledger_review",
  title: "Review another cell's close by recomputation (ERC-8548)",
  description: "The operator replays another cell's published journal under FOGA's policy, in that stream's own context, rebuilds the close of the period named and compares it with the close the registry keeps; the conclusion (consistent or inconsistent) is recorded through the account as a Recomputation review, the report kept where the node serves it. Refused when the stream is not kept under FOGA's policy, the period has no close, or the journal breaks the ERC's rules.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8548],
  input: z.object({ journal: z.string().min(1).describe("the published journal: an http(s) URL, a data: URI or a file"), period: z.coerce.number().int().min(1), jobId: zJobId }),
  output: z.object({ streamId: z.string(), period: z.number(), closeHash: z.string(), recomputed: z.string().nullable(), conclusion: z.string(), reviewId: z.string(), report: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.books.available) throw new Error("this world has no ERC-8548 registry");
    const cell = node.body;
    const gates: Gate[] = [];
    let journal: Journal | null = null;
    try {
      journal = await loadJournal(input.journal);
    } catch (e) {
      gates.push(refused("input", `the journal could not be read: ${(e as Error).message}`));
    }
    const plan = journal ? await reviewPlan(node, { journal, journalURI: input.journal, period: input.period }) : null;
    if (plan?.refusal) gates.push(refused("input", plan.refusal));
    const sel = k.books.registry().interface.getFunction("review")!.selector;
    if (!(await cell.contract().operatorAllowed(k.books.registryAddress, sel))) gates.push(refused("wallet", "the operator's allow-list lacks 8548/ATBRegistry.review (foga cell owner scope_complete --groups ledger)"));
    if (plan && !gates.some((g) => !g.ok)) gates.push(ok("policy", `stream ${plan.streamId}, period ${plan.period}: recomputed ${plan.recomputed?.slice(0, 10)}…, the registry keeps ${plan.onchainCloseHash.slice(0, 10)}… — ${String(plan.report!.conclusion)}`));
    const jobId = input.jobId ?? derivedJobId("ledger-review", { close: plan?.onchainCloseHash ?? null, reviewer: cell.address });
    const rv = plan?.report && !gates.some((g) => !g.ok) ? reviewInput(node, plan.report) : null;
    return {
      job: { id: jobId, kind: "ledger", input: { review: plan?.onchainCloseHash ?? null } },
      gates,
      valueWei: 0n,
      gasPerStep: 500_000n,
      steps: rv ? [{ name: "review", kind: "plain", build: () => ({ target: k.books.registryAddress, value: 0n, data: k.books.encodeReview(rv.input), label: `review(${plan!.onchainCloseHash.slice(0, 10)}…, recomputation, ${String(plan!.report!.conclusion)})` }) }] : [],
      output: (confirmed) => {
        const conclusion = plan?.report ? String(plan.report.conclusion) : "unable-to-conclude";
        const reviewId = confirmed[0] ? k.books.reviewIdFromReceipt(confirmed[0].receipt) : "0x" + "00".repeat(32);
        return { streamId: plan?.streamId.toString() ?? "0", period: input.period, closeHash: plan?.onchainCloseHash ?? "", recomputed: plan?.recomputed ?? null, conclusion: CONCLUSION_NAME[REVIEW_CONCLUSION[conclusion as keyof typeof REVIEW_CONCLUSION]] ?? conclusion, reviewId, report: rv?.uri.startsWith("data:") ? "kept by the node, not served" : rv?.uri ?? "", txHash: confirmed[0]?.txHash ?? "", jobId };
      },
    };
  },
};

export const LEDGER_CAPABILITIES = [ledger_status, ledger_open, ledger_close, ledger_review];

/** The watcher's duty: close the first ended period when the node holds the operator's key and the books are kept automatically. */
export async function ledgerDue(node: import("../node/node.js").Node): Promise<number | null> {
  if (!node.kernel.books.available || !node.config.ledger.auto || !node.hasKey("operator") || !streamFact(node)) return null;
  return duePeriod(node, await node.now());
}
