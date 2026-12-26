import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handed, pentest } from "../packages/agent/engage.ts";
import { openEngagement, type Engagement } from "../packages/runner/engage.ts";
import { images, type Name } from "../packages/runner/belt.ts";
import { charter, type Charter } from "../packages/runner/charter.ts";
import { available, pull, type Command, type Result, type ScopeRules } from "../packages/runner/sandbox.ts";
import { sha256 } from "../packages/shared/seal.ts";
import { fake, type Turn } from "./fakes.ts";
import { lab } from "./lab.ts";
import { fakeSandbox } from "./session-fake.ts";

const problem = await available();
afterEach(() => vi.unstubAllGlobals());
const made = (extra: object = {}): Charter =>
  charter.parse({
    version: 1, name: "Shop spring", targets: [{ kind: "host", host: "shop.example.com" }],
    intensity: "intrusive", rps: 10, minutes: 30, excludedPaths: [],
    authorization: { basis: "authorized", holder: "Acme Ltd", reference: "Contract 42", until: "2999-01-01" },
    engine: "xenon", report: "import", ...extra,
  });
const rules: ScopeRules = { hosts: ["shop.example.com"], ports: [80, 443, 3306, 8081], pinned: { "shop.example.com": ["93.184.216.34"] }, rps: 10 };
const tops: string[] = [];
afterEach(() => tops.splice(0).forEach((t) => rmSync(t, { recursive: true, force: true })));
type Fake = ReturnType<typeof fakeSandbox>;
/** A session over a fake sandbox, closed when what it was opened for is over. */
const session = async (c: Charter, answer: Result | ((c: Command) => Result | Promise<Result>), o: object, test: (s: Engagement, f: Fake, home: string) => Promise<void>) => {
  const home = mkdtempSync(join(tmpdir(), "xenon-engagement-"));
  tops.push(home);
  const f = fakeSandbox(answer);
  const s = await openEngagement(c, { home, job: "job-1", rules, open: async () => f.sandbox, ...o });
  try {
    await test(s, f, home);
  } finally {
    await s.close();
  }
};
const row = (o: object) => JSON.stringify(o) + "\n";
const scan = { targets: ["shop.example.com"], ports: "web" } as const;
/** What the port scan prints when two ports of the six it asked answer, one of them a database. */
const ports =
  row({ host: "shop.example.com", port: 443, state: "open" }) +
  row({ host: "shop.example.com", port: 3306, state: "open" }) +
  row({ host: "shop.example.com", port: 22, state: "refused" }) +
  row({ done: 6, open: 2, unanswered: 3, refused: 1 });
const open = { host: "shop.example.com", port: 3306, state: "open" };
const told = { have: ["port_scan"] as Name[] };

it("offers only what this machine has at the signed intensity, and refuses the rest before anything runs", async () => {
  const have = ["port_scan", "http_probe", "fuzz", "crawl", "nonsense"] as Name[];
  await session(made(), { code: 0, output: "" }, { have }, async (s, f) => {
    expect(s.names).toEqual(["port_scan", "http_probe", "crawl", "fuzz"]);
    expect(s.tools.map((t) => t.name)).toEqual(s.names);
    // The network was told the charter's rules, and nothing else.
    expect(f.rules()).toEqual(rules);
    expect(await s.call("vuln_scan", { target: "https://shop.example.com/" })).toEqual({ error: "not allowed: vuln_scan" });
    expect(await s.call("run_command", { command: "id" })).toEqual({ error: "not allowed: run_command" });
    expect(await s.call("port_scan", { targets: ["evil.example.com"], ports: "web" })).toMatchObject({ error: "That host is not among the targets of this engagement." });
    expect(await s.call("port_scan", { targets: ["shop.example.com"], ports: "every" })).toMatchObject({ error: expect.stringContaining("invalid arguments") });
    expect(await s.call("port_scan", { targets: ["shop.example.com"], ports: "web", extra: 1 })).toMatchObject({ error: expect.stringContaining("invalid arguments") });
    expect(f.ran).toEqual([]);
    expect(s.evidence()).toEqual([]);
    expect(s.harvest()).toEqual([]);
    // The first call that runs is the first piece of evidence, whatever came before it.
    expect(await s.call("port_scan", scan)).toMatchObject({ call: "1" });
    expect(f.wrote.map((w) => w[0])).toEqual(["in/.keep", "out/.keep", "in/1.json"]);
  });
  await session(made({ intensity: "passive" }), { code: 0, output: "" }, { have }, async (s) => {
    expect(s.names).toEqual(["port_scan", "http_probe", "crawl"]);
  });
  // With nothing it may use, nothing is opened for long.
  const bare = fakeSandbox({ code: 0, output: "" });
  await expect(
    openEngagement(made({ intensity: "passive" }), { home: "/nowhere", job: "job-1", rules, open: async () => bare.sandbox, have: ["fuzz"] }),
  ).rejects.toThrow("This runner has no tool that an engagement of intensity passive may use. Run: xenon runner belt --get");
  expect(bare.closed).toEqual(["network", "sandbox"]);
});

