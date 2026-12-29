import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { charter, charterText, covers, inCidr, ports, readCharter } from "../packages/runner/charter.ts";
import { supervisor, type Call } from "../packages/runner/supervisor.ts";
import type { openSandbox } from "../packages/runner/sandbox.ts";
import { fake, type Turn } from "./fakes.ts";
import { fakeSandbox } from "./session-fake.ts";
import type { Ask } from "../packages/runner/artex.ts";
import { fakeArtex, found } from "./artex-fake.ts";
import { sha256, verifyChain } from "../packages/shared/seal.ts";
import { harness, jar } from "./harness.ts";
import { passkey } from "./passkey.ts";
import { service } from "./services.ts";
const origin = "http://localhost";
const none = "0".repeat(40);
const on = "accounts,jobs,sites,engagements";
const read = async (res: Response) => (await res.json()) as any;
const made = (extra: object = {}) => ({
  version: 1,
  name: "Shop spring",
  targets: [{ kind: "host", host: "shop.example.com" }],
  intensity: "passive",
  rps: 10,
  minutes: 60,
  excludedPaths: [],
  authorization: { basis: "authorized", holder: "Acme Ltd", reference: "Contract 42", until: "2999-01-01" },
  engine: "xenon",
  report: "import",
  ...extra,
});
afterEach(() => vi.unstubAllGlobals());
const tops: string[] = [];
afterEach(() => tops.splice(0).forEach((t) => rmSync(t, { recursive: true, force: true })));
const row = (o: object) => JSON.stringify(o) + "\n";
const report = {
  version: "2.1.0",
  runs: [
    {
      tool: { driver: { name: "nuclei" } },
      results: [
        {
          ruleId: "missing-x-frame-options",
          level: "warning",
          message: { text: "X-Frame-Options is not set" },
          locations: [{ physicalLocation: { artifactLocation: { uri: "https://shop.example.com/" } } }],
        },
        {
          ruleId: "open-redirect",
          level: "error",
          message: { text: "The next parameter leads anywhere" },
          locations: [{ physicalLocation: { artifactLocation: { artifactLocation: { uri: "https://shop.example.com/login?next=https://evil.example" } } } }],
        },
      ],
    },
  ],
};
const live = { repository: "", domain: "Shop spring", environment: "", base: none, target: none };
async function setup(features = on, extra: object = {}) {
  const h = harness({ XENON_FEATURES: features, XENON_ORIGIN: origin, ...extra });
  const web = jar(h),
    key = passkey(origin);
  await web.go("session", {});
  expect((await web.go("account/register", key.create(await read(await web.go("account/register-options", { name: "t" }))))).status).toBe(200);
  const post = (path: string, body: object, bearer?: string) =>
    h.app.request("http://localhost/api/runner/" + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...(bearer ? { authorization: "Bearer " + bearer } : {}) },
    }, h.env);
  const { code } = await read(await web.go("jobs/pair", { name: "lab" }));
  const me = await read(await post("pair", { code }));
  const call = async (step: string, body: object) => {
    const res = await post(step, body, me.key);
    return { status: res.status, out: await read(res) };
  };
  await call("belt", { tools: ["port_scan", "http_probe", "nonsense"] });
  const make = (c: object = made(), runner: string = me.id) => web.go("jobs/engage", { charter: c, runner });
  const list = async () => (await read(await web.go("jobs/engagements"))).engagements as any[];
  const ledger = async () => {
    const proof = await read(await web.go("proof"));
    return { events: proof.entries.map((e: any) => e.event) as string[], proof };
  };
  /** As far as a signed, claimed step: what a runner holds when it reports. */
  const held = async (typed = "Shop spring", extra: object = {}) => {
    const { job } = await read(await make(made(extra)));
    const [e] = await list();
    const { id, options } = await read(await web.go("jobs/approve-options", { job, n: 0, hash: e.hash, confirm: typed }));
    expect((await web.go("jobs/approve", { id, response: key.get(options) })).status).toBe(200);
    const step = (await call("claim", {})).out.step;
    return { job, e, step };
  };
  return { h, web, key, post, me, call, make, list, ledger, held };
}
it("reads a charter only in one shape, and covers only what it names", () => {
  const c = charter.parse(made());
  expect(readCharter(charterText(c))).toEqual(c);
  // Written differently, it is another text, and so another signature.
  expect(charterText(c)).not.toBe(JSON.stringify(made()));
  const all = [
    { kind: "host", host: "shop.example.com" },
    { kind: "wildcard", domain: "staging.example.com" },
    { kind: "cidr", cidr: "8.8.8.0/24" },
  ] as const;
  for (const [given, yes] of [
    ["shop.example.com", true], ["other.example.com", false], ["staging.example.com", true], ["a.b.staging.example.com", true],
    ["8.8.8.8", true], ["8.8.9.8", false], ["notstaging.example.com", false],
  ] as const) expect(covers([...all], given)).toBe(yes);
  expect(inCidr("8.8.8.255", "8.8.8.0/24")).toBe(true);
  expect(ports.passive).toContain(443);
  expect(ports.intrusive).toHaveLength(10000);
  for (const bad of [
    made({ targets: [] }),
    made({ targets: [{ kind: "cidr", cidr: "10.0.0.0/24" }] }),
    made({ targets: [{ kind: "cidr", cidr: "8.8.8.0/16" }] }),
    made({ targets: [{ kind: "host", host: "localhost" }] }),
    made({ name: "copy; drop" }),
    made({ rps: 500 }),
    made({ minutes: 1 }),
    made({ authorization: { basis: "owned" }, targets: [{ kind: "wildcard", domain: "example.com" }] }),
    made({ excludedPaths: ["https://evil.example"] }),
    made({ engine: "msf" }),
  ]) expect(charter.safeParse(bad).success, JSON.stringify(bad).slice(0, 80)).toBe(false);
  expect(charter.safeParse(made({ authorization: { basis: "owned" } })).success).toBe(true);
});
it("exists only where the flag is on, and only for a passkey account", async () => {
  const off = harness({ XENON_FEATURES: "accounts,jobs", XENON_ORIGIN: origin });
  const away = jar(off);
  await away.go("session", {});
  await away.go("account/register", passkey(origin).create(await read(await away.go("account/register-options", { name: "t" }))));
  expect((await away.go("jobs/engage", { charter: made(), runner: "x" })).status).toBe(400);
  expect((await away.go("jobs/engagements")).status).toBe(400);
  expect((await away.go("jobs/engagement-progress")).status).toBe(400);
  const s = await setup();
  // A guest in the same workspace has no passkey here.
  const guest = s.h.browser();
  await guest("session", {});
  expect((await guest("jobs/engage", { charter: made(), runner: s.me.id })).status).toBe(401);
  // A client key carries no cookie, so it reaches none of this.
  const { key } = await read(await s.web.go("key", { version: 0 }));
  const withKey = (step: string, body: object) =>
    s.h.app.request("http://localhost/api/jobs/" + step, {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
    }, s.h.env);
  for (const step of ["engage", "engagements", "engagement-progress", "approve-options", "approve"]) expect((await withKey(step, {})).status, step).toBe(401);
  // Nor does a runner key.
  const runnerKey = (step: string, body: object) =>
    s.h.app.request("http://localhost/api/jobs/" + step, {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: "Bearer " + s.me.key },
    }, s.h.env);
  expect((await runnerKey("engage", { charter: made(), runner: s.me.id })).status).toBe(401);
  expect((await runnerKey("approve", {})).status).toBe(401);
  expect((await read(await s.web.go("jobs"))).engagements).toBe(true);
});
it("lets a client key read the list, sanitized, and never start, approve or read a charter in full", async () => {
  const off = harness({ XENON_FEATURES: "accounts,jobs", XENON_ORIGIN: origin });
  const away = jar(off);
  await away.go("session", {});
  await away.go("account/register", passkey(origin).create(await read(await away.go("account/register-options", { name: "t" }))));
  const offKey = (await read(await away.go("key", { version: (await read(await away.go("state"))).version }))).key;
  const offRead = await off.app.request("http://localhost/api/engagements", { headers: { authorization: "Bearer " + offKey } }, off.env);
  expect(offRead.status).toBe(400);
  const s = await setup();
  // One engagement, signed and claimed, so there is something to read.
  const { job, e, step } = await s.held();
  expect((await s.call("authorize", { ...step, live })).out.ok).toBe(true);
  expect((await s.call("engagement", { job, n: 0, progress: { phase: "scanning", done: 3 } })).status).toBe(200);
  const { key } = await read(await s.web.go("key", { version: (await read(await s.web.go("state"))).version }));
  const as = (path: string, body?: object) =>
    s.h.app.request("http://localhost/api/" + path, {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
    }, s.h.env);
  const listed = await read(await as("engagements"));
  expect(listed.engagements).toHaveLength(1);
  const [one] = listed.engagements;
  expect(one).toMatchObject({ id: job, name: "Shop spring", hash: e.hash, status: "running", step: "running", runner: s.me.id });
  expect(one.progress).toMatchObject({ phase: "scanning", done: 3 });
  // The charter as it was signed, but not who authorized it, nor the runner's own words.
  expect(one.charter).toMatchObject({ intensity: "passive", rps: 10, minutes: 60, engine: "xenon", report: "import", authorization: "authorized" });
  expect(one.charter.targets).toEqual([{ kind: "host", host: "shop.example.com" }]);
  expect(JSON.stringify(one)).not.toContain("Acme Ltd");
  expect(JSON.stringify(one)).not.toContain("Contract 42");
  expect(one.output).toBeUndefined();
  // Starting one, and the roads that show a charter in full, stay with a passkey.
  const version = (await read(await s.web.go("state"))).version;
  expect((await as("engagements", { version })).status).toBe(400);
  expect((await as("jobs/engage", { charter: made(), runner: s.me.id })).status).toBe(401);
  expect((await as("jobs/engagements")).status).toBe(401);
  // A guest is not a passkey account either, on either road.
  const guest = s.h.browser();
  await guest("session", {});
  expect((await guest("engagements")).status).toBe(400);
  expect((await guest("jobs/engagements")).status).toBe(401);
  // What a broken-off run would settle is worked out when read, not written: past its deadline
  // it reads as called off, and a step whose lease ran out as unknown.
  s.h.db.prepare("UPDATE jobs SET deadline=? WHERE id=?").run(Date.now() - 1000, job);
  expect((await read(await as("engagements"))).engagements[0].status).toBe("cancelled");
  s.h.db.prepare("UPDATE jobs SET deadline=? WHERE id=?").run(Date.now() + 86400000, job);
  s.h.db.prepare("UPDATE steps SET lease=? WHERE job=?").run(Date.now() - 1000, job);
  expect((await read(await as("engagements"))).engagements[0].status).toBe("unknown");
  // And the stored status is untouched by reading it.
  expect((s.h.db.prepare("SELECT status FROM jobs WHERE id=?").get(job) as { status: string }).status).toBe("running");
  expect((s.h.db.prepare("SELECT status FROM steps WHERE job=?").get(job) as { status: string }).status).toBe("running");
});
it("makes one charter at a time, for a runner that has tools and an authorization that lasts", async () => {
  const s = await setup();
  const refuse = async (c: object, status: number, runner = s.me.id) => {
    const res = await s.make(c, runner);
    expect(res.status).toBe(status);
    return (await read(res)).error as string;
  };
  expect(await refuse(made(), 400, "00000000-0000-4000-8000-000000000000")).toMatch(/does not exist/);
  await s.call("belt", { tools: [] });
  expect(await refuse(made(), 409)).toMatch(/no tools/);
  await s.call("belt", { tools: ["port_scan", "http_probe", "nonsense"] });
  expect(await refuse(made({ authorization: { basis: "authorized", holder: "Acme Ltd", reference: "Contract 42", until: "2001-01-01" } }), 400)).toMatch(/run out/);
  expect(await refuse(made({ targets: [{ kind: "cidr", cidr: "192.168.0.0/24" }] }), 400)).toBe("Check the fields and try again.");
  const first = await read(await s.make());
  expect(first).toMatchObject({ again: false });
  expect(first.plan).toBe(charterText(charter.parse(made())));
  // Asking for the same charter again gives the one that waits.
  expect(await read(await s.make())).toMatchObject({ again: true, job: first.job });
  const [one] = await s.list();
  expect(one).toMatchObject({ id: first.job, status: "queued", step: "pending", hash: await sha256(first.plan), plan: first.plan, result: null, report: null });
  const jobs = await read(await s.web.go("jobs"));
  expect(jobs.jobs[0]).toMatchObject({ id: first.job, kind: "engagement", domain: "Shop spring" });
  expect(jobs.jobs[0].steps[0].gate).toBe("confirm");
  // Only tools the policy knows count.
  expect((await read(await s.web.go("jobs/engagements"))).runners[0].tools).toBe(2);
  // Another charter waits beside it.
  expect((await s.make(made({ name: "Shop autumn" }))).status).toBe(200);
  expect(await s.list()).toHaveLength(2);
});
it("runs only after the name is typed and the passkey signs that exact charter", async () => {
  const s = await setup();
  const { job } = await read(await s.make());
  const [e] = await s.list();
  // Without a signature there is nothing for a runner to take.
  expect((await s.call("claim", {})).out.step).toBeNull();
  const ask = (extra: object) => s.web.go("jobs/approve-options", { job, n: 0, hash: e.hash, ...extra });
  expect((await read(await ask({}))).error).toMatch(/Type Shop spring exactly/);
  expect((await ask({ confirm: "shop spring" })).status).toBe(400);
  expect((await ask({ confirm: "Shop spring", hash: "0".repeat(64) })).status).toBe(409);
  const { id, options } = await read(await ask({ confirm: "Shop spring" }));
  expect((await s.web.go("jobs/approve", { id, response: s.key.get(options) })).status).toBe(200);
  const { events, proof } = await s.ledger();
  expect(events.at(-1)).toBe("Approved engagement · Shop spring · plan " + e.hash);
  expect(await verifyChain(proof.entries, proof.state)).toMatchObject({ ok: true });
  const { out } = await s.call("claim", {});
  expect(out.step).toMatchObject({ job, n: 0, action: "run-engagement", domain: "Shop spring", plan: e.plan, hash: e.hash });
});
it("keeps the runner's word out of the report until a used signature says it may count", async () => {
  const s = await setup();
  const { job, step } = await s.held();
  const said = { job, n: 0 };
  // Before the signature is used, nothing the runner says is believed.
  expect((await s.call("engagement", { ...said, progress: { phase: "recon", done: 1 } })).status).toBe(403);
  expect((await s.call("engaged", { ...said, state: "done", levels: { error: 9 }, outside: [] })).status).toBe(403);
  expect((await s.call("finish", { ...said, ok: true, output: "done, trust me" })).out.ok).toBe(false);
  expect((await s.call("authorize", { ...step, live })).out.ok).toBe(true);
  expect((await s.call("engagement", { ...said, progress: { phase: "recon", done: 2, note: "token=abcdefgh12345 on /login" } })).status).toBe(200);
  const progress = (await read(await s.web.go("jobs/engagement-progress"))).engagements[0];
  expect(progress).toMatchObject({ id: job, status: "running" });
  expect(progress.progress).toMatchObject({ phase: "recon", done: 2 });
  expect(progress.progress.note).not.toContain("abcdefgh12345");
  expect((await s.ledger()).events.at(-1)).toBe("Engagement started · Shop spring");
  // The findings are counted here from the report, not taken from the runner.
  expect((await s.call("engaged", { ...said, state: "done", levels: { error: 99 }, outside: [], report })).status).toBe(200);
  const state = await read(await s.web.go("state"));
  expect(state.findings.map((f: any) => f.level)).toEqual(["error", "warning"]);
  const { events } = await s.ledger();
  expect(events.at(-1)).toMatch(/^Report imported · 2 findings · [0-9a-f-]+ · engagement Shop spring$/);
  // Said once: a runner that asks again after a break changes nothing.
  expect((await s.call("engaged", { ...said, state: "done", levels: { error: 99 }, outside: [], report })).status).toBe(200);
  expect((await s.ledger()).events).toEqual(events);
  const [one] = await s.list();
  expect(JSON.parse(one.result)).toMatchObject({ state: "done", levels: { error: 1, warning: 1 }, outside: [] });
  expect(one.report).toBeNull();
  expect((await s.call("finish", { ...said, ok: true, output: "2 findings" })).out.ok).toBe(true);
  expect((await s.list())[0]).toMatchObject({ status: "done", step: "done" });
});
it("leaves a report for a person when the charter says so, and replaces nothing for a run that broke off empty", async () => {
  const s = await setup();
  const { job, step } = await s.held("Shop spring", { report: "manual" });
  const said = { job, n: 0 };
  const before = (await read(await s.web.go("state"))).report;
  await s.call("authorize", { ...step, live });
  await s.call("engagement", { ...said, progress: { phase: "scan", done: 3 } });
  expect((await s.call("engaged", { ...said, state: "done", levels: { error: 1, warning: 1 }, outside: [], report })).status).toBe(200);
  // Nothing replaced: the report of the workspace is the one it had.
  expect((await read(await s.web.go("state"))).report).toBe(before);
  const [one] = await s.list();
  expect(one.report).toMatchObject({ version: "2.1.0" });
  expect((await s.ledger()).events.at(-1)).toMatch(/its report waits to be imported$/);
  const other = await setup();
  const { job: broken, step: its } = await other.held();
  const had = (await read(await other.web.go("state"))).report;
  await other.call("authorize", { ...its, live });
  await other.call("engagement", { job: broken, n: 0, progress: { phase: "recon", done: 1 } });
  const empty = { version: "2.1.0", runs: [{ tool: { driver: { name: "nuclei" } }, results: [] }] };
  expect((await other.call("engaged", { job: broken, n: 0, state: "stopped", levels: {}, outside: [], report: empty, stopped: "Called off." })).status).toBe(200);
  expect((await read(await other.web.go("state"))).report).toBe(had);
  const last = (await other.ledger()).events.at(-1);
  expect(last).toMatch(/^Engagement stopped · Shop spring · 0 findings · Called off\.$/);
  expect(JSON.parse((await other.list())[0].result)).toMatchObject({ state: "stopped", stopped: "Called off." });
});
it("stops on request, and a step whose runner vanished is never taken again", async () => {
  const s = await setup();
  const { job } = await read(await s.make());
  expect((await s.web.go("jobs/cancel", { job })).status).toBe(200);
  expect(await s.list()).toMatchObject([{ id: job, status: "cancelled" }]);
  const { job: gone, step } = await s.held();
  await s.call("authorize", { ...step, live });
  // The lease runs out with the runner gone: a privileged step becomes unknown, not pending.
  s.h.db.prepare("UPDATE steps SET holder=NULL,lease=?,status='unknown' WHERE job=?").run(Date.now() - 1, gone);
  s.h.db.prepare("UPDATE jobs SET status='unknown' WHERE id=?").run(gone);
  expect((await s.call("claim", {})).out.step).toBeNull();
  const { steps } = (await s.call("unknown", {})).out;
  expect(steps.map((x: any) => x.action)).toEqual(["run-engagement"]);
  expect((await s.call("settle", { job: gone, n: 0, happened: false, evidence: "The engagement broke off." })).out.ok).toBe(true);
  expect((await s.list()).find((x) => x.id === gone)).toMatchObject({ status: "failed", step: "failed", output: "The engagement broke off." });
  // Someone else's runner cannot settle it.
  const t = await setup();
  const theirs = await t.held();
  expect((await s.call("settle", { job: theirs.job, n: 0, happened: false, evidence: "x" })).status).toBe(403);
});
it("tells a webhook only that an engagement started and ended, with counts", async () => {
  const out = service(() => ({ status: 204 }));
  const s = await setup(on + ",webhooks", { XENON_SECRET: "s".repeat(40), EGRESS: (url: string, init: RequestInit) => out.send(url, init) });
  expect((await s.web.go("hooks/add", { kind: "webhook", url: "https://hooks.example.com/x", events: ["engagement.started", "engagement.finished"] })).status).toBe(200);
  const { job, step } = await s.held();
  const said = { job, n: 0 };
  await s.call("authorize", { ...step, live });
  await s.call("engagement", { ...said, progress: { phase: "recon", done: 1 } });
  await s.call("engaged", { ...said, state: "done", levels: { error: 99 }, outside: [], report });
  await new Promise((done) => setTimeout(done, 200));
  const bodies = out.seen.map((r) => JSON.parse(r.body));
  expect(bodies.map((b) => b.type)).toEqual(["engagement.started", "engagement.finished"]);
  expect(bodies[0]).toMatchObject({ job, name: "Shop spring" });
  expect(bodies[1]).toMatchObject({ job, name: "Shop spring", state: "done", levels: { error: 1, warning: 1 } });
  // No target, no finding, nothing from the tools.
  expect(JSON.stringify(bodies)).not.toMatch(/shop\.example\.com|evil\.example|X-Frame|redirect/);
});

