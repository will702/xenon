import { redact, redactCode } from "../reports/index.ts";
import { checkBase, checkedFetch } from "./address.ts";
import { anthropic } from "./anthropic.ts";
import { compatible } from "./compatible.ts";
import { gemini } from "./gemini.ts";
import { names } from "./models.ts";
import { openai } from "./openai.ts";
import {
  ProviderError,
  type Adapter,
  type Connection,
  type Engine,
  type Message,
  type Provider,
  type Reply,
  type Request,
} from "./types.ts";
export * from "./types.ts";
const adapters: Record<Provider, Adapter> = { anthropic, openai, gemini, compatible };
const limit = 4 << 20;
export const label = (c: Connection) =>
  c.base ? names[c.provider] + " at " + new URL(c.base).host : names[c.provider];
const scrub = (v: unknown, hide: (s: string) => string): unknown =>
  typeof v === "string"
    ? hide(v)
    : Array.isArray(v)
      ? v.map((x) => scrub(x, hide))
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x, hide)]))
        : v;
/** The last stop before text leaves: every message is cleaned here, whoever built it. */
const outgoing = (hide: (s: string) => string) => (m: Message): Message =>
  m.role === "tool"
    ? { ...m, results: m.results.map((r) => ({ ...r, output: scrub(r.output, hide) })) }
    : { ...m, text: hide(m.text) };
async function* chunks(res: Response) {
  let size = 0;
  const decoder = new TextDecoder();
  const reader = res.body!.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > limit) throw new ProviderError("reply");
      yield decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
async function* events(res: Response) {
  let buffer = "";
  for await (const chunk of chunks(res)) {
    const lines = (buffer + chunk).split(/\r?\n/);
    buffer = lines.pop()!;
    for (const line of lines)
      if (line.startsWith("data:") && line.slice(5).trim() !== "[DONE]")
        yield JSON.parse(line.slice(5));
  }
}
const failure = (status: number) =>
  new ProviderError(
    status >= 300 && status < 400
      ? "address"
      : status === 401 || status === 403
        ? "auth"
        : status === 429
          ? "limit"
          : status === 408 || status >= 500
            ? "unavailable"
            : "rejected",
  );
/** One model turn. Retries once when the provider is busy or the network fails. */
export async function complete(
  e: Engine,
  request: Request,
  { signal, onRequest }: { signal?: AbortSignal; onRequest?: () => void } = {},
): Promise<Reply> {
  const adapter = adapters[e.provider];
  if (e.provider === "compatible" && !e.local) checkBase(e.base ?? "");
  const { url, headers, body } = adapter.build(e, {
    ...request,
    messages: request.messages.map(outgoing(request.code ? redactCode : redact)),
  });
  const send = e.provider === "compatible" ? (e.fetch ?? (e.local ? fetch : checkedFetch)) : fetch;
  for (let attempt = 0; ; attempt++) {
    let error: ProviderError;
    try {
      onRequest?.();
      const timeout = AbortSignal.timeout(request.code ? 240000 : 60000);
      const res = await send(url, {
        method: "POST",
        // Following a redirect would send the key to another address.
        redirect: "manual",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        try {
          if (request.onText)
            return adapter.read(await adapter.collect(events(res), request.onText));
          let text = "";
          for await (const chunk of chunks(res)) text += chunk;
          return adapter.read(JSON.parse(text));
        } catch (cause) {
          if (cause instanceof ProviderError) throw cause;
          throw new ProviderError(signal?.aborted ? "unavailable" : "reply");
        }
      }
      await res.body?.cancel();
      error = res.type === "opaqueredirect" ? failure(302) : failure(res.status);
    } catch (cause) {
      error = cause instanceof ProviderError ? cause : new ProviderError("unavailable");
    }
    if (attempt || signal?.aborted || !["unavailable", "limit"].includes(error.reason))
      throw error;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
export type Probe = {
  tools: boolean;
  structured: boolean;
  streaming: boolean;
  usage: boolean;
  /** Why the test stopped early, in fixed text. */
  error?: string;
};
/** Ask the real model for each capability once, instead of trusting a list. */
export async function probe(e: Engine, signal?: AbortSignal): Promise<Probe> {
  const out: Probe = { tools: false, structured: false, streaming: false, usage: false };
  const schema = {
    type: "object",
    properties: { word: { type: "string" } },
    required: ["word"],
    additionalProperties: false,
  };
  const base = { system: "This is a connection test. Do exactly what is asked.", maxOutput: 2000 };
  const call = (onText?: () => void) =>
    complete(
      e,
      {
        ...base,
        messages: [{ role: "user", text: 'Call the ping tool with the word "xenon".' }],
        tools: [{ name: "ping", description: "Connection test.", parameters: schema }],
        onText,
      },
      { signal },
    );
  const fatal = (cause: unknown) =>
    !(cause instanceof ProviderError) || ["auth", "limit", "address"].includes(cause.reason);
  try {
    const reply = await call(() => {}).then(
      (r) => ((out.streaming = true), r),
      (cause) => {
        if (fatal(cause)) throw cause;
        return call();
      },
    );
    out.tools = reply.calls.some((c) => c.name === "ping");
    out.usage = !!reply.usage;
    const json = await complete(
      e,
      {
        ...base,
        messages: [{ role: "user", text: 'Reply with the word "xenon".' }],
        schema,
      },
      { signal },
    ).catch((cause) => {
      if (fatal(cause)) throw cause;
    });
    try {
      out.structured = typeof JSON.parse(json?.text ?? "").word === "string";
    } catch {
      // Not JSON: the capability is missing, which is the answer.
    }
  } catch (cause) {
    out.error = cause instanceof ProviderError ? cause.message : new ProviderError("reply").message;
  }
  return out;
}
/** What the agent cannot work without: tools to act, usage to enforce its limits. */
export const missing = (p: Probe) =>
  [!p.tools && "tool calls", !p.usage && "usage reporting"].filter((v) => v !== false);