it("keeps every call as evidence: what a model sees is scrubbed, and the whole output stays on this machine", async () => {
  const log = vi.fn();
  const secrets =
    row({ host: "shop.example.com", port: 8080, state: "open", "set-cookie": "sid=abc123; Path=/" }) +
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc\npassword: hunter2hunter2\n";
  await session(made(), { code: 0, output: secrets + ports }, { ...told, log }, async (s, f) => {
    expect(await s.call("port_scan", scan)).toMatchObject({
      call: "1",
      took: expect.any(Number),
      hosts: [{ host: "shop.example.com", ports: ["443 (HTTPS)", "3306 (MySQL)", "8080 (HTTP)"] }],
      scanned: 6,
      noAnswer: 3,
      refusedByScope: 1,
    });
    expect(s.harvest()).toEqual([
      {
        name: "port_scan",
        results: [
          {
            ruleId: "port-open-3306",
            level: "warning",
            message: { text: "MySQL answers on shop.example.com. It is meant for a private network, not the internet." },
            locations: [{ physicalLocation: { artifactLocation: { uri: "tcp://shop.example.com:3306" } } }],
          },
        ],
      },
    ]);
    // Built by Xenon from typed arguments: a program and its arguments, never a shell line.
    expect(f.ran[0]).toMatchObject({
      command: ["node", "-e", expect.any(String), "http://172.18.0.3:3128", "in/1.json", "10"],
      signal: expect.any(AbortSignal),
    });
    const [e] = s.evidence();
    expect(e).toMatchObject({ n: 1, tool: "port_scan", args: scan, code: 0, hosts: ["shop.example.com"] });
    expect(e.at).toBeGreaterThan(0);
    // A cookie's value is a session, and the rest looks like credentials.
    expect(e.raw).toContain("sid=abc123");
    expect(e.raw).toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(e.raw).toContain("hunter2hunter2");
    for (const secret of ["abc123", "eyJhbGci", "hunter2hunter2"]) expect(e.shown).not.toContain(secret);
    expect(e.shown).toContain("[redacted]");
    expect(e.shown).toContain('"port":443,"state":"open"');
    // A quote counts only for a host the call was pointed at.
    expect(s.seen('"port":443,"state":"open"', "shop.example.com")).toBe(true);
    expect(s.seen('"port":443,"state":"open"', "other.example.com")).toBe(false);
    expect(s.seen("nothing printed this", "shop.example.com")).toBe(false);
    expect(await s.egress()).toBe('{"allowed":3,"blocked":1}');
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^port_scan · \d+ ms · 1 found$/));
  });
});

it("runs a call again exactly as it was, and says whether its words showed again", async () => {
  let runs = 0;
  const first = row(open) + row({ done: 10, open: 1, unanswered: 9, refused: 0 });
  const later = row({ ...open, state: "closed" }) + row({ done: 10, open: 0, unanswered: 9, refused: 1 });
  await session(made(), () => ({ code: 0, output: ++runs <= 2 ? first : later }), told, async (s, f) => {
    await s.call("port_scan", scan);
    const evidence = s.evidence()[0];
    expect(await s.replay(evidence, '"port":3306,"state":"open"')).toBe(true);
    expect(await s.replay(evidence, '"port":3306,"state":"open"')).toBe(false);
    expect(f.ran).toHaveLength(3);
    expect(f.ran[2].command).toEqual(f.ran[0].command);
    expect(f.ran[2].image).toBe(f.ran[0].image);
    // Each run is kept, under the number of the call it repeats.
    expect(s.evidence().map((e) => [e.n, e.args])).toEqual([1, 1, 1].map((n) => [n, scan]));
    expect(s.harvest()[0].results).toHaveLength(1);
    // With less than a minute left nothing is run again, and that is said by saying nothing.
    await session(made(), { code: 0, output: first }, { ...told, ms: 30000 }, async (late) => {
      await late.call("port_scan", scan);
      expect(await late.replay(late.evidence()[0], '"port":3306"')).toBeUndefined();
      expect(late.evidence()).toHaveLength(1);
    });
  });
});

