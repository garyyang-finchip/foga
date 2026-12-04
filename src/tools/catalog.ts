import { z } from "zod";
import { jcs, sha256Hex } from "../core/canonical.js";
import { OperationConflict, type DecisionRecord, type JobRecord, type OpBinding } from "../kernel/store.js";
import { OperationAmbiguous, OperationPending, OperationReverted, type Confirmed } from "../kernel/tx.js";
import { budgetGate, firstRefusal, type Gate } from "../node/policy.js";
import type { Node } from "../node/node.js";
import { ACTION_RANK, VISIBILITY_RANK, type ActCapability, type ActPlan, type ActStep, type Action, type Caller, type Capability, type Intent, type Mode, type Refusal, type Success, type ToolResult, type Visibility } from "./types.js";

/** A follow-up of a successful act (Catalog.afterSuccess). */
export type AfterAct = (node: Node, caller: Caller, catalog: Catalog) => Promise<void>;

/** Gas reserved per step against the fee budget until the operation settles and its real cost replaces it. */
export const FEE_RESERVE_GAS = 300_000n;

export interface InvokeOptions {
  mode?: Mode;
  /** The model behind a proposal (the runner): recorded by hash, never by text. */
  model?: { provider: string; model: string; promptHash: string; responseHash: string };
}

/** What `list` tells a caller about a capability it may use. */
export interface CapabilitySummary {
  name: string;
  title: string;
  description: string;
  action: Action;
  visibility: Visibility;
  principal: string;
  ercs: number[];
  /** The highest mode this caller may use: null for read capabilities and for capabilities the caller may not use at all. */
  modes: Mode[];
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

/**
 * The capability catalog and the one place authorization happens (design memo, Phase 3, section 3). `invoke` runs
 * the three checks for every act — call permission (who may use what, at which level), business authorization (the
 * policy engine over the plan the capability made), wallet permission (the account's own scope, simulated before
 * the send and enforced again on chain) — and writes a decision record for every attempt. Reads pass the
 * permission check alone and leave no record. The entrances (CLI, MCP, HTTP, A2A) call this and nothing else.
 */
export class Catalog {
  private readonly caps = new Map<string, Capability>();
  private readonly after = new Map<string, AfterAct[]>();

  register(cap: Capability): this {
    if (this.caps.has(cap.name)) throw new Error(`capability ${cap.name} registered twice`);
    this.caps.set(cap.name, cap);
    return this;
  }

  /**
   * Something to do once an act of one of `names` has succeeded (2.0.1: the ERC-8523 manifest committed again after an act
   * that changed what it describes, so the statements that depend on the change stop applying at once). A follow-up goes
   * through `invoke` like any act, with its own gates and records; its failure is journaled and never undoes the act.
   */
  afterSuccess(names: string[], fn: AfterAct): this {
    for (const n of names) this.after.set(n, [...(this.after.get(n) ?? []), fn]);
    return this;
  }

  get(name: string): Capability | undefined {
    return this.caps.get(name);
  }

  names(): string[] {
    return [...this.caps.keys()];
  }

  /** The capabilities a caller may use, with the modes its level allows. */
  list(caller: Caller): CapabilitySummary[] {
    const out: CapabilitySummary[] = [];
    for (const cap of this.caps.values()) {
      if (VISIBILITY_RANK[caller.visibility] < VISIBILITY_RANK[cap.visibility]) continue;
      const modes = modesFor(caller, cap);
      if (cap.action !== "read" && modes.length === 0) continue;
      out.push({
        name: cap.name,
        title: cap.title,
        description: cap.description,
        action: cap.action,
        visibility: cap.visibility,
        principal: cap.principal,
        ercs: cap.ercs,
        modes,
        inputSchema: z.toJSONSchema(cap.input, { target: "draft-2020-12", io: "input" }) as Record<string, unknown>,
        outputSchema: z.toJSONSchema(cap.output, { target: "draft-2020-12", io: "output" }) as Record<string, unknown>,
      });
    }
    return out;
  }

  /**
   * Every entrance's way in: MCP, HTTP, A2A and the runner's model all call this. A refusal's reason and an error's
   * message leave it with the node's endpoint named by scheme and host (2.1.4, Node.redact): the reasons are answered
   * to callers, kept in decision and job records and read back by models.
   */
  async invoke(node: Node, name: string, rawInput: unknown, caller: Caller, opts: InvokeOptions = {}): Promise<ToolResult> {
    try {
      const r = await this.decideAndAct(node, name, rawInput, caller, opts);
      if (!r.ok && typeof r.reason === "string") r.reason = node.redact(r.reason);
      return r;
    } catch (e) {
      throw redactedError(node, e);
    }
  }

