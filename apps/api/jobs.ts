import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { generateAuthenticationOptions } from "@simplewebauthn/server";
import { z } from "zod";
import { gate } from "../../packages/policy/index.ts";
import { cancel, create, prepare, sweep } from "../../packages/jobs/index.ts";
import { probe } from "../../packages/runner/probe.ts";
import { repoUrl } from "../../packages/runner/repo-url.ts";
import { charter, charterText } from "../../packages/runner/charter.ts";
/** The commit an approval names when there is none. */
const none = "0".repeat(40);
import {
  approvalChallenge,
  approvalText,
  type Approval,
} from "../../packages/jobs/approval.ts";
import { isHost } from "../../packages/providers/address.ts";
import { clean } from "../../packages/reports/index.ts";
import { sha256 } from "../../packages/shared/seal.ts";
import { check, demand, locate, signed, site } from "./account.ts";
import { change } from "./space.ts";
import type { State } from "../../packages/shared/state.ts";
/** As a runner reports them. */
export type Tracker = { name: string; kind: "issues" | "jira" | "linear"; host: string; sharePath: boolean };
import type { Env } from "./index.ts";
/** An approval must be used this soon after it was asked for. */
const life = 15 * 60000;
/** A check started from the web. Long enough for three tries of one lease each. */
const checkTime = 45 * 60000;
/** Results so far that are older than this belong to a check that is gone. */
const stale = 60000;
/** A runner that has not asked for work this long is probably not running. */
const quiet = 2 * 60000;
/** Open site checks of one host, so they can be found again or called off. */
const openChecks = (db: D1Database, space: string, host: string) =>
  db
    .prepare(
      `SELECT j.id,j.status,j.runner FROM jobs j JOIN steps s ON s.job=j.id AND s.n=0
       WHERE j.space=? AND j.kind='check-site' AND j.status IN ('queued','running','unknown') AND s.plan=? ORDER BY j.created`,
    )
    .bind(space, host)
    .all<{ id: string; status: string; runner: string | null }>();
const refuse = (message: string, status: 400 | 401 | 409 = 400) =>
  new HTTPException(status, { message });
type Pending = {
  job: string;
  n: number;
  action: string;
  plan: string;
  hash: string;
  base: string | null;
  target: string | null;
  repository: string;
  domain: string;
  environment: string;
};
export const jobsOn = (env: Env) =>
  (env.XENON_FEATURES ?? "").split(",").some((v) => v.trim() === "jobs");
/** Production checks need a runner, so they also need jobs. */
export const sitesOn = (env: Env) =>
  jobsOn(env) && (env.XENON_FEATURES ?? "").split(",").some((v) => v.trim() === "sites");
/** Sending approved tickets to a tracker, through a runner. */
export const ticketsOn = (env: Env) =>
  jobsOn(env) && (env.XENON_FEATURES ?? "").split(",").some((v) => v.trim() === "tickets");
/** A ticket's URL is shown as a link only on the host its kind of tracker lives on. */
export const trackerHost = (kind: string, url: string) => {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.port || u.username) return false;
    return kind === "issues" ? u.host === "github.com" : kind === "jira" ? /^[\w-]+\.atlassian\.net$/.test(u.host) : kind === "linear" ? u.host === "linear.app" : false;
  } catch {
    return false;
  }
};
export const infraOn = (env: Env) =>
  jobsOn(env) && (env.XENON_FEATURES ?? "").split(",").some((v) => v.trim() === "infra");
/** Active security testing through a runner. It needs jobs, and so a passkey account. */
export const engagementsOn = (env: Env) =>
  jobsOn(env) && (env.XENON_FEATURES ?? "").split(",").some((v) => v.trim() === "engagements");
/** What the runner tells while an engagement runs. It proves nothing, so it lives outside the ledger. */
type Progress = { at: number; phase: string; done: number; note?: string };
/** An engagement as the web lists it. Its status is its job's. */
type Engagement = {
  id: string;
  status: string;
  created: number;
  deadline: number;
  runner: string | null;
  /** Of the charter: what a person signs. */
  hash: string;
  plan: string;
  step: string;
  output: string | null;
  /** How it ended, as JSON: findings by level, what was reached outside the charter. */
  result: string | null;
};
/**
 * Start a check of a site on the runner that knows it, or give back the one already open.
 * `gap`: how long after the last check another may start (for client keys).
 */