it("runs one call at a time, whatever asks how often", async () => {
  // The first call waits until the test lets it go; the others answer at once.
  let held = false, release = () => {};
  const answer = async () => {
    if (!held) {
      held = true;
      await new Promise<void>((done) => (release = done));
    }
    return { code: 0, output: ports };
  };
  await session(made(), answer, told, async (s, f) => {
      const both = [s.call("port_scan", scan), s.call("port_scan", scan), s.call("port_scan", scan)];
      await new Promise((done) => setTimeout(done, 30));
      expect(f.ran).toHaveLength(1);
      release();
      const out = await Promise.all(both);
      expect(out.map((o) => (o as { call: string }).call)).toEqual(["1", "2", "3"]);
      expect(f.ran).toHaveLength(3);
  });
});

it("says so when a tool ended badly, was stopped, or Docker went", async () => {
  const last = "usage: something went wrong\nline2\nline3\nline4\nline5\n";
  await session(made(), { code: 2, output: last }, told, async (s) => {
    expect(await s.call("port_scan", scan)).toMatchObject({ trouble: "It ended with exit code 2. line2\nline3\nline4\nline5" });
    expect(s.problem()).toBeUndefined();
  });
  await session(made(), { code: 137, output: "", stopped: "time" }, told, async (s) => {
    expect(await s.call("port_scan", scan)).toMatchObject({ stopped: "It was stopped: time." });
  });
  // What says whether Docker is still here is told, for this test.
  await session(made(), { code: 125, output: "" }, { ...told, gone: async () => "Docker is not running." }, async (s, f) => {
    expect(await s.call("port_scan", scan)).toMatchObject({ call: "1", trouble: "Docker stopped on this machine during the engagement. Docker is not running." });
    expect(s.problem()).toBe("Docker stopped on this machine during the engagement. Docker is not running.");
    expect(await s.call("port_scan", scan)).toEqual({ error: "Docker stopped on this machine during the engagement. Docker is not running." });
    expect(f.ran).toHaveLength(1);
  });
  // A failure of Docker's that is not Docker going away is only the tool's.
  await session(made(), { code: 126, output: "permission denied" }, { ...told, gone: async () => undefined }, async (s) => {
    expect(await s.call("port_scan", scan)).toMatchObject({ trouble: "It ended with exit code 126. permission denied" });
    expect(s.problem()).toBeUndefined();
  });
});

it("stops at the time that was signed, and says why a call after that is refused", async () => {
  await session(made(), { code: 0, output: ports }, { ...told, ms: 60 }, async (s, f) => {
    await new Promise((done) => setTimeout(done, 120));
    expect(await s.call("port_scan", scan)).toEqual({ error: "It ran out of the time that was signed." });
    expect(f.ran).toEqual([]);
    expect(s.problem()).toBe("It ran out of the time that was signed.");
  });
  // Ran out after everything was done: nothing was refused, so nothing is wrong.
  await session(made(), { code: 0, output: ports }, { ...told, ms: 150 }, async (s) => {
    await s.call("port_scan", scan);
    await new Promise((done) => setTimeout(done, 200));
    expect(s.problem()).toBeUndefined();
  });
  const called = new AbortController();
  await session(made(), { code: 0, output: ports }, { ...told, signal: called.signal }, async (s) => {
    called.abort();
    expect(await s.call("port_scan", scan)).toEqual({ error: "It was called off." });
  });
  const lost = new AbortController();
  await session(made(), { code: 0, output: ports }, { ...told, signal: lost.signal }, async (s) => {
    lost.abort("Its lease was not renewed, so it was called off or ran out.");
    expect(await s.call("port_scan", scan)).toEqual({ error: "Its lease was not renewed, so it was called off or ran out." });
  });
});

