import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { github } from "../packages/connectors/github.ts";
import { parse } from "../packages/reports/index.ts";
import { normalize } from "../packages/reports/normalize.ts";
import { service, type Seen } from "./services.ts";
const secret = "ghp_SYNTHETICsecretVALUE0123456789abcdefXYZ";
const token = "read_SYNTHETIC_token_42";
const sarif = (tool: string, rule: string) => ({
  version: "2.1.0",
  runs: [{ tool: { driver: { name: tool } }, results: [{ ruleId: rule, level: "error", message: { text: rule + " here" }, locations: [{ physicalLocation: { artifactLocation: { uri: "src/" + rule + ".js" }, region: { startLine: 3 } } }] }] }],
});
/** GitHub as its REST API answers, for one repository. */
function hub(o: { dependabot?: number; secrets?: number } = {}) {
  const path = (r: Seen) => r.url.pathname;
  return service(
    (r) => (r.url.origin !== "https://api.github.com" ? { status: 500 } : undefined),
    (r) => (r.headers.authorization !== "Bearer " + token ? { status: 401 } : undefined),
    (r) =>
      path(r) === "/repos/o/shop/code-scanning/analyses"
        ? {
            json: [
              { id: 1, ref: "refs/heads/main", category: "js", created_at: "2026-12-01T00:00:00Z", tool: { name: "CodeQL" } },
              { id: 2, ref: "refs/heads/main", category: "js", created_at: "2026-12-10T00:00:00Z", tool: { name: "CodeQL" } },
              { id: 3, ref: "refs/heads/main", category: "", created_at: "2026-12-05T00:00:00Z", tool: { name: "Semgrep" } },
            ],
          }
        : undefined,
    (r) =>
      path(r).startsWith("/repos/o/shop/code-scanning/analyses/")
        ? r.headers.accept === "application/sarif+json"
          ? { json: sarif(path(r).endsWith("/2") ? "CodeQL" : path(r).endsWith("/3") ? "Semgrep" : "OLD", path(r).endsWith("/1") ? "stale" : "fresh" + path(r).slice(-1)) }
          : { status: 406 }
        : undefined,
    (r) => {
      if (path(r) !== "/repos/o/shop/dependabot/alerts") return undefined;
      if (o.dependabot) return { status: o.dependabot, json: { message: "Dependabot alerts are disabled" } };
      const second = r.url.searchParams.get("after") === "c2";
      return {
        json: [{ number: second ? 2 : 1, dependency: { package: { name: second ? "lodash" : "minimist" }, manifest_path: "package-lock.json" }, security_advisory: { ghsa_id: second ? "GHSA-2" : "GHSA-1", summary: "Prototype pollution", severity: "high" } }],
        headers: second ? ({} as Record<string, string>) : { link: '<https://api.github.com/repos/o/shop/dependabot/alerts?after=c2>; rel="next"' },
      };
    },
    (r) => {
      if (path(r) === "/repos/o/shop/secret-scanning/alerts")
        return o.secrets
          ? { status: o.secrets }
          : // GitHub sends the value unless hide_secret=true; the fake sends it anyway.
            { json: [{ number: 7, secret_type: "github_personal_access_token", secret_type_display_name: "GitHub Personal Access Token", secret }] };
      if (path(r) === "/repos/o/shop/secret-scanning/alerts/7/locations")
        return { json: [{ type: "commit", details: { path: "config/dev.env", start_line: 4, blob_sha: "x" } }] };
      return undefined;
    },
  );
}
it("pulls code scanning, Dependabot and secret scanning of one repository into one report", async () => {
  const h = hub();
  const { report, unavailable } = await github({ send: h.send }).pull!({ repository: "o/shop", ref: "main", token });
  expect(unavailable).toEqual([]);
  // Only the newest analysis per tool and category; the older CodeQL one is not read.
  const read = h.seen.filter((r) => /analyses\/\d+$/.test(r.url.pathname)).map((r) => r.url.pathname.split("/").pop());
  expect(read.sort()).toEqual(["2", "3"]);
  expect(h.seen.find((r) => r.url.pathname.endsWith("/analyses"))!.url.searchParams.get("ref")).toBe("refs/heads/main");
  expect(h.seen.find((r) => r.url.pathname.endsWith("secret-scanning/alerts"))!.url.searchParams.get("hide_secret")).toBe("true");
  const found = await parse(normalize(report).report);
  expect(found.map((f) => f.tool + " " + f.rule).sort()).toEqual([
    "CodeQL fresh2", "Semgrep fresh3", "dependabot GHSA-1", "dependabot GHSA-2", "secret-scanning GitHub Personal Access Token",
  ]);
  expect(found.find((f) => f.tool === "secret-scanning")).toMatchObject({ path: "config/dev.env", line: 4, level: "error" });
  // The secret's value appears nowhere: not in the report, not in a request.
  expect(JSON.stringify(report)).not.toContain(secret);
  expect(JSON.stringify(h.seen.map((r) => [r.url.href, r.body]))).not.toContain(secret);
  // GitHub keeps only part of an upload, so no run from it claims coverage.
  for (const run of (report as { runs: { tool: { driver: object }; artifacts?: unknown }[] }).runs) {
    expect(run.artifacts).toBeUndefined();
    expect(Object.keys(run.tool.driver)).toEqual(["name"]);
  }
});
it("says a source is unavailable rather than empty, and follows pages only on GitHub", async () => {
  const off = await github({ send: hub({ dependabot: 403, secrets: 404 }).send }).pull!({ repository: "o/shop", token });
  expect(off.unavailable).toEqual(["Dependabot", "secret scanning"]);
  const away = service(
    (r) => (r.url.pathname.endsWith("/analyses") ? { json: [], headers: { link: '<https://evil.example/next>; rel="next"' } } : undefined),
    () => ({ json: [] }),
  );
  await github({ send: away.send }).pull!({ repository: "o/shop", token });
  expect(away.seen.every((r) => r.url.origin === "https://api.github.com")).toBe(true);
  await expect(github({ send: hub().send }).pull!({ repository: "../x", token })).rejects.toThrow("owner/name");
  await expect(github({ send: hub().send }).pull!({ repository: "o/shop" })).rejects.toThrow("XENON_GITHUB_READ_TOKEN");
  // Wrong token: the error says GitHub answered 401, and never the token.
  const e = await github({ send: hub().send }).pull!({ repository: "o/shop", token: "nope" }).catch((x: Error) => x);
  expect(String(e)).toContain("401");
});
it("asks for its own read token in the CLI", () => {
  const out = (() => {
    try {
      execFileSync(process.execPath, ["apps/cli/main.ts", "pull", "github", "o/shop"], { env: { ...process.env, XENON_GITHUB_READ_TOKEN: "", XENON_GIT_TOKEN: "push-token" }, stdio: "pipe" });
      return "";
    } catch (e) {
      return String((e as { stderr: Buffer }).stderr);
    }
  })();
  expect(out).toContain("XENON_GITHUB_READ_TOKEN");
});
