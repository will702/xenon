import { it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { parse } from "../packages/reports/index.ts";
import { scan, scanners, toSarif } from "../packages/reports/scans.ts";
const result = (ruleId: string, level: string, n = 1) =>
  Array.from({ length: n }, (_, i) => ({
    ruleId,
    level,
    message: { text: "temuan " + i },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: "src/app.ts" },
          region: { startLine: i + 1 },
        },
      },
    ],
  }));
it("converts Semgrep, Trivy and npm audit output into Xenon SARIF", async () => {
  const semgrep = scanners.semgrep.convert(
    JSON.stringify({
      runs: [
        {
          tool: {
            driver: {
              rules: [{ id: "python.sqlalchemy.rule", shortDescription: { text: "SQL injection" } }],
            },
          },
          results: [
            {
              ruleId: "python.sqlalchemy.rule",
              level: "ERROR",
              message: { text: "Detected SQLAlchemy injection  \n vector" },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "file:///home/dev/project/src/app.py" },
                    region: { startLine: 81 },
                  },
                },
                { physicalLocation: { artifactLocation: { uri: "ignored.ts" } } },
              ],
            },
          ],
        },
      ],
    }),
  );
  const trivy = scanners.trivy.convert(
    JSON.stringify({
      runs: [
        {
          tool: { driver: { name: "trivy" } },
          results: [
            {
              ruleId: "CVE-2024-1234",
              level: "warning",
              message: { text: "lodash: prototype pollution" },
              locations: [{ physicalLocation: { artifactLocation: { uri: "package-lock.json" }, region: { startLine: 22 } } }],
            },
          ],
        },
      ],
    }),
  );
  const npm = scanners["npm-audit"].convert(
    JSON.stringify({
      auditReportVersion: 2,
      vulnerabilities: {
        lodash: {
          name: "lodash",
          severity: "high",
          range: ">=4.0.0 <4.17.21",
          via: [{ title: "Prototype Pollution", cwe: ["CWE-1321"], name: "lodash" }],
        },
        chalk: { name: "chalk", severity: "moderate", via: ["ansi-regex"] },
      },
    }),
  );
  expect(semgrep).toEqual({
    tool: { driver: { name: "semgrep", rules: [{ id: "python.sqlalchemy.rule" }] } },
    results: [
      {
        ruleId: "python.sqlalchemy.rule",
        level: "error",
        message: { text: "Detected SQLAlchemy injection vector" },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: "home/dev/project/src/app.py" },
              region: { startLine: 81 },
            },
          },
        ],
      },
    ],
  });
  expect(trivy.results[0]).toMatchObject({ ruleId: "CVE-2024-1234", level: "warning" });
  expect(trivy.results[0].locations[0].physicalLocation).toEqual({
    artifactLocation: { uri: "package-lock.json" },
    region: { startLine: 22 },
  });
  expect(npm.results).toEqual([
    {
      ruleId: "npm-audit",
      level: "error",
      message: { text: "lodash · Prototype Pollution · CWE-1321 · >=4.0.0 <4.17.21" },
      locations: [{ physicalLocation: { artifactLocation: { uri: "package.json" } } }],
    },
    {
      ruleId: "npm-audit",
      level: "warning",
      message: { text: "chalk · ansi-regex" },
      locations: [{ physicalLocation: { artifactLocation: { uri: "package.json" } } }],
    },
  ]);
  const { report, dropped } = toSarif([
    semgrep,
    trivy,
    { ...npm, results: [...npm.results, ...result("filler", "note", 250)] },
  ]);
  expect(dropped).toBe(54);
  const findings = await parse(report);
  expect(findings).toHaveLength(200);
  expect(findings.slice(0, 2).map((f) => f.level)).toEqual(["error", "error"]);
  expect(findings.at(-1)?.level).toBe("note");
  expect(findings.filter((f) => f.tool === "trivy")).toHaveLength(1);
  expect(toSarif([{ tool: { driver: { name: "x" } }, results: [] }]).report).toEqual({
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "x" } }, results: [] }],
  });
});
it("skips scanners that are not installed and reports failures without a shell", () => {
  expect(() => scan("semgrep", ".")).toThrow(
    process.env.SEMGREP_INSTALLED ? /failed/ : /is not installed/,
  );
  const missing = spawnSync(
    process.execPath,
    ["apps/cli/main.ts", "scan", "tidak-ada"],
    { encoding: "utf8" },
  );
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("Unknown scanner: tidak-ada");
  const usage = spawnSync(process.execPath, ["apps/cli/main.ts", "salah"], {
    encoding: "utf8",
  });
  expect(usage.stderr).toContain("analyze [goal] [--max n]");
  expect(usage.stderr).toContain("scan [--target dir]");
});