/**
 * A runner on a sandbox that answers as told, holding the step the web already signed and gave
 * out. Everything it asks the server goes to the real one; only the claiming is answered here,
 * as it would be by the first claim a runner makes.
 */
async function runner(
  s: Awaited<ReturnType<typeof setup>>,
  held: { step: unknown },
  o: { box?: ReturnType<typeof fakeSandbox>; env?: NodeJS.ProcessEnv; open?: typeof openSandbox; servers?: ("chrome" | "rea")[]; ask?: Ask },
) {
  const home = mkdtempSync(join(tmpdir(), "xenon-runner-"));
  tops.push(home);
  const seen: [string, any][] = [], logs: string[] = [];
  // As the runner's own door does: anything the server refuses is an error here.
  const call: Call = async (step, body) => {
    seen.push([step, body]);
    if (step === "claim") return { step: held.step };
    const r = await s.call(step, body);
    if (r.status >= 400) throw Error(r.out.error);
    return r.out;
  };
  const boss = supervisor({ me: s.me, call, home, projects: {}, open: o.open ?? (async () => o.box!.sandbox), resolve: async () => ["93.184.216.34"], env: o.env, servers: o.servers ?? [], ask: o.ask, every: 1, log: (l) => logs.push(l) });
  return { home, seen, logs, boss };
}
const model = { XENON_MODEL_PROVIDER: "anthropic", XENON_MODEL: "claude-test", XENON_MODEL_KEY: "synthetic-model-key" };
const kept = (home: string, job: string) => readdirSync(join(home, "engagements", job)).sort();

