import { ProviderError, type Adapter, type Message } from "./types.ts";
const turn = (m: Message) =>
  m.role === "user"
    ? { role: "user", content: [{ type: "text", text: m.text }] }
    : m.role === "assistant"
      ? { role: "assistant", content: m.raw ?? [{ type: "text", text: m.text }] }
      : {
          role: "user",
          content: m.results.map((r) => ({
            type: "tool_result",
            tool_use_id: r.id,
            content: JSON.stringify(r.output),
          })),
        };
export const anthropic: Adapter = {
  build: (e, r) => ({
    url: "https://api.anthropic.com/v1/messages",
    headers: { "x-api-key": e.key, "anthropic-version": "2026-10-21" },
    body: {
      model: e.model,
      max_tokens: r.maxOutput,
      system: r.system,
      messages: r.messages.map(turn),
      ...(r.tools
        ? {
            tools: r.tools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.parameters ?? { type: "object", properties: {} },
            })),
            tool_choice: { type: r.force ? "any" : "auto" },
          }
        : {}),
      ...(r.schema
        ? { output_config: { format: { type: "json_schema", schema: r.schema } } }
        : {}),
      ...(r.onText ? { stream: true } : {}),
    },
  }),
  read(body) {
    if (body.stop_reason === "refusal") throw new ProviderError("refused");
    const blocks: any[] = body.content;
    const u = body.usage;
    return {
      text: blocks.map((b) => (b.type === "text" ? b.text : "")).join(""),
      calls: blocks
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ id: b.id, name: b.name, args: b.input })),
      raw: blocks,
      usage: u && {
        input:
          (u.input_tokens ?? 0) +
          (u.cache_creation_input_tokens ?? 0) +
          (u.cache_read_input_tokens ?? 0),
        output: u.output_tokens ?? 0,
      },
      cut: body.stop_reason === "max_tokens",
    };
  },
  async collect(events, onText) {
    let body: any;
    const json: Record<number, string> = {};
    for await (const e of events) {
      if (e.type === "error") throw new ProviderError("unavailable");
      if (e.type === "message_start") body = e.message;
      if (e.type === "content_block_start") body.content[e.index] = e.content_block;
      if (e.type === "content_block_delta") {
        const block = body.content[e.index],
          d = e.delta;
        if (d.type === "text_delta") {
          block.text += d.text;
          onText(d.text);
        }
        if (d.type === "thinking_delta") block.thinking += d.thinking;
        if (d.type === "signature_delta") block.signature = d.signature;
        if (d.type === "input_json_delta")
          json[e.index] = (json[e.index] ?? "") + d.partial_json;
      }
      if (e.type === "message_delta") {
        Object.assign(body, e.delta);
        body.usage = { ...body.usage, ...e.usage };
      }
      if (e.type === "message_stop") {
        // A reply cut at its limit can hold half a call; `cut` reports it.
        for (const [i, text] of Object.entries(json))
          if (text && body.stop_reason !== "max_tokens")
            body.content[Number(i)].input = JSON.parse(text);
        return body;
      }
    }
    throw new ProviderError("unavailable");
  },
};
