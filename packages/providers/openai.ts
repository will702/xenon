import { ProviderError, type Adapter, type Message } from "./types.ts";
const items = (m: Message): unknown[] =>
  m.role === "tool"
    ? m.results.map((r) => ({
        type: "function_call_output",
        call_id: r.id,
        output: JSON.stringify(r.output),
      }))
    : m.role === "assistant" && m.raw
      ? (m.raw as unknown[])
      : [{ role: m.role, content: m.text }];
/** The Responses API. Newer OpenAI models call tools only here, not in Chat Completions. */
export const openai: Adapter = {
  build: (e, r) => ({
    url: "https://api.openai.com/v1/responses",
    headers: { authorization: "Bearer " + e.key },
    body: {
      model: e.model,
      instructions: r.system,
      input: r.messages.flatMap(items),
      max_output_tokens: r.maxOutput,
      store: false,
      ...(r.tools
        ? {
            tools: r.tools.map((t) => ({
              type: "function",
              name: t.name,
              description: t.description,
              parameters: t.parameters ?? { type: "object", properties: {} },
              strict: false,
            })),
            tool_choice: r.force ? "required" : "auto",
          }
        : {}),
      ...(r.schema
        ? {
            text: {
              format: { type: "json_schema", name: "reply", schema: r.schema, strict: true },
            },
          }
        : {}),
      ...(r.onText ? { stream: true } : {}),
    },
  }),
  read(body) {
    const why = body.incomplete_details?.reason;
    if (why === "content_filter") throw new ProviderError("refused");
    if (body.status === "failed") throw new ProviderError("unavailable");
    const cut = body.status === "incomplete",
      output: any[] = body.output,
      parts = output.flatMap((o) => (o.type === "message" ? o.content : []));
    if (parts.some((p) => p.type === "refusal")) throw new ProviderError("refused");
    return {
      text: parts.map((p) => (p.type === "output_text" ? p.text : "")).join(""),
      calls: cut
        ? []
        : output
            .filter((o) => o.type === "function_call")
            .map((o) => ({ id: o.call_id, name: o.name, args: JSON.parse(o.arguments || "{}") })),
      raw: output,
      usage: body.usage && {
        input: body.usage.input_tokens,
        output: body.usage.output_tokens,
      },
      cut,
    };
  },
  async collect(events, onText) {
    for await (const e of events) {
      if (e.type === "error") throw new ProviderError("unavailable");
      if (e.type === "response.output_text.delta") onText(e.delta);
      if (["response.completed", "response.incomplete", "response.failed"].includes(e.type))
        return e.response;
    }
    throw new ProviderError("unavailable");
  },
};
