import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { auditProject } from "../packages/runner/audit.ts";
import { project } from "../packages/runner/session.ts";
import type { Command, Result, Sandbox } from "../packages/runner/sandbox.ts";
import type { Work } from "../packages/runner/git.ts";
import { securityAudit } from "../packages/runner/skills.ts";
import { available } from "../packages/runner/sandbox.ts";
import { exec } from "../packages/runner/exec.ts";
import type { Engine } from "../packages/providers/index.ts";
import { fake, type Turn } from "./fakes.ts";
import { harness, jar } from "./harness.ts";
import { passkey } from "./passkey.ts";

const read = (path: string) => readFileSync(new URL("./fixtures/audit/" + path, import.meta.url), "utf8");
const problem = await available();
afterEach(() => vi.unstubAllGlobals());
const tops: string[] = [];
afterEach(() => tops.splice(0).forEach((t) => rmSync(t, { recursive: true, force: true })));
const home = () => {
  const d = mkdtempSync(join(tmpdir(), "xenon-audit-runner-"));
  tops.push(d);
  return d;
};

/** A checkout as the audit reads it: files by path, and what a search finds. */
const checkout = (files: Record<string, string>, base = "b".repeat(40)) => {
  const prefixes: string[] = [], asked: string[] = [];
  const work = {
    list: async () => Object.keys(files).sort(),
    read: async (path: string) => (path in files ? (asked.push(path), Buffer.from(files[path])) : undefined),
    search: async (words: string) =>
      Object.entries(files).flatMap(([path, body]) =>
        body.split("\n").flatMap((line, i) => (line.toLowerCase().includes(words.toLowerCase()) ? [{ path, line: i + 1 }] : [])),
      ),
    tar: async (prefix = "") => (prefixes.push(prefix), Buffer.from("tar of " + prefix)),
  } as unknown as Work;
  return { base, work, prefixes, asked };
};
/** A sandbox that remembers what it was filled with, asked to write, run and read. */
const sandbox = (o: { plan?: string; exit?: number; stopped?: Result["stopped"] } = {}) => {
  const state = { filled: [] as Buffer[], wrote: [] as string[], ran: [] as Command[], read: [] as string[], closed: 0 };
  const box = {
    fill: async (tar: Buffer) => void state.filled.push(tar),
    write: async (path: string) => void state.wrote.push(path),
    run: async (c: Command): Promise<Result> => (state.ran.push(c), { code: o.exit ?? 0, output: o.exit ? "Error: cannot read the tree" : "", ...(o.stopped ? { stopped: o.stopped } : {}) }),
    read: async (path: string) => (state.read.push(path), o.plan === undefined ? undefined : Buffer.from(o.plan)),
    close: async () => void state.closed++,
  } as unknown as Sandbox;
  return { state, open: (async () => box) as unknown as typeof import("../packages/runner/sandbox.ts").openSandbox };
};
const skill = { name: securityAudit.name, dir: "/home/skills/security-audit/skills/security-audit", commit: securityAudit.commit, read: (path: string) => read("skill/" + path) };
const good = {
  category: "command-injection",
  title: "Request query reaches exec",
  file: "app/handler.js",
  line: 3,
  severity: "high",
  quote: 'exec("ls " + req.query.dir)',
  why: "Anyone who can send a folder name runs a shell command of their choosing.",
  fix: "Split the argument on spaces and pass the words as an argv array without a shell.",
};
const turns: Turn[] = [
  [{ name: "read_file", args: { path: "app/handler.js" } }],
  [{ name: "submit_unit_findings", args: { findings: [good] } }],
  [{ name: "read_file", args: { path: "app/handler.js" } }],
  [{ name: "verdict", args: { verdict: "confirmed", why: "The query reaches exec with no check on it." } }],
];
const plan = JSON.stringify({ units: [{ id: "u01", files: ["app/handler.js", "app/format.js"] }] });
const files = (): Record<string, string> => ({
  "app/handler.js": read("app/handler.js"),
  "app/format.js": read("app/format.js"),
  "config/settings.yml": read("config/settings.yml"),
});
type Options = Parameters<typeof auditProject>[1];
const go = async (o: Partial<Pick<Options, "checkout" | "skill" | "pack">> & { turns?: Turn[] } = {}, record = files(), box = sandbox({ plan })) => {
  const { sent, fetch } = fake("openai", (n) => (o.turns ?? turns)[n] as Turn);
  const work = checkout(record);
  const pack = vi.fn(async () => ({ code: 0, out: Buffer.from("the skill, packed"), err: "", cut: 0 }));
  const got = vi.fn(async () => skill);
  const out = await auditProject(project.parse({ source: "/tmp/shop", branch: "main", shareCode: true }), {
    name: "shop", home: home(), engine: { provider: "openai", model: "test-model", key: "synthetic-model-key", fetch: fetch as never },
    checkout: async () => work, open: box.open, skill: got as never, pack, ...o,
  });
  return { out, sent, work, box, pack, got };
};

