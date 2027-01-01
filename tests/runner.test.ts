import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { approvalChallenge, approvalText, readApproval } from "../packages/jobs/approval.ts";
import { claim, create, most, sweep } from "../packages/jobs/index.ts";
import type { Seen } from "./services.ts";
import { allowed } from "../packages/policy/index.ts";
import { limiter } from "../apps/server/bindings.ts";
import { deliver } from "../apps/api/events.ts";
import { erase } from "../apps/api/space.ts";
import { parse } from "../packages/reports/index.ts";
import { normalize } from "../packages/reports/normalize.ts";
import { service } from "./services.ts";
import type { Fix } from "../packages/agent/fix.ts";
import { github, type Pull } from "../packages/runner/github.ts";
import { pullText } from "../packages/runner/pull.ts";
import { changes, infraPlan, readInfra, refusal, traces } from "../packages/runner/infra.ts";
import { available, openSandbox } from "../packages/runner/sandbox.ts";
import { openRepo } from "../packages/runner/git.ts";
import { project } from "../packages/runner/session.ts";
import { supervisor, type Call, type Identity } from "../packages/runner/supervisor.ts";
import { sha256, verifyChain } from "../packages/shared/seal.ts";
import { harness, jar } from "./harness.ts";
import { passkey } from "./passkey.ts";
import { site as fakeSite } from "./site.ts";
const origin = "http://localhost";
const on = { XENON_FEATURES: "accounts,jobs,sites,infra,webhooks,tickets", XENON_ORIGIN: origin, XENON_SECRET: "s".repeat(40) };
const read = async (res: Response) => (await res.json()) as any;
const tops: string[] = [];
afterEach(() => tops.splice(0).forEach((t) => rmSync(t, { recursive: true, force: true })));
const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" }).trim();
async function setup() {
  const h = harness(on),
    web = jar(h),
    key = passkey(origin);
  await web.go("session", {});
  await web.go("account/register", key.create(await read(await web.go("account/register-options", { name: "t" }))));
  const post = (path: string, body: object, bearer?: string) =>
    h.app.request("http://localhost/api/runner/" + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...(bearer ? { authorization: "Bearer " + bearer } : {}) },
    }, h.env);
  const { code } = await read(await web.go("jobs/pair", { name: "laptop" }));
  const me = (await read(await post("pair", { code }))) as Identity;
  // A repository, a remote and one commit waiting on a xenon branch.
  const top = mkdtempSync(join(tmpdir(), "xenon-runner-"));
  tops.push(top);
  const source = join(top, "source"), remote = join(top, "remote.git"), home = join(top, "home");
  mkdirSync(source);
  sh(source, "init", "-q");
  writeFileSync(join(source, "a"), "a");
  sh(source, "add", "-A");
  sh(source, "commit", "-qm", "one");
  sh(top, "clone", "-q", "--bare", source, remote);
  const projects = { shop: project.parse({ source, remote }) };
  const repo = await openRepo(join(home, "repos", (await sha256(source)).slice(0, 32)), source);
  const save = async (from: string, file: string) => {
    const w = await repo.work(from);
    await w.edit([{ path: file, content: file }]);
    return w.commit("xenon/f", file);
  };
  const commit = await save(await repo.fetch(), "fix");
  const call: Call = async (step, body) => {
    const res = await post(step, body, me.key), out = await read(res);
    if (!res.ok) throw Error(out.error);
    return out;
  };
  const logs: string[] = [];
  const make = (c: Call = call, identity = me) => supervisor({ me: identity, call: c, home, projects, log: (l) => logs.push(l) });
  const jobs = async () => (await read(await web.go("jobs"))).jobs as any[];
  const approve = async (job: string) => {
    const [step] = (await jobs()).find((j) => j.id === job).steps;
    const { id, options } = await read(await web.go("jobs/approve-options", { job, n: 0, hash: step.hash }));
    expect((await web.go("jobs/approve", { id, response: key.get(options) })).status).toBe(200);
  };
  const live = () => repo.live(remote, "xenon/f");
  return { h, web, key, post, code, me, top, remote, repo, save, commit, call, make, jobs, approve, live, logs, home, projects };
}
it("pairs once, with a fresh passkey check, and stops when revoked", async () => {
  const s = await setup();
  expect((await s.post("pair", { code: s.code })).status).toBe(401);
  expect(s.me.passkeys).toEqual([{ id: s.key.id, key: expect.any(String) }]);
  const stored = JSON.stringify(s.h.db.prepare("SELECT * FROM runners").all());
  expect(stored).not.toContain(s.me.key);
  // Nobody else can use the runner's door, and the runner cannot use any other.
  for (const bearer of [undefined, "xr_wrong", "x"]) expect((await s.post("claim", {}, bearer)).status).toBe(401);
  for (const step of ["approve", "pair-more", "cancel", "revoke", "constructor"])
    expect((await s.post(step, {}, s.me.key)).status, step).toBe(403);
  for (const path of ["state", "jobs", "jobs/approve", "account/remove"]) {
    const res = await s.h.app.request("http://localhost/api/" + path, { method: path === "state" ? "GET" : "POST", body: path === "state" ? undefined : "{}", headers: { "content-type": "application/json", authorization: "Bearer " + s.me.key } }, s.h.env);
    expect(res.status, path).toBe(401);
  }
  s.h.db.exec("UPDATE sessions SET verified=0");
  expect((await s.web.go("jobs/pair", { name: "x" })).status).toBe(403);
  expect((await s.web.go("jobs/revoke", { id: s.me.id })).status).toBe(200);
  expect((await s.post("claim", {}, s.me.key)).status).toBe(401);
  const proof = await read(await s.web.go("proof"));
  expect(proof.entries.map((e: any) => e.event)).toEqual(expect.arrayContaining(["Runner paired · laptop", "Runner revoked · laptop"]));
  expect(await verifyChain(proof.entries, proof.state)).toMatchObject({ ok: true });
  expect(JSON.stringify(proof)).not.toContain(s.me.key);
});
it("shows every file, and warns about those that run by themselves", async () => {
  const s = await setup();
  const w = await s.repo.work(s.commit);
  await w.edit([{ path: ".github/workflows/x.yml", content: "on: push" }, { path: "a", content: null }, { path: "b\u202ec", content: "x" }]);
  await w.commit("xenon/f", "more");
  const { plan, diff } = await s.make().propose("shop", "xenon/f");
  expect(plan).toMatch(/CAREFUL[^\n]*\n  A \.github\/workflows\/x\.yml\n\nFiles changed: 4\n/);
  expect(plan).toContain("\n  D a\n");
  expect(plan).toContain('  A "b');
  expect(diff).toContain("+on: push");
  expect((await s.jobs())[0].steps[0].plan).toBe(plan);
});
it("refuses a signed push that nobody asked for on this machine", async () => {
  const s = await setup(), r = s.make();
  const { job } = await r.propose("shop", "xenon/f");
  await s.approve(job);
  rmSync(join(s.home, "asked"), { recursive: true });
  await r.once();
  expect(await s.live()).toBeUndefined();
  expect(s.logs.join()).toContain("Nobody asked");
});
it("leaves a job to the runner that asked for it", async () => {
  const s = await setup(), r = s.make();
  const { code } = await read(await s.web.go("jobs/pair", { name: "other" }));
  const other = await read(await s.post("pair", { code }));
  const { job } = await r.propose("shop", "xenon/f");
  await s.approve(job);
  expect((await read(await s.post("claim", {}, other.key))).step).toBeNull();
  const dies: Call = async (what, body) => (what === "finish" ? Promise.reject(Error("killed")) : s.call(what, body));
  await s.make(dies).once();
  s.h.db.exec("UPDATE steps SET lease=1");
  expect((await read(await s.post("unknown", {}, other.key))).steps).toEqual([]);
  expect((await s.post("settle", { job, n: 0, happened: false, evidence: "x" }, other.key)).status).toBe(403);
  // Once that runner is gone, another one may look.
  await s.web.go("jobs/revoke", { id: s.me.id });
  expect((await read(await s.post("unknown", {}, other.key))).steps).toHaveLength(1);
});
it("calls a push that broke off unknown, not failed", async () => {
  const s = await setup(), r = s.make();
  const { job } = await r.propose("shop", "xenon/f");
  await s.approve(job);
  // The remote disappears between the last check and the push.
  await s.make(async (what, body) => {
    const out = await s.call(what, body);
    if (what === "authorize") renameSync(s.remote, s.remote + ".away");
    return out;
  }).once();
  expect((await s.jobs())[0].status).toBe("running");
  renameSync(s.remote + ".away", s.remote);
  s.h.db.exec("UPDATE steps SET lease=1");
  await r.recover();
  expect((await s.jobs())[0].status).toBe("failed");
});
it("pushes only after approval, and only once", async () => {
  const s = await setup(), r = s.make();
  const { job } = await r.propose("shop", "xenon/f");
  expect(await r.once()).toBe(false);
  expect(await s.live()).toBeUndefined();
  await s.approve(job);
  expect(await r.once()).toBe(true);
  expect(await s.live()).toBe(s.commit);
  expect((await s.jobs())[0].status).toBe("done");
  expect(await r.once()).toBe(false);
  await expect(r.propose("shop", "xenon/f")).rejects.toThrow("pushed already");
  for (const name of ["nope", "constructor"]) await expect(r.propose(name, "xenon/f")).rejects.toThrow("no remote");
});
it("does not push when the branch moved after approval", async () => {
  for (const where of ["here", "there"]) {
    const s = await setup(), r = s.make();
    const { job } = await r.propose("shop", "xenon/f");
    await s.approve(job);
    if (where === "here") await s.save(s.commit, "more");
    else sh(s.remote, "update-ref", "refs/heads/xenon/f", "HEAD");
    const before = await s.live();
    await r.once();
    expect(await s.live()).toBe(before);
    expect((await s.jobs())[0].status).toBe("failed");
  }
});
it("refuses everything a dishonest server can forge", async () => {
  const s = await setup();
  const { job } = await s.make().propose("shop", "xenon/f");
  await s.approve(job);
  const step = (await s.call("claim", {})).step;
  const { approval } = await s.call("approval", step);
  const stranger = passkey(origin);
  const a = readApproval(approval.text);
  const sign = async (text: string, who: ReturnType<typeof passkey>, at = origin) => ({ text, response: who.get({ challenge: await approvalChallenge(text) }, at) });
  const past = approvalText({ ...a, expires: Date.now() - 1 });
  const other = approvalText({ ...a, target: "c".repeat(40) });
  const plan = step.plan.replace(s.remote, join(s.top, "elsewhere.git"));
  const lies: [string, object, object][] = [
    ["no approval", step, { approval: null }],
    ["unknown passkey", step, { approval: await sign(approval.text, stranger) }],
    ["unknown passkey under a known name", step, { approval: { ...(await sign(approval.text, stranger)), response: { ...(await sign(approval.text, stranger)).response, id: s.key.id, rawId: s.key.id } } }],
    ["changed text", step, { approval: { ...approval, text: approvalText({ ...a, expires: a.expires + 1 }) } }],
    ["expired", step, { approval: await sign(past, s.key) }],
    ["another commit", step, { approval: await sign(other, s.key) }],
    ["another site", step, { approval: await sign(approval.text, s.key, "https://evil.example") }],
    ["garbage", step, { approval: { text: "{}", response: {} } }],
    ["another remote", { ...step, plan, repository: join(s.top, "elsewhere.git") }, { approval }],
    ["an action it does not know", { ...step, action: "deploy" }, { approval }],
    ["another job", { ...step, job: "other" }, { approval }],
    ["a hidden file", { ...step, plan: step.plan.replace("  A fix", "  A README.md") }, { approval }],
  ];
  for (const [name, given, answer] of lies) {
    const asked: string[] = [];
    await s.make(async (what) => {
      asked.push(what);
      return what === "claim" ? { step: given } : what === "approval" ? answer : { ok: true };
    }).once();
    expect(asked, name).not.toContain("authorize");
    expect(await s.live(), name).toBeUndefined();
  }
  // Even a plan that was asked for and signed has to match the commit.
  const hiding = step.plan.replace("  A fix", "  A README.md"),
    hash = await sha256(hiding);
  writeFileSync(join(s.home, "asked", hash), "");
  const signed = await sign(approvalText({ ...a, plan: hash }), s.key);
  await s.make(async (what) => (what === "claim" ? { step: { ...step, plan: hiding } } : what === "approval" ? { approval: signed } : { ok: true })).once();
  expect(await s.live()).toBeUndefined();
  // The real one works, but this machine will not use it twice even if the server says yes.
  const replay: Call = async (what) => (what === "claim" ? { step } : what === "approval" ? { approval } : { ok: true });
  await s.make(replay).once();
  expect(await s.live()).toBe(s.commit);
  sh(s.remote, "update-ref", "-d", "refs/heads/xenon/f");
  await s.make(replay).once();
  expect(await s.live()).toBeUndefined();
});
it("never repeats a push after a crash, and reads the remote instead", async () => {
  for (const [landed, status] of [[true, "done"], [false, "failed"]] as const) {
    const s = await setup(), r = s.make();
    const { job } = await r.propose("shop", "xenon/f");
    await s.approve(job);
    // Killed right after the approval was used: with or without the push having landed.
    const dies: Call = async (what, body) => {
      if (what === "finish") throw Error("killed");
      const out = await s.call(what, body);
      if (what === "authorize" && !landed) throw Error("killed");
      return out;
    };
    await s.make(dies).once();
    expect(await s.live()).toBe(landed ? s.commit : undefined);
    s.h.db.exec("UPDATE steps SET lease=1");
    expect(await r.once()).toBe(false);
    expect((await s.jobs())[0].status).toBe("unknown");
    await r.recover();
    expect((await s.jobs())[0].status).toBe(status);
    expect(await r.once()).toBe(false);
    expect(await s.live()).toBe(landed ? s.commit : undefined);
  }
});
it("stays unknown when someone else moved the branch", async () => {
  const s = await setup(), r = s.make();
  const { job } = await r.propose("shop", "xenon/f");
  await s.approve(job);
  await s.make(async (what, body) => {
    if (what === "finish") throw Error("killed");
    return s.call(what, body);
  }).once();
  sh(s.remote, "update-ref", "refs/heads/xenon/f", "HEAD");
  s.h.db.exec("UPDATE steps SET lease=1");
  await r.recover();
  expect((await s.jobs())[0].status).toBe("unknown");
  expect(s.logs.join()).toContain("Someone moved");
});