export async function startCheck(db: D1Database, space: string, host: string, now: number, gap = 0) {
  const known = await db
    .prepare("SELECT s.enabled,s.runner,s.checked,r.name,r.seen FROM sites s LEFT JOIN runners r ON r.id=s.runner AND r.space=s.space WHERE s.space=? AND s.host=?")
    .bind(space, host)
    .first<{ enabled: number; runner: string | null; checked: number | null; name: string | null; seen: number | null }>();
  if (!known) throw refuse("That site is not in this workspace. Add it first.");
  if (!known.enabled) throw refuse("Checks of " + host + " are turned off. Turn them on first.");
  if (!known.runner || !known.name)
    throw refuse("No runner knows " + host + " yet. Add it to a project's site in projects.json and run `xenon runner start`.", 409);
  const runner = { id: known.runner, name: known.name, online: now - (known.seen ?? 0) < quiet };
  // One open check per site: a second click gets the first one back.
  const again = async () => (await openChecks(db, space, host)).results[0];
  const before = await again();
  if (before) return { job: before.id, status: before.status, again: true, runner };
  // A check that failed never sets `checked`, so the newest job counts too.
  const tried = gap ? await db.prepare("SELECT MAX(created) at FROM jobs WHERE space=? AND domain=? AND kind='check-site'").bind(space, host).first<{ at: number | null }>() : null;
  const last = Math.max(known.checked ?? 0, tried?.at ?? 0);
  if (gap && now - last < gap)
    throw refuse(host + " was checked " + Math.ceil((now - last) / 60000) + " minutes ago. Wait " + Math.ceil(gap / 60000) + " minutes between checks.", 409);
  const job = await create(db, space, {
    kind: "check-site", repository: "", domain: host, environment: "production",
    steps: [{ action: "check-site", plan: host }], ms: checkTime, runner: known.runner, alone: true,
  }, now);
  const after = job ? undefined : await again();
  if (!job && !after) throw refuse("This check could not be started. Try again.", 409);
  return { job: job ?? after!.id, status: job ? "queued" : after!.status, again: !job, runner };
}
export const jobs = new Hono<{ Bindings: Env }>();
jobs.all("/:step?", async (c) => {
  const step = c.req.param("step") ?? "jobs";
  const here = site(c);
  if (!here || !jobsOn(c.env)) throw refuse("This server runs no jobs.");
  // Passkey sessions only. A client key never reaches this: it carries no cookie.
  const found = c.req.header("authorization") ? undefined : await locate(c);
  if (!found) throw refuse("Sign in first.", 401);
  const { row, session } = found,
    db = c.env.DB,
    now = Date.now();
  demand(session, step === "approve-options" ? "approve" : step);
  const { user } = session!;
  // Asked every two seconds during a check, so it only reads: no sweep, which writes.
  if (c.req.method === "GET" && step === "engagement-progress") {
    if (!engagementsOn(c.env)) throw refuse("This server runs no engagements.");
    const { results } = await db
      .prepare(
        "SELECT j.id,j.status,e.progress FROM jobs j LEFT JOIN engagements e ON e.job=j.id WHERE j.space=? AND j.kind='engagement' AND j.status IN ('queued','running','unknown') ORDER BY j.created DESC LIMIT 20",
      )
      .bind(row.id)
      .all<{ id: string; status: string; progress: string | null }>();
    return c.json({
      engagements: results.map(({ progress, ...j }) => {
        const p = progress ? (JSON.parse(progress) as Progress) : undefined;
        // A runner that was killed leaves its last words behind; after a minute they are old.
        return { ...j, progress: p && now - p.at < stale ? p : null };
      }),
    });
  }
  if (c.req.method === "GET" && step === "site-progress") {
    if (!sitesOn(c.env)) throw refuse("This server checks no sites.");
    const { results } = await db
      .prepare("SELECT host,checked,progress FROM sites WHERE space=? ORDER BY created")
      .bind(row.id)
      .all<{ host: string; checked: number | null; progress: string | null }>();
    return c.json({
      sites: results.map(({ progress, ...s }) => {
        const p = progress ? (JSON.parse(progress) as { at: number; results: unknown[] }) : undefined;
        // A runner that was killed leaves its last results behind; after a minute they are old.
        return { ...s, progress: p && now - p.at < stale ? p : null };
      }),
    });
  }
  await sweep(db, row.id, now);
  if (c.req.method === "GET" && step === "engagements") {
    if (!engagementsOn(c.env)) throw refuse("This server runs no engagements.");
    const { results } = await db
      .prepare(
        `SELECT j.id,j.status,j.created,j.deadline,j.runner,s.hash,s.plan,s.status step,s.output,e.result,e.report
         FROM jobs j JOIN steps s ON s.job=j.id AND s.n=0 LEFT JOIN engagements e ON e.job=j.id
         WHERE j.space=? AND j.kind='engagement' ORDER BY j.created DESC LIMIT 50`,
      )
      .bind(row.id)
      .all<Engagement & { report: string | null }>();
    const runners = await db.prepare("SELECT id,name,created,seen,belt FROM runners WHERE space=? ORDER BY created").bind(row.id).all<{ id: string; name: string; created: number; seen: number | null; belt: string | null }>();
    return c.json({
      version: row.version,
      engagements: await Promise.all(
        results.map(async ({ report, ...e }) => ({
          ...e,
          // A report that waits for a person comes back here, to be imported by hand.
          report: e.result && report ? JSON.parse((await (await c.env.REPORTS.get(report))?.text()) ?? "null") : null,
        })),
      ),
      runners: runners.results.map(({ belt, ...r }) => ({ ...r, tools: belt ? (JSON.parse(belt) as string[]).length : 0 })),
    });
  }
  if (c.req.method === "GET" && step === "jobs") {
    const list = await db
      .prepare("SELECT id,kind,repository,domain,environment,status,created,deadline FROM jobs WHERE space=? ORDER BY created DESC LIMIT 50")
      .bind(row.id)
      .all<{ id: string }>();
    const steps = await db
      .prepare(
        "SELECT job,n,action,plan,hash,base,target,status,attempts,output FROM steps WHERE space=? AND job IN (SELECT value FROM json_each(?)) ORDER BY job,n",
      )
      .bind(row.id, JSON.stringify(list.results.map((j) => j.id)))
      .all<{ job: string; action: string }>();
    const runners = await db
      .prepare("SELECT id,name,created,seen,trackers FROM runners WHERE space=? ORDER BY created")
      .bind(row.id)
      .all();
    const fixes = await db
      .prepare("SELECT id,finding,branch,target,model,cause,summary,risk,reasons,stopped,verdict,probe,created FROM fixes WHERE space=? ORDER BY created DESC LIMIT 20")
      .bind(row.id)
      .all<{ id: string }>();
    const proofs = await db
      .prepare("SELECT fix,state,target,evidence,created FROM proofs WHERE space=? ORDER BY created, rowid")
      .bind(row.id)
      .all<{ fix: string }>();
    const sites =
      sitesOn(c.env) &&
      (await db
        .prepare("SELECT host,token,enabled,verified,how,checked,live,results,runner FROM sites WHERE space=? ORDER BY created")
        .bind(row.id)
        .all<{ results: string | null }>());
    const tickets = ticketsOn(c.env);
    const exports = tickets
      ? (await db.prepare("SELECT ticket,tracker,url,created FROM exports WHERE space=? ORDER BY created").bind(row.id).all()).results
      : undefined;
    return c.json({
      version: row.version,
      infra: infraOn(c.env),
      engagements: engagementsOn(c.env),
      ...(tickets ? { exports } : {}),
      ...(sites ? { sites: sites.results.map((s) => ({ ...s, results: s.results ? JSON.parse(s.results) : [] })) } : {}),
      fixes: fixes.results.map((f) => ({ ...f, states: proofs.results.filter((p) => p.fix === f.id) })),
      runners: runners.results,
      jobs: list.results.map((j) => ({
        ...j,
        steps: steps.results
          .filter((s) => s.job === j.id)
          .map(({ job: _, ...s }) => ({ ...s, gate: gate(s.action) })),
      })),
    });
  }
  if (c.req.method !== "POST") throw refuse("That request is not valid.");
  const body: unknown = await c.req.json().catch(() => ({}));
  if (step === "cancel") {
    const { job } = z.object({ job: z.string().max(100) }).parse(body);
    if (!(await cancel(db, row.id, job))) throw refuse("That job is not running.");
    return c.json({ ok: true });
  }
  if (step === "pair") {
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(body);
    const code = crypto.randomUUID();
    await db
      .prepare("INSERT INTO challenges(id,kind,user,space,expires) VALUES(?,?,?,?,?)")
      .bind(await sha256(code), "runner:" + name, user, row.id, now + 10 * 60000)
      .run();
    return c.json({ code });
  }
  if (step === "revoke") {
    const { id } = z.object({ id: z.string().max(100) }).parse(body);
    const known = await db
      .prepare("SELECT name FROM runners WHERE id=? AND space=?")
      .bind(id, row.id)
      .first<{ name: string }>();
    if (!known) throw refuse("That runner does not exist.");
    // Revoke first: a busy log must not keep a lost runner alive.
    await db.prepare("DELETE FROM runners WHERE id=? AND space=?").bind(id, row.id).run();
    const event = "Runner revoked · " + clean(known.name);
    const logged = await (await change(db, row, { json: row.data, event, actor: "account" })).run();
    if (!logged.meta.changes)
      throw refuse("The runner is revoked, but the log changed meanwhile and does not show it.", 409);
    return c.json({ ok: true });
  }
  if (step === "judge") {
    const { fix, accept } = z.object({ fix: z.string().max(100), accept: z.boolean() }).parse(body);
    const known = await db
      .prepare("SELECT finding,reasons FROM fixes WHERE id=? AND space=? AND reasons IS NOT NULL AND verdict IS NULL")
      .bind(fix, row.id)
      .first<{ finding: string; reasons: string }>();
    if (!known) throw refuse("That proposal is not waiting for a decision.");
    const verdict = accept ? "accepted" : "declined",
      evidence = await sha256(JSON.stringify([fix, verdict, known.reasons]));
    const [logged] = await db.batch([
      await change(db, row, { json: row.data, event: `False positive ${verdict} · ${clean(known.finding)}`, actor: "account", evidence }),
      db
        .prepare("UPDATE fixes SET verdict=? WHERE id=? AND verdict IS NULL AND EXISTS(SELECT 1 FROM spaces WHERE id=? AND evidence=?)")
        .bind(verdict, fix, row.id, evidence),
    ]);
    if (!logged.meta.changes) throw refuse("This workspace changed somewhere else. Try again.", 409);
    return c.json({ ok: true });
  }
  if (step === "add-site" || step === "switch-site" || step === "drop-site") {
    if (!sitesOn(c.env)) throw refuse("This server checks no sites.");
    const { host, on } = z.object({ host: z.string().trim().toLowerCase().max(253).refine(isHost, "Give a public host name."), on: z.boolean().optional() }).parse(body);
    if (step === "switch-site" && on === false) {
      // Stop first: a busy log must not keep a check going.
      const { meta } = await db.prepare("UPDATE sites SET enabled=0,progress=NULL WHERE space=? AND host=? AND enabled=1").bind(row.id, host).run();
      if (!meta.changes) throw refuse("The checks of that site are off already.");
      // A check that is waiting does not start; one that runs sees the switch and stops.
      for (const j of (await openChecks(db, row.id, host)).results) await cancel(db, row.id, j.id);
      const logged = await (await change(db, row, { json: row.data, event: "Site checks stopped · " + host, actor: "account" })).run();
      if (!logged.meta.changes) throw refuse("The checks are stopped, but the log changed meanwhile and does not show it.", 409);
      return c.json({ ok: true });
    }
    const evidence = await sha256(crypto.randomUUID()),
      mine = " EXISTS(SELECT 1 FROM spaces WHERE id=? AND evidence=?)";
    const there = await db.prepare("SELECT enabled FROM sites WHERE space=? AND host=?").bind(row.id, host).first<{ enabled: number }>();
    if (step === "add-site") {
      if (there) throw refuse("That site is here already.");
      const { n } = (await db.prepare("SELECT COUNT(*) n FROM sites WHERE space=?").bind(row.id).first<{ n: number }>())!;
      if (n >= 10) throw refuse("A workspace can have 10 sites.");
    } else if (!there || (step === "switch-site" && there.enabled)) throw refuse("That site cannot be changed.");
    const [logged] = await db.batch([
      await change(db, row, { json: row.data, event: { "add-site": "Site added", "switch-site": "Site checks turned on", "drop-site": "Site removed" }[step] + " · " + host, actor: "account", evidence }),
      step === "add-site"
        ? db.prepare("INSERT INTO sites(space,host,token,created) SELECT ?,?,?,? WHERE" + mine).bind(row.id, host, crypto.randomUUID(), now, row.id, evidence)
        : step === "drop-site"
          ? db.prepare("DELETE FROM sites WHERE space=? AND host=? AND" + mine).bind(row.id, host, row.id, evidence)
          : db.prepare("UPDATE sites SET enabled=1 WHERE space=? AND host=? AND" + mine).bind(row.id, host, row.id, evidence),
    ]);
    if (!logged.meta.changes) throw refuse("This workspace changed somewhere else. Try again.", 409);
    if (step === "drop-site")
      for (const j of (await openChecks(db, row.id, host)).results) await cancel(db, row.id, j.id);
    return c.json({ ok: true });
  }
  if (step === "check-now") {
    if (!sitesOn(c.env)) throw refuse("This server checks no sites.");
    const { host } = z.object({ host: z.string().trim().toLowerCase().max(253).refine(isHost, "Give a public host name.") }).parse(body);
    return c.json(await startCheck(db, row.id, host, now));
  }
  if (step === "scan-repo") {
    const input = z
      .object({
        url: z.string().max(400),
        ref: z.string().trim().regex(/^[\w][\w./-]{0,200}$/, "That branch name is not valid.").optional(),
        mode: z.enum(["auto", "import", "follow-up"]).default("auto"),
        scanners: z.array(z.enum(["semgrep", "gitleaks", "trivy", "checkov", "osv-scanner"])).min(1).max(5).optional(),
      })
      .parse(body);
    let url: string;
    try {
      url = repoUrl(input.url);
    } catch (e) {
      throw refuse((e as Error).message);
    }
    // The runner that asked for work most recently: it is the one most likely to be running.
    const runner = await db
      .prepare("SELECT id,name,seen FROM runners WHERE space=? ORDER BY seen DESC LIMIT 1")
      .bind(row.id)
      .first<{ id: string; name: string; seen: number | null }>();
    if (!runner) throw refuse("Scanning needs a runner. Pair one under Connect and run xenon runner start.", 409);
    const plan = JSON.stringify({ url, ...(input.ref ? { ref: input.ref } : {}), mode: input.mode, ...(input.scanners ? { scanners: input.scanners } : {}) });
    const job = await create(db, row.id, {
      kind: "scan-repo", repository: url, domain: "", environment: "",
      steps: [{ action: "scan-repo", plan }], ms: 2 * 3600000, runner: runner.id, alone: true,
    }, now);
    const open = job ?? (await db
      .prepare("SELECT j.id FROM jobs j JOIN steps s ON s.job=j.id AND s.n=0 WHERE j.space=? AND j.kind='scan-repo' AND j.status IN ('queued','running','unknown') AND s.plan=?")
      .bind(row.id, plan)
      .first<{ id: string }>())?.id;
    if (!open) throw refuse("The scan could not be started. Try again.", 409);
    return c.json({ job: open, again: !job, runner: { name: runner.name, online: now - (runner.seen ?? 0) < quiet } });
  }
  if (step === "set-probe") {
    if (!sitesOn(c.env)) throw refuse("This server checks no sites.");
    const input = z
      .object({
        // Chosen from the workspace's sites; the runner also needs it in its projects.json.
        host: z.string().trim().toLowerCase().max(253).refine(isHost, "Give a public host name."),
        finding: z.string().min(1).max(50),
        probe: probe.nullable(),
      })
      .parse(body);
    const known = await db.prepare("SELECT runner FROM sites WHERE space=? AND host=? AND enabled=1").bind(row.id, input.host).first<{ runner: string | null }>();
    if (!known) throw refuse("That site is not in this workspace, or its checks are off.");
    if (!known.runner) throw refuse("No runner knows " + input.host + " yet.", 409);
    const plan = JSON.stringify({ host: input.host, finding: input.finding, probe: input.probe });
    const job = await create(db, row.id, {
      kind: "set-probe", repository: "", domain: input.host, environment: "production",
      steps: [{ action: "set-probe", plan }], ms: 86400000, runner: known.runner,
    }, now);
    if (!job) throw refuse("This workspace has too many open jobs.", 409);
    // A probe has no commit; the approval still names one, so both are zeros.
    await prepare(db, { job, n: 0, space: row.id }, { plan, base: none, target: none });
    return c.json({ job, plan });
  }
  if (step === "engage") {
    if (!engagementsOn(c.env)) throw refuse("This server runs no engagements.");
    const input = z.strictObject({ charter, runner: z.string().min(1).max(100) }).parse(body);
    const c0 = input.charter;
    if (c0.authorization.basis === "authorized" && c0.authorization.until < new Date(now).toISOString().slice(0, 10))
      throw refuse("That authorization has run out. Name one that is still valid.");
    const able = await db.prepare("SELECT belt FROM runners WHERE id=? AND space=?").bind(input.runner, row.id).first<{ belt: string | null }>();
    if (!able) throw refuse("That runner does not exist.");
    if (!able.belt || !(JSON.parse(able.belt) as string[]).length)
      throw refuse("That runner has no tools to test with. See `xenon runner belt` on its machine.", 409);
    const plan = charterText(c0);
    // A day, so that there is time to sign it. How long it may run is in the charter, and the runner keeps it.
    const job = await create(db, row.id, {
      kind: "engagement", repository: "", domain: c0.name, environment: "",
      steps: [{ action: "run-engagement", plan }], ms: 86400000, runner: input.runner, alone: true,
    }, now);
    if (job) {
      await prepare(db, { job, n: 0, space: row.id }, { plan, base: none, target: none });
      return c.json({ job, plan, again: false });
    }
    // One charter waits at a time. Asking for it again gives that one back.
    const again = await db
      .prepare(
        "SELECT j.id FROM jobs j JOIN steps s ON s.job=j.id AND s.n=0 WHERE j.space=? AND j.kind='engagement' AND j.status IN ('queued','running','unknown') AND s.plan=?",
      )
      .bind(row.id, plan)
      .first<{ id: string }>();
    if (!again) throw refuse("This engagement could not be started. This workspace may have too many open jobs.", 409);
    return c.json({ job: again.id, plan, again: true });
  }
  if (step === "send-ticket") {
    if (!ticketsOn(c.env)) throw refuse("This server sends no tickets.");
    const input = z.object({ ticket: z.string().regex(/^TK-\d{1,6}$/), tracker: z.string().regex(/^[\w.-]{1,40}$/) }).parse(body);
    const t = (JSON.parse(row.data) as State).tickets.find((x) => x.ticket === input.ticket);
    if (!t) throw refuse("That ticket does not exist.");
    const sent = await db.prepare("SELECT url FROM exports WHERE space=? AND ticket=? AND tracker=?").bind(row.id, t.ticket, input.tracker).first<{ url: string }>();
    if (sent) return c.json({ url: sent.url, again: true });
    // Only a runner whose projects.json names this tracker can send to it.
    const runners = (await db.prepare("SELECT id,trackers FROM runners WHERE space=? AND trackers IS NOT NULL ORDER BY seen DESC").bind(row.id).all<{ id: string; trackers: string }>()).results;
    const holder = runners
      .map((r) => ({ id: r.id, tracker: (JSON.parse(r.trackers) as Tracker[]).find((x) => x.name === input.tracker) }))
      .find((r) => r.tracker);
    if (!holder?.tracker) throw refuse("No runner knows a tracker called " + input.tracker + ". Add it to projects.json and restart the runner.", 409);
    // The ticket exactly as it is shown before sending. The path only where the owner allows it.
    const plan = JSON.stringify({
      tracker: input.tracker, ticket: t.ticket, finding: t.finding.id, level: t.finding.level,
      action: t.action, check: t.check, owner: t.owner,
      link: (c.env.XENON_ORIGIN ?? "") + "/",
      ...(holder.tracker.sharePath ? { path: t.finding.path } : {}),
    });
    const job = await create(db, row.id, {
      kind: "send-ticket", repository: "", domain: holder.tracker.host, environment: "",
      steps: [{ action: "send-ticket", plan }], ms: 86400000, runner: holder.id, alone: true,
    }, now);
    const open = job ?? (await db
      .prepare("SELECT j.id FROM jobs j JOIN steps s ON s.job=j.id AND s.n=0 WHERE j.space=? AND j.kind='send-ticket' AND j.status IN ('queued','running','unknown') AND s.plan=?")
      .bind(row.id, plan)
      .first<{ id: string }>())?.id;
    if (!open) throw refuse("The ticket could not be queued. Try again.", 409);
    return c.json({ job: open, again: !job, plan });
  }
  if (step === "approve-options") {
    const input = z
      .object({
        job: z.string().max(100),
        n: z.number().int().min(0),
        hash: z.string().length(64),
        confirm: z.string().optional(),
      })
      .parse(body);
    const wanted = await db
      .prepare(
        `SELECT s.*,j.repository,j.domain,j.environment FROM steps s JOIN jobs j ON j.id=s.job
         WHERE s.job=? AND s.n=? AND s.space=? AND s.status='pending' AND j.status IN ('queued','running')
          AND NOT EXISTS(SELECT 1 FROM steps p WHERE p.job=s.job AND p.n<s.n AND p.status<>'done')`,
      )
      .bind(input.job, input.n, row.id)
      .first<Pending>();
    if (wanted?.action === "change-infrastructure" && !infraOn(c.env)) throw refuse("This server changes no infrastructure.");
    if (!wanted || gate(wanted.action) === "auto" || wanted.base === null || wanted.target === null)
      throw refuse("That step is not waiting for approval.");
    // The person approves the plan on their screen, not whatever replaced it since.
    if (wanted.hash !== input.hash) throw refuse("The plan changed. Read it again before approving.", 409);
    const name = wanted.domain || wanted.repository;
    if (gate(wanted.action) === "confirm" && input.confirm !== name)
      throw refuse("Type " + name + " exactly to approve this.");
    const approval: Approval = {
      id: crypto.randomUUID(),
      user,
      space: row.id,
      job: wanted.job,
      step: wanted.n,
      action: wanted.action,
      repository: wanted.repository,
      domain: wanted.domain,
      environment: wanted.environment,
      base: wanted.base,
      target: wanted.target,
      plan: wanted.hash,
      expires: now + life,
    };
    const text = approvalText(approval);
    const keys = await db.prepare("SELECT id FROM passkeys WHERE user=?").bind(user).all<{ id: string }>();
    const options = await generateAuthenticationOptions({
      rpID: here.rp,
      userVerification: "required",
      allowCredentials: keys.results,
    });
    await db
      .prepare("INSERT INTO approvals(id,job,n,space,user,text,expires) VALUES(?,?,?,?,?,?,?)")
      .bind(approval.id, approval.job, approval.step, row.id, user, text, approval.expires)
      .run();
    // The browser signs the approval itself, so nobody can change it afterwards.
    return c.json({ id: approval.id, options: { ...options, challenge: await approvalChallenge(text) } });
  }
  if (step === "approve") {
    const { id, response } = z.object({ id: z.string().max(100), response: signed }).parse(body);
    const asked = await db
      .prepare("SELECT * FROM approvals WHERE id=? AND space=? AND user=? AND status='pending' AND expires>?")
      .bind(id, row.id, user, now)
      .first<{ job: string; n: number; text: string }>();
    if (!asked) throw refuse("That approval has expired. Ask again.");
    const { known, count } = await check(c, here, response, await approvalChallenge(asked.text));
    if (known.user !== user) throw refuse("That passkey was not accepted.", 401);
    const detail = await db
      .prepare("SELECT s.action,s.hash,s.target,j.repository,j.domain,j.environment FROM steps s JOIN jobs j ON j.id=s.job WHERE s.job=? AND s.n=?")
      .bind(asked.job, asked.n)
      .first<{ action: string; hash: string; target: string; repository: string; domain: string; environment: string }>();
    // The text holds a random ID, so this hash exists only if this change went through.
    const evidence = await sha256(asked.text);
    const mine = " AND EXISTS(SELECT 1 FROM spaces WHERE id=? AND evidence=?)";
    const [logged, , approved] = await db.batch([
      await change(db, row, {
        json: row.data,
        // An engagement names no commit: what was signed is its charter.
        event:
          detail!.action === "run-engagement"
            ? ["Approved engagement", detail!.domain, "plan " + detail!.hash].join(" · ")
            : [
                "Approved " + detail!.action,
                detail!.repository,
                detail!.environment,
                "commit " + detail!.target,
                "plan " + detail!.hash,
              ].join(" · "),
        actor: "account",
        evidence,
      }),
      db
        .prepare("UPDATE approvals SET status='void' WHERE job=? AND n=? AND id<>? AND status IN ('pending','approved')" + mine)
        .bind(asked.job, asked.n, id, row.id, evidence),
      db
        .prepare("UPDATE approvals SET status='approved',passkey=?,response=? WHERE id=? AND status='pending'" + mine)
        .bind(known.id, JSON.stringify(response), id, row.id, evidence),
      count,
    ]);
    if (!logged.meta.changes || !approved.meta.changes)
      throw refuse("This workspace changed somewhere else. Try again.", 409);
    return c.json({ ok: true });
  }
  throw refuse("That request is not valid.");
});
