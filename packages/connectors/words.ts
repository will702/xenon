import type { Event } from "./types.ts";
const level: Record<string, string> = { error: "critical", warning: "warning", note: "note", none: "unrated", unknown: "unrated" };
/**
 * What happened, in a few words. `code` wraps anything that came from outside (a host,
 * a check, an ID), so each target can make sure it never becomes a link or a mention.
 * Messages only invite people to open Xenon: approving needs a passkey there.
 */
export function words(e: Event, code: (s: string) => string): string {
  switch (e.type) {
    case "report.imported": {
      const counts = Object.entries(e.levels).filter(([, n]) => n).map(([l, n]) => n + " " + (level[l] ?? l));
      return "A report was imported: " + (counts.join(", ") || "no findings") + ".";
    }
    case "approval.waiting":
      return "A step is waiting for approval with a passkey: " + code(e.action) + ".";
    case "site.problem":
      return "A new problem on " + code(e.host) + ": " + code(e.check) + ".";
    case "fix.state":
      return "The fix for " + code(e.finding) + " is now " + code(e.state) + ".";
    case "ticket.approved":
      return "Ticket " + code(e.ticket) + " was approved (" + (level[e.level] ?? e.level) + ").";
    case "engagement.started":
      return "The engagement " + code(e.name) + " started on a runner. From here it runs on its own, inside what was signed.";
    case "engagement.finished": {
      const counts = Object.entries(e.levels).filter(([, n]) => n).map(([l, n]) => n + " " + (level[l] ?? l));
      return (
        "The engagement " +
        code(e.name) +
        (e.state === "done" ? " ended" : e.state === "stopped" ? " was stopped" : " failed") +
        ": " +
        (counts.join(", ") || "no findings") +
        "."
      );
    }
  }
}