it("a runner takes the signed step, the tools run inside the charter, and the report reaches the ledger", async () => {
  const s = await setup();
  const { job, ...held } = await s.held();
  const out = row({ host: "shop.example.com", port: 8081, state: "open" }) +
    row({ host: "shop.example.com", port: 3306, state: "open" }) +
    row({ done: 10, open: 2, unanswered: 8, refused: 0 });
  const { home, seen, boss } = await runner(s, held, { box: fakeSandbox({ code: 0, output: out }), env: model });
  const quote = '"host":"shop.example.com","port":8081,"state":"open"';
  const turns: Turn[] = [
    [{ name: "port_scan", args: { targets: ["shop.example.com"], ports: "web" } }],
    [{ name: "report_finding", args: { target: "shop.example.com", url: "http://shop.example.com:8081/", tool: "port_scan", quote, rule: "port-8081-open", title: "Port 8081 answers", level: "note", why: "Something listens on 8081.", fix: "Close it if nothing needs it." } }],
    // Outside the charter: refused here, before any tool is asked.
    [{ name: "report_finding", args: { target: "evil.example.com", url: "https://evil.example.com/", tool: "port_scan", quote, rule: "elsewhere", title: "Elsewhere", level: "error", why: "Not ours." } }],
    [{ name: "finish_engagement", args: { summary: "Both web ports were scanned." } }],
  ];
  const { sent, fetch } = fake("anthropic", (n) => turns[n] as Turn);
  await boss.once();
  // The signature is checked before anything else; then what this machine has is looked at and told.
  expect(seen.map(([step]) => step)).toEqual(["claim", "approval", "authorize", "trackers", "belt", "engagement", "engagement", "engaged", "finish"]);
  expect(seen.find(([step]) => step === "belt")![1]).toEqual({ tools: expect.arrayContaining(["port_scan"]) });
  // Said once before anything is sent, then as each tool starts.
  expect(seen.filter(([step]) => step === "engagement").map(([, body]) => body)).toEqual([
    { job, n: 0, progress: { phase: "starting", done: 0 } },
    { job, n: 0, progress: { phase: "port_scan", done: 1 } },
  ]);
  expect(sent.at(-1)!.body).toContain("is not among the targets of this engagement");
  const [, ended] = seen.find(([step]) => step === "engaged")!;
  expect(ended).toMatchObject({ job, n: 0, state: "done", levels: { warning: 1, note: 1 }, outside: [] });
  expect(ended.stopped).toBeUndefined();
  // One run per tool, and one for what the model reported on top of what the tools found.
  const { runs } = JSON.parse(JSON.stringify(ended.report));
  expect(runs.map((r: { tool: { driver: { name: string } } }) => r.tool.driver.name)).toEqual(["port_scan", "xenon"]);
  expect(runs[0].results[0]).toMatchObject({ ruleId: "port-open-3306", level: "warning", locations: [{ physicalLocation: { artifactLocation: { uri: "tcp://shop.example.com:3306" } } }] });
  expect(runs[1].results[0]).toMatchObject({ ruleId: "xenon-port-8081-open", level: "note", message: { text: expect.stringContaining("Port 8081 answers. Something listens on 8081.") } });
  expect(seen.at(-1)).toEqual(["finish", { job, n: 0, ok: true, output: expect.stringMatching(/^Engagement done: Shop spring · 2 findings · kept in /) }]);
  // On the server: started in the ledger, its report imported, and all of it kept on the runner.
  const { events } = await s.ledger();
  expect(events).toContain("Engagement started · Shop spring");
  expect(events.at(-1)).toMatch(/ · engagement Shop spring$/);
  const [e] = await s.list();
  expect(e).toMatchObject({ id: job, status: "done" });
  expect(JSON.parse(e.result)).toEqual({ state: "done", levels: { warning: 1, note: 1 }, outside: [], stopped: null });
  expect(kept(home, job)).toEqual(["charter.json", "egress.log", "manifest.json", "report.sarif", "run.json", "evidence"].sort());
  // The repeat that checked the model's finding is kept beside the run it repeats, not over it.
  expect(readdirSync(join(home, "engagements", job, "evidence")).sort()).toEqual(["001-port_scan-2.txt", "001-port_scan.txt"]);
  expect(JSON.parse(readFileSync(join(home, "engagements", job, "run.json"), "utf8"))).toMatchObject({
    model: "Anthropic claude-test",
    tools: expect.arrayContaining(["port_scan"]),
    calls: 1,
    trace: ["port_scan · shop.example.com", "report_finding · port-8081-open on shop.example.com", "finish · summary saved"],
    reported: [{ id: "M1", rule: "port-8081-open", again: true }],
  });
});

