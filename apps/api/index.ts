import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import before from "../../fixtures/before.json" with { type: "json" };
import after from "../../fixtures/after.json" with { type: "json" };
import { redact } from "../../packages/reports/index.ts";
import { dropped as droppedList } from "../../packages/reports/normalize.ts";
import { missing, probe, ProviderError } from "../../packages/providers/index.ts";
import { isHost } from "../../packages/providers/address.ts";
import { readCharter } from "../../packages/runner/charter.ts";
import { analyze } from "../../packages/agent/index.ts";
import { verifyFixes } from "../../packages/agent/verify.ts";
import { ask } from "../../packages/agent/ask.ts";
import type { Prior } from "../../packages/agent/tools.ts";
import type { State, Decision } from "../../packages/shared/state.ts";
import { allowed } from "../../packages/policy/index.ts";
import { sha256 as digest } from "../../packages/shared/seal.ts";
import { account, actor, guestCookie, locate, site, type Space } from "./account.ts";
import { jobs, engagementsOn, sitesOn, startCheck } from "./jobs.ts";
import { runner } from "./runner.ts";
import { hooks } from "./hooks.ts";
import { integrations } from "./integrations.ts";
import { deliver, raise, soon, type Raised } from "./events.ts";
import { importReport } from "./report.ts";
import { change, createSpace, erase, leased, sample } from "./space.ts";
import { checkpoint, latest, publishes, type Publishing } from "./checkpoint.ts";
import { choose, connect, disconnect, forget, type Settings } from "./engine.ts";
export type Env = Settings & Publishing & {
  LIMIT: RateLimit;
  /** Budget of its own for paired runners, which poll; without it they share LIMIT. */
  RUNNER_LIMIT?: RateLimit;
  /** TXT lookups for proofs of ownership; replaced in tests. */
  TXT?: (name: string) => Promise<string[][]>;
  DB: D1Database;
  REPORTS: R2Bucket;
};
export const app = new Hono<{ Bindings: Env }>();
const bad = (message = "That request is not valid.") =>
  new HTTPException(400, { message });
const prior = (d: State): Prior[] => [
  ...d.tickets.map(
    (t): Prior => ({
      id: t.finding.id,
      rule: t.finding.rule,
      title: t.finding.title,
      status: t.status,
      owner: t.owner,
      action: t.action,
      check: t.check,
      ticket: t.ticket,
      done: t.done,
    }),
  ),
  ...d.decisions.flatMap((v): Prior[] => {
    const f = d.findings.find((x) => x.id === v.id);
    return f &&
      !v.ticket &&
      !d.rejections?.some((r) => r.id === v.id && r.report === d.report)
      ? [
          {
            id: f.id,
            rule: f.rule,
            title: f.title,
            status: v.status,
            owner: v.owner,
            action: v.action,
            check: v.check,
          },
        ]
      : [];
  }),
  ...(d.rejections ?? []).map(
    (r): Prior => ({
      id: r.id,
      rule: r.rule,
      title: r.title,
      status: r.status,
      owner: r.owner,
      action: r.action,
      check: r.check,
    }),
  ),
];
/** A run that failed. Provider errors carry fixed text, so they are safe to show. */
const failed = (message: string) => (cause: unknown) => {
  if (cause instanceof HTTPException) throw cause;
  throw new HTTPException(503, {
    message: cause instanceof ProviderError ? cause.message + " " + message : message,
  });
};
const by = (run: { mode: string; model?: string }) =>
  run.mode + (run.model ? " " + run.model : "");
