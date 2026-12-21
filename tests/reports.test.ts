import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "../packages/reports/index.ts";
import { coverage } from "../packages/reports/coverage.ts";
import { describe as tell, normalize, nowhere } from "../packages/reports/normalize.ts";
import { harness } from "./harness.ts";
import type { View } from "../packages/shared/state.ts";
const sample = (name: string) => JSON.parse(readFileSync("fixtures/samples/" + name, "utf8"));
const result = (ruleId: string, uri: string, level = "warning", extra = {}) => ({
  ruleId, level, message: { text: ruleId + " in " + uri },
  locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: 1 } } }], ...extra,
});
const sarif = (...runs: object[][]) => ({
  version: "2.1.0",
  runs: runs.map((results, i) => ({ tool: { driver: { name: "tool" + i, rules: [{ id: "R" }] } }, artifacts: [{ location: { uri: "a.js" } }], results })),
});
it("imports reports from CodeQL, Semgrep, Trivy, ZAP and Nuclei, or says why not", async () => {
  const files = readdirSync("fixtures/samples").filter((f) => f.endsWith(".sarif"));
  expect(files.sort()).toEqual(["codeql-artifact-index.sarif", "codeql.sarif", "nuclei.sarif", "semgrep.sarif", "trivy.sarif", "zap.sarif"]);
  for (const f of files) {
    const { report, dropped } = normalize(sample(f));
    expect(dropped, f).toEqual([]);
    expect((await parse(report)).length, f).toBeGreaterThan(0);
  }
  // Runs that never say what they found are refused with a reason a person can act on.
  expect(() => normalize({ version: "2.1.0", runs: [{ tool: { driver: { name: "CodeQL" } } }] })).toThrow("runs without a results list");
  expect(() => normalize({ version: "2.0.0", runs: [] })).toThrow("Only SARIF 2.1.0");
  expect(() => normalize({ version: "2.1.0" })).toThrow("no runs");
});
it("keeps every finding and key of a report that already fitted", async () => {
  for (const raw of [sample("codeql.sarif"), sample("semgrep.sarif"), sample("trivy.sarif"), sample("zap.sarif"),
    JSON.parse(readFileSync("fixtures/before.json", "utf8")), JSON.parse(readFileSync("fixtures/after.json", "utf8"))])
    expect(await parse(normalize(raw).report)).toEqual(await parse(raw));
});
it("finds files through artifact indexes, takes the first place, and keeps results without one", async () => {
  const [, indexed] = await parse(normalize(sample("codeql-artifact-index.sarif")).report);
  expect(indexed.path).not.toBe(nowhere);
  const two = result("R", "first.js");
  two.locations.push({ physicalLocation: { artifactLocation: { uri: "second.js" }, region: { startLine: 2 } } });
  const out = await parse(normalize(sarif([two, { ruleId: "R", message: { text: "somewhere" } }])).report);
  expect(out.map((f) => f.path).sort()).toEqual([nowhere, "first.js"]);
  // Long paths keep their start and end, so two of them stay apart.
  const long = (end: string) => result("R", "src/" + "x".repeat(300) + end);
  const apart = await parse(normalize(sarif([long("/a.js"), long("/b.js")])).report);
  expect(new Set(apart.map((f) => f.key)).size).toBe(2);
});
it("keeps the most severe 200 results, says what it left out, and points at the original file", async () => {
  const many = [...Array.from({ length: 250 }, (_, i) => result("N" + i, "n.js", "note")), ...Array.from({ length: 10 }, (_, i) => result("E" + i, "e.js", "error"))];
  const { report, dropped } = normalize(sarif(many, ...Array.from({ length: 9 }, () => [result("R", "a.js")])));
  expect(dropped).toEqual([{ code: "late-run", count: 2 }, { code: "over-limit", count: 67 }]);
  expect(tell(dropped)).toBe("2 results in runs after the 8th; 67 results over the limit of 200, the lowest levels first");
  const found = await parse(report);
  expect(found.filter((f) => f.level === "error")).toHaveLength(10);
  expect(found.find((f) => f.rule === "E0")!.refs).toEqual(["runs[0].results[250]"]);
  // Rules and files of a run that lost results are dropped, so nothing in it can look covered.
  expect(report.runs[0].tool).toEqual({ driver: { name: "tool0" } });
  expect(report.runs[1].artifacts).toBeTruthy();
  for (const bad of [{ message: { text: "no rule" } }, { ruleId: "R" }]) {
    const { dropped: d, report: r } = normalize(sarif([result("R", "a.js"), bad]));
    expect(d).toHaveLength(1);
    expect(r.runs[0].tool).toEqual({ driver: { name: "tool0" } });
  }
});
it("never counts a finding cut from a follow-up as covered", async () => {
  const lost = result("R", "a.js", "note");
  const baseline = await parse(sarif([lost]));
  const follow = normalize(sarif([...Array.from({ length: 200 }, (_, i) => result("R", "b" + i + ".js", "error")), lost]));
  expect(follow.dropped).toEqual([{ code: "over-limit", count: 1 }]);
  const after = await parse(follow.report);
  expect(after.some((f) => f.key === baseline[0].key)).toBe(false);
  expect(coverage(follow.report, baseline)[baseline[0].id].status).not.toBe("covered");
  // The same follow-up without the cut would have proved it.
  expect(coverage(sarif([result("R", "c.js")]), baseline)[baseline[0].id].status).toBe("covered");
});
it("shrinks a large report below the request limit and leaves request data behind", async () => {
  const help = "x".repeat(20000);
  const raw = sarif(Array.from({ length: 200 }, (_, i) => result("R" + i, "f" + i + ".js")));
  (raw.runs[0].tool.driver as any).rules = Array.from({ length: 200 }, (_, i) => ({ id: "R" + i, help: { markdown: help } }));
  expect(JSON.stringify(raw).length).toBeGreaterThan(4_000_000);
  expect(JSON.stringify(normalize(raw).report).length).toBeLessThan(1_000_000);
  const zap = JSON.stringify(normalize(sample("zap.sarif")).report);
  expect(zap).not.toContain("zap-synthetic-cookie");
  expect(zap).not.toContain("webRequest");
});
it("shows what was left out, from the server and from the client", async () => {
  const web = harness().browser();
  await web("session", {});
  const state = async () => (await (await web("state")).json()) as View;
  const many = sarif(Array.from({ length: 205 }, (_, i) => result("R" + i, "a.js")));
  expect((await web("import", { version: 0, report: many, dropped: [{ code: "no-rule", count: 2 }, { code: "nonsense", count: 1 }] })).status).toBe(200);
  const s = await state();
  // A list with an unknown code is ignored whole; the server's own count stays.
  expect(s.dropped).toEqual([{ code: "over-limit", count: 5 }]);
  expect(s.history[0].event).toContain("5 left out");
  const refused = await web("import", { version: s.version, report: { version: "2.1.0", runs: [{ tool: { driver: { name: "x" } } }] } });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toContain("runs without a results list");
  await web("import", { version: s.version, report: sarif([result("R", "a.js")]), dropped: [{ code: "no-rule", count: 2 }] });
  expect((await state()).dropped).toEqual([{ code: "no-rule", count: 2 }]);
});

it("keeps findings of web scanners apart by their query, and their headers out", async () => {
  for (const f of ["zap.sarif", "nuclei.sarif"]) {
    const out = await parse(normalize(sample(f)).report);
    // Two findings of one rule on one page that differ only in the query stay two, and look different.
    expect(new Set(out.map((x) => x.path)).size, f).toBe(out.length);
    expect(JSON.stringify(out)).not.toContain("synthetic-cookie");
  }
  const short = sarif([{ ...result("R", "https://shop.example.com/"), message: { text: "found\ncurl -H 'Cookie: s=abc' -H 'Authorization: Basic dXNlcjpwYXNz'" } }]);
  const [one] = await parse(short);
  expect(one.title).not.toContain("abc");
  expect(one.title).not.toContain("dXNlcjpwYXNz");
  // Files are as before: the query of a file name is never part of it.
  expect((await parse(sarif([result("R", "src/a.js?x=1")])))[0].path).toBe("src/a.js");
});