  private async decideAndAct(node: Node, name: string, rawInput: unknown, caller: Caller, opts: InvokeOptions): Promise<ToolResult> {
    const cap = this.caps.get(name);
    if (!cap) return { ok: false, gate: "input", reason: `unknown capability ${name}` };
    const mode: Mode = opts.mode ?? "act";
    const inputHash = hashInput(rawInput);

    // the data scope first: a capability the caller may not see is as if it did not exist (a read leaves no record)
    if (VISIBILITY_RANK[caller.visibility] < VISIBILITY_RANK[cap.visibility]) {
      const reason = `${cap.name} is ${cap.visibility}-visible; this caller sees ${caller.visibility} data`;
      return cap.action === "read" ? { ok: false, gate: "permission", reason } : this.refuse(node, cap, caller, mode, inputHash, "permission", reason);
    }
    const parsed = cap.input.safeParse(rawInput ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
      return this.refuse(node, cap, caller, mode, inputHash, "input", issues);
    }
    const input = parsed.data;

    if (cap.action === "read") {
      if (ACTION_RANK[caller.level] < ACTION_RANK.read) return { ok: false, gate: "permission", reason: "no read permission" };
      const output = await cap.handler({ node, caller }, input);
      return { ok: true, output: cap.output.parse(output) };
    }

    // call permission: the mode decides the level needed (a build or a dry run needs build; the act itself needs act or admin)
    const needed: Action = mode === "act" ? cap.action : "build";
    if (ACTION_RANK[caller.level] < ACTION_RANK[needed]) {
      return this.refuse(node, cap, caller, mode, inputHash, "permission", `${cap.name} in mode ${mode} needs level ${needed}; this caller has ${caller.level}`);
    }
    if (mode === "act" && cap.signer && !node.hasKey(cap.signer)) {
      return this.refuse(node, cap, caller, mode, inputHash, "permission", `${cap.name} is the ${cap.signer}'s act and this process holds no ${cap.signer} key`);
    }
    const asInput = (input as { as?: string }).as;
    const as = mode === "build" && asInput ? asInput : node.cell?.address ?? asInput ?? "0x0000000000000000000000000000000000000000";

    let plan: ActPlan;
    try {
      plan = await cap.plan({ node, caller, mode, as }, input);
    } catch (e) {
      return this.refuse(node, cap, caller, mode, inputHash, "input", explain(e));
    }
    const jobId = plan.job.id;

    if (mode === "build") {
      const calls = plan.calls ?? (await buildAll(plan.steps));
      const decision = node.store.decide({ entrance: caller.entrance, caller: caller.id, capability: cap.name, mode, inputHash, verdict: "allowed", gate: "build", reason: `${calls.length} call(s) built for ${as}`, jobId, operationId: null, model: opts.model ?? null });
      return { ok: true, output: { as, calls: calls.map((c) => ({ to: c.target, value: c.value.toString(), data: c.data, label: c.label })) }, decisionId: decision.id, jobId };
    }

    // an act under a known job: the same job with the same input is answered from the store, never done twice;
    // a job is created only once every gate has passed, so a refusal leaves a decision record and nothing else
    let job: JobRecord | null = null;
    if (mode === "act" && !plan.job.ephemeral) {
      const existing = node.store.getJob(jobId);
      if (existing) {
        if (existing.inputHash !== inputHash) return this.refuse(node, cap, caller, mode, inputHash, "conflict", `job ${jobId} exists for another request (${existing.inputHash}); the same job id must carry the same request`, jobId);
        if (existing.status === "done") {
          const decision = node.store.decide({ entrance: caller.entrance, caller: caller.id, capability: cap.name, mode, inputHash, verdict: "allowed", gate: "idempotent", reason: `job ${jobId} is done; its result is returned, nothing is sent again`, jobId, operationId: existing.operations[0] ?? null, model: opts.model ?? null });
          return { ok: true, output: existing.result, decisionId: decision.id, jobId, operations: existing.operations };
        }
        if (existing.status === "failed" || existing.status === "cancelled") {
          return this.refuse(node, cap, caller, mode, inputHash, "execution", `job ${jobId} ${existing.status} before (${existing.error ?? "no reason recorded"}); the same job answers with that outcome. A new attempt is a new job (another idempotency key).`, jobId);
        }
        job = existing; // accepted or running: a run that stopped before finishing is continued (the kernel sends nothing twice)
      }
    }

    // the decision section runs one act at a time per node: the budget gate reads what earlier decisions reserved (a job's
    // planned value counts from its creation, before its operations exist), so concurrent callers cannot each pass a cap
    // that only one of them fits under
    const decided = await node.serialize(async (): Promise<ToolResult | { allowed: DecisionRecord; gates: Gate[]; job: JobRecord | null }> => {
      // business authorization: the capability's gates, then the budget (a cell's act only; an admin step is the owner's own transaction)
      const gates: Gate[] = [...plan.gates];
      if (cap.action === "act" && (plan.steps.length || plan.valueWei > 0n || plan.job.commitment)) {
        const fee = await feeReserve(node, plan.steps.length, plan.gasPerStep);
        gates.push(budgetGate(node.config, node.budgetUse(), { valueWei: plan.valueWei, feeReserveWei: fee, commitment: Boolean(plan.job.commitment) && !job }));
      }
      const refusal = firstRefusal(gates);
      if (refusal) return this.refuse(node, cap, caller, mode, inputHash, refusal.gate, refusal.reason, jobId);

      // wallet permission: the first step is simulated from its signer (the account's allow-list, gate and daily cap decide on chain as well).
      // A resumed job whose first operation was already broadcast is not simulated again: the chain may hold that very
      // transaction by now, and simulating it against the state it produced would refuse what has in fact been done;
      // the kernel resolves a sent operation from the chain before anything else is sent.
      const resuming = job !== null && plan.steps.length > 0 && ["sent", "confirmed"].includes(node.store.get(`job:${jobId}:${plan.steps[0].name}`)?.status ?? "");
      if (plan.steps.length && !resuming) {
        const first = plan.steps[0];
        const intent = await first.build([]);
        const route = routeOf(first);
        const from = node.config.identity[route.signer];
        const to = route.route === "execute" ? node.body.address : intent.target;
        const data = route.route === "execute" ? node.body.encodeExecute(intent.target, intent.value, intent.data) : intent.data;
        const value = route.route === "execute" ? 0n : intent.value;
        const revert = await node.wouldRevert(from, to, data, value);
        if (revert !== null) return this.refuse(node, cap, caller, mode, inputHash, "wallet", `${first.name} would revert: ${revert}`, jobId);
      }

      if (mode === "simulate") {
        const decision = node.store.decide({ entrance: caller.entrance, caller: caller.id, capability: cap.name, mode, inputHash, verdict: "allowed", gate: "all", reason: summarize(gates, plan.steps.length), jobId, operationId: null, model: opts.model ?? null });
        const output = await plan.output([], undefined);
        return { ok: true, output: cap.output.parse(output), decisionId: decision.id, jobId };
      }

      // the act: recorded as allowed before anything is sent; the job (with the value it will move) exists from here on
      const allowed = node.store.decide({ entrance: caller.entrance, caller: caller.id, capability: cap.name, mode, inputHash, verdict: "allowed", gate: "all", reason: summarize(gates, plan.steps.length), jobId, operationId: plan.steps.length ? `job:${jobId}:${plan.steps[0].name}` : null, model: opts.model ?? null });
      if (plan.job.ephemeral) return { allowed, gates, job: null };
      const created = job ?? node.store.createJob({ id: jobId, kind: plan.job.kind, caller: caller.id, cell: node.cell?.address, inputHash, input: plan.job.input, valueWei: plan.valueWei });
      node.store.updateJob(jobId, { status: "running" });
      return { allowed, gates, job: created };
    });
    if ("ok" in decided) return decided;
    const { allowed } = decided;
    if (plan.job.ephemeral) {
      const output = cap.output.parse(await plan.output([], plan.work ? await plan.work() : undefined));
      return { ok: true, output, decisionId: allowed.id, jobId };
    }
    job = decided.job!;
    const confirmed: Confirmed[] = [];
    const operations: string[] = [...job.operations];
    try {
      const work = plan.work ? await plan.work() : undefined;
      const fee = await feeReserve(node, 1, plan.gasPerStep);
      for (const step of plan.steps) {
        const intent = await step.build(confirmed);
        const key = `job:${jobId}:${step.name}`;
        const binding: OpBinding = { requestHash: inputHash, capability: cap.name, caller: caller.id, cell: node.cell?.address, valueWei: intent.value, feeCapWei: fee };
        const route = routeOf(step);
        let c: Confirmed;
        if (route.route === "execute") {
          c = await node.body.execute(key, intent.target, intent.data, { value: intent.value, by: route.signer === "owner" ? "owner" : "operator", binding });
        } else {
          c = await node.kernel.tx.send({ key, signer: node.signerOf(route.signer), kind: "direct", binding, build: () => ({ to: intent.target, data: intent.data, value: intent.value }) });
        }
        confirmed.push(c);
        if (!operations.includes(key)) operations.push(key);
        node.store.updateJob(jobId, { addOperation: key });
      }
      const output = cap.output.parse(await plan.output(confirmed, work));
      node.store.updateJob(jobId, { status: "done", result: output });
      for (const fn of this.after.get(cap.name) ?? []) {
        try {
          await fn(node, caller, this);
        } catch (e) {
          node.store.journal("after-act", { capability: cap.name, jobId, failed: node.redact(explain(e)) });
        }
      }
      return { ok: true, output, decisionId: allowed.id, jobId, operations };
    } catch (e) {
      const reason = node.redact(explain(e));
      if (e instanceof OperationPending) {
        // broadcast and not yet mined when the manager stopped waiting: nothing failed. The job stays running with the
        // operation `sent`; the same request (the same job id) resumes it, and the kernel resolves the operation from
        // the chain before anything else is sent. Recorded as an allowed decision at the `pending` gate.
        if (!operations.includes(e.key)) operations.push(e.key);
        node.store.updateJob(jobId, { status: "running", addOperation: e.key, error: null });
        const decision = node.store.decide({ entrance: caller.entrance, caller: caller.id, capability: cap.name, mode, inputHash, verdict: "allowed", gate: "pending", reason, jobId, operationId: e.key, model: opts.model ?? null });
        return { ok: false, gate: "pending", reason, decisionId: decision.id, jobId };
      }
      const operationId = e instanceof OperationReverted || e instanceof OperationAmbiguous ? (e as { key?: string; op?: { key: string } }).key ?? (e as { op?: { key: string } }).op?.key ?? null : operations.at(-1) ?? null;
      node.store.updateJob(jobId, { status: "failed", error: reason });
      const decision = node.store.decide({ entrance: caller.entrance, caller: caller.id, capability: cap.name, mode, inputHash, verdict: "refused", gate: "execution", reason, jobId, operationId, model: opts.model ?? null });
      return { ok: false, gate: "execution", reason, decisionId: decision.id, jobId };
    }
  }

