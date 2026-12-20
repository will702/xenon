import { limits } from "./limits.ts";
import { allowed, type Actor } from "../policy/index.ts";
import { cost, find } from "../providers/models.ts";
import {
  complete,
  label,
  ProviderError,
  type Engine,
  type Message,
  type Tool,
} from "../providers/index.ts";
export type { Engine };
export type Usage = { calls: number; input: number; output: number; cost?: number };
export const stops = {
  turns: "its step limit",
  time: "its time limit",
  requests: "its network request limit",
  calls: "its tool call limit",
  tokens: "its token limit",
  cost: "its cost limit",
} as const;
export type Stop = keyof typeof stops;
/** What the run and the ledger say about who did the work. */
export const credit = (engine?: Engine) =>
  engine ? { mode: label(engine), model: engine.model } : { mode: "Local rules" };
export async function loop(o: {
  engine: Engine;
  actor: Actor;
  system: string;
  prompt: string;
  history?: Message[];
  tools: Tool[];
  /** May return a promise. */
  run: (name: string, args: unknown) => unknown;
  done: () => boolean;
  turns: number;
  ms: number;
  caps?: Partial<typeof limits>;
  code?: boolean;
  signal?: AbortSignal;
}): Promise<{ usage: Usage; stopped?: string; error?: Error }> {
  const caps = { ...limits, ...o.caps };
  const messages: Message[] = [...(o.history ?? []), { role: "user", text: o.prompt }];
  const budget = o.signal ? AbortSignal.any([AbortSignal.timeout(o.ms), o.signal]) : AbortSignal.timeout(o.ms);
  const usage: Usage = { calls: 0, input: 0, output: 0 };
  let requests = 0,
    calls = 0,
    reminded = false;
  const spent = () => usage.input + usage.output;
  const over = (): Stop | undefined =>
    budget.aborted
      ? "time"
      : requests >= caps.requests
        ? "requests"
        : calls >= caps.calls
          ? "calls"
          : spent() >= caps.tokens
            ? "tokens"
            : (usage.cost ?? 0) >= caps.cost
              ? "cost"
              : undefined;
  const halt = (stop: Stop) => ({
    usage,
    stopped: "The agent reached " + stops[stop] + ".",
  });
  for (let step = 0; step < o.turns; step++) {
    const stop = over();
    if (stop) return halt(stop);
    let reply;
    try {
      reply = await complete(
        o.engine,
        {
          system: o.system,
          messages,
          tools: o.tools,
          code: o.code,
          force: find(o.engine)?.force ?? o.engine.provider === "gemini",
          maxOutput: Math.min(caps.output, caps.tokens - spent()),
        },
        { signal: budget, onRequest: () => requests++ },
      );
    } catch (cause) {
      if (budget.aborted) return halt("time");
      const error = cause instanceof ProviderError ? cause : new ProviderError("reply");
      return { usage, stopped: error.message, error };
    }
    usage.calls++;
    usage.input += reply.usage?.input ?? 0;
    usage.output += reply.usage?.output ?? 0;
    const price = reply.usage && cost(o.engine, reply.usage);
    if (price !== undefined) usage.cost = (usage.cost ?? 0) + price;
    messages.push({ role: "assistant", text: reply.text, raw: reply.raw });
    // Without usage the token and cost limits cannot work.
    if (!reply.usage || reply.cut || (!reply.calls.length && reminded)) {
      const error = new ProviderError(reply.usage ? "reply" : "usage");
      return { usage, stopped: error.message, error };
    }
    if (!reply.calls.length) {
      reminded = true;
      messages.push({ role: "user", text: "Answer only by calling one of the tools." });
      continue;
    }
    reminded = false;
    const results = [];
    for (const call of reply.calls) {
      calls++;
      // Every call needs a result, even one that comes after the work is done.
      const output = o.done()
        ? { error: "already finished" }
        : calls > caps.calls
          ? { error: "tool call limit reached" }
          : allowed(o.actor, call.name)
            ? await o.run(call.name, call.args)
            : { error: "not allowed: " + call.name.slice(0, 40) };
      results.push({ id: call.id, name: call.name, output });
    }
    messages.push({ role: "tool", results });
    if (o.done()) return { usage };
  }
  return halt("turns");
}
