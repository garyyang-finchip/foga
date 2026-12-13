import { ZeroAddress, getAddress } from "ethers";
import { z } from "zod";
import { statementView, type IncomeResult } from "../core/income.js";
import { applicableGroups, mergeScope, operatorScope, ownerExecuteScope } from "../genesis/operator-scope.js";
import { INCOME_MEANING, agentWalletDigest, cellAgentId, historyReadable, lastStatement, ownChain, provePayment, readFrom, recordNamed, recordWritten, writePlan, writtenChains } from "../node/income.js";
import { ROLE } from "../node/node.js";
import { ok, refused, safetyGate, type Gate } from "../node/policy.js";
import { derivedJobId, zAddress, zBool, zJobId, zUint } from "./common.js";
import { missingOf, oneKey } from "./meditation.js";
import type { ActCapability, ActStep, ReadCapability } from "./types.js";

/**
 * ERC-8458 as capabilities (3.2.0; docs/income.md). Three roles, enabled apart (as 3.2.0's review asked): the reader
 * (`income_read`, `income_prove`, public reads), the writer (`income_write`, the operator through the account, off until
 * the owner enables it and opens its pair), and the agent's owner (`income_name_writer`, `income_wallet`, the owner
 * through the account). `income_status` reports apart what the program supports, whether the world can carry
 * statements, and whether statements exist.
 */

const resultView = (r: IncomeResult) => ({
  status: r.status,
  writer: r.writer,
  asset: r.asset,
  value: r.value.toString(),
  through: r.status === "Sampled" || r.status === "Rebuilt" ? { block: r.throughBlock.toString(), log: r.throughLog, time: r.throughTime.toString() } : null,
  statements: r.statements ?? 0,
  error: r.error ?? null,
  last: r.last ? { feedbackIndex: r.last.feedbackIndex.toString(), feedbackHash: r.last.feedbackHash, seq: r.last.seq.toString(), root: r.last.root, owner: r.last.owner, payTo: r.last.payTo === ZeroAddress ? null : r.last.payTo, received: { count: r.last.count.toString(), amount: r.last.amount.toString() }, payers: r.last.payers.toString() } : null,
});

const STATUS_WORDS: Record<string, string> = {
  Rebuilt: "every statement rebuilt from the token's logs: the totals are checked",
  Sampled: "every reader rule checked with the anchors sampled: the totals are the writer's claim, not checked",
  NoData: "no statement from the writers read: no data, not no income",
  Failed: "the writer's chain fails a reader rule",
  AssetNotCounted: "the reader does not count this asset",
};

const zResult = z.object({ status: z.string(), writer: z.string(), asset: z.string(), value: z.string(), through: z.object({ block: z.string(), log: z.number().nullable(), time: z.string() }).nullable(), statements: z.number(), error: z.string().nullable(), last: z.record(z.string(), z.unknown()).nullable() });

