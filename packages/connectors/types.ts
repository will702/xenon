import { z } from "zod";
/** Where findings come from. The token stays on the machine that runs the CLI or runner. */
export type Source = { repository: string; ref?: string; token?: string; host?: string };
/** Events, as in the shared contract. No finding title, path, code, command output or secret. */
const base = { id: z.string().uuid(), created: z.string().datetime(), link: z.string().url().max(300) };
const level = z.enum(["error", "warning", "note", "none", "unknown"]);
export const event = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("report.imported"), levels: z.partialRecord(level, z.number().int().min(0)) }).strict(),
  z.object({ ...base, type: z.literal("approval.waiting"), job: z.string().max(100), action: z.string().max(40) }).strict(),
  z.object({ ...base, type: z.literal("site.problem"), host: z.string().max(253), check: z.string().max(60) }).strict(),
  z.object({ ...base, type: z.literal("fix.state"), finding: z.string().max(20), state: z.string().max(30) }).strict(),
  z.object({ ...base, type: z.literal("ticket.approved"), ticket: z.string().max(20), level }).strict(),
  // The name is the one the person typed and signed. Targets and findings are not part of it.
  z.object({ ...base, type: z.literal("engagement.started"), job: z.string().max(100), name: z.string().max(60) }).strict(),
  z.object({
    ...base,
    type: z.literal("engagement.finished"),
    job: z.string().max(100),
    name: z.string().max(60),
    levels: z.partialRecord(level, z.number().int().min(0)),
    state: z.enum(["done", "stopped", "failed"]),
  }).strict(),
]);
export type Event = z.infer<typeof event>;
export type EventType = Event["type"];
export const eventTypes = event.options.map((o) => o.shape.type.value) as EventType[];
/**
 * A ticket as the person approved it. No finding title: a tracker can be public, and the
 * title of a problem not yet fixed says how to use it. `path` only when the owner allows it.
 */
export type Ticket = {
  ticket: string;
  finding: string;
  level: string;
  action: string;
  check: string;
  owner: string;
  link: string;
  path?: string;
};
export type Connector = {
  /** Findings in, always as SARIF 2.1.0. */
  /** `unavailable` names sources that are switched off or not allowed, which is not the same as no findings. */
  pull?: (from: Source, signal?: AbortSignal) => Promise<{ report: object; dropped: number; unavailable?: string[] }>;
  /** Turns an event into the body of a message. Sends nothing itself. */
  message?: (e: Event) => object;
  /** Looks for the marker first, then creates. */
  ticket?: {
    find: (marker: string) => Promise<{ url: string } | undefined>;
    create: (t: Ticket, marker: string) => Promise<{ url: string }>;
  };
};
/** What a connector is made with. `send` is replaced in tests. */
export type Options = { token?: string; target?: string; config?: Record<string, string | boolean>; send?: typeof fetch };
