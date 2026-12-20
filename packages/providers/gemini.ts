import { ProviderError, type Adapter, type Message } from "./types.ts";
/** Gemini may omit call IDs. These stand-ins stay on our side and are never sent. */
const local = "local-";
const turn = (m: Message) =>
  m.role === "user"
    ? { role: "user", parts: [{ text: m.text }] }
    : m.role === "assistant"
      ? (m.raw ?? { role: "model", parts: [{ text: m.text }] })
      : {
          role: "user",
          parts: m.results.map((r) => ({
            functionResponse: {
              ...(r.id.startsWith(local) ? {} : { id: r.id }),
              name: r.name,
              response: r.output,
            },
          })),
        };
export const gemini: Adapter = {
  build: (e, r) => ({
    url:
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(e.model) +
      (r.onText ? ":streamGenerateContent?alt=sse" : ":generateContent"),
    headers: { "x-goog-api-key": e.key },
    body: {
      systemInstruction: { role: "system", parts: [{ text: r.system }] },
      contents: r.messages.map(turn),
      ...(r.tools
        ? {
            tools: [{ functionDeclarations: r.tools }],
            toolConfig: { functionCallingConfig: { mode: r.force ? "ANY" : "AUTO" } },
          }
        : {}),
      generationConfig: {
        maxOutputTokens: r.maxOutput,
        ...(e.thinking === undefined ? {} : { thinkingConfig: { thinkingBudget: e.thinking } }),
        ...(r.schema
          ? { responseMimeType: "application/json", responseJsonSchema: r.schema }
          : {}),
      },
    },
  }),
  read(body) {
    const first = body.candidates?.[0],
      why = first?.finishReason;
    if (
      body.promptFeedback?.blockReason ||
      ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"].includes(why)
    )
      throw new ProviderError("refused");
    const parts: any[] = first?.content?.parts ?? [],
      u = body.usageMetadata;
    return {
      text: parts.map((p) => (p.text && !p.thought ? p.text : "")).join(""),
      calls: parts.flatMap((p, i) =>
        p.functionCall
          ? [{ id: p.functionCall.id ?? local + i, name: p.functionCall.name, args: p.functionCall.args }]
          : [],
      ),
      // Keep the whole turn: Gemini 3 and later refuse a call without its signature.
      raw: first?.content ?? { role: "model", parts: [] },
      usage: u && {
        input: (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0),
        output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
      },
      cut: why === "MAX_TOKENS",
    };
  },
  async collect(events, onText) {
    const parts: any[] = [];
    let body: any, finishReason: string | undefined;
    for await (const e of events) {
      if (e.error) throw new ProviderError("unavailable");
      const c = e.candidates?.[0];
      for (const p of c?.content?.parts ?? []) {
        parts.push(p);
        if (p.text && !p.thought) onText(p.text);
      }
      finishReason = c?.finishReason ?? finishReason;
      body = { ...body, ...e };
    }
    if (!finishReason && !body?.promptFeedback?.blockReason)
      throw new ProviderError("unavailable");
    return { ...body, candidates: [{ content: { role: "model", parts }, finishReason }] };
  },
};