export const income_status: ReadCapability = {
  name: "income_status",
  title: "The cell's income statements (ERC-8458)",
  description: "Three things apart: what this program supports (the roles, and which of them this cell has enabled), whether the world can carry statements (its ERC-8004 Reputation Registry, bound to its identity registry, an identity registry that refuses self-feedback, the optional verifier, and whether the endpoint serves the history a read needs), and whether statements exist (about this cell's agent, from the writer its owner names, and the chains this cell writes about others). Also the agent's wallet, where its payments are counted.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8458, 8004],
  input: z.object({}),
  output: z
    .object({
      meaning: z.string(),
      capability: z.object({ supported: z.boolean(), format: z.string(), roles: z.object({ writer: z.object({ enabled: z.boolean(), allowListed: z.boolean().nullable() }), reader: z.object({ enabled: z.boolean(), countedAssets: z.array(z.string()) }), owner: z.object({ actsThrough: z.string() }) }) }),
      world: z.object({ applicable: z.boolean(), reputation: z.boolean(), bound: z.boolean().nullable(), permissions: z.boolean().nullable(), verifier: z.boolean().nullable(), reasons: z.array(z.string()), history: z.object({ readable: z.boolean(), checkedBack: z.number(), detail: z.string() }).nullable() }),
      agent: z.object({ agentId: z.string(), owner: z.string().nullable(), wallet: z.string().nullable(), namedWriter: z.string().nullable() }).nullable(),
      statements: z.object({ about: zResult.nullable(), written: z.array(z.record(z.string(), z.unknown())) }),
    })
    .passthrough(),
  async handler({ node }) {
    const k = node.kernel;
    const cfg = node.config.income;
    const writerSel = k.income.available ? k.income.reputation().interface.getFunction("giveFeedback")!.selector : null;
    const allowListed = node.cell && writerSel ? await node.body.contract().operatorAllowed(k.income.reputationAddress, writerSel).catch(() => null) : null;
    const capability = { supported: true, format: "erc8004-income/v1", roles: { writer: { enabled: cfg.writer.enabled, allowListed }, reader: { enabled: cfg.reader.enabled, countedAssets: cfg.reader.assets.map((a) => getAddress(a)) }, owner: { actsThrough: "the account, which owns the cell's agent (income_name_writer, income_wallet)" } } };
    const appl = k.income.available || k.world.has("identity8004") ? await k.income.applicability() : { reputation: false, bound: null, permissions: null, verifier: null, applicable: false, reasons: ["the world has no ERC-8004 registries"] };
    const history = appl.applicable ? await historyReadable(node) : null;
    const world = { applicable: appl.applicable, reputation: appl.reputation, bound: appl.bound, permissions: appl.permissions, verifier: appl.verifier, reasons: appl.reasons, history };
    const agentId = cellAgentId(node);
    if (!appl.applicable || agentId === null || !node.cell) return { meaning: INCOME_MEANING, capability, world, agent: agentId === null ? null : { agentId: agentId.toString(), owner: null, wallet: null, namedWriter: null }, statements: { about: null, written: [] } };
    const head = BigInt(await node.world.provider.getBlockNumber());
    const [owner, wallet, named] = await Promise.all([k.income.identity().ownerOf(agentId).catch(() => null), k.income.identity().getAgentWallet(agentId).catch(() => null), k.income.namedWriter(agentId, head)]);
    const agent = { agentId: agentId.toString(), owner: owner ? getAddress(owner) : null, wallet: wallet && wallet !== ZeroAddress ? getAddress(wallet) : null, namedWriter: named === ZeroAddress ? null : named };
    // statements about the cell: the named writer's chain in its own asset, light (a status read; income_read rebuilds)
    let about: ReturnType<typeof resultView> | null = null;
    if (named !== ZeroAddress && cfg.reader.enabled) {
      const r = await k.income.read({ agentId, asset: ZeroAddress, full: false, fromBlock: readFrom(node), pin: head });
      const mine = r.results.find((x) => x.writer.toLowerCase() === named.toLowerCase());
      if (mine) about = resultView(mine);
    }
    const written = [];
    for (const w of writtenChains(node)) {
      const c = await ownChain(node, BigInt(w.agentId), head);
      const last = lastStatement(c);
      written.push({ agentId: w.agentId, asset: w.asset, since: w.since, statements: c.statements.filter(Boolean).length, lastSeq: last?.s.seq.toString() ?? null, through: last ? last.s.window.toBlock.toString() : null, value: last?.s.value.toString() ?? null });
    }
    return { meaning: INCOME_MEANING, capability, world, agent, statements: { about, written } };
  },
};