app.use(
  "/api/*",
  bodyLimit({
    maxSize: 1024 * 1024,
    onError: (c) => c.json({ error: "The report is larger than 1 MB." }, 413),
  }),
);
app.use("/api/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  // _headers covers only static files on Cloudflare.
  c.header("X-Content-Type-Options", "nosniff");
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin)
    throw new HTTPException(403, { message: "Requests from another site are refused." });
  if (
    c.req.method === "POST" &&
    c.req.header("content-type") !== "application/json"
  )
    throw bad();
  if (c.req.method === "POST") {
    // A runner polls every few seconds, usually from the same address as its
    // owner's browser. Separate budgets keep one from starving the other.
    const limiter =
      (c.req.path.startsWith("/api/runner/") && c.env.RUNNER_LIMIT) || c.env.LIMIT;
    const budget = await limiter.limit({
      key: c.req.header("cf-connecting-ip") ?? "local",
    });
    if (!budget.success)
      throw new HTTPException(429, {
        message: "Too many requests. Wait a minute and try again.",
      });
  }
  await next();
});
app.get("/api/health", async (c) => {
  await c.env.DB.prepare("SELECT 1").first();
  return c.json({ ok: true });
});
app.post("/api/session", async (c) => {
  const token = crypto.randomUUID();
  await createSpace(c.env.DB, await sample(), Date.now() + 30 * 86400000, undefined, token);
  setCookie(c, guestCookie, token, {
    httpOnly: true,
    secure: c.req.url.startsWith("https:"),
    sameSite: "Strict",
    path: "/",
    maxAge: 2592000,
  });
  forget(c);
  return c.json({ ok: true });
});
app.route("/api/account", account);
app.route("/api/jobs", jobs);
app.route("/api/runner", runner);
app.route("/api/hooks", hooks);
app.route("/api/integrations", integrations);
app.all("/api/:action", async (c) => {
  const action = c.req.param("action"),
    auth = c.req.header("authorization");
  const db = c.env.DB;
  const bearer = auth?.match(/^Bearer (.+)$/)?.[1];
  const found = !auth
    ? await locate(c)
    : bearer && {
        session: undefined,
        row: await db
          .prepare("SELECT * FROM spaces WHERE client=? AND expires>?")
          .bind(await digest(bearer), Date.now())
          .first<Space>(),
      };
  const row = found && found.row;
  if (!row) throw new HTTPException(401, { message: "This workspace session has expired." });
  if (!allowed(auth ? "client" : actor(found.session), action)) {
    if (!auth) throw bad();
    throw new HTTPException(403, {
      message:
        action === "ask"
          ? "Agent chat is only available on the web."
          : "Decisions and settings can only be changed on the web.",
    });
  }
  const { id, version } = row;
  const data: State = JSON.parse(row.data);
  const { engine, view } = await choose(c, id, data, !!auth, action === "probe", found.session);
  if (action === "state" && c.req.method === "GET") {
    const history = (
      await db
        .prepare(
          "SELECT version,created,event,hash FROM history WHERE space=? ORDER BY version DESC LIMIT 50",
        )
        .bind(id)
        .all()
    ).results;
    return c.json({ ...data, version, ai: !!engine, accounts: !!site(c), engine: view, history });
  }
  if (action === "proof" && c.req.method === "GET") {
    const { results } = await db
      .prepare(
        "SELECT version,created,event,prev,digest,hash,format,actor,evidence FROM history WHERE space=? AND version<=? ORDER BY version",
      )
      .bind(id, version)
      .all();
    return c.json({
      entries: results,
      state: row.data,
      checkpoint: await latest(c.env, id),
      publishes: publishes(c.env).on,
    });
  }
  if (action === "sites" && c.req.method === "GET") {
    if (!sitesOn(c.env)) throw bad("This server checks no sites.");
    const { results } = await db
      .prepare("SELECT host,enabled,verified,checked,live,results FROM sites WHERE space=? ORDER BY created")
      .bind(id)
      .all<{ results: string | null }>();
    return c.json({ sites: results.map((r) => ({ ...r, results: r.results ? JSON.parse(r.results) : [] })) });
  }
  if (action === "engagements" && c.req.method === "GET") {
    if (!engagementsOn(c.env)) throw bad("This server runs no engagements.");
    // Read-only, so no sweep writes here: what a broken-off run would settle is worked out, not stored.
    const now = Date.now();
    const { results } = await db
      .prepare(
        `SELECT j.id,j.status,j.created,j.deadline,j.runner,s.hash,s.plan,s.status step,s.lease,e.progress,e.result
         FROM jobs j JOIN steps s ON s.job=j.id AND s.n=0 LEFT JOIN engagements e ON e.job=j.id
         WHERE j.space=? AND j.kind='engagement' ORDER BY j.created DESC LIMIT 50`,
      )
      .bind(id)
      .all<{
        id: string; status: string; created: number; deadline: number; runner: string | null;
        hash: string; plan: string; step: string; lease: number | null; progress: string | null; result: string | null;
      }>();
    return c.json({
      engagements: results.map((r) => {
        let status = r.status;
        // Past its deadline it is called off; a step whose lease ran out may have acted, so it is unknown.
        if ((status === "queued" || status === "running") && r.deadline <= now) status = "cancelled";
        else if ((status === "queued" || status === "running") && r.step === "running" && r.lease !== null && r.lease <= now) status = "unknown";
        let said: ReturnType<typeof readCharter> | null = null;
        try {
          said = readCharter(r.plan);
        } catch {
          // Written by another version of Xenon: the hash still identifies what was signed.
        }
        const progress = r.progress ? (JSON.parse(r.progress) as { at: number; phase: string; done: number; note?: string }) : null;
        return {
          id: r.id,
          name: said?.name ?? null,
          status,
          created: r.created,
          deadline: r.deadline,
          runner: r.runner,
          hash: r.hash,
          step: r.step,
          // The charter as it was signed, but not who authorized it or the runner's own words:
          // those stay with passkey holders on the web.
          charter: said && {
            targets: said.targets,
            intensity: said.intensity,
            rps: said.rps,
            minutes: said.minutes,
            excludedPaths: said.excludedPaths,
            engine: said.engine,
            report: said.report,
            authorization: said.authorization.basis,
          },
          // A runner that was killed leaves its last words behind; after a minute they are old.
          progress: progress && now - progress.at < 60000 ? progress : null,
          result: r.result ? JSON.parse(r.result) : null,
        };
      }),
    });
  }
  if (c.req.method !== "POST") throw bad();
  const body = await c.req.json().catch(() => {
    throw bad();
  });
  if (!body || typeof body !== "object") throw bad();
  // Starting a check changes no workspace data, so it needs no version.
  if (action === "check-site") {
    if (!sitesOn(c.env)) throw bad("This server checks no sites.");
    const host = z.string().trim().toLowerCase().max(253).refine(isHost, "Give a public host name.").parse(body.host);
    // A client key or an agent may not start checks back to back.
    return c.json(await startCheck(db, id, host, Date.now(), auth ? 10 * 60000 : 0));
  }
  const work = <T>(run: () => Promise<T>) => (engine ? leased(db, id, run) : run());
  const stale = () =>
    new HTTPException(409, {
      message: "This workspace changed somewhere else. Reload to see the latest version.",
    });
  if (body.version !== version) throw stale();
  let event = "",
    key: string | undefined,
    evidence: string | undefined,
    commit: (() => void | Promise<void>) | undefined;
  /** Events this change causes, queued only if it goes through. */
  const raised: Raised[] = [];
  if (view.blocked && ["analyze", "verify", "ask", "probe"].includes(action))
    throw bad(view.blocked);
  if (action === "key") {
    key = crypto.randomUUID();
    event = "Client key replaced";
  } else if (action === "connect") {
    ({ event, commit } = await connect(c, id, data, body, found.session));
  } else if (action === "disconnect") {
    if (!data.connection) throw bad();
    delete data.connection;
    commit = () => disconnect(c, id);
    event = "Model disconnected";
  } else if (action === "probe") {
    if (!engine || view.source !== "own") throw bad("Connect a model first.");
    const tested = await work(() => probe(engine, AbortSignal.timeout(90000)));
    data.connection!.tested = tested;
    event =
      "Connection test " +
      (tested.error || missing(tested).length ? "failed" : "passed") +
      " · " +
      view.name +
      " " +
      view.model;
  } else if (action === "import" || action === "compare") {
    const demo = body.demo === true;
    const raw = demo ? (action === "import" ? before : after) : body.report;
    // Clients normalize big files before sending; what they left out is only shown, never trusted further.
    const told = droppedList.catch([]).parse(body.dropped ?? []);
    let made: Awaited<ReturnType<typeof importReport>>;
    try {
      made = await importReport(c.env.REPORTS, id, data, raw, told, action, demo);
    } catch (e) {
      if (e instanceof HTTPException) throw e;
      throw bad((e as Error).message);
    }
    event = made.event;
    evidence = made.evidence;
    raised.push(...made.raised);
  } else if (action === "analyze") {
    if (data.decisions.length)
      throw bad("Import a new report before running another analysis.");
    const input = z
      .object({
        goal: z.string().trim().min(1).max(300).optional(),
        maxProposals: z.number().int().min(1).max(20).optional(),
      })
      .parse({ goal: body.goal, maxProposals: body.maxProposals });
    const goal = input.goal ?? "Prioritize release risk";
    const list =
      goal === "Inspect conflicting evidence"
        ? [...data.findings].sort(
            (a, b) => Number(b.conflict) - Number(a.conflict),
          )
        : data.findings;
    // Only check names and outcomes: never the host itself or the details.
    const sites = sitesOn(c.env)
      ? (await db.prepare("SELECT host,results FROM sites WHERE space=? AND results IS NOT NULL").bind(id).all<{ host: string; results: string }>()).results
          .map((r) => ({ host: r.host, results: (JSON.parse(r.results) as { check: string; ok: boolean | null }[]).map(({ check, ok }) => ({ check, ok })) }))
      : undefined;
    data.run = await work(() => analyze(list, goal, engine, {
      demo: data.demo,
      sites,
      prior: prior(data),
      maxProposals: input.maxProposals ?? 3,
    })).catch(failed("The analysis failed. Earlier decisions are still saved."));
    event =
      "Analysis by " + by(data.run) + " · " + data.run.trace.join(" → ");
  } else if (action === "verify") {
    if (!data.after) throw bad("Load a follow-up report first.");
    const { after } = data;
    data.verification = await work(() => verifyFixes(data.findings, after, engine, {
      demo: data.demo,
      prior: prior(data),
      coverage: data.coverage,
    })).catch(failed("The fix check failed."));
    event =
      "Fix check by " +
      by(data.verification) +
      " · " +
      data.verification.trace.join(" → ");
  } else if (action === "ask") {
    if (!engine) throw bad("Agent chat needs a model. Add one in Connect.");
    const question = z.string().trim().min(1).max(500).parse(body.question);
    const message = await work(() => ask(question, data.chat ?? [], data.findings, engine, {
      demo: data.demo,
      prior: prior(data),
      after: data.after,
    })).catch(failed("The agent did not answer."));
    data.chat = [...(data.chat ?? []), message].slice(-20);
    event = "Question to the agent · " + message.question.slice(0, 80);
  } else if (action === "decide") {
    const input = z
      .object({
        id: z.string(),
        status: z.enum(["approved", "rejected"]),
        owner: z.string().trim().min(1).max(60),
        action: z.string().trim().min(1).max(450),
        check: z.string().trim().min(1).max(450),
      })
      .parse(body);
    const draft = data.run?.drafts.find((d) => d.id === input.id);
    if (!draft || data.decisions.some((d) => d.id === input.id)) throw stale();
    const decision: Decision = { ...draft, ...input };
    const f = data.findings.find((f) => f.id === input.id)!;
    if (input.status === "approved") {
      decision.ticket = "TK-" + (data.tickets.length + 1);
      data.tickets.push({ ...decision, report: data.report, finding: f, done: false });
      raised.push({ type: "ticket.approved", ticket: decision.ticket, level: f.level });
    } else {
      (data.rejections ??= []).push({
        ...decision,
        rule: f.rule,
        title: f.title,
        report: data.report,
      });
      if (data.rejections.length > 50) data.rejections.shift();
    }
    data.decisions.push(decision);
    event = [
      input.id +
        " " +
        input.status +
        (decision.ticket ? " as " + decision.ticket : ""),
      redact(input.owner),
      redact(input.action),
      redact(input.check),
      data.report,
    ].join(" · ");
  } else if (action === "ticket") {
    const ticket = data.tickets.find((t) => t.ticket === body.ticket);
    if (!ticket) throw bad();
    ticket.done = z.boolean().parse(body.done);
    event =
      ticket.ticket +
      (ticket.done ? " confirmed fixed" : " reopened");
  } else throw bad();
  const json = JSON.stringify(data);
  if (new TextEncoder().encode(json).length > 1500000)
    throw bad("This workspace is full.");
  const changed = await change(db, row, {
    json,
    event,
    evidence,
    actor: auth ? "client" : found.session ? "account" : "guest",
    client: key && (await digest(key)),
  });
  const [update] = await db.batch([
    changed,
    ...raise(c.env, db, id, raised, { sql: "EXISTS(SELECT 1 FROM spaces WHERE id=? AND head=?)", binds: [id, changed.head] }),
  ]);
  if (!update.meta.changes) throw stale();
  await commit?.();
  if (raised.length) soon(c, deliver(c.env, { space: id }));
  return c.json({ ok: true, key });
});
app.onError((e, c) => {
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
  if (e instanceof z.ZodError)
    return c.json({ error: "Check the fields and try again." }, 400);
  console.error(c.req.method, new URL(c.req.url).pathname, e);
  return c.json({ error: "The service is unavailable." }, 500);
});
/** Hapus ruang kedaluwarsa beserta riwayat dan salinan laporannya. */
export async function purge(
  env: Pick<Env, "DB" | "REPORTS">,
  now = Date.now(),
) {
  const { results } = await env.DB.prepare(
    "SELECT id FROM spaces WHERE expires<=?",
  )
    .bind(now)
    .all<{ id: string }>();
  for (const { id } of results) {
    await erase(env, id);
  }
  await env.DB.prepare("DELETE FROM sessions WHERE expires<=?").bind(now).run();
  await env.DB.prepare("DELETE FROM challenges WHERE expires<=?").bind(now).run();
  await env.DB.prepare("DELETE FROM outbox WHERE status!='pending' AND created<=?").bind(now - 30 * 86400000).run();
  return results.length;
}
/** The Cron Trigger that only retries deliveries. Must match wrangler.jsonc. */
const retries = "*/5 * * * *"; // Not exported: Workers rejects a non-handler export from the entry module.
export default {
  fetch: app.fetch,
  async scheduled(event, env, ctx) {
    // Every few minutes only for deliveries; cleaning and checkpoints stay daily.
    // Twelve keeps one run within the subrequest and query limits of a free account.
    ctx.waitUntil(deliver(env, { limit: 12 }).then((n) => n && console.log("delivered", n)));
    if (event.cron === retries) return;
    ctx.waitUntil(purge(env).then((n) => console.log("purge", n)));
    ctx.waitUntil(checkpoint(env).then((n) => console.log("checkpoints", n)));
  },
} satisfies ExportedHandler<Env>;
