import { expect, it } from "vitest";
import { charter, charterText, covers, inCidr, ports, readCharter } from "../packages/runner/charter.ts";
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