export const income_read: ReadCapability = {
  name: "income_read",
  title: "Read an agent's income in an asset (ERC-8458)",
  description: "An ERC-8004 agent's income in one ERC-20 asset as a reader reports it: from the writer the agent's owner names (incomeWriter: the preferred writer, not a certification) and, by default, from no other; when it names none, from the writers given or configured. Light (default): every reader rule, the anchors sampled — the totals are the writer's claim. Full: every statement rebuilt from the token's logs — the totals are checked. One chain's latest cumulative value, never a sum or a mean of several; a failed writer fails alone; no statement is no data, not no income; an asset the reader does not count is reported as such.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8458, 8004],
  input: z.object({
    agentId: zUint.describe("the ERC-8004 agent id (default: this cell's agent)").optional(),
    asset: zAddress.describe("the ERC-20 token counted"),
    full: zBool.default(false).describe("rebuild every statement from the token's logs"),
    writers: z.array(zAddress).optional().describe("writers to read when the agent names none"),
    everyWriter: zBool.default(false).describe("read every writer that gave the agent a `revenues` entry, besides the named one (bounded)"),
  }),
  output: z.object({ agentId: z.string(), asset: z.string(), at: z.string(), namedWriter: z.string().nullable(), writersRead: z.array(z.string()), income: zResult, meaning: z.string(), results: z.array(zResult) }).passthrough(),
  async handler({ node }, input) {
    const k = node.kernel;
    const cfg = node.config.income.reader;
    if (!cfg.enabled) throw new Error("this cell does not read income statements (income.reader.enabled is off)");
    if (!k.income.available) throw new Error("this world has no ERC-8004 Reputation Registry: ERC-8458 does not apply (foga income status)");
    const agentId = input.agentId !== undefined ? BigInt(input.agentId) : cellAgentId(node);
    if (agentId === null || agentId === undefined) throw new Error("name the agent (agentId): this cell has no agent id");
    const writers = (input.writers ?? cfg.writers).slice(0, cfg.maxWriters);
    const counted = cfg.assets.length ? cfg.assets : [input.asset];
    const r = await k.income.read({ agentId, asset: input.asset, full: input.full, writers, everyWriter: input.everyWriter, counted, fromBlock: readFrom(node) });
    const results = r.results.slice(0, cfg.maxWriters);
    return {
      agentId: agentId.toString(),
      asset: getAddress(input.asset),
      at: r.at.toString(),
      namedWriter: r.named === ZeroAddress ? null : r.named,
      writersRead: r.writersRead,
      income: resultView(r.income),
      meaning: `${STATUS_WORDS[r.income.status] ?? r.income.status}. ${r.named !== ZeroAddress ? `The agent's owner names ${r.named} (a preferred writer, not a certification); no other writer's chain counts by default.` : "The agent names no writer: the chains read are the reader's choice."} ${INCOME_MEANING}`,
      results: results.map(resultView),
    };
  },
};

export const income_prove: ReadCapability = {
  name: "income_prove",
  title: "Prove one payment against a statement's root (ERC-8458)",
  description: "The membership proof of one payment (a Transfer of the statement's asset into the agent's wallet, named by its transaction and log index) in a statement (named by its writer and feedback index): every leaf of the window rebuilt from the token's logs, the leaf found, its Merkle proof, and the verifier's answer — an eth_call to the world's IncomeStatementVerifier when it has one, the same rule computed here otherwise. Membership only: it says nothing about whether the root is right (a full read does), and nothing is recorded (the verifier's PaymentProven record is a transaction anyone may send).",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8458],
  input: z.object({ agentId: zUint, writer: zAddress, feedbackIndex: zUint, tx: z.string().regex(/^0x[0-9a-fA-F]{64}$/), log: z.coerce.number().int().min(0) }),
  output: z.object({ root: z.string(), leaf: z.record(z.string(), z.unknown()), index: z.number(), proof: z.array(z.string()), membership: z.object({ here: z.boolean(), verifier: z.boolean().nullable() }), statementRebuilt: z.boolean(), meaning: z.string() }).passthrough(),
  async handler({ node }, input) {
    const k = node.kernel;
    if (!k.income.available) throw new Error("this world has no ERC-8004 Reputation Registry: ERC-8458 does not apply");
    const p = await provePayment(node, { agentId: BigInt(input.agentId), writer: input.writer, feedbackIndex: BigInt(input.feedbackIndex), tx: input.tx, log: input.log });
    return {
      root: p.root,
      leaf: { payer: p.leaf.payer, amount: p.leaf.amount.toString(), paidAt: p.leaf.paidAt.toString(), block: p.leaf.block.toString(), tx: p.leaf.tx, log: p.leaf.log },
      index: p.index,
      proof: p.proof,
      membership: { here: p.local, verifier: p.onChain },
      statementRebuilt: p.rebuilt,
      payment: { ...p.payment, chainId: p.payment.chainId.toString(), agentId: p.payment.agentId.toString(), amount: p.payment.amount.toString(), paidAt: p.payment.paidAt.toString() },
      meaning: `A membership proof: the payment ${p.local ? "is" : "is not"} a leaf of the statement's root${p.onChain === null ? " (this world has no verifier: the rule was computed here)" : `; the world's verifier answers ${p.onChain}`}. ${p.rebuilt ? "The statement also rebuilds from the token's logs (its root is right)." : "The statement does NOT rebuild from the token's logs: its root is not the window's, whatever this proof says."} A proof says nothing about a root by itself.`,
    };
  },
};

