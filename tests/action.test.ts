import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { View } from "../packages/shared/state.ts";
const top = mkdtempSync(join(tmpdir(), "xenon-action-"));
const port = 8840 + Math.floor(Math.random() * 100),
  url = "http://127.0.0.1:" + port;
let server: ChildProcess;
let cookie = "";
const web = async (path: string, body?: object) => {
  const res = await fetch(url + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", cookie },
    body: body && JSON.stringify(body),
  });
  cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return res.json() as Promise<View & { key: string; error: string }>;
};
beforeAll(async () => {
  server = spawn(process.execPath, ["apps/server/main.ts"], { env: { ...process.env, PORT: String(port), DATA_DIR: join(top, "data"), RATE_LIMIT: "500" }, stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    if (await fetch(url + "/api/health").then((r) => r.ok, () => false)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw Error("server did not start");
}, 20000);
afterAll(() => {
  server.kill();
  rmSync(top, { recursive: true, force: true });
});
/** The action's own script, as GitHub runs it. */
const act = (inputs: Record<string, string>) => {
  const summary = join(top, "summary-" + Math.random());
  writeFileSync(summary, "");
  const out = execFileSync("bash", ["actions/import/run.sh"], {
    env: { PATH: process.env.PATH!, HOME: top, GITHUB_STEP_SUMMARY: summary, INPUT_URL: url, INPUT_MODE: "follow-up", ...inputs },
    encoding: "utf8",
  });
  return { out, summary: readFileSync(summary, "utf8") };
};
it("sends a follow-up from CI, keeps the decisions people made, and writes a summary", async () => {
  await web("session", {});
  let s = await web("state");
  s = (await web("analyze", { version: s.version }), await web("state"));
  const d = s.run!.drafts[0];
  await web("decide", { version: s.version, id: d.id, status: "approved", owner: "Backend", action: d.action, check: d.check });
  const { key } = await web("key", { version: (await web("state")).version });
  const { out, summary } = act({ INPUT_FILE: "fixtures/after.json", INPUT_KEY: key });
  expect(summary).toContain("| Still there | Not seen | New |");
  expect(summary).toContain("| 4 | 2 | 1 |");
  expect(summary).toContain("Not seen is not the same as fixed");
  const after = await web("state");
  expect(after.decisions).toHaveLength(1);
  expect(after.tickets).toHaveLength(1);
  expect(after.after).toHaveLength(5);
  expect(out + summary).not.toContain(key);
  // import must be chosen on purpose, and then it does replace the active report.
  expect(() => act({ INPUT_FILE: "fixtures/after.json", INPUT_KEY: key, INPUT_MODE: "replace" })).toThrow();
  expect(act({ INPUT_FILE: "fixtures/before.json", INPUT_KEY: key, INPUT_MODE: "import" }).summary).toContain("New active report: 6 findings.");
  expect((await web("state")).decisions).toHaveLength(0);
}, 60000);
it("skips with a clear note when there is no key, as in a pull request from a fork", () => {
  const { out, summary } = act({ INPUT_FILE: "fixtures/after.json", INPUT_KEY: "" });
  expect(out).toContain("Pull requests from forks get no secrets");
  expect(summary).toContain("Skipped: no key.");
});
it("does not run with secrets on code from a fork", () => {
  const example = readFileSync("docs/examples/xenon.yml", "utf8");
  expect(example).not.toMatch(/^\s*pull_request_target\s*:/m);
  expect(example).toContain("contents: read");
  const action = readFileSync("actions/import/action.yml", "utf8");
  expect(action).toMatch(/mode:[\s\S]*default: follow-up/);
  // Every action is pinned to a commit.
  for (const use of [...example.matchAll(/uses: (\S+)/g), ...action.matchAll(/uses: (\S+)/g)].map((m) => m[1]))
    if (!use.startsWith("will702/")) expect(use).toMatch(/@[0-9a-f]{40}$/);
});
it("lets several CI runs send at once, reading the new version after a conflict", async () => {
  const { key } = await web("key", { version: (await web("state")).version });
  const { client } = await import("../packages/shared/client.ts");
  process.env.XENON_URL = url;
  process.env.XENON_KEY = key;
  try {
    const report = JSON.parse(readFileSync("fixtures/after.json", "utf8"));
    const results = await Promise.allSettled(Array.from({ length: 3 }, () => client().change("compare", { report }, 5)));
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    // Without retries, only one of them would have got through.
    const once = await Promise.allSettled(Array.from({ length: 3 }, () => client().change("compare", { report }, 1)));
    expect(once.some((r) => r.status === "rejected" && /changed/i.test(String((r as PromiseRejectedResult).reason)))).toBe(true);
  } finally {
    delete process.env.XENON_URL;
    delete process.env.XENON_KEY;
  }
}, 60000);