  private refuse(node: Node, cap: Capability, caller: Caller, mode: Mode, inputHash: string, gate: string, refusedFor: string, jobId?: string): Refusal {
    const reason = node.redact(refusedFor);
    const decision: DecisionRecord = node.store.decide({ entrance: caller.entrance, caller: caller.id, capability: cap.name, mode, inputHash, verdict: "refused", gate, reason, jobId: jobId ?? null, operationId: null, model: null });
    return { ok: false, gate, reason, decisionId: decision.id, jobId };
  }
}

/**
 * The canonical hash of a request: the input without its idempotency key. `jobId` names the job and is not part of
 * what the job does, so a request first made under a derived id and then repeated naming that id is the same request
 * (idempotent), while the same id with another input is a conflict.
 */
export function hashInput(input: unknown): string {
  if (input && typeof input === "object" && !Array.isArray(input) && "jobId" in input) {
    const { jobId: _jobId, ...rest } = input as Record<string, unknown>;
    return sha256Hex(jcs(rest));
  }
  return sha256Hex(jcs(input ?? {}));
}

function modesFor(caller: Caller, cap: Capability): Mode[] {
  if (cap.action === "read") return [];
  const out: Mode[] = [];
  if (ACTION_RANK[caller.level] >= ACTION_RANK.build) out.push("simulate", "build");
  if (ACTION_RANK[caller.level] >= ACTION_RANK[cap.action]) out.push("act");
  return out;
}

function routeOf(step: ActStep): { route: "execute" | "direct"; signer: "operator" | "owner" | "guardian" } {
  return { route: step.route ?? "execute", signer: step.by ?? "operator" };
}

async function buildAll(steps: ActStep[]): Promise<Intent[]> {
  const out: Intent[] = [];
  for (const s of steps) {
    try {
      out.push(await s.build([]));
    } catch {
      break; // a later step that needs an earlier receipt cannot be built ahead
    }
  }
  return out;
}

async function feeReserve(node: Node, steps: number, gasPerStep: bigint = FEE_RESERVE_GAS): Promise<bigint> {
  if (!steps) return 0n;
  const fee = await node.world.provider.getFeeData();
  const price = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
  return BigInt(steps) * gasPerStep * price;
}

function summarize(gates: Gate[], steps: number): string {
  const names = [...new Set(gates.map((g) => g.gate))];
  return `all gates passed (${names.join(", ")}); ${steps} step(s)`;
}

/** The same error with the node's endpoint named by scheme and host in its message, short message and stack; a copy where the error will not be rewritten. */
function redactedError(node: Node, e: unknown): unknown {
  if (typeof e === "string") return node.redact(e);
  if (!(e instanceof Error)) return e;
  try {
    e.message = node.redact(e.message);
    const x = e as { shortMessage?: unknown };
    if (typeof x.shortMessage === "string") x.shortMessage = node.redact(x.shortMessage);
    if (typeof e.stack === "string") e.stack = node.redact(e.stack);
    return e;
  } catch {
    const copy = new Error(node.redact(e.message));
    copy.name = e.name;
    return copy;
  }
}

function explain(e: unknown): string {
  if (e instanceof OperationReverted || e instanceof OperationAmbiguous) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}

/** True when a result is a success (for callers that narrow). */
export function succeeded<O>(r: ToolResult<O>): r is Success<O> {
  return r.ok;
}
