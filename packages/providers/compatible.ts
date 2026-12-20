import { ProviderError, type Adapter, type Message } from "./types.ts";
const turns = (m: Message): unknown[] =>
  m.role === "tool"
    ? m.results.map((r) => ({
        role: "tool",
        tool_call_id: r.id,
        content: JSON.stringify(r.output),
      }))
    : [m.role === "assistant" && m.raw ? m.raw : { role: m.role, content: m.text }];
/** Chat Completions, as other vendors and gateways implement it. */
export const compatible: Adapter = {
  build: (e, r) => ({
    url: e.base!.replace(/\/+$/, "") + "/chat/completions",
    headers: { authorization: "Bearer " + e.key },
    body: {
      model: e.model,
      messages: [{ role: "system", content: r.system }, ...r.messages.flatMap(turns)],
      max_tokens: r.maxOutput,
      ...(r.tools
        ? {
            tools: r.tools.map((t) => ({
              type: "function",
              function: { ...t, parameters: t.parameters ?? { type: "object", properties: {} } },
            })),
            tool_choice: r.force ? "required" : "auto",
          }
        : {}),
      ...(r.schema
        ? {
            response_format: {
              type: "json_schema",
              json_schema: { name: "reply", schema: r.schema, strict: true },
            },
          }
        : {}),
      ...(r.onText ? { stream: true, stream_options: { include_usage: true } } : {}),
    },
  }),
  read(body) {
    const choice = body.choices[0],
      m = choice.message,
      cut = choice.finish_reason === "length";
    if (choice.finish_reason === "content_filter" || m.refusal)
      throw new ProviderError("refused");
    const u = body.usage;
    return {
      text: m.content ?? "",
      calls: cut
        ? []
        : (m.tool_calls ?? []).map((c: any) => ({
            id: c.id,
            name: c.function.name,
            args: JSON.parse(c.function.arguments || "{}"),
          })),
      raw: m,
      usage:
        Number.isFinite(u?.prompt_tokens) && Number.isFinite(u?.completion_tokens)
          ? { input: u.prompt_tokens, output: u.completion_tokens }
          : undefined,
      cut,
    };
  },
  async collect(events, onText) {
    const message: any = { role: "assistant", content: "" };
    let finish_reason: string | undefined, usage: unknown;
    for await (const e of events) {
      if (e.error) throw new ProviderError("unavailable");
      usage = e.usage ?? usage;
      const c = e.choices?.[0];
      finish_reason = c?.finish_reason ?? finish_reason;
      if (c?.delta?.content) {
        message.content += c.delta.content;
        onText(c.delta.content);
      }
      for (const d of c?.delta?.tool_calls ?? []) {
        const call = ((message.tool_calls ??= [])[d.index] ??= {
          id: d.id,
          type: "function",
          function: { name: "", arguments: "" },
        });
        call.function.name += d.function?.name ?? "";
        call.function.arguments += d.function?.arguments ?? "";
      }
    }
    if (!finish_reason) throw new ProviderError("unavailable");
    return { choices: [{ message, finish_reason }], usage };
  },
};