it("stops within one renewal when the job is cancelled, and the ledger says it stopped", async () => {
  const s = await setup();
  const { job, ...held } = await s.held();
  const lost = "Its lease was not renewed, so it was called off or ran out.";
  // The tool runs until it is called off, as a real one does.
  const box = fakeSandbox(async (c) => {
    await new Promise<void>((done) => (c.signal?.aborted ? done() : c.signal?.addEventListener("abort", () => done(), { once: true })));
    return { code: 143, output: "", stopped: "cancelled" as const };
  });
  const { seen, boss } = await runner(s, held, { box, env: model });
  fake("anthropic", (n) => [[{ name: "port_scan", args: { targets: ["shop.example.com"], ports: "web" } }], []][n] as Turn);
  // Only the renewal's clock is moved: fifteen seconds pass for it at once.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const running = boss.once();
    while (!box.ran.length) await new Promise((done) => setTimeout(done, 10));
    expect((await s.web.go("jobs/cancel", { job })).status).toBe(200);
    await vi.advanceTimersByTimeAsync(15000);
    await running;
  } finally {
    vi.useRealTimers();
  }
  expect(seen.filter(([step]) => step === "renew")).toHaveLength(1);
  expect(seen.find(([step]) => step === "engaged")![1]).toMatchObject({ state: "stopped", stopped: lost });
  expect(seen.at(-1)).toMatchObject(["finish", { job, n: 0, ok: false, output: expect.stringContaining("Engagement stopped: Shop spring") }]);
  const [e] = await s.list();
  expect(JSON.parse(e.result)).toEqual({ state: "stopped", levels: {}, outside: [], stopped: lost });
  const { events } = await s.ledger();
  expect(events).toContain("Engagement stopped · Shop spring · 0 findings · " + lost);
});

