import { checkEndpoint, plainSchema, postJson, reportedUsage, requestHeaders, type EndpointOptions } from "./endpoint.js";
import { ModelError, type ContentBlock, type ModelAdapter, type ProposeRequest, type ProposeResult } from "./types.js";

/**
 * A model at an endpoint that speaks the Messages format: `POST <endpoint>/v1/messages` with `model`, `max_tokens`,
 * `system`, `tools` (`input_schema`) and `messages` whose content is text, tool_use and tool_result blocks; the answer's
 * content in the same blocks, a `stop_reason`, and a `usage` report (`input_tokens`, `output_tokens`). Over plain
 * `fetch`, no SDK. The key goes in the header the cell configured (`Authorization: Bearer` by default); a version header
 * or any other header an endpoint asks for is one the cell configured too (`runtime.model.headers`), so nothing here
 * belongs to one endpoint. A thinking model's thinking blocks are kept in the turn as they came, signature included, and
 * sent back with it, as the format asks of a conversation that continues after a tool call.
 */
export const MESSAGES_PATH = "/v1/messages";

export class MessagesAdapter implements ModelAdapter {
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
      system: req.system,
      // a request without tools (the inference probe) carries no tools field at all
      ...(req.tools.length ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: plainSchema(t.inputSchema) })) } : {}),
      messages: req.messages.map((m) => ({ role: m.role, content: m.content.map(toWire) })),
    };
    const data = (await postJson(`${this.o.endpoint}${MESSAGES_PATH}`, requestHeaders(this.o), body, this.o)) as { content?: unknown; stop_reason?: string; usage?: { input_tokens?: number; output_tokens?: number } };
    if (!Array.isArray(data.content)) throw new ModelError("the model endpoint answered without a content array (is it a Messages-format endpoint?)");
    const content: ContentBlock[] = [];
    for (const raw of data.content as Record<string, unknown>[]) {
      if (raw.type === "text" && typeof raw.text === "string") content.push({ type: "text", text: raw.text });
      else if (raw.type === "tool_use" && typeof raw.id === "string" && typeof raw.name === "string") content.push({ type: "tool_use", id: raw.id, name: raw.name, input: (raw.input ?? {}) as Record<string, unknown> });
      else if (raw.type === "thinking" && typeof raw.thinking === "string") content.push({ type: "thinking", thinking: raw.thinking, ...(typeof raw.signature === "string" ? { signature: raw.signature } : {}) });
    }
    // the endpoint's own count, when it gave one: a missing or partial report is not reported (never read as zero), so the
    // meter releases the request instead of claiming a usage nobody stated (docs/inference.md)
    const usage = reportedUsage(data.usage?.input_tokens, data.usage?.output_tokens);
    return { content, stopReason: data.stop_reason ?? "end_turn", ...(usage ? { usage } : {}) };
  }
}

function toWire(b: ContentBlock): Record<string, unknown> {
  if (b.type === "tool_result") return { type: "tool_result", tool_use_id: b.tool_use_id, content: b.content, ...(b.is_error ? { is_error: true } : {}) };
  return b;
}