it("keeps everything on this machine, where only this user can read it, with a hash for each piece", async () => {
  await session(made(), { code: 0, output: ports }, { ...told, job: "job-42" }, async (s, _f, home) => {
    await s.call("port_scan", scan);
    const report = JSON.stringify({ version: "2.1.0", runs: [] });
    const dir = await s.save(report, '{"allowed":3,"blocked":1}', { summary: "Every target was looked at." });
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
    const files = walk(dir);
    expect(dir).toBe(join(home, "engagements", "job-42"));
    expect(files.map((p) => p.slice(dir.length + 1)).sort()).toEqual([
      "charter.json", "egress.log", "evidence/001-port_scan.txt", "manifest.json", "report.sarif", "run.json",
    ]);
    for (const d of [join(home, "engagements"), dir, join(dir, "evidence")]) expect(statSync(d).mode & 0o777, d).toBe(0o700);
    for (const p of files) expect(statSync(p).mode & 0o777, p).toBe(0o600);
    const e = s.evidence()[0];
    expect(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"))).toEqual({
      report: await sha256(report),
      evidence: [{ file: "evidence/001-port_scan.txt", sha256: await sha256(e.raw) }],
    });
    expect(readFileSync(join(dir, "charter.json"), "utf8")).toBe(JSON.stringify(made(), null, 2));
    expect(readFileSync(join(dir, "report.sarif"), "utf8")).toBe(report);
    expect(readFileSync(join(dir, "egress.log"), "utf8")).toBe('{"allowed":3,"blocked":1}');
    expect(JSON.parse(readFileSync(join(dir, "run.json"), "utf8"))).toEqual({ summary: "Every target was looked at." });
    const [head, ...rest] = readFileSync(join(dir, "evidence/001-port_scan.txt"), "utf8").split("\n\n");
    expect(JSON.parse(head)).toMatchObject({ tool: "port_scan", args: scan, code: 0, hosts: ["shop.example.com"], at: new Date(e.at).toISOString() });
    expect(rest.join("\n\n")).toBe(e.raw);
  });
  // Nothing is kept under a name that would not stay a folder.
  await session(made(), { code: 0, output: ports }, { ...told, job: "../elsewhere" }, async (s) => {
    await expect(s.save("{}", "", {})).rejects.toThrow("That job has no name a folder can have.");
  });
});