it("reads the checkout as it stands, plans it with the skill in a sandbox that has no network, and keeps the report", async () => {
  const { out, work, box, pack, got } = await go();
  // The skill at the commit Xenon reviewed, fetched once; the checkout fetched at its head and only read.
  expect(got).toHaveBeenCalledTimes(1);
  expect(out.base).toBe("b".repeat(40));
  expect(out.skill).toEqual({ name: "security-audit", commit: securityAudit.commit });
  // The skill and the whole checkout go into the sandbox, and nothing else of this machine does.
  // The skill's own folder is what goes in, by its name: a repository can hold more than the skill.
  expect(pack).toHaveBeenCalledWith("tar", ["-cf", "-", "-C", "/home/skills/security-audit/skills", "security-audit"], expect.objectContaining({ env: expect.objectContaining({ COPYFILE_DISABLE: "1" }) }));
  expect(box.state.filled).toEqual([Buffer.from("the skill, packed"), Buffer.from("tar of repo/")]);
  expect(work.prefixes).toEqual(["repo/"]);
  expect(box.state.wrote).toEqual(["out/.keep"]);
  // The planner is the skill's own script, run with node inside the sandbox: no network, no shell, an argument
  // list, and both its streams kept, since what it says when it fails is the only saying of why.
  expect(box.state.ran).toEqual([{ command: ["node", "/work/security-audit/unit-review/plan-units.cjs", "--repo", "/work/repo", "--out", "/work/out"], ms: 10 * 60000 }]);
  expect(box.state.ran[0].network).toBeUndefined();
  expect(box.state.read).toEqual(["out/plan.json"]);
  // Only files of the unit were read: each once whole for the packet, and again when the model asked for one.
  expect(work.asked).toEqual(["app/handler.js", "app/format.js", "app/handler.js", "app/handler.js"]);
  // Kept on this machine, private, with how it went beside it.
  expect(out.dir).toMatch(new RegExp("/audits/shop-\\d{4}-\\d{2}-\\d{2}T[\\d-]+Z$"));
  expect(readdirSync(out.dir).sort()).toEqual(["report.sarif", "run.json"]);
  for (const f of ["report.sarif", "run.json"]) expect(statSync(join(out.dir, f)).mode & 0o777, f).toBe(0o600);
  const report = JSON.parse(out.sarif);
  expect(report.version).toBe("2.1.0");
  expect(report.runs).toEqual([
    expect.objectContaining({
      tool: { driver: { name: "security-audit", rules: [{ id: "command-injection" }] } },
      results: [expect.objectContaining({ ruleId: "command-injection", level: "error" })],
    }),
  ]);
  expect(JSON.parse(readFileSync(join(out.dir, "run.json"), "utf8"))).toEqual({ project: "shop", base: "b".repeat(40), skill: out.skill, model: "OpenAI test-model", units: 1, usage: out.usage, dropped: 0, stopped: null });
  expect(out).toMatchObject({ units: 1, dropped: 0, model: "OpenAI test-model" });
  expect(out.stopped).toBeUndefined();
  // The sandbox is gone.
  expect(box.state.closed).toBe(1);
});

/** The fixture's files, and a key in one of the unit's files. */
const secret = () => ({ ...files(), "app/format.js": files()["app/format.js"] + "\nconst key = \'sk-live-abcdef0123456789\';\n" });
const searchFirst: Turn[] = [
  [{ name: "search_code", args: { text: "sk-live" } }],
  [{ name: "submit_unit_findings", args: { findings: [good] } }],
  [{ name: "read_file", args: { path: "app/handler.js" } }],
  [{ name: "verdict", args: { verdict: "confirmed", why: "The query reaches exec with no check on it." } }],
];
it("shows a model the code with secrets hidden, in a file it reads whole and in a line a search finds", async () => {
  const { sent } = await go({ turns: searchFirst }, secret());
  const shown = sent.map((s) => s.body).join("\n");
  // The reviewer reads the file whole: the key is hidden in what it is shown. The search's answer
  // names the line through the cleaned file as well.
  expect(shown).toContain("const key = '[hidden by Xenon]';");
  expect(shown).toContain("app/format.js:");
  expect(shown).not.toContain("sk-live-abcdef0123456789");
});