it("without a model the tools walk the method by themselves, and what they find is the report", async () => {
  const s = await setup();
  const { job, ...held } = await s.held();
  const box = fakeSandbox({ code: 0, output: row({ done: 10, open: 0, unanswered: 10, refused: 0 }) });
  const { home, seen, logs, boss } = await runner(s, held, { box, env: {} });
  await boss.once();
  // The web ports first, then every port: two calls, and nothing else to look at.
  expect(box.ran.map((c) => c.command.at(-2))).toEqual(["in/1.json", "in/2.json"]);
  expect(seen.find(([step]) => step === "engaged")![1]).toMatchObject({ state: "done", levels: {}, report: { runs: [] } });
  expect(logs[0]).toMatch(/^No model is set, so the tools run by themselves\. \(Set XENON_MODEL_PROVIDER/);
  expect(JSON.parse(readFileSync(join(home, "engagements", job, "run.json"), "utf8"))).toMatchObject({ model: "Local rules", calls: 2 });
  // Nothing found is an outcome: it is recorded and said in the ledger, and nothing is imported over what the workspace shows.
  const [e] = await s.list();
  expect(JSON.parse(e.result)).toEqual({ state: "done", levels: {}, outside: [], stopped: null });
  expect(logs.some((l) => l.includes("could not be handed over"))).toBe(false);
  const { events } = await s.ledger();
  expect(events).toContain("Engagement done · Shop spring · 0 findings");
  expect(events.some((e) => e.startsWith("Report imported"))).toBe(false);
});

it("an engagement said to be on a site of ours proves that first, as a site check does", async () => {
  const s = await setup();
  const { job, ...held } = await s.held("Shop spring", { authorization: { basis: "owned" } });
  const { seen, boss } = await runner(s, held, {
    env: {},
    // Nothing may run before the site is proven.
    open: async () => {
      throw Error("Nothing may run before it is proven.");
    },
  });
  await boss.once();
  expect(seen.at(-1)).toEqual(["finish", { job, n: 0, ok: false, output: "Add shop.example.com as a site and turn its checks on first, so this runner can prove it is yours." }]);
  // Without a used signature nothing was sent, so the server believes nothing about it.
  expect(await s.call("engagement", { job, n: 0, progress: { phase: "starting", done: 0 } })).toEqual({ status: 409, out: { error: "This runner does not hold that step." } });
  const { events } = await s.ledger();
  expect(events.some((e) => e.startsWith("Engagement started"))).toBe(false);
});

it("an engagement with ARTEX as its engine is handed to ARTEX with the charter as its own scope, and what it found and where it went come back", async () => {
  const s = await setup();
  const { job, ...held } = await s.held("Shop spring", { engine: "artex" });
  const f = fakeArtex({
    statuses: ["running", "done"],
    findings: [found],
    egress: { sandbox_mode: "required", domains: ["shop.example.com", "elsewhere.example.net"], cidrs: [], audit_written: true, entries: [{ host: "shop.example.com", decision: "allow" }] },
  });
  // No sandbox of this machine is opened and no tool of the belt runs: ARTEX's own workers do the work.
  const { home, seen, boss } = await runner(s, held, { open: async () => { throw Error("Nothing of this machine runs."); }, env: { XENON_ARTEX_URL: "http://localhost:8787", XENON_ARTEX_TOKEN: "operator-token" }, ask: f.ask });
  await boss.once();
  expect(seen.map(([step]) => step)).toEqual(["claim", "approval", "authorize", "engagement", "engaged", "finish"]);
  // What ARTEX was told is the charter that was signed: one task, its gate on, nothing approved on its own, and its host as approved scope.
  expect(f.calls("POST", "/api/tasks")).toEqual([expect.objectContaining({ name: "Xenon engagement Shop spring", timeout_seconds: 3600, target_gate: true, turbo: false })]);
  expect(f.calls("POST", "/api/tasks/7/scope")).toEqual([{ kind: "exact_host", value: "shop.example.com", reason: "Xenon engagement Shop spring: allowed by Acme Ltd (Contract 42) until 2999-01-01" }]);
  const [, ended] = seen.find(([step]) => step === "engaged")!;
  expect(ended).toMatchObject({ job, n: 0, state: "done", levels: { error: 1 }, outside: ["elsewhere.example.net"] });
  expect(ended.report.runs).toHaveLength(1);
  expect(ended.report.runs[0]).toMatchObject({ tool: { driver: { name: "artex", rules: [{ id: "artex-sql-injection" }] } }, results: [{ ruleId: "artex-sql-injection", level: "error" }] });
  // Kept here whole, as one of Xenon's own is; the ledger says where it went.
  expect(readdirSync(join(home, "engagements", job)).sort()).toEqual(["charter.json", "evidence", "manifest.json", "report.sarif", "run.json"]);
  expect(JSON.parse(readFileSync(join(home, "engagements", job, "run.json"), "utf8"))).toMatchObject({ engine: "artex", task: "7", outside: ["elsewhere.example.net"] });
  // The report is the workspace's now, and the ledger says where ARTEX went outside the charter.
  const { events } = await s.ledger();
  expect(events.at(-1)).toMatch(/^Report imported · 1 findings · [0-9a-f-]+ · engagement Shop spring · CAREFUL: reached 1 address outside its charter$/);
});

it("an engagement with ARTEX as its engine fails plainly where ARTEX is not set, before anything is made", async () => {
  const s = await setup();
  const { job, ...held } = await s.held("Shop spring", { engine: "artex" });
  const { home, seen, boss } = await runner(s, held, { env: {} });
  await boss.once();
  expect(seen.at(-1)).toEqual([
    "finish",
    { job, n: 0, ok: false, output: "Engagement failed: Shop spring · 0 findings · The engagement stopped on an error: ARTEX is not set on this runner: set XENON_ARTEX_URL and XENON_ARTEX_TOKEN." + " · kept in " + home + "/engagements/" + job },
  ]);
  // What was signed and why it went no further are kept, as for any run.
  expect(readdirSync(join(home, "engagements", job)).sort()).toEqual(["charter.json", "evidence", "manifest.json", "report.sarif", "run.json"]);
});
