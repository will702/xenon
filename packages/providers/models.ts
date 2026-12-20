import type { Connection, Provider } from "./types.ts";
type Price = { input: number; output: number };
export type Model = {
  id: string;
  /** False where the model rejects it, or the docs do not say it works. */
  force: boolean;
  context: number;
  /** USD per million tokens. */
  price: Price;
  /** A different price for a long prompt, or from a date. */
  over?: Price & { tokens: number };
  next?: Price & { from: string };
};
/** Read from each provider's documentation on this date. All listed models
 * support tool calls, structured output, streaming and usage reporting there. */
export const checked = "2026-12-17";
const m = (
  id: string,
  force: boolean,
  context: number,
  input: number,
  output: number,
  extra: Partial<Model> = {},
): Model => ({ id, force, context, price: { input, output }, ...extra });
export const models: Record<Provider, Model[]> = {
  anthropic: [
    m("claude-opus-5-5", false, 1_000_000, 4, 20),
    m("claude-sonnet-5-5", false, 1_000_000, 2, 10),
    m("claude-haiku-5-5", true, 1_000_000, 0.1, 0.5, {
      over: { tokens: 100_000, input: 0.5, output: 2.5 },
    }),
    m("claude-fable-5-2", false, 1_000_000, 8, 40),
  ],
  openai: [
    m("gpt-6.2-sol", false, 1_050_000, 2, 10),
    m("gpt-6.1-terra", false, 1_050_000, 1, 5),
    m("gpt-6-luna", false, 1_050_000, 0.1, 0.5),
    m("gpt-6.3-astra", false, 1_050_000, 8, 40),
  ],
  gemini: [
    m("gemini-3.5-flash-lite", true, 1_048_576, 0.3, 2.5),
    m("gemini-3.8-flash", true, 1_048_576, 0.75, 3.75, {
      next: { from: "2027-01-01", input: 1.5, output: 7.5 },
    }),
    m("gemini-4-hydrogen", true, 1_048_576, 1.5, 7.5),
  ],
  compatible: [],
};
export const names: Record<Provider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Gemini",
  compatible: "OpenAI-compatible",
};
export const find = (c: Connection) =>
  models[c.provider].find((v) => v.id === c.model);
/** USD for one reply, or undefined when the price is unknown. */
export function cost(
  c: Connection,
  usage: { input: number; output: number },
  now = new Date(),
): number | undefined {
  const model = find(c);
  if (!model) return;
  const { over, next } = model;
  const p =
    over && usage.input > over.tokens
      ? over
      : next && now >= new Date(next.from)
        ? next
        : model.price;
  return (usage.input * p.input + usage.output * p.output) / 1e6;
}
