import { z } from "zod";
import { ethOf } from "../core/economics.js";
import { economicsReport, recordReplenishment, replenishPlan, replenishStep } from "../node/economics.js";
import { ok, refused, type Gate } from "../node/policy.js";
import { completenessUrl } from "../node/completeness.js";
import { derivedJobId, zJobId, zUint } from "./common.js";
import type { ActCapability, ReadCapability } from "./types.js";

/**
 * The economics report and the replenishment path as capabilities (docs/economics.md). The report is a public read,
 * computed on every call from the cell's store, its configuration and the chain; the replenishment is the owner's act,
 * by the declared rules alone and from the cell's own income, every execution kept in the report.
 */
export const economics_report: ReadCapability = {
  name: "economics_report",
  title: "Economics report (three layers)",
  description: "The cell's economics over its window, in three layers kept apart: the known revenue and costs item by item (ERC-8414 rewards settled to the account, each counted once; the operator's gas, measured; the inference its ERC-8506 receipts record at the declared prices; the costs the owner declares), the coverage (what is in, what is zero and why, what is unknown — a cost not declared is never zero), and the conclusion (a full-cost surplus only with a complete cost basis; otherwise the known net cash flow and undetermined classes). Also the replenishment path and its executions.",
  action: "read",
  visibility: "public",
  principal: "none",
  ercs: [8523, 8506],
  input: z.object({}),
  output: z.object({ schema: z.string() }).passthrough(),
  async handler({ node }) {
    if (!node.cell) return { schema: "foga.economics/1", available: false, reason: "the cell has not been born" };
    const report = await economicsReport(node);
    return { ...report, documents: completenessUrl(node, "economics.json") };
  },
};

export const economics_replenish: ActCapability = {
  name: "economics_replenish",
  title: "Replenish from the cell's income (the declared path)",
  description: "The owner, as the cell's fiduciary, carries out the replenishment path the configuration declares (economics.replenishment), from the cell's own income in the window and by its rules alone: gas — the operator paid from the account when below its floor, up to its target, at most the day's maximum; inference — the owner reimbursed by the account for the supplier's bill, up to the priced receipts; hosting — the owner reimbursed for the declared hosting cost. Refused with the reason when nothing is due, when no path is declared, or when the cell has no income left: a top-up from the owner's own funds is support, not replenishment.",
  action: "admin",
  visibility: "operator",
  principal: "cell",
  signer: "owner",
  ercs: [8523],
  input: z.object({ resource: z.enum(["gas", "inference", "hosting"]).describe("what to replenish"), amountWei: zUint.optional().describe("at most this much (default: what the rule allows)"), jobId: zJobId }),
  output: z.object({ resource: z.string(), amountWei: z.string(), amount: z.string(), to: z.string(), route: z.string(), rule: z.string(), txHash: z.string(), jobId: z.string() }),
  async plan({ node }, input) {
    const plan = await replenishPlan(node, input.resource, input.amountWei !== undefined ? BigInt(input.amountWei) : undefined);
    const gates: Gate[] = [plan.refusal ? refused("policy", plan.refusal) : ok("policy", `${plan.resource}: ${ethOf(plan.amountWei)} ETH to ${plan.to}; ${plan.rule}`)];
    const jobId = input.jobId ?? derivedJobId("replenish", { resource: input.resource, amountWei: plan.amountWei.toString(), at: new Date().toISOString().slice(0, 13) });
    return {
      job: { id: jobId, kind: "replenish", input: { resource: input.resource, amountWei: plan.amountWei.toString() } },
      gates,
      valueWei: 0n,
      steps: plan.refusal ? [] : [replenishStep(node, plan)],
      output: (confirmed) => {
        const x = confirmed[0] ? recordReplenishment(node, plan, confirmed[0].txHash) : null;
        return { resource: plan.resource, amountWei: plan.amountWei.toString(), amount: ethOf(plan.amountWei), to: plan.to, route: plan.route, rule: plan.rule, txHash: x?.txHash ?? "", jobId };
      },
    };
  },
};

export const ECONOMICS_CAPABILITIES = [economics_report, economics_replenish];