describe.skipIf(problem)("an engagement on a real sandbox", { timeout: 300000 }, () => {
  let site: ReturnType<typeof lab> | undefined;
  // Brought beforehand, as a runner does: an engagement itself fetches nothing.
  beforeAll(async () => {
    await pull(images.httpx);
    await pull(images.katana);
    site = lab();
  }, 600000);
  afterAll(() => site?.stop());
  const c = (extra: object = {}) => charter.parse({ ...made(), targets: [{ kind: "host", host: "lab.example.com" }], rps: 50, ...extra });
  const open = (home: string, o: object = {}, charter = c()) =>
    openEngagement(charter, { home, job: "job-live", ms: 120000, resolve: async () => [site!.ip], lab: [site!.ip], ...o });
  const home = () => {
    const dir = mkdtempSync(join(tmpdir(), "xenon-engagement-"));
    tops.push(dir);
    return dir;
  };

  it("a model probes the lab through the proxy, and reports only what the probe printed", async () => {
    const origin = "http://lab.example.com:8081";
    const quote = '"title":"Xenon lab for the test suite"';
    const summary = "The lab was probed and crawled. One address it points to is outside the charter and was not reached.";
    const turns: Turn[] = [
      // The second address answers with a redirect to a host the charter does not name.
      [{ name: "http_probe", args: { urls: [origin + "/", origin + "/go"] } }],
      [{ name: "report_finding", args: { target: "lab.example.com", url: origin + "/", tool: "http_probe", quote, rule: "lab-title", title: "The lab says what it is", level: "note", why: "Its title says so.", fix: "Say less." } }],
      // Made up, so it is refused against what the tool really printed.
      [{ name: "report_finding", args: { target: "lab.example.com", url: origin + "/", tool: "http_probe", quote: '"title":"A title that was never there"', rule: "invented", title: "Not shown", level: "error", why: "Nothing shows this." } }],
      [{ name: "crawl", args: { url: origin + "/", depth: 1, pages: 20 } }],
      [{ name: "finish_engagement", args: { summary } }],
    ];
    const { sent, fetch } = fake("anthropic", (n) => turns[n] as Turn);
    const s = await open(home());
    try {
      // An address is in scope by name only, as the charter names it.
      expect(await s.call("http_probe", { urls: ["http://" + site!.ip + ":8081/"] })).toMatchObject({ error: site!.ip + " is not among the targets of this engagement." });
      expect(await s.call("http_probe", { urls: ["https://outside.example.com/"] })).toMatchObject({ error: "outside.example.com is not among the targets of this engagement." });
      expect(s.evidence()).toEqual([]);
      const run = await pentest(s, c(), { provider: "anthropic", model: "claude-test", key: "synthetic-model-key", fetch }, { log: () => {} });
      expect(run).toMatchObject({ calls: 2, reported: [{ id: "M1", rule: "lab-title", target: "lab.example.com", call: 1, again: true }], summary });
      expect(run.stopped).toBeUndefined();
      // The tool's own findings are the base of the report.
      const own = s.harvest().flatMap((h) => h.results.map((r) => h.name + " " + r.ruleId));
      expect(own).toEqual(expect.arrayContaining(["http_probe http-server-version", "http_probe http-framing-open", "http_probe http-no-nosniff", "http_probe http-cookie-no-httponly"]));
      const [probe, crawl] = s.evidence();
      expect(s.evidence().map((e) => [e.n, e.tool, e.code])).toEqual([[1, "http_probe", 0], [2, "crawl", 0], [1, "http_probe", 0]]);
      expect(probe.shown).toContain(quote);
      expect(probe.hosts).toEqual(["lab.example.com"]);
      expect(crawl.raw).toContain("/search?q=xenon");
      // What the model saw of what came back from the target holds no cookie's value.
      expect(probe.raw).toContain("abc123");
      for (const e of s.evidence()) expect(e.shown).not.toContain("abc123");
      expect(sent.at(-1)!.body).toContain("The quote is not in what any tool printed about lab.example.com");
      // The proxy let out only the lab, and said no to where its redirect points.
      const j = JSON.parse(await s.egress());
      expect(j.lines.filter((l: { ok: boolean }) => l.ok).map((l: { host: string; port: number }) => l.host + ":" + l.port)).toEqual(expect.arrayContaining(["lab.example.com:8081"]));
      expect(j.lines.filter((l: { ok: boolean }) => l.ok).every((l: { host: string }) => l.host === "lab.example.com")).toBe(true);
      expect(j.lines.some((l: { host: string; port: number; ok: boolean; why: string }) => !l.ok && l.host === "outside.example.com" && l.port === 443 && l.why === "that host is not in scope")).toBe(true);
      const dir = await s.save(JSON.stringify({ version: "2.1.0", runs: [] }), await s.egress(), run);
      expect(readdirSync(dir).sort()).toEqual(["charter.json", "egress.log", "evidence", "manifest.json", "report.sarif", "run.json"]);
      expect(readdirSync(join(dir, "evidence")).sort()).toEqual(["001-http_probe-2.txt", "001-http_probe.txt", "002-crawl.txt"]);
      const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
      expect(manifest.evidence.map((m: { file: string }) => m.file)).toEqual(["evidence/001-http_probe.txt", "evidence/002-crawl.txt", "evidence/001-http_probe-2.txt"]);
      expect(manifest.evidence.map((m: { sha256: string }) => m.sha256)).toEqual(await Promise.all(s.evidence().map((e) => sha256(e.raw))));
      expect(handed(run.reported)[0]).toMatchObject({ ruleId: "xenon-lab-title", level: "note", locations: [{ physicalLocation: { artifactLocation: { uri: origin + "/" } } }] });
    } finally {
      await s.close();
    }
  });

  it("kills the tool the moment it is called off, and fetches nothing while it runs", async () => {
    const halt = new AbortController();
    // The tools whose files and images are here: a tool whose file is missing says so at once.
    const have = ["port_scan", "http_probe", "crawl"] as Name[];
    const s = await open(home(), { signal: halt.signal, have }, c({ intensity: "standard" }));
    try {
      // Last, every port of the lab through the proxy: long enough to be running when the call comes.
      const all = s.call("port_scan", { targets: ["lab.example.com"], ports: "all" });
      await new Promise((done) => setTimeout(done, 2000));
      const t = Date.now();
      halt.abort();
      expect(await all).toMatchObject({ stopped: "It was stopped: cancelled." });
      // Stopped by Xenon at once, not at the end of what it was doing.
      expect(Date.now() - t).toBeLessThan(5000);
      expect(s.evidence().at(-1)!.stopped).toBe("cancelled");
    } finally {
      await s.close();
    }
    // A tool whose file is not here says so at once, and fetches nothing: the engagement is not the moment.
    const late = await open(home(), { have: ["fuzz", "sqli_check", "vuln_scan"] as Name[] });
    try {
      const t = Date.now();
      const missing = (file: string) => ({ error: "The " + file + " file is not on this machine. Run: xenon runner belt --get" });
      expect(await late.call("fuzz", { url: "http://lab.example.com:8081/", list: "leaks" })).toEqual(missing("ffuf"));
      expect(await late.call("sqli_check", { url: "http://lab.example.com:8081/item?id=1" })).toEqual(missing("sqlmap"));
      expect(await late.call("vuln_scan", { target: "http://lab.example.com:8081/" })).toEqual(missing("templates"));
      expect(Date.now() - t).toBeLessThan(15000);
      expect(late.evidence()).toEqual([]);
    } finally {
      await late.close();
    }
  });
});
