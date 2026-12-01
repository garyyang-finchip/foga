import { checkEndpoint, plainSchema, postJson, reportedUsage, requestHeaders, type EndpointOptions } from "./endpoint.js";
import { ModelError, type ContentBlock, type ModelAdapter, type ProposeRequest, type ProposeResult } from "./types.js";

/**
 * A model at an endpoint that speaks the Chat Completions format: `POST <endpoint>/chat/completions` with `model`,
 * `max_tokens`, `messages` (system, user, assistant with `tool_calls`, and `tool` results) and `tools` (functions with
 * `parameters`); the answer in `choices[0].message` (`content`, `tool_calls`), a `finish_reason`, and a `usage` report
 * (`prompt_tokens`, `completion_tokens`). The key goes in the header the cell configured (`Authorization: Bearer` by
 * default), with any other header it configured. Over plain `fetch`, no SDK.
 *
 * The runner's conversation is kept in the block vocabulary of `types.ts`; this adapter translates it each way. A tool
 * result travels as a `tool` message right after the assistant turn that called it; a thinking block, which this
 * format has no place for, is not sent back; an argument string that is not JSON reaches the catalog as such, whose
 * input check then refuses it in words the model reads.
 */
export const CHAT_COMPLETIONS_PATH = "/chat/completions";

export class ChatCompletionsAdapter implements ModelAdapter {
  readonly provider = "endpoint" as const;
  readonly model: string;
  private readonly o: ReturnType<typeof checkEndpoint>;

  constructor(opts: EndpointOptions) {
    this.o = checkEndpoint(opts);
    this.model = this.o.model;
  }

  async propose(req: ProposeRequest): Promise<ProposeResult> {
    const body = {
      model: this.o.model,
      max_tokens: this.o.maxTokens,
      messages: [{ role: "system", content: req.system }, ...req.messages.flatMap(toWire)],
      // a request without tools (the inference probe) carries no tools field at all
      ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: plainSchema(t.inputSchema) } })) } : {}),
    };
    const data = (await postJson(`${this.o.endpoint}${CHAT_COMPLETIONS_PATH}`, requestHeaders(this.o), body, this.o)) as {
      choices?: { message?: { content?: unknown; tool_calls?: unknown }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const choice = Array.isArray(data.choices) ? data.choices[0] : undefined;
    if (!choice?.message) throw new ModelError("the model endpoint answered without choices[0].message (is it a Chat Completions-format endpoint?)");
    const content: ContentBlock[] = [];
    const text = textOf(choice.message.content);
    if (text) content.push({ type: "text", text });
    for (const call of Array.isArray(choice.message.tool_calls) ? (choice.message.tool_calls as Record<string, unknown>[]) : []) {
      const fn = call.function as { name?: unknown; arguments?: unknown } | undefined;
      if (typeof call.id !== "string" || typeof fn?.name !== "string") continue;
      content.push({ type: "tool_use", id: call.id, name: fn.name, input: argumentsOf(fn.arguments) });
    }
    const usage = reportedUsage(data.usage?.prompt_tokens, data.usage?.completion_tokens);
    return { content, stopReason: stopOf(choice.finish_reason, content), ...(usage ? { usage } : {}) };
  }
}

/** One message of the runner's conversation as the format's messages: tool results first (they answer the turn before), then text. */
function toWire(m: ProposeRequest["messages"][number]): Record<string, unknown>[] {
  const text = m.content.filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text").map((b) => b.text).join("\n");
  if (m.role === "assistant") {
    const calls = m.content.filter((b): b is Extract<ContentBlock, { type: "tool_use" }> => b.type === "tool_use").map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
    return [{ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) }];
  }
  const results = m.content.filter((b): b is Extract<ContentBlock, { type: "tool_result" }> => b.type === "tool_result").map((b) => ({ role: "tool", tool_call_id: b.tool_use_id, content: b.is_error ? `error: ${b.content}` : b.content }));
  return [...results, ...(text ? [{ role: "user", content: text }] : [])];
}

/** The answer's text: a string, or an array of text parts. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "")).join("");
  return "";
}

function argumentsOf(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string" || raw.trim() === "") return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { arguments: raw };
  } catch {
    return { arguments: raw };
  }
}

/** The format's finish reasons in the runner's terms: a tool call, the end of the turn, the output budget, a refusal. */
function stopOf(reason: string | undefined, content: ContentBlock[]): string {
  if (reason === "tool_calls" || reason === "function_call" || (!reason && content.some((b) => b.type === "tool_use"))) return "tool_use";
  if (reason === "length") return "max_tokens";
  if (reason === "content_filter") return "refusal";
  return "end_turn";
}
