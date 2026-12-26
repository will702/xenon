import { z } from "zod";
import { clip, entry, severity, uri, type Entry } from "../reports/sarif.ts";
import { ConnectorError, http } from "./http.ts";
import type { Connector, Options, Source } from "./types.ts";
const api = "https://api.github.com";
/** Pages read per source at most. Past 200 results `normalize` keeps the most severe anyway. */
const pages = 10;
const repo = z.string().regex(/^[\w-][\w.-]*\/[\w-][\w.-]*$/, "Give the repository as owner/name.");
const analysis = z.object({ id: z.number(), ref: z.string(), category: z.string().catch(""), created_at: z.string(), tool: z.object({ name: z.string() }) });
const dependabot = z.object({
  number: z.number(),
  dependency: z.object({ package: z.object({ name: z.string().catch("") }).catch({ name: "" }), manifest_path: z.string().catch("") }),
  security_advisory: z.object({ ghsa_id: z.string(), summary: z.string().catch(""), severity: z.string().catch("") }),
});
// Only the fields that are used. `secret` is never read, even if GitHub sends it.
const secretAlert = z.object({ number: z.number(), secret_type: z.string(), secret_type_display_name: z.string().catch("") });
const secretPlace = z.object({ type: z.string(), details: z.object({ path: z.string().optional(), start_line: z.number().optional() }).catch({}) });
/** Code scanning, Dependabot and secret scanning alerts of one repository, as one SARIF report. */
export const github = (o: Options = {}): Connector => ({
  async pull(from: Source, signal?: AbortSignal) {
    const token = from.token ?? o.token;
    if (!token) throw new ConnectorError("GitHub", "needs a read token: set XENON_GITHUB_READ_TOKEN.");
    const name = repo.parse(from.repository);
    const call = (path: string, accept = "application/vnd.github+json") =>
      http({
        service: "GitHub",
        url: path.startsWith("https://") ? path : api + path,
        headers: { authorization: "Bearer " + token, accept, "x-github-api-version": "2022-11-28" },
        send: o.send,
        signal,
        max: 32 << 20,
      });
    /** Follows `Link: rel="next"`, only on api.github.com. */
    async function all<T>(path: string, item: z.ZodType<T>) {
      const out: T[] = [];
      let next: string | undefined = path;
      for (let i = 0; next && i < pages; i++) {
        const res = await call(next);
        out.push(...z.array(z.unknown()).parse(res.json()).flatMap((v) => {
          const r = item.safeParse(v);
          return r.success ? [r.data] : [];
        }));
        const link = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1];
        next = link && new URL(link).origin === api ? link : undefined;
      }
      return out;
    }
    const unavailable: string[] = [];
    /** Switched off, not allowed or not set up: say so instead of "no findings". */
    const off = (what: string) => (e: unknown) => {
      if (e instanceof ConnectorError && (e.status === 403 || e.status === 404)) {
        unavailable.push(what);
        return undefined;
      }
      throw e;
    };
    const runs: object[] = [];
    // Code scanning: the newest analysis of each tool and category on the branch, not every older one.
    const ref = from.ref ? "refs/heads/" + from.ref.replace(/^refs\/heads\//, "") : undefined;
    const analyses = await all(`/repos/${name}/code-scanning/analyses?per_page=100${ref ? "&ref=" + encodeURIComponent(ref) : ""}`, analysis).catch(off("code scanning"));
    if (analyses) {
      const newest = new Map<string, z.infer<typeof analysis>>();
      for (const a of analyses) {
        const key = JSON.stringify([a.tool.name, a.category]);
        const had = newest.get(key);
        if (!had || Date.parse(a.created_at) > Date.parse(had.created_at)) newest.set(key, a);
      }
      for (const a of newest.values()) {
        const sarif = (await call(`/repos/${name}/code-scanning/analyses/${a.id}`, "application/sarif+json")).json() as { runs?: object[] };
        // GitHub keeps only part of what was uploaded, so these runs never prove coverage.
        for (const r of sarif.runs ?? []) {
          const run = r as { tool?: { driver?: { name?: string } }; results?: unknown[] };
          runs.push({ tool: { driver: { name: clip(run.tool?.driver?.name ?? a.tool.name, 160) } }, results: run.results ?? [] });
        }
      }
    }
    const dependencies = await all(`/repos/${name}/dependabot/alerts?state=open&per_page=100`, dependabot).catch(off("Dependabot"));
    if (dependencies)
      runs.push({
        tool: { driver: { name: "dependabot" } },
        results: dependencies.flatMap((d) => {
          const row = entry(
            clip(d.security_advisory.ghsa_id, 160),
            clip([d.dependency.package.name, d.security_advisory.summary].filter(Boolean).join(" · "), 3000),
            uri(d.dependency.manifest_path) || "(no location)",
            severity(d.security_advisory.severity),
          );
          return row ? [row] : [];
        }),
      });
    const secrets = await all(`/repos/${name}/secret-scanning/alerts?state=open&hide_secret=true&per_page=100`, secretAlert).catch(off("secret scanning"));
    if (secrets) {
      const results: Entry[] = [];
      for (const s of secrets) {
        const places = await all(`/repos/${name}/secret-scanning/alerts/${s.number}/locations?per_page=10`, secretPlace).catch(() => []);
        const place = places.find((p) => p.type === "commit" && p.details.path)?.details;
        // The display name as the rule: long type names look like secrets to `clean` and would be hidden.
        const kind = clip(s.secret_type_display_name || s.secret_type.split("_").join(" "), 160);
        const row = entry(kind, kind + " detected", uri(place?.path) || "(no location)", "error", place?.start_line);
        if (row) results.push(row);
      }
      runs.push({ tool: { driver: { name: "secret-scanning" } }, results });
    }
    if (!runs.length) throw new ConnectorError("GitHub", "has none of code scanning, Dependabot or secret scanning available for " + name + ".");
    return { report: { version: "2.1.0", runs }, dropped: 0, unavailable };
  },
});
