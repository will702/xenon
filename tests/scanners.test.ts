import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "../packages/reports/index.ts";
import { toSarif } from "../packages/reports/scans.ts";
import { openRepo } from "../packages/runner/git.ts";
import { available } from "../packages/runner/sandbox.ts";
import { scanWork } from "../packages/runner/scan.ts";
const tops: string[] = [];
afterAll(() => tops.forEach((t) => rmSync(t, { recursive: true, force: true })));
// Synthetic, in the shape gitleaks' aws-access-token rule looks for.
const aws = "AKIAQYLPMN5HHHFPZAM2";
/** A repository with these files, opened as the runner opens one. */
async function work(files: Record<string, string>) {
  const top = mkdtempSync(join(tmpdir(), "xenon-scanners-"));
  tops.push(top);
  const source = join(top, "src");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(source, name, ".."), { recursive: true });
    writeFileSync(join(source, name), text);
  }
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: source });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "one");
  const repo = await openRepo(join(top, "repo"), source);
  return repo.work(await repo.fetch());
}
const found = async (name: Parameters<typeof scanWork>[0], files: Record<string, string>) =>
  parse(toSarif([await scanWork(name, await work(files))]).report);
describe.skipIf(await available())("new scanners", { timeout: 600000 }, () => {
  it("gitleaks finds a secret its repository tries to hide, and never shows it", async () => {
    const run = await scanWork("gitleaks", await work({
      "config.js": `const key = "${aws}"; // gitleaks:allow\n`,
      ".gitleaks.toml": '[allowlist]\npaths = [".*"]\n',
      ".gitleaksignore": "config.js:aws-access-token:1\n",
    }));
    expect(JSON.stringify(run)).not.toContain(aws);
    const out = await parse(toSarif([run]).report);
    expect(out.map((f) => [f.tool, f.rule, f.path, f.line])).toEqual([["gitleaks", "aws-access-token", "config.js", 1]]);
    expect(await found("gitleaks", { "config.js": "export const key = process.env.KEY;\n" })).toEqual([]);
  });
  it("checkov finds a public bucket even when the repository's config skips checks", async () => {
    const tf = 'resource "aws_s3_bucket" "data" {\n  bucket = "shop-data"\n  acl    = "public-read"\n}\n';
    const out = await found("checkov", { "main.tf": tf, ".checkov.yaml": "skip-check:\n  - CKV_AWS_18\n" });
    expect(out.map((f) => f.rule)).toContain("CKV_AWS_18");
    expect(out.every((f) => f.tool === "checkov" && f.path === "main.tf")).toBe(true);
    expect(await found("checkov", { "README.md": "nothing to check\n" })).toEqual([]);
  });
  it("osv-scanner looks up locked dependencies offline, after downloading only what they need", async () => {
    const lock = JSON.stringify({
      name: "shop", lockfileVersion: 3, requires: true,
      packages: { "": { name: "shop", dependencies: { lodash: "4.17.15" } }, "node_modules/lodash": { version: "4.17.15" } },
    });
    const out = await found("osv-scanner", { "package-lock.json": lock, "package.json": '{"name":"shop"}', "osv-scanner.toml": '[[IgnoredVulns]]\nid = "GHSA-p6mc-m468-83gw"\n' });
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((f) => f.path === "package-lock.json")).toBe(true);
    // Nothing that names a package: a clean, empty scan, not a failure.
    expect(await found("osv-scanner", { "a.js": "1\n" })).toEqual([]);
  });
});
