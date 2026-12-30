import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { allowed, belt, gate } from "../../packages/policy/index.ts";
import { authorize, claim, create, finish, prepare, renew, settle, sweep, type Step } from "../../packages/jobs/index.ts";
import { clean, levels, parse, redactCode } from "../../packages/reports/index.ts";
import { dropped as droppedList, normalize } from "../../packages/reports/normalize.ts";
import { sha256 } from "../../packages/shared/seal.ts";
import type { State } from "../../packages/shared/state.ts";
import { site, type Space } from "./account.ts";
import { isHost, txt } from "../../packages/providers/address.ts";
import { probe } from "../../packages/runner/probe.ts";
import { readCharter } from "../../packages/runner/charter.ts";
import { engagementsOn, infraOn, jobsOn, sitesOn, trackerHost, type Tracker } from "./jobs.ts";
import { change } from "./space.ts";
import { deliver, raise, soon, type Raised } from "./events.ts";
import { importReport } from "./report.ts";
import type { Env } from "./index.ts";
/** Longer than a push may take. After it, the step becomes unknown. */
const lease = 10 * 60000;
const refuse = (message: string, status: 400 | 401 | 403 | 409 = 400) =>
  new HTTPException(status, { message });
const commit = z.string().regex(/^[0-9a-f]{40}$/);
const at = z.object({ job: z.string().max(100), n: z.number().int().min(0) });
/** What a runner can be asked to do so far. */
const proposal = z.object({
  action: z.enum(["push", "open-pr", "change-infrastructure"]),
  repository: z.string().min(1).max(500),
  environment: z.string().regex(/^[\w-]{0,60}$/).default(""),
  plan: z.string().min(1).max(50000),
  base: commit,
  target: commit,
});
const prose = z.string().max(3000).transform(redactCode).optional();
const fixed = z.object({
  finding: z.string().min(1).max(100),
  repository: z.string().min(1).max(500),
  branch: z.string().max(100).optional(),
  base: commit,
  commit: commit.optional(),
  model: z.string().min(1).max(200),
  state: z.enum(["test-verified", "patched", "false-positive", "stopped"]),
  cause: prose, summary: prose, risk: prose, reasons: prose, stopped: prose,
  probe: probe.optional(),
  /** What each check was, how it went, on which files, and a hash of its full output. */
  proofs: z.array(z.object({ check: z.string().max(60), ok: z.boolean(), tree: commit, hash: z.string().length(64) })).max(20),
});
const reached = z.object({
  fix: z.string().max(100),
  state: z.enum(["proposed", "merged", "deployed", "production-verified"]),
  commit,
  evidence: z.string().min(1).max(500),
  host: z.string().max(253).optional(),
});
/** What has to be known before a state can be reached. */
const after: { [state: string]: string } = { merged: "proposed", deployed: "merged", "production-verified": "deployed" };
const hosted = z.object({ host: z.string().max(253).refine(isHost) });
const report = hosted.extend({
  live: commit.optional(),
  results: z.array(z.object({ check: z.string().max(60), ok: z.boolean().nullable(), detail: z.string().max(500).transform(redactCode) })).max(60),
});
/** An audit a runner made by hand, handed over as a report or as a follow-up to the one the workspace has. */
const audited = z.object({
  project: z.string().trim().min(1).max(60).regex(/^[\w][\w .-]*$/),
  commit,
  skill: z.object({ name: z.literal("security-audit"), commit }),
  model: z.string().trim().min(1).max(120).transform(redactCode),
  units: z.number().int().min(0).max(500),
  stopped: prose,
  as: z.enum(["import", "compare"]),
  report: z.unknown(),
});
/** Proof of ownership is made again at every check, so an older one counts for nothing. */
const fresh = 3600000;
/** A runner settles what it asked for, or what a runner that is gone left behind. */
const mine = "(j.runner=? OR NOT EXISTS(SELECT 1 FROM runners WHERE id=j.runner))";
const live = z.object({
  repository: z.string(),
  domain: z.string(),
  environment: z.string(),
  base: commit,
  target: commit,
});
export const runner = new Hono<{ Bindings: Env }>();
runner.post("/:step", async (c) => {
  const step = c.req.param("step"),
    here = site(c);
  if (!here || !jobsOn(c.env)) throw refuse("This server runs no jobs.");
  const db = c.env.DB,
    now = Date.now();
  const body: unknown = await c.req.json().catch(() => ({}));
  if (step === "pair") {
    const { code } = z.object({ code: z.string().max(100) }).parse(body);
    const found = await db
      .prepare("DELETE FROM challenges WHERE id=? AND kind LIKE 'runner:%' AND expires>? RETURNING kind,user,space")
      .bind(await sha256(code), now)
      .first<{ kind: string; user: string; space: string }>();
    const row =
      found &&
      (await db
        .prepare("SELECT * FROM spaces WHERE id=? AND owner=?")
        .bind(found.space, found.user)
        .first<Space>());
    if (!row) throw refuse("That pairing code has expired. Make a new one in Connect.", 401);
    const name = found.kind.slice("runner:".length),
      id = crypto.randomUUID(),
      key = "xr_" + crypto.randomUUID() + crypto.randomUUID(),
      evidence = await sha256(id);
    const [, saved] = await db.batch([
      await change(db, row, { json: row.data, event: "Runner paired · " + clean(name), actor: "account", evidence }),
      db
        .prepare("INSERT INTO runners(id,space,name,key,created) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM spaces WHERE id=? AND evidence=?)")
        .bind(id, row.id, name, await sha256(key), now, row.id, evidence),
    ]);
    if (!saved.meta.changes) throw refuse("This workspace changed somewhere else. Make a new code.", 409);
    // The runner keeps these, and from then on trusts no others.
    const passkeys = await db
      .prepare("SELECT id,key FROM passkeys WHERE user=? ORDER BY created")
      .bind(found.user)
      .all();
    return c.json({ id, key, user: found.user, space: row.id, rp: here.rp, origin: here.origin, passkeys: passkeys.results });
  }
  const bearer = c.req.header("authorization")?.match(/^Bearer (xr_.+)$/)?.[1];
  const me =
    bearer &&
    (await db
      .prepare("UPDATE runners SET seen=? WHERE key=? AND EXISTS(SELECT 1 FROM spaces WHERE id=runners.space AND owner IS NOT NULL) RETURNING id,space")
      .bind(now, await sha256(bearer))
      .first<{ id: string; space: string }>());
  if (!me) throw refuse("This runner is not paired, or it was revoked.", 401);
  if (!allowed("runner", step)) throw refuse("A runner cannot do that.", 403);
  if (step === "propose") {
    const p = proposal.parse(body);
    if (p.action === "change-infrastructure" && !infraOn(c.env)) throw refuse("This server changes no infrastructure.", 403);
    await sweep(db, me.space, now);
    const job = await create(db, me.space, {
      kind: p.action, repository: p.repository, domain: "", environment: p.environment,
      steps: [{ action: p.action, plan: p.plan }], ms: 86400000, runner: me.id,
    }, now);
    if (!job) throw refuse("This workspace has too many open jobs.", 409);
    await prepare(db, { job, n: 0, space: me.space }, p);
    if (gate(p.action) !== "auto") {
      const waiting = raise(c.env, db, me.space, [{ type: "approval.waiting", job, action: p.action }], { sql: "EXISTS(SELECT 1 FROM jobs WHERE id=?)", binds: [job] });
      if (waiting.length) {
        await db.batch(waiting);
        soon(c, deliver(c.env, { space: me.space }));
      }
    }
    return c.json({ job });
  }
  if (step === "trackers") {
    const { trackers } = z.object({
      trackers: z.array(z.object({
        name: z.string().regex(/^[\w.-]{1,40}$/), kind: z.enum(["issues", "jira", "linear"]),
        host: z.string().max(253), sharePath: z.boolean(),
      })).max(20),
    }).parse(body);
    await db.prepare("UPDATE runners SET trackers=? WHERE id=?").bind(JSON.stringify(trackers), me.id).run();
    return c.json({ ok: true });
  }
  if (step === "belt") {
    // What this runner can test with. Only tools the policy knows count, so the web offers an engagement only where one can run.
    const { tools } = z.object({ tools: z.array(z.string().regex(/^[\w-]{1,40}$/)).max(40) }).parse(body);
    await db.prepare("UPDATE runners SET belt=? WHERE id=?").bind(JSON.stringify([...new Set(tools.filter((t) => belt.has(t)))]), me.id).run();
    return c.json({ ok: true });
  }
  if (step === "claim") return c.json({ step: (await claim(db, me.space, me.id, lease, now)) ?? null });
  if (step === "unknown") {
    await sweep(db, me.space, now);
    const { results } = await db
      .prepare(
        "SELECT s.job,s.n,s.action,s.plan,s.base,s.target,j.repository,j.created FROM steps s JOIN jobs j ON j.id=s.job WHERE s.space=? AND s.status='unknown' AND " + mine,
      )
      .bind(me.space, me.id)
      .all();
    return c.json({ steps: results });
  }
  const log = async (event: string, evidence: string, then: D1PreparedStatement[], known?: () => Promise<unknown>, raised: Raised[] = []) => {
    // Other writers may be quicker. The runner only adds facts, so trying again is safe.
    for (let i = 0; i < 5; i++) {
      const row = (await db.prepare("SELECT * FROM spaces WHERE id=?").bind(me.space).first<Space>())!;
      // Asked after reading the version, so two runs cannot both add the same fact.
      if (known && (await known())) return;
      const changed = await change(db, row, { json: row.data, event, actor: "runner", evidence });
      const [done] = await db.batch([
        changed,
        ...then,
        ...raise(c.env, db, me.space, raised, { sql: "EXISTS(SELECT 1 FROM spaces WHERE id=? AND head=?)", binds: [me.space, changed.head] }),
      ]);
      if (done.meta.changes) {
        if (raised.length) soon(c, deliver(c.env, { space: me.space }));
        return;
      }
    }
    throw refuse("This workspace is busy. Try again.", 409);
  };
  const checkable = async (host: string) =>
    sitesOn(c.env) &&
    (await db
      .prepare("SELECT 1 FROM sites WHERE space=? AND host=? AND enabled=1 AND verified>?")
      .bind(me.space, host, now - fresh)
      .first());
  const marked = " WHERE EXISTS(SELECT 1 FROM spaces WHERE id=? AND evidence=?)";
  const prove = (fix: string, state: string, target: string, evidence: string, hash: string) =>
    db
      .prepare("INSERT OR IGNORE INTO proofs(fix,space,state,target,evidence,hash,created) SELECT ?,?,?,?,?,?,?" + marked)
      .bind(fix, me.space, state, target, evidence, hash, now, me.space, hash);
  if (step === "fixed") {
    const f = fixed.parse(body);
    const done = f.state === "patched" || f.state === "test-verified";
    if (done !== !!(f.commit && f.branch)) throw refuse("That request is not valid.");
    const id = crypto.randomUUID(),
      evidence = JSON.stringify(f.proofs),
      hash = await sha256(JSON.stringify([id, f]));
    await log(
      [
        { "test-verified": "Fix test-verified", patched: "Fix patched, not verified", "false-positive": "Proposed as false positive", stopped: "Fix stopped" }[f.state],
        clean(f.finding), clean(f.model), f.commit ? "commit " + f.commit : "base " + f.base,
      ].join(" · "),
      hash,
      [
        db
          .prepare(
            "INSERT INTO fixes(id,space,runner,finding,repository,branch,base,target,model,cause,summary,risk,reasons,stopped,probe,created) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?" + marked,
          )
          .bind(id, me.space, me.id, f.finding, f.repository, f.branch ?? null, f.base, f.commit ?? null, f.model, f.cause ?? null, f.summary ?? null, f.risk ?? null, f.reasons ?? null, f.stopped ?? null, f.probe ? JSON.stringify(f.probe) : null, now, me.space, hash),
        ...(done ? [prove(id, "patched", f.commit!, evidence, hash)] : []),
        ...(f.state === "test-verified" ? [prove(id, "test-verified", f.commit!, evidence, hash)] : []),
      ],
      undefined,
      [{ type: "fix.state", finding: f.finding, state: f.state }],
    );
    return c.json({ fix: id });
  }
  if (step === "reached") {
    const r = reached.parse(body);
    const known = await db
      .prepare("SELECT finding,target FROM fixes WHERE id=? AND space=? AND runner=? AND target IS NOT NULL")
      .bind(r.fix, me.space, me.id)
      .first<{ finding: string; target: string }>();
    if (!known || (r.state === "proposed" && known.target !== r.commit)) throw refuse("That fix does not exist.");
    const again = () => db.prepare("SELECT 1 FROM proofs WHERE fix=? AND state=?").bind(r.fix, r.state).first();
    if (await again()) return c.json({ ok: true });
    const before = after[r.state];
    if (before && !(await db.prepare("SELECT 1 FROM proofs WHERE fix=? AND state=?").bind(r.fix, before).first()))
      throw refuse("That fix is not " + before + " yet.");
    if ((r.state === "deployed" || r.state === "production-verified") && !(await checkable(r.host ?? "")))
      throw refuse("That site is not proven, or its checks are off.", 403);
    const hash = await sha256(JSON.stringify([r.fix, r.state, r.commit, r.evidence]));
    await log(`Fix ${r.state} · ${clean(known.finding)} · commit ${r.commit}`, hash, [prove(r.fix, r.state, r.commit, r.evidence, hash)], again, [
      { type: "fix.state", finding: known.finding, state: r.state },
    ]);
    return c.json({ ok: true });
  }
  if (step === "landed") {
    const { results } = await db
      .prepare(
        `SELECT f.id,f.finding,f.repository,p.target AS merged,EXISTS(SELECT 1 FROM proofs d WHERE d.fix=f.id AND d.state='deployed') AS deployed
         FROM fixes f JOIN proofs p ON p.fix=f.id AND p.state='merged'
         WHERE f.space=? AND f.runner=? AND NOT EXISTS(SELECT 1 FROM proofs v WHERE v.fix=f.id AND v.state='production-verified') ORDER BY f.created DESC LIMIT 50`,
      )
      .bind(me.space, me.id)
      .all();
    return c.json({ fixes: results });
  }
  if (step === "site") {
    const { host, progress } = hosted.extend({ progress: report.shape.results.nullable().optional() }).parse(body);
    const site = sitesOn(c.env)
      ? await db.prepare("SELECT token,enabled,checked FROM sites WHERE space=? AND host=?").bind(me.space, host).first()
      : null;
    // A runner asks only about the sites in its projects.json, so this is the
    // runner that a check started from the web should go to.
    if (site)
      await db.prepare("UPDATE sites SET runner=? WHERE space=? AND host=? AND runner IS NOT ?").bind(me.id, me.space, host, me.id).run();
    // Results so far, only while the proof holds. They prove nothing: no proof, no log entry.
    if (site && progress === null)
      await db.prepare("UPDATE sites SET progress=NULL WHERE space=? AND host=?").bind(me.space, host).run();
    else if (site && progress && (await checkable(host)))
      await db
        .prepare("UPDATE sites SET progress=? WHERE space=? AND host=? AND enabled=1")
        .bind(JSON.stringify({ at: now, results: progress }), me.space, host)
        .run();
    return c.json({ site });
  }
  if (step === "site-proof") {
    const { host, how } = hosted.extend({ how: z.enum(["DNS", "file"]).nullable() }).parse(body);
    const site = await db
      .prepare("SELECT verified,token FROM sites WHERE space=? AND host=? AND enabled=1")
      .bind(me.space, host)
      .first<{ verified: number | null; token: string }>();
    if (!site || !sitesOn(c.env)) throw refuse("That site is not open for checks.", 403);
    // A DNS proof is checked here too: the server does not take the runner's word for it.
    // A file proof stays with the runner, since the server never opens addresses people type.
    if (how === "DNS") {
      const records = await (c.env.TXT ?? txt)("_xenon." + host).catch(() => [] as string[][]);
      if (!records.some((r) => r.join("") === "xenon-site=" + site.token))
        throw refuse("The TXT record at _xenon." + host + " does not show this site's token.", 403);
    }
    const save = db
      .prepare("UPDATE sites SET verified=?,how=? WHERE space=? AND host=? AND token=?")
      .bind(how && now, how, me.space, host, site.token);
    // The log shows when this changes, not every time it stays the same.
    if (!!site.verified === !!how) await save.run();
    else await log(how ? `Site ownership proven by ${how} · ${host}` : "Site ownership no longer proven · " + host, await sha256(JSON.stringify([host, how, now])), [save]);
    return c.json({ ok: true });
  }
  if (step === "site-report") {
    const r = report.parse(body);
    if (!(await checkable(r.host))) throw refuse("That site is not proven, or its checks are off.", 403);
    const results = JSON.stringify(r.results),
      wrong = r.results.filter((x) => x.ok === false).length;
    // Only problems that the last report did not have, so a daily check does not repeat itself.
    const before = await db.prepare("SELECT results FROM sites WHERE space=? AND host=?").bind(me.space, r.host).first<{ results: string | null }>();
    const had = new Set((JSON.parse(before?.results ?? "[]") as { check: string; ok: boolean | null }[]).filter((x) => x.ok === false).map((x) => x.check));
    const fresh = r.results.filter((x) => x.ok === false && !had.has(x.check)).slice(0, 10);
    await log(
      ["Site checked", r.host, r.live ? "commit " + r.live : "commit unknown", wrong + (wrong === 1 ? " problem" : " problems")].join(" · "),
      await sha256(JSON.stringify([r.host, now, r.live ?? null, results])),
      [db.prepare("UPDATE sites SET checked=?,live=?,results=?,progress=NULL WHERE space=? AND host=?").bind(now, r.live ?? null, results, me.space, r.host)],
      undefined,
      fresh.map((x) => ({ type: "site.problem" as const, host: r.host, check: x.check })),
    );
    return c.json({ ok: true });
  }
  if (step === "open-fixes") {
    const { results } = await db
      .prepare(
        `SELECT f.id,f.finding,f.repository,f.branch,f.target,p.evidence FROM fixes f JOIN proofs p ON p.fix=f.id AND p.state='proposed'
         WHERE f.space=? AND f.runner=? AND NOT EXISTS(SELECT 1 FROM proofs m WHERE m.fix=f.id AND m.state='merged') ORDER BY f.created DESC LIMIT 20`,
      )
      .bind(me.space, me.id)
      .all();
    return c.json({ fixes: results });
  }
  if (step === "audited") {
    const a = audited.parse(body);
    if (!a.report || typeof a.report !== "object") throw refuse("That request is not valid.");
    // Read again: the report becomes the workspace's state, which may have changed while the audit ran.
    const row = (await db.prepare("SELECT * FROM spaces WHERE id=?").bind(me.space).first<Space>())!;
    const data: State = JSON.parse(row.data);
    let made: Awaited<ReturnType<typeof importReport>>;
    try {
      made = await importReport(c.env.REPORTS, me.space, data, a.report, [], a.as);
    } catch (e) {
      throw refuse((e as Error).message);
    }
    const json = JSON.stringify(data);
    if (new TextEncoder().encode(json).length > 1500000) throw refuse("This workspace is full.");
    // What was found is counted here, from the report, not taken from the runner.
    const imported = made.raised[0],
      counted: Record<string, number> = imported?.type === "report.imported" ? (imported.levels as Record<string, number>) : {},
      of = "audit " + a.skill.name + " · " + clean(a.project) + " · commit " + a.commit.slice(0, 12) + " · " + a.model + (a.stopped ? " · " + a.stopped : "");
    const changed = await change(db, row, { json, event: made.event + " · " + of, actor: "runner", evidence: made.evidence });
    const [done] = await db.batch([changed, ...raise(c.env, db, me.space, made.raised, { sql: "EXISTS(SELECT 1 FROM spaces WHERE id=? AND head=?)", binds: [me.space, changed.head] })]);
    if (!done.meta.changes) throw refuse("This workspace is busy. Try again.", 409);
    soon(c, deliver(c.env, { space: me.space }));
    return c.json({ ok: true, levels: counted });
  }
  const { job, n } = at.parse(body);
  /** Where a sent ticket landed, if it is a URL of its kind of tracker. */
  const exported = async (j: string, n: number, url: string) => {
    const step = await db.prepare("SELECT plan FROM steps WHERE job=? AND n=? AND space=? AND action='send-ticket'").bind(j, n, me.space).first<{ plan: string }>();
    const plan = step && (JSON.parse(step.plan) as { tracker: string; ticket: string });
    const known = await db.prepare("SELECT trackers FROM runners WHERE id=?").bind(me.id).first<{ trackers: string | null }>();
    const kind = (JSON.parse(known?.trackers ?? "[]") as Tracker[]).find((t) => t.name === plan?.tracker)?.kind;
    if (!plan || !kind || !trackerHost(kind, url)) throw refuse("That is not an address of this tracker.");
    await db
      .prepare("INSERT OR IGNORE INTO exports(space,ticket,tracker,url,job,created) VALUES(?,?,?,?,?,?)")
      .bind(me.space, plan.ticket, plan.tracker, url, j, now)
      .run();
  };
  if (step === "settle") {
    const input = z.object({ happened: z.boolean(), evidence: z.string().max(2000), url: z.string().url().max(500).optional() }).parse(body);
    const own = await db
      .prepare("SELECT 1 FROM jobs j WHERE j.id=? AND j.space=? AND " + mine)
      .bind(job, me.space, me.id)
      .first();
    if (!own) throw refuse("Another runner asked for that job.", 403);
    if (input.happened && input.url) await exported(job, n, input.url);
    return c.json({ ok: await settle(db, { job, n, space: me.space }, input.happened, input.evidence) });
  }
  const held = await db
    .prepare(
      `SELECT s.job,s.n,s.space,s.action,s.plan,s.hash,s.attempts,j.repository,j.domain,j.environment
       FROM steps s JOIN jobs j ON j.id=s.job WHERE s.job=? AND s.n=? AND s.space=? AND s.holder=? AND s.status='running'`,
    )
    .bind(job, n, me.space, me.id)
    .first<Step>();
  if (!held) throw refuse("This runner does not hold that step.", 409);
  if (held.action === "change-infrastructure" && !infraOn(c.env)) throw refuse("This server changes no infrastructure.", 403);
  // For work that takes longer than one lease.
  if (step === "renew") return c.json({ ok: await renew(db, held, me.id, lease, now) });
  if (step === "approval") {
    const approval = await db
      .prepare("SELECT text,response FROM approvals WHERE job=? AND n=? AND space=? AND status='approved'")
      .bind(job, n, me.space)
      .first<{ text: string; response: string }>();
    return c.json({ approval: approval && { text: approval.text, response: JSON.parse(approval.response) } });
  }
  if (step === "authorize")
    return c.json({ ok: await authorize(db, held, me.id, z.object({ live }).parse(body).live, now) });
  if (step === "scanned") {
    if (held.action !== "scan-repo") throw refuse("That step scans nothing.");
    const input = z.object({ report: z.record(z.string(), z.unknown()), commit: z.string().regex(/^[0-9a-f]{40}$/) }).parse(body);
    const plan = JSON.parse(held.plan) as { url: string; mode: "auto" | "import" | "follow-up" };
    // Read again: the scan took a while, and the workspace may have changed meanwhile.
    const row = (await db.prepare("SELECT * FROM spaces WHERE id=?").bind(me.space).first<Space>())!;
    const data: State = JSON.parse(row.data);
    // The first real scan replaces the sample; after that a scan is a follow-up, which keeps every decision.
    const as = plan.mode === "import" || (plan.mode === "auto" && (data.demo || !data.findings.length)) ? "import" : "compare";
    let made: Awaited<ReturnType<typeof importReport>>;
    try {
      made = await importReport(c.env.REPORTS, me.space, data, input.report, [], as);
    } catch (e) {
      throw refuse((e as Error).message);
    }
    const json = JSON.stringify(data);
    if (new TextEncoder().encode(json).length > 1500000) throw refuse("This workspace is full.");
    const changed = await change(db, row, { json, event: made.event + " · scan of " + clean(plan.url) + " · commit " + input.commit.slice(0, 12), actor: "runner", evidence: made.evidence });
    const [done] = await db.batch([changed, ...raise(c.env, db, me.space, made.raised, { sql: "EXISTS(SELECT 1 FROM spaces WHERE id=? AND head=?)", binds: [me.space, changed.head] })]);
    if (!done.meta.changes) throw refuse("This workspace is busy. Try again.", 409);
    soon(c, deliver(c.env, { space: me.space }));
    return c.json({ ok: true, as: as === "import" ? "new report" : "follow-up" });
  }
  if (step === "exported") {
    if (held.action !== "send-ticket") throw refuse("That step sends no ticket.");
    await exported(job, n, z.object({ url: z.string().url().max(500) }).parse(body).url);
    return c.json({ ok: true });
  }
  if (step === "finish") {
    const input = z.object({ ok: z.boolean(), output: z.string().max(20000) }).parse(body);
    return c.json({ ok: await finish(db, held, me.id, input, now) });
  }
  if (held.action !== "run-engagement") throw refuse("That step is not an engagement.");
  if (!engagementsOn(c.env)) throw refuse("This server runs no engagements.", 403);
  /** Without a used signature nothing may have been sent, so nothing about it is believed. */
  const signed = () =>
    db.prepare("SELECT 1 FROM approvals WHERE job=? AND n=? AND space=? AND status='used'").bind(job, n, me.space).first();
  if (step === "engagement") {
    const { progress } = z
      .object({
        progress: z
          .strictObject({
            phase: z.string().trim().min(1).max(60).transform(clean),
            done: z.number().int().min(0).max(10000),
            note: z.string().max(1000).transform((s) => clean(redactCode(s))).optional(),
          })
          .optional(),
      })
      .parse(body);
    const name = readCharter(held.plan).name,
      word = progress ? JSON.stringify({ at: now, ...progress }) : null,
      begun = () => db.prepare("SELECT 1 FROM engagements WHERE job=? AND space=? AND started IS NOT NULL").bind(job, me.space).first();
    if (!(await begun())) {
      const proof = await db.prepare("SELECT text FROM approvals WHERE job=? AND n=? AND space=? AND status='used'").bind(job, n, me.space).first<{ text: string }>();
      if (!proof) throw refuse("That engagement was never approved.", 403);
      // Said once, in the ledger. The signature that let it start is its evidence.
      await log(
        "Engagement started · " + clean(name),
        await sha256(proof.text),
        [
          db
            .prepare("INSERT INTO engagements(job,space,progress,started,created) VALUES(?,?,?,?,?) ON CONFLICT(job) DO UPDATE SET progress=excluded.progress,started=excluded.started")
            .bind(job, me.space, word, now, now),
        ],
        begun,
        [{ type: "engagement.started", job, name }],
      );
      return c.json({ ok: true });
    }
    await db
      .prepare("INSERT INTO engagements(job,space,progress,created) VALUES(?,?,?,?) ON CONFLICT(job) DO UPDATE SET progress=excluded.progress")
      .bind(job, me.space, word, now)
      .run();
    return c.json({ ok: true });
  }
  if (step !== "engaged") throw refuse("That request is not valid.");
  const r = z
    .object({
      state: z.enum(["done", "stopped", "failed"]),
      levels: z.partialRecord(z.enum(levels), z.number().int().min(0).max(200)),
      /** Addresses the tools reached that the charter does not cover. Xenon's own tools cannot leave any; a separate engine can. */
      outside: z.array(z.string().trim().min(1).max(253)).max(50),
      stopped: prose,
      report: z.unknown().optional(),
      dropped: droppedList.optional(),
    })
    .parse(body);
  if (!(await signed())) throw refuse("That engagement was never approved.", 403);
  const kept = () => db.prepare("SELECT 1 FROM engagements WHERE job=? AND space=? AND result IS NOT NULL").bind(job, me.space).first();
  // Said once. A runner that asks again after a break changes nothing.
  if (await kept()) return c.json({ ok: true });
  const charter = readCharter(held.plan),
    outside = r.outside.length ? " · CAREFUL: reached " + r.outside.length + (r.outside.length === 1 ? " address" : " addresses") + " outside its charter" : "",
    said = (r.state === "done" ? "Engagement done" : r.state === "stopped" ? "Engagement stopped" : "Engagement failed") + " · " + clean(charter.name),
    ended = (levels: object): Raised[] => [{ type: "engagement.finished", job, name: charter.name, levels, state: r.state }];
  /** Whether a report holds a finding worth keeping. One that holds none, or cannot be read, replaces nothing. */
  const found = (raw: unknown) => {
    try {
      return normalize(raw).report.runs.some((run) => run.results.length > 0);
    } catch {
      return false;
    }
  };
  // Nothing found is an outcome, and it is recorded below like any other. It is not an import:
  // an import replaces what the workspace shows, and a clean run should not blank it.
  if (r.report && charter.report === "import" && found(r.report)) {
    const told = droppedList.catch([]).parse(r.dropped ?? []);
    for (let i = 0; i < 5; i++) {
      // Read again every time: the report becomes the workspace's state, which may have changed meanwhile.
      const row = (await db.prepare("SELECT * FROM spaces WHERE id=?").bind(me.space).first<Space>())!;
      const data: State = JSON.parse(row.data);
      let made: Awaited<ReturnType<typeof importReport>>;
      try {
        made = await importReport(c.env.REPORTS, me.space, data, r.report, told);
      } catch (e) {
        throw refuse((e as Error).message);
      }
      const json = JSON.stringify(data);
      if (new TextEncoder().encode(json).length > 1500000) throw refuse("This workspace is full.");
      // What was found is counted here, from the report, not taken from the runner.
      const imported = made.raised[0],
        counted: Record<string, number> = imported?.type === "report.imported" ? (imported.levels as Record<string, number>) : {},
        result = JSON.stringify({ state: r.state, levels: counted, outside: r.outside, stopped: r.stopped ?? null });
      const changed = await change(db, row, { json, event: made.event + " · engagement " + clean(charter.name) + outside, actor: "runner", evidence: made.evidence });
      const head = "EXISTS(SELECT 1 FROM spaces WHERE id=? AND head=?)";
      const [done] = await db.batch([
        changed,
        // Only with its ledger entry: a head is there exactly once.
        db.prepare("INSERT OR IGNORE INTO engagements(job,space,created) SELECT ?,?,? WHERE " + head).bind(job, me.space, now, me.space, changed.head),
        db.prepare("UPDATE engagements SET result=? WHERE job=? AND space=? AND " + head).bind(result, job, me.space, me.space, changed.head),
        ...raise(c.env, db, me.space, [...made.raised, ...ended(counted)], { sql: head, binds: [me.space, changed.head] }),
      ]);
      if (done.meta.changes) {
        soon(c, deliver(c.env, { space: me.space }));
        return c.json({ ok: true });
      }
    }
    throw refuse("This workspace is busy. Try again.", 409);
  }
  // Its report waits for a person to import it. Read here too, so nothing unusable is kept to be found later.
  const key = r.report && charter.report === "manual" ? me.space + "/engagements/" + job : null;
  if (key) {
    const normal = normalize(r.report);
    await parse(normal.report);
    await c.env.REPORTS.put(key, JSON.stringify(normal.report));
  }
  const total = Object.values(r.levels).reduce((n: number, x) => n + (x ?? 0), 0),
    id = crypto.randomUUID(),
    hash = await sha256(JSON.stringify([id, job, r.state, r.levels, r.outside, r.stopped ?? null]));
  await log(
    said + " · " + total + " findings" + outside + (key ? " · its report waits to be imported" : "") + (r.stopped ? " · " + r.stopped : ""),
    hash,
    [
      db.prepare("INSERT OR IGNORE INTO engagements(job,space,created) VALUES(?,?,?)").bind(job, me.space, now),
      db.prepare("UPDATE engagements SET result=?,report=? WHERE job=? AND space=? AND EXISTS(SELECT 1 FROM spaces WHERE id=? AND evidence=?)").bind(JSON.stringify({ state: r.state, levels: r.levels, outside: r.outside, stopped: r.stopped ?? null }), key, job, me.space, me.space, hash),
    ],
    kept,
    ended(r.levels),
  );
  return c.json({ ok: true });
});
