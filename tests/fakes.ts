import { vi } from "vitest";
import type { Provider } from "../packages/providers/index.ts";
export type Call = { name: string; args?: unknown };
export type Turn = Call[] | string;
const used = { input: 100, output: 20 };
let serial = 0;
/** One model turn in each provider's own format, as documented. */
export const bodies: Record<Provider, (turn: Turn) => object> = {
  anthropic: (turn) => ({
    role: "assistant",
    content:
      typeof turn === "string"
        ? [{ type: "text", text: turn }]
        : turn.map((c) => ({ type: "tool_use", id: "toolu_" + ++serial, name: c.name, input: c.args ?? {} })),
    stop_reason: typeof turn === "string" ? "end_turn" : "tool_use",
    usage: { input_tokens: 60, cache_read_input_tokens: 40, output_tokens: used.output },
  }),
  openai: (turn) => ({
    status: "completed",
    output: [
      { type: "reasoning", summary: [], encrypted_content: "opaque" },
      ...(typeof turn === "string"
        ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: turn }] }]
        : turn.map((c) => ({
            type: "function_call",
            call_id: "call_" + ++serial,
            name: c.name,
            arguments: JSON.stringify(c.args ?? {}),
          }))),
    ],
    usage: { input_tokens: used.input, output_tokens: used.output },
  }),
  gemini: (turn) => ({
    candidates: [
      {
        finishReason: "STOP",
        content: {
          role: "model",
          parts:
            typeof turn === "string"
              ? [{ text: turn }]
              : turn.map((c, i) => ({ functionCall: c, ...(i ? {} : { thoughtSignature: "signed" }) })),
        },
      },
    ],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 15, thoughtsTokenCount: 5 },
  }),
  compatible: (turn) => ({
    choices: [
      {
        finish_reason: typeof turn === "string" ? "stop" : "tool_calls",
        message:
          typeof turn === "string"
            ? { role: "assistant", content: turn }
            : {
                role: "assistant",
                content: null,
                tool_calls: turn.map((c) => ({
                  id: "call_" + ++serial,
                  type: "function",
                  function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
                })),
              },
      },
    ],
    usage: { prompt_tokens: used.input, completion_tokens: used.output },
  }),
};
const halves = (s: string) => [s.slice(0, s.length >> 1), s.slice(s.length >> 1)];
/** The same turn as the provider would stream it, with text and arguments split. */
export function events(provider: Provider, turn: Turn): object[] {
  const body = bodies[provider](turn) as any;
  if (provider === "anthropic")
    return [
      { type: "message_start", message: { ...body, content: [], stop_reason: null, usage: { ...body.usage, output_tokens: 1 } } },
      { type: "ping" },
      ...body.content.flatMap((b: any, index: number) => [
        {
          type: "content_block_start",
          index,
          content_block: b.type === "text" ? { type: "text", text: "" } : { ...b, input: {} },
        },
        ...halves(b.type === "text" ? b.text : JSON.stringify(b.input)).map((part) => ({
          type: "content_block_delta",
          index,
          delta:
            b.type === "text"
              ? { type: "text_delta", text: part }
              : { type: "input_json_delta", partial_json: part },
        })),
        { type: "content_block_stop", index },
      ]),
      { type: "message_delta", delta: { stop_reason: body.stop_reason }, usage: { output_tokens: used.output } },
      { type: "message_stop" },
    ];
  if (provider === "openai")
    return [
      { type: "response.created", response: {} },
      ...(typeof turn === "string"
        ? halves(turn).map((delta) => ({ type: "response.output_text.delta", delta }))
        : []),
      { type: "response.completed", response: body },
    ];
  if (provider === "gemini") {
    const { parts } = body.candidates[0].content;
    return [
      ...(typeof turn === "string" ? halves(turn).map((text) => ({ text })) : parts).map((p: object) => ({
        candidates: [{ content: { role: "model", parts: [p] } }],
      })),
      { candidates: [{ finishReason: "STOP" }], usageMetadata: body.usageMetadata },
    ];
  }
  const { message, finish_reason } = body.choices[0];
  return [
    ...(message.content ? halves(message.content).map((content) => ({ content })) : []),
    ...(message.tool_calls ?? []).flatMap((c: any, index: number) => {
      const [a, b] = halves(c.function.arguments);
      return [
        { tool_calls: [{ index, id: c.id, function: { name: c.function.name, arguments: a } }] },
        { tool_calls: [{ index, function: { arguments: b } }] },
      ];
    }),
  ]
    .map((delta): object => ({ choices: [{ index: 0, delta, finish_reason: null }] }))
    .concat([
      { choices: [{ index: 0, delta: {}, finish_reason }] },
      { choices: [], usage: body.usage },
    ]);
}
export type Sent = { url: string; headers: Record<string, string>; body: string };
/** Stands in for the provider's API. `next` picks the model's answer to each request. */
export function fake(provider: Provider, next: (n: number, body: string) => Turn | Response) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const body = String(init.body);
    sent.push({ url, headers: init.headers as Record<string, string>, body });
    const turn = next(sent.length - 1, body);
    if (turn instanceof Response) return turn;
    if (url.includes("alt=sse") || body.includes('"stream":true'))
      return new Response(
        events(provider, turn)
          .map((e) => "data: " + JSON.stringify(e) + "\n\n")
          .join("") + (provider === "compatible" ? "data: [DONE]\n\n" : ""),
      );
    return Response.json(bodies[provider](turn));
  });
  vi.stubGlobal("fetch", fetch);
  return { sent, fetch };
}
