import { afterEach, describe, expect, it, vi } from "vitest";
import { analyze } from "../packages/agent/index.ts";
import { ask } from "../packages/agent/ask.ts";
import { loop } from "../packages/agent/loop.ts";
import { verifyFixes } from "../packages/agent/verify.ts";
import { checkAddresses, checkBase, isPublic } from "../packages/providers/address.ts";
import {
  complete,
  missing,
  probe,
  providers,
  type Engine,
  type Provider,
} from "../packages/providers/index.ts";
import { cost, models } from "../packages/providers/models.ts";
import { align, parse } from "../packages/reports/index.ts";
import { coverage } from "../packages/reports/coverage.ts";
import { scanners, toSarif } from "../packages/reports/scans.ts";
import { pinnedFetch } from "../apps/server/bindings.ts";
import type { View } from "../packages/shared/state.ts";
import { harness, jar } from "./harness.ts";
import { fake, type Call, type Turn } from "./fakes.ts";
import before from "../fixtures/before.json";
import after from "../fixtures/after.json";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const secret = "sk-test-KEY0123456789";
const engine = (provider: Provider): Engine => ({
  provider,
  model: models[provider][0]?.id ?? "some/model",
  key: secret,
  ...(provider === "compatible"
    ? { base: "https://models.example.com/v1", fetch: (url, init) => fetch(url, init) }
    : {}),
});
const item = (id: string) => ({ id, owner: "Backend", action: "Fix it", check: "Test it", why: "Risk" });
const ids = ["XE-101", "XE-102", "XE-103"];
const script: Turn[] = [
  [{ name: "project_context" }, { name: "inventory" }],
  [{ name: "propose", args: { items: [item("XE-101")] } }],
  "Let me think about that.",
  [{ name: "evidence", args: { ids } }],
  [{ name: "propose", args: { items: ids.map(item) } }, { name: "finish", args: { summary: "Done" } }],
];
describe.each(providers)("%s", (provider) => {
  it("runs the same triage with the same result", async () => {
    const { sent } = fake(provider, (n) => script[n]);
    const run = await analyze(await parse(before), "release", engine(provider));
    expect(run.drafts.map((d) => d.id)).toEqual(ids);
    expect(run.summary).toBe("Done");
    expect(run.stopped).toBeUndefined();
    expect(run.usage).toMatchObject({ calls: 5, input: 500, output: 100 });
    expect(run.usage!.cost === undefined).toBe(provider === "compatible");
    // The refusal went back, then the reminder, in that order.
    expect(sent[2].body).toContain("unverified: call evidence for XE-101");
    expect(sent[3].body).toContain("Answer only by calling one of the tools.");
    // The provider's own turn is replayed untouched.
    if (provider === "gemini") expect(sent[4].body).toContain('"thoughtSignature":"signed"');
    if (provider === "openai") {
      expect(sent[4].body).toContain('"encrypted_content":"opaque"');
      expect(sent[0].body).toContain('"store":false');
    }
    for (const { body, url, headers } of sent) {
      expect(body + url).not.toContain(secret);
      expect(JSON.stringify(headers)).toContain(secret);
    }
  });
  it("carries a conversation", async () => {
    const { sent } = fake(provider, () => [{ name: "answer", args: { text: "Fine", cites: [] } }]);
    const past = { id: "1", question: "First?", answer: "One.", cites: [], created: "" };
    const reply = await ask("Second?", [past], await parse(before), engine(provider));
    expect(reply.answer).toBe("Fine");
    expect(sent[0].body).toMatch(/First\?.*One\..*Second\?/);
  });
  it("streams text and tool calls", async () => {
    let seen = "";
    const base = { system: "s", messages: [{ role: "user" as const, text: "hi" }], maxOutput: 100 };
    fake(provider, () => "Hello there");
    const text = await complete(engine(provider), { ...base, onText: (t) => (seen += t) });
    expect([text.text, seen]).toEqual(["Hello there", "Hello there"]);
    expect(text.usage).toEqual({ input: 100, output: 20 });
    const calls = [
      { name: "a", args: { x: [1, "two"] } },
      { name: "b", args: {} },
    ];
    fake(provider, () => calls);
    const tools = await complete(engine(provider), { ...base, onText: () => {} });
    expect(tools.calls.map(({ name, args }) => ({ name, args }))).toEqual(calls);
  });
  it("tests each capability against the model", async () => {
    fake(provider, (_n, body) =>
      body.includes("ping") ? [{ name: "ping", args: { word: "xenon" } }] : '{"word":"xenon"}',
    );
    expect(await probe(engine(provider))).toEqual({ tools: true, structured: true, streaming: true, usage: true });
    fake(provider, () => "I cannot do that");
    const weak = await probe(engine(provider));
    expect(weak).toMatchObject({ tools: false, structured: false });
    expect(missing(weak)).toEqual(["tool calls"]);
  });
  it("explains failures without repeating what the provider sent", async () => {
    for (const [status, text, requests] of [
      [401, "refused the key", 1],
      [429, "quota", 2],
      [503, "unavailable", 2],
      [404, "rejected", 1],
      [302, "not allowed", 1],
    ] as const) {
      const { sent } = fake(provider, () => new Response("echo " + secret, { status }));
      const error = await analyze(await parse(before), "x", engine(provider)).catch((e: Error) => e);
      expect(String(error)).toContain(text);
      expect(String(error)).not.toContain(secret);
      expect(sent).toHaveLength(requests);
    }
    fake(provider, () => new Response("<html>" + secret));
    const error = await analyze(await parse(before), "x", engine(provider)).catch((e: Error) => e);
    expect(String(error)).toContain("cannot use");
    expect(String(error)).not.toContain(secret);
  });
  it("gives a hostile model nothing it was not granted", async () => {
    const attempts = ["decide", "ticket", "key", "connect", "answer", "verify", "compare_reports", "run_shell", "__proto__", "constructor"];
    const run = vi.fn();
    const { sent } = fake(provider, (n) => (n ? "no" : attempts.map((name): Call => ({ name, args: { id: "XE-101", status: "approved" } }))));
    await loop({ engine: engine(provider), actor: "agent:triage", system: "", prompt: "", tools: [], run, done: () => false, turns: 2, ms: 5000 });
    expect(run).not.toHaveBeenCalled();
    expect(sent[1].body.match(/not allowed: /g)).toHaveLength(attempts.length);
  });
});
it("keeps finished work and says why when a limit or the provider stops a run", async () => {
  const findings = await parse(before);
  const work: Turn[] = [
    [{ name: "inventory" }, { name: "evidence", args: { ids } }],
    [{ name: "propose", args: { items: [item("XE-101")] } }],
  ];
  fake("openai", (n) => work[n] ?? new Response("", { status: 500 }));
  const run = await analyze(findings, "x", engine("openai"));
  expect(run.drafts).toHaveLength(1);
  expect(run).toMatchObject({ truncated: true, stopped: "The model provider is unavailable." });
  const base = { actor: "agent:triage" as const, system: "", prompt: "", tools: [], run: () => ({}), done: () => false, turns: 50, ms: 5000 };
  for (const [caps, reason, requests] of [
    [{ tokens: 250 }, "token", 3],
    [{ cost: 0.0005 }, "cost", 2],
    [{ requests: 2 }, "network request", 2],
    [{ calls: 2 }, "tool call", 2],
  ] as const) {
    const { sent } = fake("openai", () => [{ name: "inventory" }]);
    const out = await loop({ ...base, engine: engine("openai"), caps });
    expect(out.stopped).toBe("The agent reached its " + reason + " limit.");
    expect(sent).toHaveLength(requests);
  }
  vi.stubGlobal("fetch", (_: string, init: RequestInit) =>
    new Promise((_, fail) => init.signal!.addEventListener("abort", () => fail(init.signal!.reason))));
  expect((await loop({ ...base, engine: engine("openai"), ms: 30 })).stopped).toContain("time limit");
});
it("prices by model, prompt size and date, and never guesses", () => {
  const usage = { input: 200_000, output: 1000 };
  expect(cost({ provider: "anthropic", model: "claude-haiku-5-5" }, usage)).toBeCloseTo(0.1025);
  const flash = { provider: "gemini", model: "gemini-3.8-flash" } as const;
  expect(cost(flash, { input: 1e6, output: 0 }, new Date("2026-12-31"))).toBe(0.75);
  expect(cost(flash, { input: 1e6, output: 0 }, new Date("2027-01-02"))).toBe(1.5);
  expect(cost({ provider: "openai", model: "unknown" }, usage)).toBeUndefined();
});
it("cleans whatever reaches the gateway", async () => {
  const { sent } = fake("anthropic", () => "ok");
  await complete(engine("anthropic"), {
    system: "s",
    maxOutput: 10,
    messages: [
      { role: "user", text: "password=hunter2" },
      { role: "tool", results: [{ id: "1", name: "x", output: { deep: ["AKIAIOSFODNN7EXAMPLE"] } }] },
    ],
  });
  expect(sent[0].body).not.toMatch(/hunter2|AKIA/);
});
it("accepts only public HTTPS addresses", async () => {
  expect(checkBase("https://models.example.com/v1/")).toBe("https://models.example.com/v1");
  for (const url of [
    "http://models.example.com", "https://127.0.0.1/v1", "https://2130706433/", "https://0x7f.1/", "https://[::1]/",
    "https://169.254.169.254/latest", "https://localhost/", "https://localhost./", "https://metadata.google.internal/",
    "https://printer.local", "https://user:pw@example.com", "https://example.com:8443", "https://example.com/?a=1",
    "https://intranet/", "file:///etc/passwd", "nonsense",
  ])
    expect(() => checkBase(url), url).toThrow("not allowed");
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700::1111"]) expect(isPublic(ip), ip).toBe(true);
  for (const ip of [
    "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "198.18.0.1",
    "224.0.0.1", "255.255.255.255", "::", "::1", "::ffff:10.0.0.1", "::ffff:a00:1", "64:ff9b::a00:1", "fe80::1", "fd00::1",
    "2001:db8::1", "2002:a00:1::", "2001::1", "", "x",
  ])
    expect(isPublic(ip), ip).toBe(false);
  expect(() => checkAddresses(["8.8.8.8", "10.0.0.1"])).toThrow();
  expect(() => checkAddresses([])).toThrow();
  // Workers path: DNS says private, so the model request is never sent.
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    return Response.json({ Answer: [{ type: 1, data: "10.0.0.5" }] });
  });
  const custom = { ...engine("compatible"), fetch: undefined };
  const request = { system: "", messages: [], maxOutput: 1 };
  await expect(complete(custom, request)).rejects.toThrow("not allowed");
  expect(urls.every((u) => u.startsWith("https://cloudflare-dns.com/"))).toBe(true);
  // Node path: the socket itself refuses, whatever the name check said before.
  await expect(pinnedFetch("https://localhost/", { method: "POST", body: "{}" })).rejects.toThrow("not allowed");
});
const settings = { XENON_SECRET: "s".repeat(32), XENON_FEATURES: "providers,custom-url" };
type Browser = ReturnType<ReturnType<typeof harness>["browser"]>;
const view = async (web: Browser, key?: string) => (await (await web("state", undefined, key)).json()) as View;
it("uses the browser's key for one workspace and provider, and stores it nowhere", async () => {
  const logs = ["log", "error", "warn"].map((m) => vi.spyOn(console, m as "log").mockImplementation(() => {}));
  const h = harness(settings),
    web = jar(h);
  await web.go("session", {});
  const res = await web.go("connect", { version: 0, provider: "anthropic", model: "claude-opus-5-5", key: secret });
  expect(res.status).toBe(200);
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("xenon_model="))!;
  expect(cookie).toMatch(/HttpOnly/);
  expect(cookie).toMatch(/SameSite=Strict/);
  expect(cookie).not.toMatch(/Max-Age|Expires/i);
  expect(cookie).not.toContain(secret);
  const { sent } = fake("anthropic", (n) => script[n]);
  expect((await web.go("analyze", { version: 1 })).status).toBe(200);
  expect(sent[0].headers["x-api-key"]).toBe(secret);
  const state = await web.state();
  expect(state).toMatchObject({ ai: true, engine: { source: "own", name: "Anthropic", model: "claude-opus-5-5" } });
  expect(state.run).toMatchObject({ mode: "Anthropic", model: "claude-opus-5-5" });
  fake("anthropic", () => new Response(secret, { status: 500 }));
  const failed = await web.go("ask", { version: 2, question: "?" });
  expect(failed.status).toBe(503);
  const stored = JSON.stringify([
    h.db.prepare("SELECT * FROM spaces").all(),
    h.db.prepare("SELECT * FROM history").all(),
    h.db.prepare("SELECT * FROM leases").all(),
    [...h.uploads],
    state,
    await failed.text(),
    await (await web.go("proof")).text(),
    logs.map((l) => l.mock.calls),
  ]);
  expect(stored).not.toContain(secret);
  // The sealed key is useless in another workspace, or after the provider changes.
  const other = jar(h);
  await other.go("session", {});
  await other.go("connect", { version: 0, provider: "anthropic", model: "claude-opus-5-5", key: "another-key" });
  other.cookies.set("xenon_model", web.cookies.get("xenon_model")!);
  expect((await other.state()).engine.blocked).toContain("Enter the model key again");
  const mine = web.cookies.get("xenon_model")!;
  await web.go("connect", { version: 2, provider: "compatible", base: "https://evil.example.com", model: "m", key: "other-key" });
  web.cookies.set("xenon_model", mine);
  expect((await web.state()).engine.blocked).toContain("Enter the model key again");
  await web.go("disconnect", { version: 3 });
  expect(web.cookies.has("xenon_model")).toBe(false);
  expect((await web.state()).engine.source).toBe("rules");
});
it("blocks instead of swapping models, and keeps settings away from client keys", async () => {
  const h = harness({ ...settings, GEMINI_API_KEY: "server" }),
    web = jar(h);
  await web.go("session", {});
  await web.go("connect", { version: 0, provider: "openai", model: "gpt-6.2-sol", key: secret });
  const { key } = (await (await web.go("key", { version: 1 })).json()) as { key: string };
  const { sent } = fake("openai", () => []);
  const client = h.browser();
  expect((await view(client, key)).engine).toMatchObject({ source: "own", blocked: expect.stringContaining("web") });
  const run = await client("analyze", { version: 2 }, key);
  expect(run.status).toBe(400);
  expect(((await run.json()) as { error: string }).error).toContain("Run this from the web");
  for (const action of ["connect", "disconnect", "probe", "decide", "ticket", "key"])
    expect((await client(action, { version: 2 }, key)).status).toBe(403);
  web.cookies.delete("xenon_model");
  expect((await web.go("analyze", { version: 2 })).status).toBe(400);
  expect(sent).toHaveLength(0);
});
it("requires a passed test for a model it does not know", async () => {
  const h = harness({ ...settings, EGRESS: (url: string, init: RequestInit) => fetch(url, init) }),
    web = jar(h);
  await web.go("session", {});
  const connect = { provider: "compatible", base: "https://models.example.com/v1", model: "tiny", key: secret };
  for (const bad of [{ base: "https://10.0.0.1" }, { base: undefined }, { key: "a b" }, { model: "x y" }, { provider: "nope" }]) {
    const res = await web.go("connect", { version: 0, ...connect, ...bad });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(secret);
  }
  await web.go("connect", { version: 0, ...connect });
  expect((await web.state()).engine.blocked).toContain("Test the connection first");
  fake("compatible", () => "no tools here");
  await web.go("probe", { version: 1 });
  expect((await web.state()).engine.blocked).toContain("no tool calls");
  fake("compatible", (_n, body) => (body.includes("ping") ? [{ name: "ping", args: { word: "x" } }] : '{"word":"x"}'));
  await web.go("probe", { version: 2 });
  const state = await web.state();
  expect(state.engine.blocked).toBeUndefined();
  expect(state.history[0].event).toBe("Connection test passed · OpenAI-compatible at models.example.com tiny");
});
it("honours the flags and needs a secret", async () => {
  const body = { version: 0, provider: "openai", model: "gpt-6.2-sol", key: secret };
  for (const env of [{}, { ...settings, XENON_SECRET: "short" }, { ...settings, XENON_FEATURES: "" }]) {
    const web = jar(harness(env));
    await web.go("session", {});
    expect((await web.state()).engine).toEqual({ source: "rules", allows: { own: false, custom: false, save: false } });
    expect((await web.go("connect", body)).status).toBe(400);
  }
  const web = jar(harness({ ...settings, XENON_FEATURES: "providers" }));
  await web.go("session", {});
  expect((await web.go("connect", { ...body, provider: "compatible", base: "https://models.example.com" })).status).toBe(400);
});
it("runs one job at a time and frees the workspace afterwards", async () => {
  const h = harness({ GEMINI_API_KEY: "server" }),
    web = jar(h);
  await web.go("session", {});
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  const { fetch } = fake("gemini", () => [{ name: "answer", args: { text: "ok" } }]);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => (await gate, fetch(url, init)));
  const first = web.go("ask", { version: 0, question: "?" });
  await vi.waitFor(() => expect(h.db.prepare("SELECT count(*) n FROM leases").get()!.n).toBe(1));
  expect((await web.go("ask", { version: 0, question: "?" })).status).toBe(409);
  release();
  expect((await first).status).toBe(200);
  expect(h.db.prepare("SELECT count(*) n FROM leases").get()!.n).toBe(0);
  h.db.exec("INSERT INTO leases SELECT id,'crashed',1 FROM spaces");
  expect((await web.go("ask", { version: 1, question: "?" })).status).toBe(200);
});
it("calls a missing finding fixed only when the scan looked for it", async () => {
  const findings = await parse(before),
    next = align(findings, await parse(after));
  const gone = findings.filter((f) => !next.some((n) => n.key === f.key));
  expect(gone).toHaveLength(2);
  const judge = (change: (run: any) => void) => {
    const report = structuredClone(after);
    change(report.runs[0]);
    return coverage(report, gone);
  };
  const full = (run: any) => {
    run.tool.driver.rules = gone.map((f) => ({ id: f.rule }));
    run.artifacts = gone.map((f) => ({ location: { uri: f.path } }));
  };
  const all = (c: ReturnType<typeof judge>) => [...new Set(Object.values(c).map((v) => v.status))];
  expect(all(judge(() => {}))).toEqual(["unknown"]);
  expect(all(judge(full))).toEqual(["covered"]);
  expect(all(judge((r) => (full(r), delete r.artifacts)))).toEqual(["unknown"]);
  expect(all(judge((r) => (full(r), (r.invocations = [{ executionSuccessful: false }]))))).toEqual(["not_covered"]);
  expect(all(judge((r) => (full(r), (r.tool.driver.name = "Other"))))).toEqual(["not_covered"]);
  expect(all(judge((r) => ((r.tool.driver.rules = "junk"), (r.artifacts = [1, null]))))).toEqual(["unknown"]);
  const [id] = gone.map((f) => f.id);
  const turns = (verdict: string): Turn[] => [
    [{ name: "inventory" }, { name: "compare_reports" }, { name: "evidence", args: { ids: [id] } }],
    [{ name: "verify", args: { items: [{ id, verdict, note: "n" }] } }],
  ];
  const stop = () => new Response("", { status: 400 });
  let api = fake("gemini", (n) => turns("likely_fixed")[n] ?? stop());
  await expect(
    verifyFixes(findings, next, engine("gemini"), { coverage: judge(() => {}) }),
  ).rejects.toThrow();
  expect(api.sent[2].body).toContain("no proof the follow-up looked for " + id);
  api = fake("gemini", (n) => turns("likely_fixed")[n] ?? stop());
  const done = await verifyFixes(findings, next, engine("gemini"), { coverage: judge(full) });
  expect(done.items).toMatchObject([{ id, verdict: "likely_fixed" }]);
});
it("never takes a name that cleaning changed as proof", async () => {
  const report = (rule: string, uri: string, results = true) => ({
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: "T", rules: [{ id: rule }] } },
        artifacts: [{ location: { uri } }],
        results: results
          ? [{ ruleId: rule, message: { text: "t" }, locations: [{ physicalLocation: { artifactLocation: { uri } } }] }]
          : [],
      },
    ],
  });
  for (const [a, b] of [
    [["sqli", "src/UserAuthenticationController.java"], ["sqli", "src/PaymentProcessingServiceImpl.java"]],
    [["detect-non-literal-fs-filename", "a.js"], ["detect-possible-timing-attacks", "a.js"]],
    [["sqli", "src/UserAuthenticationController.java"], ["sqli", "src/[redacted].java"]],
  ]) {
    const gone = await parse(report(a[0], a[1]));
    expect(Object.values(coverage(report(b[0], b[1], false), gone))[0].status).toBe("unknown");
  }
  const gone = await parse(report("sqli", "src/a.js"));
  expect(Object.values(coverage(report("sqli", "src/a.js", false), gone))[0].status).toBe("covered");
});
it("stops when a model hides its usage", async () => {
  fake("compatible", () =>
    Response.json({ choices: [{ finish_reason: "tool_calls", message: { role: "assistant", tool_calls: [{ id: "1", type: "function", function: { name: "inventory", arguments: "{}" } }] } }] }),
  );
  await expect(analyze(await parse(before), "x", engine("compatible"))).rejects.toThrow("did not report");
});
it("blocks a chosen model after the feature is turned off", async () => {
  const h = harness({ ...settings, GEMINI_API_KEY: "server" }),
    web = jar(h);
  await web.go("session", {});
  await web.go("connect", { version: 0, provider: "anthropic", model: "claude-opus-5-5", key: secret });
  Object.assign(h.env, { XENON_FEATURES: "" });
  const { sent } = fake("gemini", () => []);
  expect((await web.state()).engine.blocked).toContain("turned off");
  expect((await web.go("analyze", { version: 1 })).status).toBe(400);
  expect(sent).toHaveLength(0);
  expect((await web.go("disconnect", { version: 1 })).status).toBe(200);
  expect((await web.state()).engine.source).toBe("server");
});
it("claims no coverage for a scan whose results were cut", () => {
  const entry = (i: number) => ({
    ruleId: "R" + i,
    level: "note",
    message: { text: "t" },
    locations: [{ physicalLocation: { artifactLocation: { uri: "a.ts" } } }],
  });
  const run = scanners.semgrep.convert(
    JSON.stringify({
      runs: [
        {
          tool: { driver: { rules: [{ id: "R1" }] } },
          artifacts: [{ location: { uri: "a.ts" } }],
          invocations: [{ executionSuccessful: true }],
          results: Array.from({ length: 201 }, (_, i) => entry(i)),
        },
      ],
    }),
  );
  expect(run).toMatchObject({ artifacts: [{ location: { uri: "a.ts" } }], invocations: [{ executionSuccessful: true }] });
  const { report, dropped } = toSarif([run]);
  expect(dropped).toBe(1);
  expect(report.runs[0].tool.driver.rules).toBeUndefined();
  expect(report.runs[0]).not.toHaveProperty("artifacts");
  expect(toSarif([{ ...run, results: run.results.slice(0, 5) }]).report.runs[0].tool.driver.rules).toHaveLength(1);
});
