import { z } from "zod";
import { clip, entry, severity, uri, type Entry } from "../reports/sarif.ts";
import { ConnectorError, http } from "./http.ts";
import type { Connector, Options, Source } from "./types.ts";
/** A project on a GitLab host the owner names: https://gitlab.example.com/group/project. */
const project = z.string().regex(/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/[\w.-]+(?:\/[\w.-]+)+$/, "Give the project as https://host/group/project.");
// Only these fields are read. Secret detection reports also carry the secret itself
// (raw_source_code_extract); it is never touched.
const vulnerability = z.object({
  id: z.string().catch(""),
  name: z.string().optional().catch(undefined),
  message: z.string().optional().catch(undefined),
  severity: z.string().catch(""),
  identifiers: z.array(z.object({ value: z.string() }).catch({ value: "" })).catch([]),
  location: z.object({
    file: z.string().optional().catch(undefined),
    start_line: z.number().int().optional().catch(undefined),
    dependency: z.object({ package: z.object({ name: z.string() }) }).optional().catch(undefined),
  }).catch({}),
});
const security = z.object({
  vulnerabilities: z.array(z.unknown()),
  scan: z.object({ scanner: z.object({ name: z.string() }) }).optional().catch(undefined),
});
/** A GitLab security report (gl-*-report.json) as SARIF. */
export function fromGitlab(data: unknown) {
  const report = security.parse(data);
  const results: Entry[] = report.vulnerabilities.flatMap((raw) => {
    const v = vulnerability.safeParse(raw);
    if (!v.success) return [];
    const d = v.data;
    const row = entry(
      // Spaces for underscores: a long rule name like gitlab_personal_access_token looks like a secret to `clean`.
      clip((d.identifiers.find((i) => i.value)?.value || d.id).replace(/_/g, " "), 160),
      clip(d.name || d.message || d.identifiers[0]?.value || "", 3000),
      uri(d.location.file) || (d.location.dependency ? clip(d.location.dependency.package.name, 160) : "") || "(no location)",
      severity(d.severity === "Info" ? "note" : d.severity === "Unknown" ? "" : d.severity),
      d.location.start_line,
    );
    return row ? [row] : [];
  });
  return { version: "2.1.0", runs: [{ tool: { driver: { name: clip(report.scan?.scanner.name ?? "gitlab", 160) } }, results }] };
}
/**
 * Findings from a job's artifact, not from the Vulnerability Findings API, which is being
 * retired and is Ultimate only. `config.job` names the job, `config.artifact` the file.
 */
export const gitlab = (o: Options = {}): Connector => ({
  async pull(from: Source, signal?: AbortSignal) {
    const token = from.token ?? o.token;
    if (!token) throw new ConnectorError("GitLab", "needs a read token: set XENON_GITLAB_READ_TOKEN.");
    const url = new URL(project.parse(from.repository));
    const job = z.string().regex(/^[\w .:/-]{1,100}$/, "Name the job that keeps the report.").parse(o.config?.job);
    const artifact = z.string().regex(/^[\w.-]+(?:\/[\w.-]+)*$/, "Give the report's path in the job's artifacts.").parse(o.config?.artifact);
    const ref = z.string().regex(/^[\w./-]{1,200}$/).parse(from.ref ?? "main");
    const id = encodeURIComponent(url.pathname.slice(1));
    const res = await http({
      service: "GitLab",
      url: `${url.origin}/api/v4/projects/${id}/jobs/artifacts/${encodeURIComponent(ref)}/raw/${artifact.split("/").map(encodeURIComponent).join("/")}?job=${encodeURIComponent(job)}`,
      headers: { "private-token": token },
      send: o.send,
      signal,
      max: 32 << 20,
    }).catch((e) => {
      if (e instanceof ConnectorError && e.status === 404) throw new ConnectorError("GitLab", "has no such artifact for " + ref + ": check the job's name, the path, and that the job passed.", 404);
      throw e;
    });
    const data = res.json() as { version?: string; runs?: unknown };
    // SARIF goes on as it is; a GitLab security report is turned into SARIF.
    const report = data.version === "2.1.0" && Array.isArray(data.runs) ? data : fromGitlab(data);
    return { report, dropped: 0 };
  },
});