it("refuses a project whose code a model may not see, and a name a folder cannot have", async () => {
  const made = checkout(files());
  const engine: Engine = { provider: "openai", model: "test-model", key: "k", fetch: (async () => { throw Error("not asked"); }) as never };
  await expect(auditProject(project.parse({ source: "/tmp/shop", branch: "main" }), { name: "shop", home: home(), engine, checkout: async () => made, open: sandbox().open })).rejects.toThrow(
    'A model would see the code of this project. Set "shareCode": true for it first.',
  );
  await expect(auditProject(project.parse({ source: "/tmp/shop", branch: "main", shareCode: true }), { name: "../elsewhere", home: home(), engine, checkout: async () => made, open: sandbox().open })).rejects.toThrow(
    "That project has no name a folder can have.",
  );
});

it("says plainly when the skill's planner fails, runs out of time or memory, or writes no plan, and the sandbox is gone each time", async () => {
  const engine: Engine = { provider: "openai", model: "test-model", key: "k", fetch: (async () => { throw Error("not asked"); }) as never };
  const on = { checkout: async () => checkout(files()), skill: (async () => skill) as never, pack: async () => ({ code: 0, out: Buffer.from("x"), err: "", cut: 0 }) };
  const own = { source: "/tmp/shop", branch: "main", shareCode: true };
  for (const [box, said] of [
    [sandbox({ exit: 1 }), "The skill's planner failed (exit 1): Error: cannot read the tree"],
    [sandbox({ stopped: "time" }), "The skill's planner did not finish in ten minutes."],
    [sandbox({ stopped: "memory" }), "The skill's planner ran out of memory"],
    [sandbox(), "The skill's planner wrote no plan."],
    [sandbox({ stopped: "cancelled" }), "It was called off."],
  ] as const) {
    await expect(auditProject(project.parse(own), { name: "shop", home: home(), engine, open: box.open, ...on })).rejects.toThrow(said);
    expect(box.state.closed).toBe(1);
  }
  // A skill that cannot be packed goes nowhere.
  const kept = sandbox({ plan });
  await expect(
    auditProject(project.parse(own), { name: "shop", home: home(), engine, open: kept.open, ...on, pack: async () => ({ code: 1, out: Buffer.alloc(0), err: "tar: can't read", cut: 0 }) }),
  ).rejects.toThrow("The skill could not be packed to go into the sandbox: tar: can't read");
  expect(kept.state.closed).toBe(1);
});

const origin = "http://localhost";
const reply = (res: Response) => res.json() as Promise<any>;
/** A workspace with a paired runner, as the engagement tests make one. */
async function setup() {
  const h = harness({ XENON_FEATURES: "accounts,jobs,sites,engagements", XENON_ORIGIN: origin });
  const web = jar(h),
    key = passkey(origin);
  await web.go("session", {});
  expect((await web.go("account/register", key.create(await reply(await web.go("account/register-options", { name: "t" }))))).status).toBe(200);
  const post = (path: string, body: object, bearer?: string) =>
    h.app.request(
      "http://localhost/api/runner/" + path,
      { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...(bearer ? { authorization: "Bearer " + bearer } : {}) } },
      h.env,
    );
  const { code } = await reply(await web.go("jobs/pair", { name: "lab" }));
  const me = await reply(await post("pair", { code }));
  const call = async (step: string, body: object, bearer: string = me.key) => {
    const res = await post(step, body, bearer);
    return { status: res.status, out: await reply(res) };
  };
  const events = async () => ((await reply(await web.go("proof"))).entries as { event: string }[]).map((e) => e.event);
  return { web, call, events };
}
const finding = {
  ruleId: "command-injection",
  level: "error",
  message: { text: "Request query reaches exec" },
  locations: [{ physicalLocation: { artifactLocation: { uri: "app/handler.js" }, region: { startLine: 3 } } }],
};
const report = { version: "2.1.0", runs: [{ tool: { driver: { name: "security-audit", rules: [{ id: "command-injection" }] } }, results: [finding] }] };
const said = { project: "shop", commit: "c".repeat(40), skill: { name: "security-audit", commit: securityAudit.commit }, model: "OpenAI test-model", units: 4, as: "import", report };