export const income_write: ActCapability = {
  name: "income_write",
  title: "Write the next income statement about an agent (ERC-8458)",
  description: "The writer role: the operator posts, through the account, the cell's next statement about another agent in one ERC-20 asset — seq 1 from `since` when the cell has no chain about it, the next window otherwise, ending a margin of blocks before the head — built from the token's and the identity registry's logs, checked as a reader would check it (light and full) before anything is sent: a posted statement cannot be replaced. Refused while the writer role is off (income.writer.enabled), when the account owns or operates the agent (the Reputation Registry refuses such entries), when the cell's chain about the agent counts another asset, or when there is nothing new to write.",
  action: "act",
  visibility: "operator",
  principal: "cell",
  ercs: [8458, 8004],
  input: z.object({ agentId: zUint, asset: zAddress, since: zUint.optional().describe("seq 1 only: the block the chain starts counting from"), jobId: zJobId }),
  output: z.object({ agentId: z.string(), asset: z.string(), seq: z.string(), feedbackIndex: z.string(), feedbackHash: z.string(), window: z.record(z.string(), z.unknown()), received: z.object({ count: z.string(), amount: z.string() }), value: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.income.available) throw new Error("this world has no ERC-8004 Reputation Registry: ERC-8458 does not apply (foga income status)");
    const cell = node.body;
    const gates: Gate[] = [];
    if (!node.config.income.writer.enabled) gates.push(refused("policy", "the writer role is off (income.writer.enabled): the owner enables it in the configuration and opens its pair (foga cell owner scope_complete --groups income-writer)"));
    const sel = k.income.reputation().interface.getFunction("giveFeedback")!.selector;
    if (!(await cell.contract().operatorAllowed(k.income.reputationAddress, sel))) gates.push(refused("wallet", "the operator's allow-list lacks reputation8004.giveFeedback (foga cell owner scope_complete --groups income-writer)"));
    const [aidState, status] = await Promise.all([k.aid.stateName(cell.address), cell.status()]);
    gates.push(safetyGate(aidState, status, "plain"));
    let plan: Awaited<ReturnType<typeof writePlan>> | null = null;
    if (!gates.some((g) => !g.ok)) {
      plan = await writePlan(node, { agentId: BigInt(input.agentId), asset: input.asset, since: input.since !== undefined ? BigInt(input.since) : undefined });
      if (plan.refusal) gates.push(refused(plan.eligibility && !plan.eligibility.eligible ? "policy" : "input", plan.refusal));
      else {
        const s = plan.output!.statement;
        gates.push(ok("policy", `seq ${s.seq} about agent ${s.agentId}: blocks ${s.window.fromBlock}${s.window.fromLog ? `:${s.window.fromLog}` : ""} to ${s.window.toBlock}${s.window.toLog === null ? "" : `:${s.window.toLog}`}, ${s.count} payment(s), ${s.amount} received, value ${s.value}; ${plan.eligibility!.why}; the chain with it reads ${plan.check!.status}`));
      }
    }
    const out = plan?.output ?? null;
    const jobId = input.jobId ?? derivedJobId("income-write", { writer: cell.address, agentId: input.agentId.toString(), asset: getAddress(input.asset), seq: out?.statement.seq.toString() ?? null });
    return {
      job: { id: jobId, kind: "income", input: { agentId: input.agentId.toString(), asset: getAddress(input.asset), seq: out?.statement.seq.toString() ?? null } },
      gates,
      valueWei: 0n,
      gasPerStep: 400_000n,
      steps: out && !gates.some((g) => !g.ok) ? [{ name: "statement", kind: "plain", build: () => ({ target: k.income.reputationAddress, value: 0n, data: k.income.encodeStatement(out), label: `giveFeedback(agent ${out.statement.agentId}, revenues/x402.statement, seq ${out.statement.seq})` }) }] : [],
      output: (confirmed) => {
        if (!out) return { agentId: input.agentId.toString(), asset: getAddress(input.asset), seq: "0", feedbackIndex: "0", feedbackHash: "", window: {}, received: { count: "0", amount: "0" }, value: "0", txHash: "", jobId };
        const s = out.statement;
        const view = statementView(s);
        const index = confirmed[0] ? k.income.feedbackIndexFromReceipt(confirmed[0].receipt).toString() : "0";
        if (confirmed[0]) recordWritten(node, out, confirmed[0].txHash);
        return { agentId: s.agentId.toString(), asset: s.asset, seq: s.seq.toString(), feedbackIndex: index, feedbackHash: out.feedbackHash, window: view.window as Record<string, unknown>, received: { count: s.count.toString(), amount: s.amount.toString() }, value: s.value.toString(), txHash: confirmed[0]?.txHash ?? "", jobId };
      },
    };
  },
};

