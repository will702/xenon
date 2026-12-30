import type { Ask, Reply } from "../packages/runner/artex.ts";

/**
 * ARTEX's API as it is at the commit this was read against (`fbfc2a9`), answering from a script: the
 * same routes, the same status codes and the same shapes. One task, number 7.
 */
export function fakeArtex(
  script: {
    /** What its task says each time it is asked; the last answer stays. */
    statuses?: string[];
    /** How many times in a row it does not answer a poll. */
    deaf?: number;
    findings?: unknown[];
    egress?: unknown;
    /** Its scope list at the end: the rows, or the whole answer. */
    scope?: unknown[] | { scope: unknown[]; egress?: unknown[] };
    coverage?: unknown;
    report?: string;
    /** What it makes of a root domain, when that is not what it was given. */
    widen?: Record<string, string>;
    /** Why it will not make the task. */
    refuse?: string;
    /** How its task looks at the end, beyond its status. */
    end?: Record<string, unknown>;
    /** A task it will not pause. */
    stick?: boolean;
    /** What it cannot answer at the end. */
    forget?: "egress" | "report";
  } = {},
) {
  const seen: [string, string, unknown][] = [];
  const rows: Record<string, unknown>[] = [];
  let task: Record<string, unknown> = {}, polls = 0, deaf = script.deaf ?? 0;
  const json = (status: number, x: unknown): Reply => ({ status, text: JSON.stringify(x) });
  const ask: Ask = async (method, path, body) => {
    seen.push([method, path, body]);
    if (path === "/api/health") return json(200, { ok: true, version: "0.7.1" });
    if (method === "POST" && path === "/api/tasks") {
      if (script.refuse) return json(400, { error: script.refuse });
      const b = body as Record<string, unknown>;
      task = { id: "7", status: "created", paused: false, queued: false, in_flight: 0, turbo: b.turbo, target_gate: b.target_gate, findings: { critical: 0, high: 0, medium: 0, low: 0 } };
      return json(201, task);
    }
    const m = /^\/api\/tasks\/7(?:\/(scope|egress|coverage|control)(?:\/(\d+))?)?$/.exec(path);
    if (m) {
      if (m[1] === "scope" && method === "POST") {
        const b = body as { kind: string; value: string; reason?: string };
        if (!["company", "root_domain", "subdomain", "exact_host", "ip", "cidr", "icp", "keyword", "app"].includes(b.kind)) return json(400, { error: "unsupported kind: " + b.kind });
        const named = b.kind === "root_domain" ? (script.widen?.[b.value] ?? b.value) : ["subdomain", "exact_host"].includes(b.kind) ? b.value : "";
        const row = {
          id: rows.length + 1,
          task_id: 7,
          kind: b.kind,
          ...(named ? { domain: named } : {}),
          ...(b.kind === "ip" ? { net: b.value + "/32" } : b.kind === "cidr" ? { net: b.value } : {}),
          source: "manual",
          reason: b.reason,
          approved_by_operator: true,
        };
        rows.push(row);
        return json(200, row);
      }
      if (m[1] === "scope" && method === "DELETE") {
        const i = rows.findIndex((r) => String(r.id) === m[2]);
        if (i >= 0) rows.splice(i, 1);
        return json(200, { deleted: i >= 0 });
      }
      if (!m[1]) {
        if (deaf > 0) {
          deaf--;
          return json(503, { error: "sandbox not ready" });
        }
        task = { ...task, status: script.statuses?.[Math.min(polls++, (script.statuses?.length ?? 1) - 1)] ?? "running", ...script.end };
        return json(200, task);
      }
      if (m[1] === "control") {
        if (script.stick) return json(409, { error: "task is being deleted" });
        task = { ...task, status: "paused", paused: true };
        return json(200, { paused: true });
      }
      if (m[1] === "egress") return script.forget === "egress" ? json(500, { error: "scope could not be read" }) : json(200, script.egress ?? { sandbox_mode: "required", domains: [], cidrs: [], entries: [], audit_written: true });
      if (m[1] === "coverage") return json(200, script.coverage ?? { covered: 1, total: 1 });
      if (m[1] === "scope") return json(200, Array.isArray(script.scope) ? { scope: script.scope, egress: [] } : (script.scope ?? { scope: rows, egress: [] }));
    }
    if (path === "/api/exploration/findings?task=7") return json(200, script.findings ?? []);
    if (path === "/api/report?task=7") return script.forget === "report" ? json(404, { error: "no report" }) : { status: 200, text: script.report ?? "# Findings\n\nNothing yet.\n" };
    return json(404, { error: "no such path: " + path });
  };
  return { ask, seen, rows, calls: (method: string, path: string) => seen.filter(([m, p]) => m === method && p === path).map(([, , b]) => b) };
}

/** A finding as ARTEX's list holds it, with the asset it is anchored to. */
export const found = {
  id: "n1",
  finding_id: "91",
  vulnclass: "SQL Injection",
  cwe: "CWE-89",
  name: "SQL injection in search",
  severity: "high",
  status: "pending",
  summary: "The q parameter takes a quote.",
  evidence: "id=1' answers 500 with a SQL error",
  poe_level: 2,
  verification_status: "confirmed",
  assets: [{ id: "3", type: "endpoint", label: "GET https://shop.example.com/search?q=x" }],
  ts: "2026-12-27T10:00:00Z",
};