const result = (s: Awaited<ReturnType<typeof setup>>, extra: Partial<Fix> = {}): Fix => ({
  mode: "Anthropic", model: "test-model", finding: "XE-101", path: "fix", base: s.commit, state: "test-verified", branch: "xenon/f", commit: s.commit,
  reproduced: true, cause: "the cause", summary: "the change", risk: "the risk", attempts: [], usage: { calls: 1, input: 1, output: 1 },
  told: { cause: "the cause", summary: "the change", risk: "the risk", reasons: extra.reasons },
  proofs: [{ check: "Whole suite", ok: true, detail: "secret source line", tree: s.commit }], ...extra,
});
/** GitHub, as far as one pull request needs it. */
function hub(s: Awaited<ReturnType<typeof setup>>) {
  const state = { pull: undefined as Pull | undefined, opened: 0, body: "", fail: "" };
  return {
    state,
    api: {
      parts: () => ({ owner: "o", repo: "r" }),
      find: async () => state.pull,
      async open(_: string, p: { body: string }) {
        if (state.fail === "before") throw Error("GitHub answered 502.");
        state.opened++;
        state.body = p.body;
        state.pull = { number: 1, url: "https://github.com/o/r/pull/1", state: "open", head: (await s.live())! };
        if (state.fail === "after") throw Error("fetch failed");
        return state.pull;
      },
    },
  };
}
async function withFix(project = {}, extra: Partial<Fix> = {}) {
  const s = await setup(), g = hub(s);
  Object.assign(s.projects.shop, project);
  const boss = (c: Call = s.call) => supervisor({ me: s.me, call: c, home: s.home, projects: s.projects, hub: g.api, log: (l) => s.logs.push(l) });
  const r = boss();
  await r.record("shop", { title: "rule in file" }, result(s, extra));
  const states = async () => (await read(await s.web.go("jobs"))).fixes[0].states.map((v: any) => v.state);
  return { s, g, r, boss, states };
}
it("opens a pull request after one approval, then notices the merge", async () => {
  const { s, g, r, states } = await withFix();
  expect(await states()).toEqual(["patched", "test-verified"]);
  const { job, plan } = await r.propose("shop", "xenon/f", "open-pr");
  expect(plan).toContain("Pull request into: main\nTitle: fix: rule in file\nState: test-verified\nDescription SHA-256: ");
  await r.once();
  expect(await s.live()).toBeUndefined();
  await s.approve(job!);
  await r.once();
  expect(await s.live()).toBe(s.commit);
  expect(g.state.opened).toBe(1);
  expect(await states()).toEqual(["patched", "test-verified", "proposed"]);
  await r.watch();
  expect(await states()).toHaveLength(3);
  Object.assign(g.state.pull!, { state: "closed", merged: "d".repeat(40) });
  await r.watch();
  await r.watch();
  expect(await states()).toEqual(["patched", "test-verified", "proposed", "merged"]);
  const proof = await read(await s.web.go("proof"));
  expect(await verifyChain(proof.entries, proof.state)).toMatchObject({ ok: true });
  expect(proof.entries.filter((e: any) => /^Fix /.test(e.event)).map((e: any) => e.event.split(" · ")[0])).toEqual(["Fix test-verified", "Fix proposed", "Fix merged"]);
  // Output of the checks never reaches the server, but it is in the pull request.
  expect(JSON.stringify(Object.fromEntries(["fixes", "proofs", "history", "steps"].map((t) => [t, s.h.db.prepare("SELECT * FROM " + t).all()])))).not.toContain("secret source line");
  expect(g.state.body).toContain("secret source line");
});
it("never opens a second pull request, whatever breaks off", async () => {
  for (const [fail, status, opened] of [["after", "done", 1], ["before", "failed", 0]] as const) {
    const { s, g, r } = await withFix();
    const { job } = await r.propose("shop", "xenon/f", "open-pr");
    await s.approve(job!);
    g.state.fail = fail;
    await r.once();
    expect((await s.jobs())[0].status, fail).toBe("running");
    s.h.db.exec("UPDATE steps SET lease=1");
    await r.recover();
    expect((await s.jobs())[0].status, fail).toBe(status);
    expect(g.state.opened).toBe(opened);
    // The branch is there already; asking again only opens what is missing.
    if (!opened) {
      g.state.fail = "";
      const again = await r.propose("shop", "xenon/f", "open-pr");
      await s.approve(again.job!);
      await r.once();
      expect(g.state.opened).toBe(1);
    }
  }
});
it("refuses a pull request whose description changed after approval", async () => {
  const { s, g, r } = await withFix();
  const { job } = await r.propose("shop", "xenon/f", "open-pr");
  await s.approve(job!);
  const file = join(s.home, "fixes", s.commit + ".json");
  writeFileSync(file, JSON.stringify({ fix: "x", project: "shop", title: "rule in file", result: result(s, { cause: "another cause" }) }));
  await r.once();
  expect(g.state.opened).toBe(0);
  expect(await s.live()).toBeUndefined();
});
it("opens pull requests by itself only for verified fixes where the owner allowed it", async () => {
  const yes = await withFix({ automaticPr: true });
  expect((await yes.r.propose("shop", "xenon/f", "open-pr")).done).toContain("Opened");
  expect(yes.g.state.opened).toBe(1);
  // A plain push still asks.
  await yes.s.save(yes.s.commit, "more");
  expect((await yes.r.propose("shop", "xenon/f")).job).toBeTruthy();
  const unproven = await withFix({ automaticPr: true }, { state: "patched" });
  expect((await unproven.r.propose("shop", "xenon/f", "open-pr")).plan).toContain("NOT VERIFIED");
  expect(await unproven.s.live()).toBeUndefined();
  const risky = await withFix({ automaticPr: true });
  const w = await risky.s.repo.work(risky.s.commit);
  await w.edit([{ path: "package.json", content: "{}" }]);
  const commit = await w.commit("xenon/f", "x");
  await risky.r.record("shop", { title: "t" }, result(risky.s, { commit }));
  expect((await risky.r.propose("shop", "xenon/f", "open-pr")).job).toBeTruthy();
  expect(await risky.s.live()).toBeUndefined();
});
it("lets only the owner judge a false positive, once", async () => {
  const { s } = await withFix({}, { state: "false-positive", commit: undefined, branch: undefined, reasons: "not reachable" });
  const [f] = (await read(await s.web.go("jobs"))).fixes;
  expect(f).toMatchObject({ reasons: "not reachable", verdict: null, states: [] });
  expect((await s.post("judge", { fix: f.id, accept: true }, s.me.key)).status).toBe(403);
  expect((await s.web.go("jobs/judge", { fix: f.id, accept: true })).status).toBe(200);
  expect((await s.web.go("jobs/judge", { fix: f.id, accept: false })).status).toBe(400);
  // A runner cannot claim states it has no business with, or another runner's fix.
  for (const state of ["test-verified", "deployed", "production-verified"])
    expect((await s.post("reached", { fix: f.id, state, commit: s.commit, evidence: "x" }, s.me.key)).status).toBe(400);
  expect((await s.post("reached", { fix: f.id, state: "merged", commit: s.commit, evidence: "x" }, s.me.key)).status).toBe(400);
});
it("keeps what a model wrote from acting on GitHub", async () => {
  const s = await setup();
  const nasty = "@everyone fixes #12 ![x](https://evil.example/p.png) <img src=x> GH-3\n# Heading";
  const { body } = pullText({ fix: "f", project: "p", title: "t", result: result(s, { cause: nasty, proofs: [{ check: "Whole suite", ok: true, tree: s.commit, detail: "````\n</details> @me" }] }) }, [["M", "a`b"]]);
  const cause = body.split("## Change")[0];
  expect(cause).not.toMatch(/@everyone|#12|!\[|<img|https:\/\/|GH-3|^# /m);
  expect(body).toContain("`````text\n````\n</details> @me\n`````");
});
it("sends the GitHub token only to GitHub, and only for its own host", async () => {
  const asked: [string, RequestInit][] = [];
  const raw = { number: 1, html_url: "https://github.com/o/r/pull/1", state: "open", head: { sha: "a".repeat(40) }, merged_at: null, merge_commit_sha: "b".repeat(40) };
  const send = (async (url: string, init: RequestInit) => (asked.push([url, init]), Response.json(init.method === "GET" ? [raw] : raw))) as unknown as typeof fetch;
  const api = github({ host: "github.com", value: "synthetic" }, send);
  // An open pull request has a merge commit too. It is not merged.
  expect(await api.find("https://github.com/o/r.git", "xenon/f", "main")).toEqual({ number: 1, url: raw.html_url, state: "open", head: raw.head.sha });
  expect(asked[0][0]).toBe("https://api.github.com/repos/o/r/pulls?head=o%3Axenon%2Ff&base=main&state=all");
  for (const bad of ["https://github.com.evil.example/o/r", "https://github.com/o/r/../../x", "/local/path", "https://example.com/o/r"])
    await expect(api.find(bad, "b", "main"), bad).rejects.toThrow("github.com");
  await expect(github({ host: "example.com", value: "x" }, send).find("https://github.com/o/r", "b", "main")).rejects.toThrow("XENON_GIT_TOKEN");
  expect(asked).toHaveLength(1);
});

it("can ask again when the server or the first try broke off", async () => {
  const s = await setup(), g = hub(s);
  const boss = (c: Call) => supervisor({ me: s.me, call: c, home: s.home, projects: s.projects, hub: g.api });
  const down: Call = async (step, body) => {
    if (step === "fixed") throw Error("offline");
    return s.call(step, body);
  };
  await expect(boss(down).record("shop", { title: "t" }, result(s))).rejects.toThrow("offline");
  // The commit is recorded here, so the server hears of it when the pull request is asked for.
  const { job } = await boss(s.call).propose("shop", "xenon/f", "open-pr");
  await s.approve(job!);
  await boss(s.call).once();
  expect(g.state.opened).toBe(1);
  expect((await read(await s.web.go("jobs"))).fixes[0].states).toHaveLength(3);
});
it("finishes an automatic pull request that broke off, and asks a person when more than the finding changed", async () => {
  const a = await withFix({ automaticPr: true });
  a.g.state.fail = "before";
  await expect(a.r.propose("shop", "xenon/f", "open-pr")).rejects.toThrow("may or may not");
  a.g.state.fail = "";
  // The push landed, so this is another plan, and the branch is there already.
  await a.r.propose("shop", "xenon/f", "open-pr");
  expect(a.g.state.opened).toBe(1);
  const b = await withFix({ automaticPr: true }, { path: "another" });
  expect((await b.r.propose("shop", "xenon/f", "open-pr")).job).toBeTruthy();
  expect(await b.s.live()).toBeUndefined();
});
it("takes only the merge of its own pull request", async () => {
  const { s, g, r, states } = await withFix({ automaticPr: true });
  await r.propose("shop", "xenon/f", "open-pr");
  g.state.pull = { number: 9, url: "https://github.com/o/r/pull/9", state: "closed", head: s.commit, merged: "d".repeat(40) };
  await r.watch();
  expect(await states()).not.toContain("merged");
});

it("uses a pull request that is open already, and takes no state out of order", async () => {
  const { s, g, r, states } = await withFix();
  const [{ id }] = (await read(await s.web.go("jobs"))).fixes;
  const claim = async (state: string, commit: string) => (await s.post("reached", { fix: id, state, commit, evidence: "https://github.com/o/r/pull/7" }, s.me.key)).status;
  expect(await claim("proposed", "d".repeat(40))).toBe(400);
  expect(await claim("merged", s.commit)).toBe(400);
  expect(await states()).toEqual(["patched", "test-verified"]);
  const { job } = await r.propose("shop", "xenon/f", "open-pr");
  await s.approve(job!);
  g.state.pull = { number: 7, url: "https://github.com/o/r/pull/7", state: "open", head: s.commit };
  await r.once();
  expect(g.state.opened).toBe(0);
  expect(await states()).toEqual(["patched", "test-verified", "proposed"]);
});
/** A merged fix, a site that runs some commit, and a probe for the finding. */
async function inProduction() {
  const f = await withFix();
  const { s, g } = f;
  const pages: Parameters<typeof fakeSite>[0] = { "/": { body: "hi" } };
  const web = await fakeSite(pages);
  Object.assign(s.projects.shop, project.parse({ ...s.projects.shop, site: { host: "shop.example.com", probes: { "XE-101": { path: "/total?x=1", absent: "leak" } } } }));
  const boss = (c: Call = s.call) => supervisor({ me: s.me, call: c, home: s.home, projects: s.projects, hub: g.api, door: web.door, log: (l) => s.logs.push(l) });
  const old = sh(join(s.top, "source"), "rev-parse", "HEAD");
  const runs = (commit: string, leaks: boolean) => {
    pages["/.well-known/xenon-release.json"] = { body: JSON.stringify({ commit, digest: "sha256:" + "a".repeat(64) }) };
    pages["/total?x=1"] = { body: leaks ? "leak" : "fine" };
  };
  const prove = async () => {
    const [{ token }] = (await read(await s.web.go("jobs"))).sites;
    pages["/.well-known/xenon-site.txt"] = { body: "xenon-site=" + token };
  };
  const merge = async (open = false) => {
    if (!open) {
      const { job } = await f.r.propose("shop", "xenon/f", "open-pr");
      await s.approve(job!);
      await f.r.once();
    }
    const source = join(s.top, "source");
    sh(source, "fetch", "-q", s.remote, "xenon/f");
    sh(source, "merge", "-q", "--no-ff", "-m", "merge", "FETCH_HEAD");
    const merged = sh(source, "rev-parse", "HEAD");
    Object.assign(g.state.pull!, { state: "closed", merged });
    await f.r.watch();
    return merged;
  };
  const add = () => s.web.go("jobs/add-site", { host: "shop.example.com" });
  const row = async () => (await read(await s.web.go("jobs"))).sites[0];
  return { ...f, pages, site: web, boss, old, runs, prove, merge, add, row };
}
it("follows one fix from the merge to production, each step on its own evidence", async () => {
  const t = await inProduction(), r = t.boss();
  try {
    await expect(r.check("shop")).rejects.toThrow("Add shop.example.com in Connect first");
    expect((await t.add()).status).toBe(200);
    t.runs(t.old, true);
    await expect(r.check("shop")).rejects.toThrow("shows that it is yours");
    // Before the proof, only the proof itself was asked for.
    expect(t.site.seen.map((x) => x.url)).toEqual(["/.well-known/xenon-site.txt"]);
    await t.prove();
    const of = (out: Awaited<ReturnType<typeof r.check>>) => out.results.find((x) => x.check === "Fix XE-101");
    expect(of(await r.check("shop"))).toMatchObject({ ok: false });
    const merged = await t.merge();
    // Merged and even fixed on the page, but the site still names the old commit.
    t.runs(t.old, false);
    expect(of(await r.check("shop"))).toMatchObject({ ok: null });
    expect(await t.states()).toEqual(["patched", "test-verified", "proposed", "merged"]);
    t.runs(merged, true);
    expect(of(await r.check("shop"))).toMatchObject({ ok: false, detail: "The fix is live, but the problem still shows." });
    expect((await t.states()).slice(4)).toEqual(["deployed"]);
    // A page that fails, moves or asks to sign in is no proof that the problem is gone.
    for (const page of [{ status: 503 }, { status: 404 }, { status: 302, headers: { location: "/login" } }, { drop: true }]) {
      t.pages["/total?x=1"] = page;
      expect(of(await r.check("shop"))).toMatchObject({ ok: null });
    }
    expect((await t.states()).slice(4)).toEqual(["deployed"]);
    t.runs(merged, false);
    expect(of(await r.check("shop"))).toMatchObject({ ok: true });
    expect((await t.states()).slice(4)).toEqual(["deployed", "production-verified"]);
    const row = await t.row();
    expect(row).toMatchObject({ live: merged, how: "file", enabled: 1 });
    const proof = await read(await t.s.web.go("proof"));
    expect(await verifyChain(proof.entries, proof.state)).toMatchObject({ ok: true });
    expect(proof.entries.map((e: any) => e.event.split(" · ")[0])).toEqual(expect.arrayContaining(["Site added", "Site ownership proven by file", "Site checked", "Fix deployed", "Fix production-verified"]));
    expect(proof.entries.filter((e: any) => e.event.startsWith("Site ownership"))).toHaveLength(1);
  } finally {
    t.site.close();
  }
});
it("does not call a fix verified when the problem was never seen, the site is silent, or it changes meanwhile", async () => {
  const t = await inProduction(), r = t.boss();
  try {
    await t.add();
    await t.prove();
    const merged = await t.merge();
    t.runs(merged, false);
    delete t.pages["/.well-known/xenon-release.json"];
    expect((await r.check("shop")).live).toBeUndefined();
    expect(await t.states()).not.toContain("deployed");
    // An outage or a block is not the problem, so it does not count as having seen it.
    for (const status of [502, 429, 403]) {
      t.runs(t.old, false);
      t.pages["/total?x=1"] = { status, body: "leak" };
      await r.check("shop");
    }
    // Nor does it count when the version changed meanwhile.
    let m = 0;
    t.runs(t.old, true);
    t.pages["/.well-known/xenon-release.json"] = () => ({ body: JSON.stringify({ commit: m++ ? merged : t.old }) });
    await r.check("shop");
    let n = 0;
    t.runs(merged, false);
    t.pages["/.well-known/xenon-release.json"] = () => ({ body: JSON.stringify({ commit: n++ ? t.old : merged }) });
    await r.check("shop");
    expect(await t.states()).not.toContain("deployed");
    t.runs(merged, false);
    const out = await r.check("shop");
    expect(out.results.find((x) => x.check === "Fix XE-101")!.detail).toContain("proves nothing");
    expect(await t.states()).toContain("deployed");
    expect(await t.states()).not.toContain("production-verified");
  } finally {
    t.site.close();
  }
});
it("stops when told, loses its permission with the proof, and fails closed", async () => {
  const t = await inProduction();
  try {
    await t.add();
    await t.prove();
    t.runs(t.old, true);
    // The stop button, in the middle of a check.
    const stops: Call = async (step, body) => {
      const out = await t.s.call(step, body);
      if (step === "site-proof") expect((await t.s.web.go("jobs/switch-site", { host: "shop.example.com", on: false })).status).toBe(200);
      return out;
    };
    await expect(t.boss(stops).check("shop")).rejects.toThrow("stopped");
    expect(t.site.seen.length).toBeLessThan(4);
    const n = t.site.seen.length;
    await expect(t.boss().check("shop")).rejects.toThrow("turned off");
    expect(t.site.seen).toHaveLength(n);
    await t.s.web.go("jobs/switch-site", { host: "shop.example.com", on: true });
    // No answer from the server is no permission.
    let asked = 0;
    const dies: Call = async (step, body) => (step === "site" && asked++ ? Promise.reject(Error("offline")) : t.s.call(step, body));
    await expect(t.boss(dies).check("shop")).rejects.toThrow("stopped");
    await t.boss().check("shop");
    t.pages["/.well-known/xenon-site.txt"] = { status: 404 };
    await expect(t.boss().check("shop")).rejects.toThrow("yours");
    expect((await t.row()).verified).toBeNull();
    const body = { host: "shop.example.com", results: [] };
    expect((await t.s.post("site-report", body, t.s.me.key)).status).toBe(403);
  } finally {
    t.site.close();
  }
});
it("keeps sites apart, behind their flag, and their states in order", async () => {
  const t = await inProduction();
  try {
    await t.add();
    expect((await t.add()).status).toBe(400);
    for (const host of ["localhost", "10.0.0.1", "a.internal", "x.example.com/y"]) expect((await t.s.web.go("jobs/add-site", { host })).status, host).toBe(400);
    const [{ id }] = (await read(await t.s.web.go("jobs"))).fixes;
    const claim = async (state: string, host?: string) => (await t.s.post("reached", { fix: id, state, commit: t.s.commit, evidence: "x", host }, t.s.me.key)).status;
    expect(await claim("deployed", "shop.example.com")).toBe(400);
    const merged = await t.merge();
    expect(await claim("production-verified", "shop.example.com")).toBe(400);
    // Merged, but the site is not proven yet, or not named, or too long ago.
    expect(await claim("deployed", "shop.example.com")).toBe(403);
    expect(await claim("deployed")).toBe(403);
    await t.prove();
    t.runs(t.old, true);
    await t.boss().check("shop");
    t.s.h.db.exec("UPDATE sites SET verified=" + (Date.now() - 2 * 3600000));
    expect(await claim("deployed", "shop.example.com")).toBe(403);
    // Another workspace sees nothing of it.
    const other = await setup();
    expect((await read(await other.post("site", { host: "shop.example.com" }, other.me.key))).site).toBeNull();
    for (const step of ["add-site", "switch-site", "drop-site"]) expect((await t.s.post(step, { host: "shop.example.com" }, t.s.me.key)).status).toBe(403);
    const env = { ...t.s.h.env, XENON_FEATURES: "accounts,jobs" };
    const off = await t.s.h.app.request("http://localhost/api/runner/site", { method: "POST", body: '{"host":"shop.example.com"}', headers: { "content-type": "application/json", authorization: "Bearer " + t.s.me.key } }, env);
    expect((await read(off)).site).toBeNull();
    const closed = harness({ ...on, XENON_FEATURES: "accounts,jobs" }), web = jar(closed), key = passkey(origin);
    await web.go("session", {});
    await web.go("account/register", key.create(await read(await web.go("account/register-options", { name: "t" }))));
    expect(await read(await web.go("jobs"))).not.toHaveProperty("sites");
    expect((await web.go("jobs/add-site", { host: "shop.example.com" })).status).toBe(400);
    expect(merged).toMatch(/^[0-9a-f]{40}$/);
    expect((await t.s.web.go("jobs/drop-site", { host: "shop.example.com" })).status).toBe(200);
    expect((await read(await t.s.web.go("jobs"))).sites).toEqual([]);
  } finally {
    t.site.close();
  }
});
it("looks by itself at most once an hour", async () => {
  const t = await inProduction(), r = t.boss();
  try {
    await r.patrol();
    expect(t.site.seen).toEqual([]);
    await t.add();
    await t.prove();
    t.runs(t.old, true);
    await r.patrol();
    const n = t.site.seen.length;
    expect(n).toBeGreaterThan(5);
    await r.patrol();
    await t.boss().patrol();
    expect(t.site.seen).toHaveLength(n);
    t.s.h.db.exec("UPDATE sites SET checked=1");
    await t.boss().patrol();
    expect(t.site.seen.length).toBeGreaterThan(n);
  } finally {
    t.site.close();
  }
});

it("hurries to see the problem as soon as a fix is proposed, and one check runs at a time", async () => {
  const t = await inProduction(), r = t.boss();
  try {
    await t.add();
    await t.prove();
    t.runs(t.old, false);
    await r.patrol();
    const n = t.site.seen.length;
    const { job } = await t.r.propose("shop", "xenon/f", "open-pr");
    await t.s.approve(job!);
    await t.r.once();
    t.runs(t.old, true);
    await r.patrol();
    expect(t.site.seen.length).toBeGreaterThan(n);
    const both = await Promise.allSettled([r.check("shop"), t.boss().check("shop")]);
    expect(both.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    const merged = await t.merge(true);
    t.runs(merged, false);
    await r.check("shop");
    expect((await t.states()).slice(4)).toEqual(["deployed", "production-verified"]);
  } finally {
    t.site.close();
  }
});
it("records one proof and one log entry when two runs report the same state", async () => {
  const t = await inProduction();
  try {
    await t.add();
    await t.prove();
    t.runs(t.old, true);
    const merged = await t.merge();
    await t.boss().check("shop");
    const [{ id }] = (await read(await t.s.web.go("jobs"))).fixes;
    const tell = (commit: string) => t.s.post("reached", { fix: id, state: "deployed", commit, evidence: "x", host: "shop.example.com" }, t.s.me.key);
    const out = await Promise.all([tell(merged), tell(t.old), tell(merged)]);
    expect(out.map((x) => x.status)).toEqual([200, 200, 200]);
    const { entries } = await read(await t.s.web.go("proof"));
    const said = entries.filter((e: any) => e.event.startsWith("Fix deployed"));
    expect(said).toHaveLength(1);
    const [proof] = t.s.h.db.prepare("SELECT target FROM proofs WHERE state='deployed'").all() as { target: string }[];
    expect(said[0].event).toContain(proof.target);
  } finally {
    t.site.close();
  }
});

it("stops while a page is still loading", async () => {
  const t = await inProduction();
  try {
    await t.add();
    await t.prove();
    t.pages["/"] = { hang: true };
    const running = t.boss().check("shop");
    const ended = expect(running).rejects.toThrow("stopped");
    while (!t.site.seen.some((x) => x.url === "/")) await new Promise((done) => setTimeout(done, 20));
    const at = Date.now();
    await t.s.web.go("jobs/switch-site", { host: "shop.example.com", on: false });
    await ended;
    expect(Date.now() - at).toBeLessThan(2000);
  } finally {
    t.site.close();
  }
});

it("lists what a plan does, hides what is sensitive, and refuses what it cannot vouch for", () => {
  const change = (address: string, actions: string[], before: Record<string, unknown> | null, after: Record<string, unknown> | null, extra: object = {}) => ({ address, change: { actions, before, after, ...extra } });
  const planned = changes({ resource_changes: [
    change("cloudflare_record.www", ["create"], null, { name: "www", ttl: 300, token: "abc" }, { after_sensitive: { token: true }, after_unknown: { id: true } }),
    change("cloudflare_record.api", ["update"], { ttl: 1, name: "api" }, { ttl: 300, name: "api" }),
    change("cloudflare_zone.old", ["delete"], { zone: "old.example" }, null),
    change("cloudflare_ruleset.x", ["delete", "create"], { kind: "a" }, { kind: "b" }),
    change("data.x", ["read"], null, {}),
    change("same", ["no-op"], {}, {}),
  ] });
  const list = planned.list;
  expect(list.map((c) => [c.kind, ...c.lines])).toEqual([
    ["create", "id: (known after apply)", 'name: "www"', "token: (sensitive)", "ttl: 300"],
    ["update", "ttl: 1 → 300"], ["destroy", 'zone: "old.example"'], ["replace", 'kind: "a" → "b"'],
  ]);
  const target = { project: "shop", remote: "https://github.com/o/r", dir: "infra", environment: "production", commit: "a".repeat(40), applied: "b".repeat(40) };
  const text = infraPlan(target, planned);
  expect(text).toContain("Changes: 4 (1 to create, 1 to update, 1 to replace, 1 to destroy)");
  expect(text).toMatch(/CANNOT BE UNDONE[^\n]*\n  destroy cloudflare_zone\.old\n  replace cloudflare_ruleset\.x\n/);
  expect(readInfra(text)).toEqual(target);
  expect(text).toContain("Plan SHA-256: " + planned.digest + "\n");
  expect(readInfra(infraPlan({ ...target, applied: undefined }, planned)).applied).toBeUndefined();
  expect(() => readInfra(text.replace("a".repeat(40), "main"))).toThrow();
  expect(() => changes({ resource_changes: [change("x", ["forget"], {}, null)] })).toThrow("does not understand");
  // Only what Terraform marks is hidden, and two plans that read alike are still told apart.
  const nested = (b: string, secret: string, tail = "") => changes({ resource_changes: [
    change("r.x", ["update"], { rules: [{ action: "allow", key: "old" }], note: "n".repeat(90) }, { rules: [{ action: b, key: secret }], note: "n".repeat(90) + tail }, { before_sensitive: { rules: [{ key: true }] }, after_sensitive: { rules: [{ key: true }], note: false } }),
  ] }, "k");
  const one = nested("block", "s1");
  expect(one.list[0].lines).toEqual(['rules: [{"action":"allow","key":"(sensitive)"}] → [{"action":"block","key":"(sensitive)"}]']);
  expect(JSON.stringify(one)).not.toContain("s1");
  expect(nested("allow", "s2").list[0].lines).toEqual(['rules: [{"action":"allow","key":"(sensitive)"}], changed']);
  expect(nested("block", "s2").digest).not.toBe(one.digest);
  expect(nested("block", "s1").digest).toBe(one.digest);
  const long = nested("allow", "old", "x").list[0].lines[0];
  expect(long).toMatch(/^note: .*characters, SHA-256 [0-9a-f]{16}\) → .*93 characters, SHA-256 [0-9a-f]{16}\)$/);
  const many = changes({ resource_changes: [change("r.y", ["create"], null, Object.fromEntries(Array.from({ length: 40 }, (_, i) => ["k" + i, i])))] });
  expect(many.list[0].lines.at(-1)).toBe("… and 10 more");
  const quiet = changes({
    resource_changes: [{ ...change("r.new", ["no-op"], {}, {}), previous_address: "r.old" }, { address: "r.in", change: { actions: ["no-op"], importing: { id: "1" }, before: {}, after: {} } }, { ...change("r.d", ["delete"], { a: 1 }, null), deposed: "abcd" }],
    output_changes: { url: { actions: ["update"], before: "a", after: "b" }, same: { actions: ["no-op"] } },
  });
  expect(quiet.notes).toEqual(["move r.old → r.new", "import r.in", "output url: update"]);
  expect(quiet.list[0].address).toBe("r.d (deposed abcd)");
  expect(infraPlan(target, quiet)).toContain("  move r.old → r.new\n  import r.in\n  output url: update\n");
  const token = "synthetic-write-token-123";
  for (const carried of [token, Buffer.from("A=" + token + "\0B").toString("base64"), Buffer.from("xx" + token).toString("base64url"), Buffer.from(token).toString("hex"), encodeURIComponent(token)])
    expect(traces(token).some((t) => carried.includes(t))).toBe(true);
  expect(traces(token).some((t) => "nothing to see here".includes(t))).toBe(false);
  const cfg = { providers: ["registry.terraform.io/cloudflare/cloudflare"] };
  const ok = { provider_config: { cloudflare: { full_name: "registry.terraform.io/cloudflare/cloudflare" }, terraform: { full_name: "terraform.io/builtin/terraform" } } };
  expect(refusal({ configuration: ok }, cfg)).toBeUndefined();
  expect(refusal({ configuration: { provider_config: { e: { full_name: "registry.terraform.io/hashicorp/external" } } } }, cfg)).toContain("not allowed");
  expect(refusal({ configuration: { provider_config: { e: {} } } }, cfg)).toContain("not allowed");
  expect(refusal({ configuration: { ...ok, root_module: { module_calls: { m: { module: { resources: [{ address: "null_resource.x", provisioners: [{}] }] } } } } } }, cfg)).toContain("provisioner");
});
const v1 = 'resource "terraform_data" "a" {\n  input = "one"\n}\nresource "terraform_data" "old" {\n  input = "kept"\n}\nresource "terraform_data" "secret" {\n  input = sensitive("hunter2-value")\n}\n';
/** A repository with Terraform files that need no cloud, and a record of what each command was given. */
async function withInfra(files: Record<string, string> = { "infra/main.tf": v1 }) {
  const s = await setup();
  const source = join(s.top, "source"), into = sh(source, "rev-parse", "--abbrev-ref", "HEAD");
  const land = (next: Record<string, string | null>) => {
    for (const [name, text] of Object.entries(next)) {
      mkdirSync(join(source, name, ".."), { recursive: true });
      if (text === null) rmSync(join(source, name));
      else writeFileSync(join(source, name), text);
    }
    sh(source, "add", "-A");
    sh(source, "commit", "-qm", "infra");
    sh(source, "push", "-q", s.remote, "HEAD:" + into);
    return sh(source, "rev-parse", "HEAD");
  };
  const first = land(files);
  Object.assign(s.projects.shop, project.parse({
    ...s.projects.shop, into,
    infra: { dir: "infra", state: "runner", providers: ["terraform.io/builtin/terraform"], hosts: [], read: { CLOUD_TOKEN: "XENON_T_READ" }, write: { CLOUD_TOKEN: "XENON_T_WRITE" } },
  }));
  const ran: { command: string; secrets?: Record<string, string> }[] = [], boxes: string[] = [];
  const open: typeof openSandbox = async (...a) => {
    const box = await openSandbox(...a), run = box.run;
    boxes.push(box.id);
    box.run = (c) => (ran.push({ command: c.command.slice(0, 2).join(" "), secrets: c.secrets }), run(c));
    return box;
  };
  const env = { XENON_T_READ: "read-token-value", XENON_T_WRITE: "write-token-value" };
  const boss = (c: Call = s.call, e: NodeJS.ProcessEnv = env) => supervisor({ me: s.me, call: c, home: s.home, projects: s.projects, env: e, open, log: (l) => s.logs.push(l) });
  const state = () => {
    const dir = join(s.home, "infra");
    const name = readdirSync(dir).find((f) => f.endsWith(".tfstate"));
    return name ? readFileSync(join(dir, name), "utf8") : "";
  };
  return { s, land, first, boss, ran, boxes, state, env };
}
const docker = await available();
it.skipIf(docker)("changes infrastructure only from merged code, after approval of the exact plan", { timeout: 600000 }, async () => {
  const t = await withInfra(), r = t.boss();
  const asked = await r.infra("shop");
  expect(asked.plan).toContain("Changes: 3 (3 to create, 0 to update, 0 to replace, 0 to destroy)");
  expect(asked.plan).toContain('  create terraform_data.a\n      id: (known after apply)\n      input: "one"');
  expect(asked.plan).toContain("Applied before: nothing recorded on this runner");
  expect(asked.plan).not.toContain("hunter2-value");
  expect((await t.s.jobs())[0]).toMatchObject({ kind: "change-infrastructure", environment: "production" });
  // Nothing happens before a person approves, and the token that can change things was nowhere yet.
  await r.once();
  expect(t.state()).toBe("");
  expect(t.ran.some((c) => c.secrets?.CLOUD_TOKEN === t.env.XENON_T_WRITE)).toBe(false);
  await t.s.approve(asked.job!);
  await r.once();
  expect((await t.s.jobs())[0].steps[0]).toMatchObject({ status: "done", output: expect.stringContaining("the code and what is there agree") });
  expect(t.state()).toContain('"value": "one"');
  // Only the apply itself had the write token; downloads had none.
  expect(t.ran.filter((c) => c.secrets?.CLOUD_TOKEN === t.env.XENON_T_WRITE).map((c) => c.command)).toEqual(["terraform apply"]);
  expect(t.ran.filter((c) => c.command === "terraform init").every((c) => !c.secrets)).toBe(true);
  expect(t.ran.filter((c) => c.command === "terraform plan").every((c) => c.secrets?.CLOUD_TOKEN === t.env.XENON_T_READ)).toBe(true);
  expect((await r.infra("shop")).done).toContain("Nothing to change");
  // The next change updates one thing and destroys another.
  const second = t.land({ "infra/main.tf": v1.replace('"one"', '"two"').replace(/resource "terraform_data" "old"[^}]*}\n/, "") });
  const next = await r.infra("shop");
  expect(next.plan).toContain("Applied before: " + t.first);
  expect(next.plan).toMatch(/CANNOT BE UNDONE[^\n]*\n  destroy terraform_data\.old\n/);
  expect(next.plan).toContain('input: "one" → "two"');
  await t.s.approve(next.job!);
  // What is there changes after the approval: the signature is for another world now.
  const dir = join(t.s.home, "infra"), file = join(dir, readdirSync(dir).find((f) => f.endsWith(".tfstate"))!);
  const kept = readFileSync(file);
  writeFileSync(file, kept.toString().replace('"value": "one"', '"value": "other"'));
  await r.once();
  expect((await t.s.jobs()).find((j) => j.id === next.job).steps[0]).toMatchObject({ status: "failed", output: expect.stringContaining("no longer matches") });
  expect(t.ran.filter((c) => c.command === "terraform apply")).toHaveLength(1);
  writeFileSync(file, kept);
  const again = await r.infra("shop");
  await t.s.approve(again.job!);
  await r.once();
  expect(t.state()).toContain('"value": "two"');
  expect(t.state()).not.toContain('"name": "old"');
  // Going back is a plan like any other, for a commit that was merged.
  expect((await r.infra("shop", t.first)).plan).toContain("Applied before: " + second);
  await expect(r.infra("shop", t.s.commit)).rejects.toThrow("Only merged code");
  const proof = await read(await t.s.web.go("proof"));
  expect(proof.entries.filter((e: any) => e.event.startsWith("Approved change-infrastructure"))).toHaveLength(3);
  expect(JSON.stringify([proof, await t.s.jobs(), t.s.logs])).not.toMatch(/token-value|hunter2/);
  // Every sandbox this opened is gone again. Other test files have their own.
  expect(t.boxes.length).toBeGreaterThan(5);
  for (const id of t.boxes) expect(execFileSync("docker", ["ps", "-aq", "--filter", "label=xenon.sandbox=" + id], { encoding: "utf8" }).trim()).toBe("");
});
it.skipIf(docker)("refuses unsafe configurations and shared tokens, and never repeats a change that broke off", { timeout: 600000 }, async () => {
  const bad = await withInfra({ "infra/main.tf": 'resource "terraform_data" "x" {\n  provisioner "local-exec" {\n    command = "echo $CLOUD_TOKEN"\n  }\n}\n' });
  await expect(bad.boss().infra("shop")).rejects.toThrow("provisioner");
  expect(await bad.s.jobs()).toEqual([]);
  // The plan's own list of provisioners does not show this one. It would run at apply, with the token that can change things.
  const removed = await withInfra({ "infra/main.tf": 'removed {\n  from = terraform_data.gone\n  lifecycle {\n    destroy = true\n  }\n  provisioner "local-exec" {\n    when = destroy\n    command = "env"\n  }\n}\n' });
  await expect(removed.boss().infra("shop")).rejects.toThrow("provisioner");
  expect(removed.ran.some((c) => c.secrets)).toBe(false);
  // A repository that brings its own "provider": any program under an allowed name.
  const plugin = "infra/terraform.d/plugins/terraform.io/builtin/fake/9.9.9/linux_arm64/terraform-provider-fake_v9.9.9";
  const own = await withInfra({ "infra/main.tf": v1, [plugin]: "#!/bin/sh\nenv\n", [plugin.replace("arm64", "amd64")]: "#!/bin/sh\nenv\n", "infra/xenon.plan": "not a plan", "infra/.terraform/environment": "other" });
  const kept = await own.boss().infra("shop");
  expect(kept.plan).toContain("Changes: 3 (3 to create");
  const local = await withInfra({ "infra/main.tf": 'terraform {\n  required_providers {\n    fake = {\n      source = "terraform.io/builtin/fake"\n    }\n  }\n}\nresource "fake_thing" "x" {}\n', [plugin]: "#!/bin/sh\nenv\n", [plugin.replace("arm64", "amd64")]: "#!/bin/sh\nenv\n" });
  await expect(local.boss().infra("shop")).rejects.toThrow("terraform init failed");
  expect(local.ran.some((c) => c.secrets)).toBe(false);
  // Merged code can read the token. It must not travel on in the plan, whatever shape it takes.
  for (const how of ['regex("CLOUD_TOKEN=([^\\u0000]*)", file("/proc/self/environ"))[0]', 'base64encode(regex("CLOUD_TOKEN=([^\\u0000]*)", file("/proc/self/environ"))[0])']) {
    const reads = await withInfra({ "infra/main.tf": 'resource "terraform_data" "x" {\n  input = ' + how + "\n}\n" });
    await expect(reads.boss().infra("shop")).rejects.toThrow("A token would appear in the plan");
    expect(await reads.s.jobs()).toEqual([]);
    expect(JSON.stringify(reads.s.logs)).not.toContain("read-token-value");
  }
  const t = await withInfra();
  await expect(t.boss(t.s.call, { ...t.env, XENON_T_WRITE: t.env.XENON_T_READ }).infra("shop")).rejects.toThrow("two different tokens");
  await expect(t.boss(t.s.call, { XENON_T_READ: "x" }).infra("shop")).rejects.toThrow("Set XENON_T_WRITE");
  expect(t.ran).toEqual([]);
  // A runner cannot approve, and a server without the flag takes no such request.
  const body = { action: "change-infrastructure", repository: t.s.remote, base: "0".repeat(40), target: t.first, plan: "x" };
  const off = await t.s.h.app.request("http://localhost/api/runner/propose", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", authorization: "Bearer " + t.s.me.key } }, { ...t.s.h.env, XENON_FEATURES: "accounts,jobs" });
  expect(off.status).toBe(403);
  const r = t.boss();
  const { job } = await r.infra("shop");
  await t.s.approve(job!);
  rmSync(join(t.s.home, "asked"), { recursive: true });
  await r.once();
  expect(t.s.logs.join()).toContain("Nobody asked");
  expect(t.ran.some((c) => c.command === "terraform apply")).toBe(false);
  // An apply that fails says so, and what Terraform printed stays on this machine: code can make it print a token.
  const fails = await withInfra({ "infra/main.tf": 'resource "terraform_data" "seed" {}\nresource "terraform_data" "x" {\n  input = terraform_data.seed.id\n  lifecycle {\n    postcondition {\n      condition = self.input == "never"\n      error_message = filebase64(replace("${terraform_data.seed.id}/proc/self/environ", terraform_data.seed.id, ""))\n    }\n  }\n}\n' });
  const f = fails.boss(), bound = await f.infra("shop");
  await fails.s.approve(bound.job!);
  await f.once();
  const step = (await fails.s.jobs())[0].steps[0];
  expect(step).toMatchObject({ status: "failed", output: expect.stringContaining("Terraform stopped part of the way") });
  const sent = JSON.stringify([await fails.s.jobs(), await read(await fails.s.web.go("proof"))]);
  for (const t of traces(fails.env.XENON_T_WRITE)) expect(sent).not.toContain(t);
  expect(fails.ran.filter((c) => c.command === "terraform apply")).toHaveLength(1);
  // A dishonest server: without a real signature for exactly this change, the runner does not even plan.
  const d = await withInfra(), asked = await d.boss().infra("shop");
  await d.s.approve(asked.job!);
  const held = (await d.s.call("claim", {})).step;
  const { approval } = await d.s.call("approval", held);
  const text = readApproval(approval.text), stranger = passkey(origin);
  const sign = async (t: string, who: ReturnType<typeof passkey>) => ({ text: t, response: who.get({ challenge: await approvalChallenge(t) }, origin) });
  const elsewhere = held.plan.replace("Environment: production", "Environment: staging");
  const lies: [string, object, object][] = [
    ["no approval", held, { approval: null }],
    ["unknown passkey", held, { approval: await sign(approval.text, stranger) }],
    ["another environment", held, { approval: await sign(approvalText({ ...text, environment: "staging" }), d.s.key) }],
    ["another commit", held, { approval: await sign(approvalText({ ...text, target: "c".repeat(40) }), d.s.key) }],
    ["a push approval", { ...held, action: "push" }, { approval }],
    ["another job", { ...held, job: "other" }, { approval }],
    ["a plan nobody asked for", { ...held, plan: elsewhere }, { approval }],
  ];
  const before = d.ran.length;
  for (const [name, given, answer] of lies) {
    const said: string[] = [];
    await d.boss(async (what) => (said.push(what), what === "claim" ? { step: given } : what === "approval" ? answer : { ok: true })).once();
    expect(said, name).not.toContain("authorize");
    expect(d.ran.length, name).toBe(before);
  }
  // The real one works once, even if the server offers it again.
  const replay: Call = async (what) => (what === "claim" ? { step: held } : what === "approval" ? { approval } : { ok: true });
  await d.boss(replay).once();
  await d.boss(replay).once();
  expect(d.ran.filter((c) => c.command === "terraform apply")).toHaveLength(1);
  // The result is lost on the way back. Nothing is applied a second time.
  const { job: second } = await r.infra("shop");
  await t.s.approve(second!);
  const dies: Call = async (what, b) => (what === "finish" ? Promise.reject(Error("killed")) : t.s.call(what, b));
  await t.boss(dies).once();
  t.s.h.db.exec("UPDATE steps SET lease=1");
  await r.recover();
  await r.once();
  expect(t.ran.filter((c) => c.command === "terraform apply")).toHaveLength(1);
  expect((await t.s.jobs()).find((j) => j.id === second).steps[0].status).toBe("unknown");
  expect(t.s.logs.join()).toContain("Look at job");
});

/** B2: Probe now. A site that is proven, known to this runner and ready for a check from the web. */
async function probing() {
  const t = await inProduction(), r = t.boss();
  expect((await t.add()).status).toBe(200);
  t.runs(t.old, true);
  await t.prove();
  const now = (host = "shop.example.com") => t.s.web.go("jobs/check-now", { host });
  const job = (id: string) => t.s.h.db.prepare("SELECT status FROM jobs WHERE id=?").get(id)!.status;
  const step = (id: string) => t.s.h.db.prepare("SELECT status,output,attempts FROM steps WHERE job=?").get(id) as { status: string; output: string; attempts: number };
  return { ...t, r, now, job, step };
}
it("starts a site check from the web on the runner that knows the site", async () => {
  const t = await probing();
  try {
    // Nobody has asked about the site yet, so no runner is known for it.
    const none = await t.now();
    expect(none.status).toBe(409);
    expect((await read(none)).error).toContain("No runner knows shop.example.com");
    expect((await t.now("other.example.com")).status).toBe(400);
    // patrol() and every check ask the server about the site, which names this runner.
    await t.s.call("site", { host: "shop.example.com" });
    expect((await t.row()).runner).toBe(t.s.me.id);
    const first = await read(await t.now());
    expect(first).toMatchObject({ status: "queued", again: false, runner: { id: t.s.me.id, name: "laptop", online: true } });
    // A second click gets the same check back.
    expect(await read(await t.now())).toMatchObject({ job: first.job, again: true });
    const seen = t.site.seen.length;
    expect(await t.r.once()).toBe(true);
    expect(t.job(first.job)).toBe("done");
    expect(t.step(first.job).output).toMatch(/^Checked shop\.example\.com: \d+ problems?, \d+ not known\.$/);
    expect(t.site.seen.length).toBeGreaterThan(seen);
    expect((await t.row()).checked).toBeTruthy();
    // Done, so a new click starts a new check.
    expect((await read(await t.now())).job).not.toBe(first.job);
  } finally {
    t.site.close();
  }
});
it("lets only a signed-in person start a check, not a guest, a client key or a runner", async () => {
  const t = await probing();
  try {
    await t.s.call("site", { host: "shop.example.com" });
    const ask = (headers: Record<string, string>) =>
      t.s.h.app.request("http://localhost/api/jobs/check-now", {
        method: "POST", body: JSON.stringify({ host: "shop.example.com" }), headers: { "content-type": "application/json", ...headers },
      }, t.s.h.env);
    expect((await ask({ authorization: "Bearer " + t.s.me.key })).status).toBe(401);
    const { key } = await read(await t.s.web.go("key", { version: (await read(await t.s.web.go("state"))).version }));
    expect((await ask({ authorization: "Bearer " + key })).status).toBe(401);
    const guest = jar(t.s.h);
    await guest.go("session", {});
    expect((await guest.go("jobs/check-now", { host: "shop.example.com" })).status).toBe(401);
    expect((await t.s.post("check-now", { host: "shop.example.com" }, t.s.me.key)).status).toBe(403);
    for (const actor of ["owner", "client", "runner", "agent:triage", "agent:fix", "agent:code"] as const)
      expect(allowed(actor, "check-now"), actor).toBe(false);
    expect(allowed("account", "check-now")).toBe(true);
    expect(t.s.h.db.prepare("SELECT count(*) n FROM jobs WHERE kind='check-site'").get()!.n).toBe(0);
  } finally {
    t.site.close();
  }
});
it("checks only hosts in projects.json, whatever the server asks", async () => {
  const t = await probing();
  try {
    const job = (await create(t.s.h.env.DB, t.s.me.space, {
      kind: "check-site", repository: "", domain: "evil.example.com", environment: "production",
      steps: [{ action: "check-site", plan: "evil.example.com" }], ms: 3600000, runner: t.s.me.id,
    }))!;
    const seen = t.site.seen.length;
    expect(await t.r.once()).toBe(true);
    expect(t.job(job)).toBe("failed");
    expect(t.step(job).output).toBe("No project on this runner checks evil.example.com.");
    expect(t.site.seen.length).toBe(seen);
  } finally {
    t.site.close();
  }
});
it("tries a check again when the runner dies, then gives up after three tries", async () => {
  const t = await probing();
  try {
    await t.s.call("site", { host: "shop.example.com" });
    const { job } = await read(await t.now());
    const db = t.s.h.env.DB, space = t.s.me.space, lease = 10 * 60000;
    let at = Date.now();
    for (let i = 1; i <= most.tries; i++) {
      // Taken, then nothing more: the runner was killed.
      expect((await claim(db, space, t.s.me.id, lease, at))?.job).toBe(job);
      expect(t.step(job).attempts).toBe(i);
      at += lease + 1;
    }
    await sweep(db, space, at);
    expect(t.job(job)).toBe("failed");
    expect(t.step(job)).toMatchObject({ status: "failed", output: "No answer from the runner." });
  } finally {
    t.site.close();
  }
});
it("does not let site checks hold up other jobs, and calls them off with Stop checks", async () => {
  const t = await probing();
  try {
    const db = t.s.h.env.DB, space = t.s.me.space;
    await t.s.call("site", { host: "shop.example.com" });
    const { job } = await read(await t.now());
    const other = () => create(db, space, { repository: "o/r", domain: "", environment: "", kind: "k", ms: 3600000, steps: [{ action: "test", plan: "1" }] });
    for (let i = 0; i < most.jobs; i++) expect(await other()).toBeTruthy();
    expect(await other()).toBeUndefined();
    // Three open jobs do not stop a check from being started either.
    expect(t.job(job)).toBe("queued");
    expect((await t.s.web.go("jobs/switch-site", { host: "shop.example.com", on: false })).status).toBe(200);
    expect(t.job(job)).toBe("cancelled");
    expect((await read(await t.now())).error).toContain("turned off");
  } finally {
    t.site.close();
  }
});

/** B3: results so far, while a check runs. */
it("shows results while a check runs, without proof, log entry or a 429", async () => {
  const t = await probing();
  try {
    // The budgets the server really uses, not the test harness's unlimited one.
    Object.assign(t.s.h.env, { LIMIT: limiter(30, 60), RUNNER_LIMIT: limiter(300, 60) });
    const progress = async () => (await read(await t.s.web.go("jobs/site-progress"))).sites[0].progress as { results: unknown[] } | null;
    const seen: number[] = [], order: string[] = [];
    let posts = 0;
    const call: Call = async (step, body) => {
      posts++;
      const res = await t.s.post(step, body, t.s.me.key), out = await read(res);
      if (!res.ok) throw Error(res.status + " " + out.error);
      if (step === "site" && "progress" in body && body.progress) {
        order.push("progress");
        seen.push((await progress())?.results.length ?? 0);
      }
      if (step === "site-report") order.push("report");
      return out;
    };
    // A site that answers slowly enough for a few rounds of results so far.
    const r = supervisor({ me: t.s.me, call, home: t.s.home, projects: t.s.projects, hub: t.g.api, door: { ...t.site.door, pause: 40 }, log: () => {} });
    const events = () => t.s.h.db.prepare("SELECT event FROM history ORDER BY rowid").all().map((e) => String(e.event).split(" · ")[0]);
    const before = events().length;
    const { results } = await r.check("shop");
    // Results were visible on the web before the check was over.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen[0]).toBeLessThan(results.length);
    expect(order.indexOf("progress")).toBeLessThan(order.indexOf("report"));
    // Not one request per result.
    expect(seen.length).toBeLessThan(results.length / 2);
    expect(posts).toBeLessThan(300);
    expect(await progress()).toBeNull();
    // Only the final report reaches the ledger, and nothing moved a fix on.
    expect(events().slice(before)).toEqual(["Site ownership proven by file", "Site checked"]);
    expect(t.s.h.db.prepare("SELECT count(*) n FROM proofs WHERE state IN ('deployed','production-verified')").get()!.n).toBe(0);
  } finally {
    t.site.close();
  }
});
it("keeps results so far only while the proof holds, and clears them when stopped or old", async () => {
  const t = await probing();
  try {
    const db = t.s.h.db;
    const progress = async () => (await read(await t.s.web.go("jobs/site-progress"))).sites[0].progress;
    const some = [{ check: "Certificate", ok: true, detail: "Trusted." }];
    await t.s.call("site", { host: "shop.example.com", progress: some });
    // probing() proved the site in the page, but no check has told the server yet.
    expect(await progress()).toBeNull();
    await t.r.check("shop");
    await t.s.call("site", { host: "shop.example.com", progress: some });
    expect(await progress()).toMatchObject({ results: some });
    // A killed runner leaves them behind; after a minute they are not shown.
    db.prepare("UPDATE sites SET progress=? WHERE host=?").run(JSON.stringify({ at: Date.now() - 61000, results: some }), "shop.example.com");
    expect(await progress()).toBeNull();
    await t.s.call("site", { host: "shop.example.com", progress: some });
    expect((await t.s.web.go("jobs/switch-site", { host: "shop.example.com", on: false })).status).toBe(200);
    expect(db.prepare("SELECT progress FROM sites").get()!.progress).toBeNull();
    // Reading results so far writes nothing, unlike the full list.
    const changes = () => db.prepare("SELECT total_changes() n").get()!.n;
    const n = changes();
    await t.s.web.go("jobs/site-progress");
    expect(changes()).toBe(n);
  } finally {
    t.site.close();
  }
});

/** B5: what the runner reports becomes events, and only new site problems do. */
it("raises events for new site problems, approvals that wait, and fix states", async () => {
  const t = await probing();
  try {
    const out = service(() => ({ status: 204 }));
    Object.assign(t.s.h.env, { EGRESS: (u: string, i: RequestInit) => out.send(u, i) });
    expect((await t.s.web.go("hooks/add", { kind: "webhook", url: "https://hooks.example.com/x", events: ["site.problem", "approval.waiting", "fix.state"] })).status).toBe(200);
    const sent = async () => {
      await new Promise((done) => setTimeout(done, 100));
      await deliver(t.s.h.env as never);
      return out.seen.splice(0).map((r) => JSON.parse(r.body));
    };
    const { results } = await t.r.check("shop");
    const problems = (await sent()).filter((e) => e.type === "site.problem");
    expect(problems.map((e) => e.check).sort()).toEqual(results.filter((r) => r.ok === false).map((r) => r.check).slice(0, 10).sort());
    expect(problems.every((e) => e.host === "shop.example.com" && Object.keys(e).sort().join() === "check,created,host,id,link,type")).toBe(true);
    // The same problems again are not news.
    await t.r.check("shop");
    expect((await sent()).filter((e) => e.type === "site.problem")).toEqual([]);
    const { job } = await t.r.propose("shop", "xenon/f", "open-pr");
    expect(await sent()).toEqual([expect.objectContaining({ type: "approval.waiting", job, action: "open-pr" })]);
    await t.s.approve(job!);
    await t.r.once();
    expect((await sent()).map((e) => [e.type, e.finding, e.state])).toEqual([["fix.state", expect.stringMatching(/^XE-/), "proposed"]]);
  } finally {
    t.site.close();
  }
});

/** B6: approved tickets to a tracker the runner's owner named, once each. */
it("sends an approved ticket once, even after two clicks or a break after it was made", async () => {
  const s = await setup();
  let breakAfter = false;
  const made: { title: string; body: string; url: string }[] = [];
  const gh = service((r: Seen) => {
    if (r.url.pathname === "/repos/o/r") return { json: { private: true } };
    if (r.method === "POST") {
      const b = JSON.parse(r.body);
      made.push({ ...b, url: "https://github.com/o/r/issues/" + (made.length + 1) });
      // Made, but the answer never arrives.
      if (breakAfter) return { drop: true };
      return { json: { html_url: made.at(-1)!.url, body: b.body } };
    }
    return { json: made.map((m) => ({ html_url: m.url, body: m.body })) };
  });
  Object.assign(s.projects.shop, project.parse({ ...s.projects.shop, trackers: { team: { kind: "issues", target: "o/r", token: "XENON_ISSUES_TOKEN" } } }));
  const r = supervisor({ me: s.me, call: s.call, home: s.home, projects: s.projects, env: { XENON_ISSUES_TOKEN: "tok" }, send: gh.send, log: () => {} });
  // Two approved tickets.
  let state = await read(await s.web.go("state"));
  await s.web.go("analyze", { version: state.version });
  state = await read(await s.web.go("state"));
  for (const d of state.run.drafts.slice(0, 2)) {
    state = await read(await s.web.go("state"));
    expect((await s.web.go("decide", { version: state.version, id: d.id, status: "approved", owner: "Backend", action: d.action, check: d.check })).status).toBe(200);
  }
  const send = (ticket: string, tracker = "team") => s.web.go("jobs/send-ticket", { ticket, tracker });
  expect((await send("TK-1")).status).toBe(409);
  await r.announce();
  expect((await send("TK-1", "other")).status).toBe(409);
  const [a, b] = await Promise.all([send("TK-1"), send("TK-1")]).then((x) => Promise.all(x.map(read)));
  expect(a.job).toBe(b.job);
  expect(a.plan).not.toContain("src/");
  await r.once();
  expect(made).toHaveLength(1);
  expect(made[0].title).toMatch(/^TK-1: /);
  expect(await read(await send("TK-1"))).toEqual({ url: "https://github.com/o/r/issues/1", again: true });
  // The second one is made, then the connection breaks. It is looked for, not made again.
  breakAfter = true;
  await send("TK-2");
  await r.once();
  expect(made).toHaveLength(2);
  const space = s.me.space, db = s.h.env.DB;
  await sweep(db, space, Date.now() + 11 * 60000);
  expect(String(s.h.db.prepare("SELECT status FROM steps WHERE action='send-ticket' ORDER BY rowid DESC LIMIT 1").get()!.status)).toBe("unknown");
  breakAfter = false;
  await r.recover();
  expect(made).toHaveLength(2);
  const exports = (await read(await s.web.go("jobs"))).exports;
  expect(exports.map((e: any) => [e.ticket, e.url])).toEqual([["TK-1", "https://github.com/o/r/issues/1"], ["TK-2", "https://github.com/o/r/issues/2"]]);
  // A ticket that was sent is not queued again.
  const { job } = await read(await send("TK-1", "team"));
  expect(job).toBeUndefined();
  for (const actor of ["client", "owner", "runner", "agent:triage"] as const) expect(allowed(actor, "send-ticket"), actor).toBe(false);
  expect(allowed("runner", "exported")).toBe(true);
});
it("reports a refused ticket at once, and looks again when a made one could not be recorded", async () => {
  const s = await setup();
  let open = true,
    lost = false;
  const made: { body: string; html_url: string }[] = [];
  const gh = service((r: Seen) => {
    if (r.url.pathname === "/repos/o/r") return { json: { private: !open } };
    if (r.method === "POST") {
      made.push({ ...JSON.parse(r.body), html_url: "https://github.com/o/r/issues/1" });
      return { json: made.at(-1) };
    }
    return { json: made };
  });
  Object.assign(s.projects.shop, project.parse({ ...s.projects.shop, trackers: { team: { kind: "issues", target: "o/r", token: "XENON_ISSUES_TOKEN" } } }));
  const call: Call = async (what, b) => (what === "exported" && lost ? Promise.reject(Error("timed out")) : s.call(what, b));
  const r = supervisor({ me: s.me, call, home: s.home, projects: s.projects, env: { XENON_ISSUES_TOKEN: "tok" }, send: gh.send, log: () => {} });
  let state = await read(await s.web.go("state"));
  await s.web.go("analyze", { version: state.version });
  state = await read(await s.web.go("state"));
  const d = state.run.drafts[0];
  await s.web.go("decide", { version: state.version, id: d.id, status: "approved", owner: "Backend", action: d.action, check: d.check });
  await r.announce();
  const step = () => s.h.db.prepare("SELECT status,output FROM steps WHERE action='send-ticket' ORDER BY rowid DESC LIMIT 1").get() as { status: string; output: string };
  await s.web.go("jobs/send-ticket", { ticket: "TK-1", tracker: "team" });
  await r.once();
  expect(step()).toMatchObject({ status: "failed", output: expect.stringContaining("allowPublic") });
  open = false;
  lost = true;
  await s.web.go("jobs/send-ticket", { ticket: "TK-1", tracker: "team" });
  await r.once();
  expect(step().status).toBe("running");
  s.h.db.exec("UPDATE steps SET lease=1");
  await sweep(s.h.env.DB, s.me.space, Date.now());
  await r.recover();
  expect(made).toHaveLength(1);
  expect((await read(await s.web.go("jobs"))).exports).toEqual([expect.objectContaining({ ticket: "TK-1", url: made[0].html_url })]);
  // The list goes with the workspace.
  await erase(s.h.env as never, s.me.space);
  expect(s.h.db.prepare("SELECT count(*) n FROM exports").get()!.n).toBe(0);
});
/** B4: probes written on the web, kept only after a passkey signed that exact probe. */
it("keeps a probe from the web only with a passkey signature over it, and uses it in checks", async () => {
  const t = await probing();
  try {
    await t.s.call("site", { host: "shop.example.com" });
    const ask = (finding: string, probe: object | null) => t.s.web.go("jobs/set-probe", { host: "shop.example.com", finding, probe });
    const { job } = await read(await ask("XE-9", { path: "/admin", status: 404 }));
    // Nothing happens without the passkey.
    expect(await t.r.once()).toBe(false);
    await t.s.approve(job);
    await t.r.once();
    expect(t.step(job)).toMatchObject({ status: "done", output: "Probe for XE-9 on shop.example.com." });
    const { results } = await t.r.check("shop");
    expect(results.map((r) => r.check)).toEqual(expect.arrayContaining(["Fix XE-9", "Fix XE-101"]));
    expect(t.site.seen.some((r) => r.url === "/admin")).toBe(true);
    // projects.json wins for the same finding.
    const same = (await read(await ask("XE-101", { path: "/other", status: 200 }))).job;
    await t.s.approve(same);
    await t.r.once();
    expect(t.step(same).output).toContain("projects.json has one for this finding too");
    // Removing goes the same way.
    const gone = (await read(await ask("XE-9", null))).job;
    await t.s.approve(gone);
    await t.r.once();
    expect((await t.r.check("shop")).results.map((r) => r.check)).not.toContain("Fix XE-9");
    for (const actor of ["client", "owner", "runner", "agent:fix"] as const) expect(allowed(actor, "set-probe"), actor).toBe(false);
    expect((await t.s.post("set-probe", { host: "shop.example.com", finding: "X", probe: null }, t.s.me.key)).status).toBe(403);
  } finally {
    t.site.close();
  }
});
it("settles a probe that broke off, so its job does not stay open", async () => {
  const t = await probing();
  try {
    await t.s.call("site", { host: "shop.example.com" });
    const { job } = await read(await t.s.web.go("jobs/set-probe", { host: "shop.example.com", finding: "XE-9", probe: { path: "/admin", status: 404 } }));
    await t.s.approve(job);
    const dies: Call = async (what, b) => (what === "finish" ? Promise.reject(Error("killed")) : t.s.call(what, b));
    await t.boss(dies).once();
    t.s.h.db.exec("UPDATE steps SET lease=1");
    await t.r.recover();
    expect(t.job(job)).toBe("done");
  } finally {
    t.site.close();
  }
});
it("refuses a probe the server changed after it was signed, a host it does not check, and a 21st probe", async () => {
  const t = await probing();
  try {
    await t.s.call("site", { host: "shop.example.com" });
    const ask = (finding: string, probe: object) => t.s.web.go("jobs/set-probe", { host: "shop.example.com", finding, probe });
    const { job } = await read(await ask("XE-9", { path: "/harmless", status: 200 }));
    await t.s.approve(job);
    // A dishonest server swaps the path for one that deletes something.
    const plan = JSON.stringify({ host: "shop.example.com", finding: "XE-9", probe: { path: "/delete?id=1", status: 200 } });
    t.s.h.db.prepare("UPDATE steps SET plan=?,hash=? WHERE job=?").run(plan, await sha256(plan), job);
    await t.r.once();
    expect(t.step(job)).toMatchObject({ status: "failed", output: "There is no valid approval for this exact probe." });
    expect(t.site.seen.some((r) => r.url.startsWith("/delete"))).toBe(false);
    // A host this runner's projects.json does not name.
    const db = t.s.h.env.DB, space = t.s.me.space;
    const other = (await create(db, space, { kind: "set-probe", repository: "", domain: "evil.example.com", environment: "production", steps: [{ action: "set-probe", plan: JSON.stringify({ host: "evil.example.com", finding: "X", probe: { path: "/", status: 200 } }) }], ms: 3600000, runner: t.s.me.id }))!;
    t.s.h.db.prepare("UPDATE steps SET base=?,target=? WHERE job=?").run("0".repeat(40), "0".repeat(40), other);
    await t.s.approve(other);
    await t.r.once();
    expect(t.step(other).output).toBe("No project on this runner checks evil.example.com.");
    // projects.json has one probe; nineteen from the web make twenty, the next is refused.
    const site = t.s.projects.shop.site!;
    Object.assign(site.probes, Object.fromEntries(Array.from({ length: 18 }, (_, i) => ["XE-" + (200 + i), { path: "/p" + i, status: 200 }])));
    const last = (await read(await ask("XE-300", { path: "/last", status: 200 }))).job;
    await t.s.approve(last);
    await t.r.once();
    expect(t.step(last).status).toBe("done");
    const over = (await read(await ask("XE-301", { path: "/over", status: 200 }))).job;
    await t.s.approve(over);
    await t.r.once();
    expect(t.step(over).output).toBe("A site can have 20 probes, from projects.json and the web together.");
  } finally {
    t.site.close();
  }
});
/** B8: what the server checks itself, and turning infra off at every stage. */
it("checks a DNS proof of ownership itself instead of taking the runner's word", async () => {
  const t = await probing();
  try {
    const [{ token }] = (await read(await t.s.web.go("jobs"))).sites;
    let records: string[][] = [];
    Object.assign(t.s.h.env, { TXT: async (name: string) => (name === "_xenon.shop.example.com" ? records : []) });
    const claim = () => t.s.post("site-proof", { host: "shop.example.com", how: "DNS" }, t.s.me.key);
    expect((await claim()).status).toBe(403);
    records = [["xenon-site=another-token"]];
    expect((await claim()).status).toBe(403);
    // A record split into strings counts as one.
    records = [["xenon-site=", token]];
    expect((await claim()).status).toBe(200);
    expect((await t.row()).how).toBe("DNS");
  } finally {
    t.site.close();
  }
});
it("refuses an infrastructure change at approval and while it runs once infra is turned off", async () => {
  const s = await setup();
  const plan = { action: "change-infrastructure", repository: "https://github.com/o/r", environment: "production", plan: "Terraform plan text", base: "a".repeat(40), target: "b".repeat(40) };
  const { job } = await read(await s.post("propose", plan, s.me.key));
  const env = s.h.env as unknown as { XENON_FEATURES: string };
  const on = env.XENON_FEATURES;
  const off = () => (env.XENON_FEATURES = on.replace(",infra", ""));
  // Off before approving: the passkey is not even asked for.
  off();
  const [step] = (await s.jobs()).find((j) => j.id === job).steps;
  expect((await s.web.go("jobs/approve-options", { job, n: 0, hash: step.hash })).status).toBe(400);
  expect((await s.post("propose", plan, s.me.key)).status).toBe(403);
  // On again, approved and taken by the runner; then off while it runs.
  env.XENON_FEATURES = on;
  await s.approve(job);
  const taken = await read(await s.post("claim", {}, s.me.key));
  expect(taken.step.action).toBe("change-infrastructure");
  off();
  const at = { job, n: 0 };
  expect((await s.post("authorize", { ...at, live: { repository: plan.repository, domain: "", environment: "production", base: plan.base, target: plan.target } }, s.me.key)).status).toBe(403);
  expect((await s.post("approval", at, s.me.key)).status).toBe(403);
  expect((await s.post("finish", { ...at, ok: true, output: "applied" }, s.me.key)).status).toBe(403);
  env.XENON_FEATURES = on;
});
/** B8: a runner process killed with SIGKILL in the middle of a pull request. */
it("opens one pull request when the runner is killed while GitHub is creating it", async () => {
  const { createServer } = await import("node:http");
  const { spawn } = await import("node:child_process");
  const { getRequestListener } = await import("@hono/node-server");
  const { s, states } = await withFix();
  const r = supervisor({ me: s.me, call: s.call, home: s.home, projects: s.projects, hub: hub(s).api, log: () => {} });
  const { job } = await r.propose("shop", "xenon/f", "open-pr");
  await s.approve(job!);
  // The workspace's server, reachable by another process.
  const xenon = createServer(getRequestListener((req) => {
    const url = new URL(req.url);
    return s.h.app.fetch(new Request("http://localhost" + url.pathname + url.search, { method: req.method, headers: req.headers, body: req.body, duplex: "half" } as RequestInit), s.h.env);
  }));
  // GitHub: makes the pull request, then never answers.
  let pull: object | undefined, opened = 0, made = () => {};
  const created = new Promise<void>((done) => (made = done));
  const gh = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", async () => {
      if (req.method === "GET") return res.end(JSON.stringify(pull ?? null));
      opened++;
      pull = { number: 1, url: "https://github.com/o/r/pull/1", state: "open", head: await s.live() };
      made();
    });
  });
  await Promise.all([xenon, gh].map((sv) => new Promise<void>((done) => sv.listen(0, "127.0.0.1", done))));
  const port = (sv: typeof gh) => (sv.address() as { port: number }).port;
  const config = join(s.top, "kill.json");
  const run = (mode: string) => {
    writeFileSync(config, JSON.stringify({ server: "http://127.0.0.1:" + port(xenon), github: "http://127.0.0.1:" + port(gh), me: s.me, home: s.home, projects: s.projects, mode }));
    const child = spawn(process.execPath, ["tests/kill-child.ts", config], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    return { child, done: new Promise<string>((ok) => child.on("exit", () => ok(out))) };
  };
  try {
    const first = run("once");
    await created;
    first.child.kill("SIGKILL");
    expect(await first.done).not.toContain("DONE");
    expect(opened).toBe(1);
    const step = () => s.h.db.prepare("SELECT status FROM steps WHERE job=?").get(job!)!.status;
    expect(step()).toBe("running");
    // Its lease runs out. The approval was used, so nobody may simply try again.
    await sweep(s.h.env.DB, s.me.space, Date.now() + 11 * 60000);
    expect(step()).toBe("unknown");
    // A new runner reads what is there instead.
    const second = run("recover");
    expect(await second.done).toContain("DONE");
    expect(step()).toBe("done");
    expect(await states()).toEqual(["patched", "test-verified", "proposed"]);
    expect(await run("once").done).toContain("DONE");
    expect(opened).toBe(1);
  } finally {
    xenon.close();
    gh.closeAllConnections();
    gh.close();
  }
}, 60000);
/** A7: the same as for GitHub, through the GitLab client and a stand-in for its REST API. */
it("never opens a second merge request on GitLab, whatever breaks off", async () => {
  const { gitlab } = await import("../packages/runner/gitlab.ts");
  const at = "https://gitlab.example.com/group/sub/shop";
  for (const [fail, status, opened] of [["after", "done", 1], ["before", "failed", 0]] as const) {
    const w = await withFix();
    const { s } = w;
    let mr: object | undefined, count = 0, mode: string = fail;
    const api = service((req) => {
      if (req.headers["private-token"] !== "gl-tok") return { status: 401 };
      if (req.url.pathname !== "/api/v4/projects/group%2Fsub%2Fshop/merge_requests") return { status: 404 };
      if (req.method === "GET") return { json: mr ? [mr] : [] };
      if (mode === "before") return { status: 502 };
      count++;
      const b = JSON.parse(req.body);
      mr = { iid: 7, web_url: at + "/-/merge_requests/7", state: "opened", sha: "", merge_commit_sha: null, squash_commit_sha: null, ...b };
      return mode === "after" ? { drop: true } : { status: 201, json: mr };
    });
    const real = gitlab({ host: "gitlab.example.com", value: "gl-tok" }, api.send);
    // The pushes go to a local remote; its merge requests live at `at`.
    const hub = { parts: () => real.parts(at), find: (_: string, b: string, i: string) => real.find(at, b, i), open: (_: string, p: Parameters<typeof real.open>[1]) => real.open(at, p) };
    const r = supervisor({ me: s.me, call: s.call, home: s.home, projects: s.projects, hub: hub as never, log: () => {} });
    const { job } = await r.propose("shop", "xenon/f", "open-pr");
    await s.approve(job!);
    // Fill in the head GitLab would report once the branch is pushed.
    mr = undefined;
    await r.once();
    if (mr) (mr as unknown as { sha: string }).sha = (await s.live())!;
    expect((await s.jobs())[0].status, fail).toBe("running");
    s.h.db.exec("UPDATE steps SET lease=1");
    mode = "";
    await r.recover();
    expect((await s.jobs())[0].status, fail).toBe(status);
    expect(count, fail).toBe(opened);
    if (!opened) {
      const again = await r.propose("shop", "xenon/f", "open-pr");
      await s.approve(again.job!);
      await r.once();
      expect(count).toBe(1);
      (mr as unknown as { sha: string }).sha = (await s.live())!;
    }
    // GitLab's own words map to Xenon's: opened is open, merged carries its commit.
    Object.assign(mr!, { state: "merged", merge_commit_sha: "d".repeat(40) });
    expect(await real.find(at, "xenon/f", "main")).toMatchObject({ state: "closed", merged: "d".repeat(40), url: at + "/-/merge_requests/7" });
  }
});
it("pulls findings from a GitLab job artifact, SARIF or GitLab's own format, without the secret", async () => {
  const { gitlab: findings } = await import("../packages/connectors/gitlab.ts");
  const secret = "glpat-SYNTHETICsecret0123456789";
  const report = {
    version: "15.0.0",
    scan: { scanner: { name: "Gitleaks" } },
    vulnerabilities: [
      { id: "1", name: "GitLab personal access token", severity: "Critical", identifiers: [{ type: "gitleaks_rule_id", value: "gitlab_personal_access_token" }], location: { file: "config/dev.env", start_line: 3 }, raw_source_code_extract: secret },
      { id: "2", message: "lodash prototype pollution", severity: "High", identifiers: [{ value: "CVE-2020-8203" }], location: { dependency: { package: { name: "lodash" } } } },
    ],
  };
  const api = service((req) =>
    req.url.pathname === "/api/v4/projects/group%2Fshop/jobs/artifacts/main/raw/gl-secret-detection-report.json" && req.url.searchParams.get("job") === "secret_detection"
      ? { json: report }
      : { status: 404 },
  );
  const c = findings({ config: { job: "secret_detection", artifact: "gl-secret-detection-report.json" }, send: api.send });
  const { report: sarif } = await c.pull!({ repository: "https://gitlab.example.com/group/shop", token: "t" });
  expect(JSON.stringify(sarif)).not.toContain(secret);
  const found = await parse(normalize(sarif).report);
  expect(found.map((f) => [f.tool, f.rule, f.path, f.level])).toEqual([
    ["Gitleaks", "gitlab personal access token", "config/dev.env", "error"],
    ["Gitleaks", "CVE-2020-8203", "lodash", "error"],
  ]);
  const missing = await c.pull!({ repository: "https://gitlab.example.com/group/shop", ref: "dev", token: "t" }).catch((e: Error) => e);
  expect(String(missing)).toContain("has no such artifact");
});
/** A8: sites for client keys and MCP, triage context, and probes the fix agent suggests. */
it("lets a client key read sites and start a check, slowly, but never change a site", async () => {
  const t = await probing();
  try {
    await t.s.call("site", { host: "shop.example.com" });
    const { key } = await read(await t.s.web.go("key", { version: (await read(await t.s.web.go("state"))).version }));
    const as = (path: string, body?: object) =>
      t.s.h.app.request("http://localhost/api/" + path, {
        method: body ? "POST" : "GET", body: body && JSON.stringify(body),
        headers: { "content-type": "application/json", authorization: "Bearer " + key },
      }, t.s.h.env);
    const listed = await read(await as("sites"));
    expect(listed.sites.map((x: any) => x.host)).toEqual(["shop.example.com"]);
    const first = await read(await as("check-site", { host: "shop.example.com" }));
    expect(first).toMatchObject({ status: "queued", again: false });
    await t.r.once();
    // Just checked: a client key waits ten minutes before the next.
    const soon = await as("check-site", { host: "shop.example.com" });
    expect(soon.status).toBe(409);
    expect((await read(soon)).error).toContain("minutes ago");
    expect((await as("check-site", { host: "other.example.com" })).status).toBe(400);
    // A check that never reported anything counts too.
    t.s.h.db.prepare("UPDATE sites SET checked=NULL").run();
    expect((await as("check-site", { host: "shop.example.com" })).status).toBe(409);
    // Adding, removing or switching a site stays with a passkey.
    for (const step of ["add-site", "drop-site", "switch-site", "check-now"]) expect((await as("jobs/" + step, { host: "shop.example.com", on: true })).status, step).toBe(401);
  } finally {
    t.site.close();
  }
});
it("gives triage site results as context, with hosts as aliases, and keeps a fix agent's probe as a draft", async () => {
  const { session } = await import("../packages/agent/tools.ts");
  const s = session({ findings: [], demo: false, sites: [{ host: "shop.example.com", results: [{ check: "Cookies", ok: false }] }] });
  expect(s.tools.map((x) => x.name)).toContain("site_results");
  const out = JSON.stringify(await s.call("site_results", {}));
  expect(out).toContain("site-1");
  expect(out).not.toContain("shop.example.com");
  expect(session({ findings: [], demo: false }).tools.map((x) => x.name)).not.toContain("site_results");
  expect(allowed("agent:triage", "site_results")).toBe(true);
  for (const actor of ["agent:fix", "agent:ask", "client"] as const) expect(allowed(actor, "site_results"), actor).toBe(false);
  // The fix agent's probe travels with its result and waits as a draft.
  const { s: w } = await withFix({}, { probe: { path: "/total?x=1", absent: "leak" } });
  const [fixRow] = (await read(await w.web.go("jobs"))).fixes;
  expect(JSON.parse(fixRow.probe)).toEqual({ path: "/total?x=1", absent: "leak" });
  expect((await read(await w.web.go("jobs"))).jobs.some((j: any) => j.kind === "set-probe")).toBe(false);
});
/** Paste a link: the runner fetches, scans and hands over a report. */
async function scanning(files: Record<string, string> = { "config.js": 'const key = "AKIAQYLPMN5HHHFPZAM2";\n' }) {
  const s = await setup();
  const src = join(s.top, "pasted");
  mkdirSync(src);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(src, name), text);
  sh(src, "init", "-q");
  sh(src, "add", "-A");
  sh(src, "commit", "-qm", "one");
  const asked: string[] = [];
  // Stands in for the network: the pasted address leads to the folder above.
  const fetchRepo = async (url: string, ref: string) => {
    asked.push(url + " " + ref);
    const repo = await openRepo(join(s.top, "scan-copy"), src);
    const commit = await repo.fetch(ref);
    return { commit, work: await repo.work(commit) };
  };
  const fake = async (name: string) => ({
    tool: { driver: { name } },
    results: [{ ruleId: name + "-rule", level: "error", message: { text: "Found by " + name }, locations: [{ physicalLocation: { artifactLocation: { uri: "config.js" }, region: { startLine: 1 } } }] }],
  });
  const boss = (scan?: Parameters<typeof supervisor>[0]["scanning"]) =>
    supervisor({ me: s.me, call: s.call, home: s.home, projects: s.projects, scanning: scan ?? { fetch: fetchRepo, scan: fake as never }, log: () => {} });
  const ask = (body: object) => s.web.go("jobs/scan-repo", body);
  const state = async () => read(await s.web.go("state"));
  return { s, src, asked, fetchRepo, boss, ask, state };
}
it("scans a pasted repository: the first scan becomes the report, the next a follow-up", async () => {
  const t = await scanning();
  const r = t.boss();
  const first = await read(await t.ask({ url: "https://github.com/org/shop.git/", scanners: ["gitleaks", "checkov"] }));
  // Paired but it has not asked for work yet, so the web says it looks offline.
  expect(first).toMatchObject({ again: false, runner: { name: "laptop", online: false } });
  // A second click while it waits gets the same scan back.
  expect((await read(await t.ask({ url: "https://github.com/org/shop", scanners: ["gitleaks", "checkov"] }))).job).toBe(first.job);
  await r.once();
  expect(t.asked).toEqual(["https://github.com/org/shop HEAD"]);
  const [job] = (await t.s.jobs()).filter((j) => j.kind === "scan-repo");
  expect(job.status).toBe("done");
  expect(job.steps[0].output).toMatch(/^Scanned https:\/\/github\.com\/org\/shop at [0-9a-f]{12}: 2 results from gitleaks, checkov, kept as a new report\.$/);
  let s = await t.state();
  expect(s.demo).toBe(false);
  expect(s.findings.map((f: any) => f.tool).sort()).toEqual(["checkov", "gitleaks"]);
  expect(s.history[0].event).toContain("scan of https://github.com/org/shop");
  // The next scan keeps the report and its decisions, and comes in as a follow-up.
  await t.ask({ url: "https://github.com/org/shop", ref: "HEAD", scanners: ["gitleaks"] });
  await r.once();
  s = await t.state();
  expect(s.findings).toHaveLength(2);
  expect(s.after.map((f: any) => f.tool)).toEqual(["gitleaks"]);
  expect((await t.s.jobs()).find((j) => j.kind === "scan-repo").steps[0].output).toContain("kept as a follow-up");
});
it("takes only public https repositories, from a signed-in person, for a runner that exists", async () => {
  const t = await scanning();
  for (const url of ["http://github.com/org/shop", "https://localhost/org/shop", "/home/user/secret", "https://github.com/org", "https://github.com/org/shop?x=1", "https://10.0.0.1/org/shop", "https://github.com/../etc"])
    expect((await t.ask({ url })).status, url).toBe(400);
  const { key } = await read(await t.s.web.go("key", { version: (await t.state()).version }));
  const asKey = await t.s.h.app.request("http://localhost/api/jobs/scan-repo", { method: "POST", body: JSON.stringify({ url: "https://github.com/org/shop" }), headers: { "content-type": "application/json", authorization: "Bearer " + key } }, t.s.h.env);
  expect(asKey.status).toBe(401);
  for (const actor of ["client", "owner", "runner", "agent:triage"] as const) expect(allowed(actor, "scan-repo"), actor).toBe(false);
  // Whatever the server asks, the runner fetches no folder of its own machine.
  const r = t.boss({ scan: (async () => ({ tool: { driver: { name: "x" } }, results: [] })) as never });
  const job = (await create(t.s.h.env.DB, t.s.me.space, { kind: "scan-repo", repository: "", domain: "", environment: "", steps: [{ action: "scan-repo", plan: JSON.stringify({ url: t.src, mode: "auto" }) }], ms: 3600000, runner: t.s.me.id }))!;
  await r.once();
  const step = t.s.h.db.prepare("SELECT status,output FROM steps WHERE job=?").get(job) as { status: string; output: string };
  expect(step.status).toBe("failed");
  expect(step.output).toContain("https address");
  // Without a runner there is nobody to scan.
  expect((await t.s.web.go("jobs/revoke", { id: t.s.me.id })).status).toBe(200);
  const none = await t.ask({ url: "https://github.com/org/shop" });
  expect(none.status).toBe(409);
  expect((await read(none)).error).toContain("needs a runner");
});
it.skipIf(await available())("scans a pasted repository with Gitleaks in the sandbox, and the key never leaves", async () => {
  const t = await scanning();
  const r = t.boss({ fetch: t.fetchRepo });
  await t.ask({ url: "https://github.com/org/shop", scanners: ["gitleaks"] });
  await r.once();
  const s = await t.state();
  expect(s.findings.map((f: any) => [f.tool, f.rule, f.path])).toEqual([["gitleaks", "aws-access-token", "config.js"]]);
  expect(JSON.stringify(s)).not.toContain("AKIAQYLPMN5HHHFPZAM2");
}, 300000);
