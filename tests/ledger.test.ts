import { it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { harness, model } from "./harness.ts";
import { align, compare, parse } from "../packages/reports/index.ts";
import { aliases } from "../packages/agent/tools.ts";
import { ask } from "../packages/agent/ask.ts";
import { analyze } from "../packages/agent/index.ts";
import { verifyChain, type Entry } from "../packages/shared/seal.ts";
import type { View } from "../packages/shared/state.ts";
import before from "../fixtures/before.json";
import after from "../fixtures/after.json";
type Call = { name: string; args?: unknown };
function gemini(turns: Call[][]) {
  const bodies: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, opts: RequestInit) => {
    const parts = turns[bodies.length] ?? [{ name: "inventory" }];
    bodies.push(String(opts.body));
    return Response.json({
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
        candidates: [
        { content: { role: "model", parts: parts.map((c) => ({ functionCall: c })) } },
      ],
    });
  });
  return bodies;
}
const proof = async (web: ReturnType<ReturnType<typeof harness>["browser"]>) =>
  (await (await web("proof")).json()) as { entries: Entry[]; state: string };
it("seals every change and detects edits, gaps and silent state changes", async () => {
  const { browser, db } = harness();
  const web = browser();
  await web("session", {});
  expect(await verifyChain((await proof(web)).entries)).toMatchObject({ ok: true, sealed: 1 });
  await web("analyze", { version: 0 });
  await web("compare", { version: 1, demo: true });
  await web("verify", { version: 2 });
  const { entries, state } = await proof(web);
  expect(entries.map((e) => e.version)).toEqual([0, 1, 2, 3]);
  expect(await verifyChain(entries, state)).toMatchObject({ ok: true, sealed: 4, unsealed: 0 });
  for (const field of ["event", "created", "digest", "hash", "prev"] as const) {
    const copy = structuredClone(entries);
    copy[1][field] = copy[1][field] + "x";
    expect(await verifyChain(copy, state)).toMatchObject({ ok: false, broken: 1 });
  }
  expect((await verifyChain(entries.toSpliced(1, 1), state)).ok).toBe(false);
  expect((await verifyChain(entries.slice(1), state)).ok).toBe(false);
  expect(await verifyChain(entries, state + " ")).toMatchObject({ ok: false, broken: 3 });
  db.prepare("UPDATE history SET event='edited' WHERE version=2").run();
  const tampered = await proof(web);
  expect(await verifyChain(tampered.entries, tampered.state)).toMatchObject({ ok: false, broken: 2 });
  const inserted = { ...entries[0], version: -1, hash: null, event: "fake" };
  expect(await verifyChain([inserted, ...entries], state)).toMatchObject({ ok: false, broken: -1 });
  const other = browser();
  expect((await other("proof")).status).toBe(401);
});
it("keeps old history and starts sealing it after the migration", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("migrations/0001.sql", "utf8"));
  db.exec("INSERT INTO spaces(id,data,event,expires) VALUES('a','{}','old',1)");
  db.exec("UPDATE spaces SET event='first',version=version+1");
  db.exec(readFileSync("migrations/0002.sql", "utf8"));
  const entries = () =>
    db.prepare("SELECT version,created,event,prev,digest,hash FROM history ORDER BY version").all() as unknown as Entry[];
  expect(entries()).toHaveLength(1);
  expect(await verifyChain(entries())).toMatchObject({ ok: false, sealed: 0, unsealed: 1 });
  db.exec("UPDATE spaces SET event='second',version=version+1,head='h',digest='d',changed='t'");
  expect(entries()[1]).toMatchObject({ event: "second", prev: "0".repeat(64), hash: "h", created: "t" });
});
it("hides paths in report text, goals, questions and replayed answers, and restores them for people", async () => {
  const report = structuredClone(before);
  const { uri } = report.runs[0].results[0].locations[0].physicalLocation.artifactLocation;
  report.runs[0].results[0].message.text = "Leak in " + uri + " and lib/private/other.ts";
  const findings = await parse(report);
  const { path, id } = findings.find((f) => f.path === uri)!;
  const base = path.split("/").pop()!;
  const names = aliases(findings);
  const alias = names.path(path);
  expect(names.reveal("Fix " + alias, 450)).toBe("Fix " + path);
  expect(names.reveal(alias, 3)).toBe(alias);
  const clean = (bodies: string[]) => {
    expect(bodies.join()).not.toContain(base);
    expect(bodies.join()).not.toContain("other.ts");
  };
  try {
    let bodies = gemini([
      [{ name: "inventory" }, { name: "evidence", args: { ids: [id] } }],
      [{ name: "propose", args: { items: [{ id, owner: "Backend", action: "Patch " + alias, check: "Test", why: "Risk" }] } }],
      [{ name: "finish", args: { summary: alias + " is risky" } }],
    ]);
    const run = await analyze(findings, "Focus on " + path, model);
    clean(bodies);
    expect(run.drafts[0].action).toBe("Patch " + path);
    expect(run.summary).toContain(path);
    const turns = [
      [{ name: "inventory" }, { name: "evidence", args: { ids: [id] } }],
      [{ name: "answer", args: { text: "See " + alias, cites: [id] } }],
    ];
    bodies = gemini(turns);
    const first = await ask("Why " + base + "?", [], findings, model);
    expect(first.answer).toBe("See " + path);
    clean(bodies);
    bodies = gemini(turns);
    await ask("And now?", [first], findings, model);
    clean(bodies);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("keeps baseline IDs in a follow-up and still demands evidence for citations", async () => {
  const findings = await parse(before),
    next = align(findings, await parse(after)),
    diff = compare(findings, next);
  expect(new Set(next.map((f) => f.id)).size).toBe(next.length);
  for (const f of next)
    expect(findings.find((b) => b.id === f.id)?.key ?? f.key).toBe(f.key);
  expect(diff.added.map((f) => f.id)).toEqual(["XE-107"]);
  try {
    const answer = (cites: string[]) => ({ name: "answer", args: { text: "x", cites } });
    const bodies = gemini([
      [{ name: "inventory" }, answer(["XE-103"])],
      [answer(["XE-107"])],
      [{ name: "compare_reports" }, answer(["XE-107"])],
    ]);
    const reply = await ask("?", [], findings, model, { after: next });
    expect(bodies.at(-1)).toContain("call evidence for XE-103");
    expect(bodies.at(-1)).toContain("call compare_reports for XE-107");
    expect(reply.cites).toEqual(["XE-107"]);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("reports a rejected decision to the agent once", async () => {
  const web = harness({ GEMINI_API_KEY: "fake" }).browser();
  await web("session", {});
  const ids = ["XE-101", "XE-102", "XE-103"];
  try {
    gemini([
      [{ name: "inventory" }, { name: "evidence", args: { ids } }],
      [{ name: "propose", args: { items: ids.map((id) => ({ id, owner: "a", action: "b", check: "c", why: "d" })) } }],
      [{ name: "finish", args: { summary: "s" } }],
    ]);
    await web("analyze", { version: 0 });
    const { run } = (await (await web("state")).json()) as View;
    await web("decide", { ...run!.drafts[0], version: 1, status: "rejected" });
    const bodies = gemini([[{ name: "project_context" }], [{ name: "answer", args: { text: "x" } }]]);
    expect((await web("ask", { version: 2, question: "?" })).status).toBe(200);
    expect(bodies[1]).toContain('"priorDecisions":1');
  } finally {
    vi.unstubAllGlobals();
  }
});
it("masks awkward paths and restores aliases in one pass", async () => {
  const finding = (path: string, i: number) => ({
    id: "XE-" + i, key: path, rule: "R", tool: "T", title: "t", path, level: "error", refs: [], conflict: false,
  });
  const names = aliases(["src/file-02.ts", "lib/x.ts", "a/index.ts", "b/index.ts", "Dockerfile"].map(finding));
  for (const path of [
    "/Users/alice/.aws/credentials",
    "C:\\Users\\alice\\corp-repo\\src\\pay.ts",
    "services/billing/internal/",
    "/home/alice/acme-payments/bin/run",
    "services/acme-payments/cust",
  ])
    expect(names.hide("Leak in " + path + " today")).toBe("Leak in [path] today");
  expect(names.hide("Dockerfile")).toBe("file-05");
  expect(names.hide("index.ts")).toBe("file-03.ts or file-04.ts");
  expect(names.rule("Users.alice.acme.rules.no-eval")).toBe("rules.no-eval");
  expect(names.rule("LOG-01")).toBe("LOG-01");
  expect(names.reveal("see file-01.ts.", 450)).toBe("see src/file-02.ts.");
  const report = structuredClone(before);
  report.runs[0].results[0].message.text = "word ".repeat(33) + "services/acme-payments/customer.ts";
  expect((await parse(report)).map((f) => f.title).join()).not.toContain("acme");
});
