import type { Ticket } from "./types.ts";
const levels: Record<string, string> = { error: "Critical", warning: "Warning", note: "Note", none: "Unrated", unknown: "Unrated" };
/** One summary line. The action, not the finding's title. */
export const summary = (t: Ticket) => (t.ticket + ": " + t.action.replace(/\s+/g, " ")).slice(0, 200);
/** The body as plain lines, for trackers that take Markdown or text. The marker lets Xenon find it again. */
export const lines = (t: Ticket, marker: string) => [
  "Action: " + t.action,
  "How to check: " + t.check,
  "Owner: " + t.owner,
  "Finding: " + t.finding + " (" + (levels[t.level] ?? t.level) + ")",
  ...(t.path ? ["File: " + t.path] : []),
  "Decided in Xenon: " + t.link,
  "",
  "xenon-ticket: " + marker,
];
export const markers = /^xenon-[0-9a-f]{24}$/;