/** The owner's scope for its acts through `execute`: needed by a one-key cell, whose owner is the operator the account checks. */
async function ownerPairs(node: import("../node/node.js").Node): Promise<{ missing: number[]; scope: ReturnType<typeof ownerExecuteScope> }> {
  const k = node.kernel;
  const version = await node.accountVersion();
  if (!oneKey(node) || version < 2) return { missing: [], scope: { targets: [], selectors: [], names: [] } };
  const scope = mergeScope(operatorScope(k, applicableGroups(k, [])), ownerExecuteScope(k));
  const wanted = scope.names.map((n, i) => ({ n, i })).filter((x) => x.n.startsWith("identity8004."));
  const only = { targets: wanted.map((x) => scope.targets[x.i]), selectors: wanted.map((x) => scope.selectors[x.i]), names: wanted.map((x) => x.n) };
  return { missing: await missingOf(node, only), scope: only };
}

export const income_name_writer: ActCapability = {
  name: "income_name_writer",
  title: "Name the writer readers read first (ERC-8458)",
  description: "The agent's owner, through the account (which owns the cell's agent), names under the agent's `incomeWriter` metadata the writer whose statements readers read first — a preferred writer, not a certification or a guarantee: a reader checks its statements as any other's — or unsets the key (the zero address). Refused when the writer named holds a permission over the agent (its owner, an operator of its owner or its approved address): the Reputation Registry refuses that writer's entries and readers treat such a key as unset.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8458, 8004],
  input: z.object({ writer: zAddress.describe("the writer readers read first; the zero address unsets the key"), jobId: zJobId }),
  output: z.object({ agentId: z.string(), writer: z.string().nullable(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.income.available) throw new Error("this world has no ERC-8004 Reputation Registry: ERC-8458 does not apply (foga income status)");
    const cell = node.body;
    const gates: Gate[] = [];
    const agentId = cellAgentId(node);
    if (agentId === null) gates.push(refused("policy", "the cell has no agent id"));
    const writer = getAddress(input.writer);
    if (agentId !== null) {
      const owner = await k.income.identity().ownerOf(agentId).catch(() => null);
      if (!owner || getAddress(owner) !== getAddress(cell.address)) gates.push(refused("policy", `agent ${agentId} is owned by ${owner ?? "nobody"}, not by the cell's account: the account names the writer as the agent's owner`));
      else if (writer !== ZeroAddress) {
        const e = await k.income.writerEligibility(agentId, writer);
        if (!e.eligible) gates.push(refused("policy", `${e.why}; a reader treats a key that names such a writer as unset`));
        else gates.push(ok("policy", `name ${writer} as agent ${agentId}'s preferred writer (incomeWriter): readers read its statements first and check them as any other's`));
      } else gates.push(ok("policy", `unset agent ${agentId}'s incomeWriter: readers choose the writers they read`));
    }
    const pairs = await ownerPairs(node);
    const steps: ActStep[] = [];
    if (pairs.missing.length) steps.push({ name: "scope", kind: "plain", by: "owner", route: "direct", build: () => ({ target: cell.address, value: 0n, data: cell.iface.encodeFunctionData("setOperatorAllowedBatch", [pairs.missing.map((i) => pairs.scope.targets[i]), pairs.missing.map((i) => pairs.scope.selectors[i]), true]), label: `setOperatorAllowedBatch(${pairs.missing.map((i) => pairs.scope.names[i]).join(", ")})` }) });
    if (agentId !== null) steps.push({ name: "name", kind: "plain", by: "owner", route: "execute", build: () => ({ target: k.income.identityAddress, value: 0n, data: k.income.encodeNameWriter(agentId, writer), label: `setMetadata(agent ${agentId}, incomeWriter, ${writer})` }) });
    const jobId = input.jobId ?? derivedJobId("income-name-writer", { agentId: agentId?.toString() ?? null, writer });
    return {
      job: { id: jobId, kind: "admin", input: { agentId: agentId?.toString() ?? null, writer } },
      gates,
      valueWei: 0n,
      steps: gates.some((g) => !g.ok) ? [] : steps,
      output: (confirmed) => {
        const txHash = confirmed[confirmed.length - 1]?.txHash ?? "";
        if (agentId !== null && confirmed.some((c) => c.key.endsWith(":name"))) recordNamed(node, agentId, writer, txHash);
        return { agentId: agentId?.toString() ?? "", writer: writer === ZeroAddress ? null : writer, txHash, jobId };
      },
    };
  },
};

export const income_wallet: ActCapability = {
  name: "income_wallet",
  title: "Set the agent's wallet to the account (ERC-8458)",
  description: "The agent's owner sets, through the account, the cell's ERC-8004 agentWallet — the address where its payments are counted (a statement's payTo) — to the account itself, with the account's own ERC-1271 signature (the owner's key signs the registry's EIP-712 digest), or unsets it. An agent registered through its account starts with the account as its wallet; a transfer of the agent clears it (a cell that took its identity by succession has none until this is done).",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8458, 8004],
  input: z.object({ unset: zBool.default(false).describe("unset the wallet instead"), jobId: zJobId }),
  output: z.object({ agentId: z.string(), wallet: z.string().nullable(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const k = node.kernel;
    if (!k.world.has("identity8004")) throw new Error("this world has no ERC-8004 identity registry");
    const cell = node.body;
    const gates: Gate[] = [];
    const agentId = cellAgentId(node);
    if (agentId === null) gates.push(refused("policy", "the cell has no agent id"));
    let current: string | null = null;
    if (agentId !== null) {
      const owner = await k.income.identity().ownerOf(agentId).catch(() => null);
      current = await k.income.identity().getAgentWallet(agentId).catch(() => null);
      if (!owner || getAddress(owner) !== getAddress(cell.address)) gates.push(refused("policy", `agent ${agentId} is owned by ${owner ?? "nobody"}, not by the cell's account`));
      else if (input.unset && (!current || current === ZeroAddress)) gates.push(refused("policy", `agent ${agentId} has no wallet to unset`));
      else if (!input.unset && current && getAddress(current) === getAddress(cell.address)) gates.push(refused("policy", `agent ${agentId}'s wallet is the account already`));
      else gates.push(ok("policy", input.unset ? `unset agent ${agentId}'s wallet (${current}): no payment is counted for it until one is set` : `set agent ${agentId}'s wallet to the account ${cell.address} (now ${current && current !== ZeroAddress ? current : "none"}): payments to the account are counted from the next window`));
    }
    const pairs = await ownerPairs(node);
    const steps: ActStep[] = [];
    if (pairs.missing.length) steps.push({ name: "scope", kind: "plain", by: "owner", route: "direct", build: () => ({ target: cell.address, value: 0n, data: cell.iface.encodeFunctionData("setOperatorAllowedBatch", [pairs.missing.map((i) => pairs.scope.targets[i]), pairs.missing.map((i) => pairs.scope.selectors[i]), true]), label: `setOperatorAllowedBatch(${pairs.missing.map((i) => pairs.scope.names[i]).join(", ")})` }) });
    if (agentId !== null)
      steps.push({
        name: input.unset ? "unset" : "wallet",
        kind: "plain",
        by: "owner",
        route: "execute",
        build: async () => {
          if (input.unset) return { target: k.income.identityAddress, value: 0n, data: k.income.identity().interface.encodeFunctionData("unsetAgentWallet", [agentId]), label: `unsetAgentWallet(agent ${agentId})` };
          // signed when sent: the registry takes a deadline at most five minutes ahead
          const deadline = BigInt(await node.now()) + 240n;
          const digest = await agentWalletDigest(node, agentId, cell.address, cell.address, deadline);
          const signature = k.signer(ROLE.owner).signingKey.sign(digest).serialized;
          return { target: k.income.identityAddress, value: 0n, data: k.income.identity().interface.encodeFunctionData("setAgentWallet", [agentId, cell.address, deadline, signature]), label: `setAgentWallet(agent ${agentId}, the account, signed by the account through ERC-1271)` };
        },
      });
    const jobId = input.jobId ?? derivedJobId("income-wallet", { agentId: agentId?.toString() ?? null, unset: input.unset, current });
    return {
      job: { id: jobId, kind: "admin", input: { agentId: agentId?.toString() ?? null, unset: input.unset } },
      gates,
      valueWei: 0n,
      steps: gates.some((g) => !g.ok) ? [] : steps,
      output: (confirmed) => ({ agentId: agentId?.toString() ?? "", wallet: input.unset ? null : cell.address, txHash: confirmed[confirmed.length - 1]?.txHash ?? "", jobId }),
    };
  },
};

export const INCOME_CAPABILITIES = [income_status, income_read, income_prove, income_write, income_name_writer, income_wallet];

