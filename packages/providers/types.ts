export type Schema = Record<string, unknown>;
export type Tool = { name: string; description: string; parameters?: Schema };
export type Call = { id: string; name: string; args: unknown };
export type Message =
  | { role: "user"; text: string }
  /** `raw` is the provider's own turn. It is replayed as is, because some sign it. */
  | { role: "assistant"; text: string; raw?: unknown }
  | { role: "tool"; results: { id: string; name: string; output: unknown }[] };
export type Request = {
  system: string;
  messages: Message[];
  tools?: Tool[];
  /** The model must call a tool. Only send this where the model supports it. */
  force?: boolean;
  /** Ask for one JSON object in this shape instead of text. */
  schema?: Schema;
  maxOutput: number;
  /** The messages hold source code, which the filter for report text would garble. */
  code?: boolean;
  onText?: (text: string) => void;
};
export type Reply = {
  text: string;
  calls: Call[];
  raw: unknown;
  usage?: { input: number; output: number };
  /** The reply hit the output limit, so its last part cannot be trusted. */
  cut: boolean;
};
export const providers = ["anthropic", "openai", "gemini", "compatible"] as const;
export type Provider = (typeof providers)[number];
export type Connection = { provider: Provider; model: string; base?: string };
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type Engine = Connection & {
  key: string;
  /** Gemini 2.5 reasoning budget, from GEMINI_THINKING. */
  thinking?: number;
  /** A model on this machine. Only the runner sets it, never the server. */
  local?: boolean;
  /** Replaces the platform's fetch, for example to pin a checked address. */
  fetch?: Fetch;
};
/** Turns a request into HTTP, and a finished body or event stream into a reply. */
export type Adapter = {
  build(e: Engine, r: Request): { url: string; headers: Record<string, string>; body: object };
  read(body: any): Reply;
  /** Fold stream events into the body `read` expects. */
  collect(events: AsyncIterable<any>, onText: (text: string) => void): Promise<unknown>;
};
const reasons = {
  auth: "The model provider refused the key.",
  limit: "The model provider's rate limit or quota is used up.",
  rejected: "The model provider rejected the request. Check the model name.",
  refused: "The model declined this request.",
  unavailable: "The model provider is unavailable.",
  reply: "The model sent a reply Xenon cannot use.",
  usage: "The model did not report its usage, so Xenon cannot apply its limits.",
  address: "This model address is not allowed.",
} as const;
export type Reason = keyof typeof reasons;
/** Its message is fixed text: never a key, a header or anything the provider sent. */
export class ProviderError extends Error {
  readonly reason: Reason;
  constructor(reason: Reason) {
    super(reasons[reason]);
    this.reason = reason;
  }
}