it("a runner hands an audit's report to the workspace as its report, and again as a follow-up to compare with it", async () => {
  const s = await setup();
  expect(await s.call("audited", said)).toMatchObject({ status: 200, out: { ok: true, levels: { error: 1 } } });
  expect((await s.web.state()).findings).toEqual([expect.objectContaining({ rule: "command-injection", level: "error", path: "app/handler.js" })]);
  expect(await s.events()).toEqual(
    expect.arrayContaining([expect.stringMatching(/^Report imported · 1 findings · [0-9a-f-]{36} · audit security-audit · shop · commit cccccccccccc · OpenAI test-model$/)]),
  );
  // A follow-up changes nothing in the report: it is loaded beside it to compare, and what was not whole is said.
  expect(await s.call("audited", { ...said, as: "compare", stopped: "2 units were not reviewed", report })).toMatchObject({ status: 200, out: { ok: true, levels: {} } });
  expect((await s.web.state()).findings).toHaveLength(1);
  expect((await s.web.state()).after).toHaveLength(1);
  expect(await s.events()).toEqual(
    expect.arrayContaining([expect.stringMatching(/^Follow-up loaded · 0 not seen · [0-9a-f-]{36} · audit security-audit · shop · commit cccccccccccc · OpenAI test-model · 2 units were not reviewed$/)]),
  );
});

it("only a paired runner may hand over an audit, and only one that is whole enough to read", async () => {
  const s = await setup();
  expect((await s.call("audited", said, "xr_" + "0".repeat(60))).status).toBe(401);
  for (const bad of [
    { ...said, commit: "abc" },
    { ...said, skill: { name: "nobody", commit: securityAudit.commit } },
    { ...said, as: "replace" },
    { ...said, report: "not a report" },
    { ...said, report: { version: "1.0.0", runs: [] } },
    { ...said, project: "../elsewhere" },
  ])
    expect((await s.call("audited", bad)).status, JSON.stringify(bad).slice(0, 80)).toBe(400);
  expect((await s.events()).some((e) => e.startsWith("Report imported") || e.startsWith("Follow-up loaded"))).toBe(false);
});

/** Whether Docker is here and GitHub can be reached: the real skill is fetched for the one test that needs it. */
const online = !problem && (await fetch("https://github.com", { method: "HEAD", signal: AbortSignal.timeout(10000) }).then(
  (r) => r.ok,
  () => false,
));
it.skipIf(!online)("plans a checkout with the real skill, fetched at its reviewed commit, in a real sandbox with no network", async () => {
  // The fixtures as a checkout on disk, packed under `repo/` the way a repository's tree would be.
  const tree = mkdtempSync(join(tmpdir(), "xenon-audit-tree-"));
  tops.push(tree);
  mkdirSync(join(tree, "repo"));
  cpSync(new URL("./fixtures/audit/app", import.meta.url), join(tree, "repo", "app"), { recursive: true });
  const work = {
    list: async () => ["app/format.js", "app/handler.js"],
    read: async (path: string) => readFileSync(join(tree, "repo", path)),
    search: async () => [],
    tar: async () => (await exec("tar", ["-cf", "-", "-C", tree, "repo"], { env: { ...process.env, COPYFILE_DISABLE: "1" } })).out,
  } as unknown as Work;
  const { fetch } = fake("openai", (n) => turns[n] as Turn);
  const logs: string[] = [];
  const out = await auditProject(project.parse({ source: "/tmp/shop", branch: "main", shareCode: true }), {
    name: "shop",
    home: home(),
    engine: { provider: "openai", model: "test-model", key: "synthetic-model-key", fetch: fetch as never },
    checkout: async () => ({ base: "b".repeat(40), work }),
    most: 1,
    log: (l) => logs.push(l),
  });
  // The skill was fetched at exactly the commit Xenon reviewed, and its own planner cut the checkout.
  expect(logs).toContainEqual(expect.stringMatching(/^security-audit at ff8913ca9000$/));
  expect(out.skill.commit).toBe(securityAudit.commit);
  expect(out.units).toBe(1);
  expect(out.stopped).toBeUndefined();
  expect(JSON.parse(out.sarif).runs[0].tool.driver.name).toBe("security-audit");
  expect(readFileSync(join(out.dir, "run.json"), "utf8")).toContain('"units": 1');
}, 10 * 60000);

