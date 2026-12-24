import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { connectors, ConnectorError, type Ticket } from "../../packages/connectors/index.ts";
import { checkBase, checkedFetch, isHost } from "../../packages/providers/address.ts";
import { normalize } from "../../packages/reports/normalize.ts";
import { sha256 } from "../../packages/shared/seal.ts";
import type { State } from "../../packages/shared/state.ts";
import { demand, locate, site } from "./account.ts";
import { seal, unseal } from "./events.ts";
import { change } from "./space.ts";
import type { Env } from "./index.ts";
const refuse = (message: string, status: 400 | 401 | 409 = 400) => new HTTPException(status, { message });
export const integrationsOn = (env: Env) =>
  (env.XENON_FEATURES ?? "").split(",").some((v) => v.trim() === "integrations") && (env.XENON_SECRET?.length ?? 0) >= 32;
/** What can be connected, and what each needs. Trackers receive tickets; sources give findings. */
export const kinds = {
  issues: { role: "tracker", connector: "issues" },
  jira: { role: "tracker", connector: "jira" },
  linear: { role: "tracker", connector: "linear" },
  "github-findings": { role: "source", connector: "github" },
  "gitlab-findings": { role: "source", connector: "gitlab" },
} as const;
export type Kind = keyof typeof kinds;
const name = z.string().trim().regex(/^[\w .-]{1,40}$/, "Name it with letters, digits, spaces, dots and dashes.");
const repo = z.string().trim().regex(/^[\w-][\w.-]*\/[\w-][\w.-]*$/, "Give the repository as owner/name.");
const config = z.object({
  project: z.string().trim().max(40).optional(),
  issueType: z.string().trim().max(60).optional(),
  sharePath: z.boolean().optional(),
  allowPublic: z.boolean().optional(),
  ref: z.string().trim().regex(/^[\w./-]{1,200}$/).optional(),
  job: z.string().trim().max(100).optional(),
  artifact: z.string().trim().max(200).optional(),
});
type Row = { id: string; kind: Kind; name: string; target: string; config: string; sealed: string };
/** The target as each kind needs it. Addresses people type are public HTTPS hosts only. */
function target(kind: Kind, raw: string) {
  if (kind === "issues" || kind === "github-findings") return repo.parse(raw);
  if (kind === "linear") return z.string().trim().regex(/^[\w-]{4,64}$/, "Give the Linear team ID.").parse(raw);
  let url: URL;
  try {
    url = new URL(checkBase(raw.trim()));
  } catch {
    throw refuse("Give a public https address.");
  }
  if (!isHost(url.hostname)) throw refuse("Give a public https address.");
  if (kind === "jira") {
    if (!/^[\w-]+\.atlassian\.net$/.test(url.hostname) || url.pathname !== "/") throw refuse("Give the Jira site as https://name.atlassian.net.");
    return url.origin;
  }
  if (url.hostname === "github.com" || url.pathname.split("/").filter(Boolean).length < 2) throw refuse("Give the GitLab project as https://host/group/project.");
  return url.origin + url.pathname.replace(/\/+$/, "");
}
export const integrations = new Hono<{ Bindings: Env }>();
integrations.all("/:step?", async (c) => {
  const step = c.req.param("step") ?? "integrations";
  if (!site(c) || !integrationsOn(c.env)) throw refuse("This server has no integrations.");
  // Passkey accounts only: a guest or a client key never reaches a stored token.
  const found = c.req.header("authorization") ? undefined : await locate(c);
  if (!found?.session) throw refuse("Sign in first.", 401);
  const { row, session } = found,
    db = c.env.DB,
    now = Date.now(),
    secret = c.env.XENON_SECRET!;
  demand(session, step === "integrations" ? "integrations" : "integration-" + step);
  if (c.req.method === "GET" && step === "integrations") {
    const list = await db
      .prepare("SELECT id,kind,name,target,config,used,failed,created FROM integrations WHERE space=? ORDER BY created")
      .bind(row.id)
      .all<{ config: string }>();
    const sent = await db.prepare("SELECT ticket,tracker,url,created FROM exports WHERE space=? AND tracker LIKE 'web:%'").bind(row.id).all();
    return c.json({ integrations: list.results.map((i) => ({ ...i, config: JSON.parse(i.config) })), sent: sent.results });
  }
  if (c.req.method !== "POST") throw refuse("That request is not valid.");
  const body: unknown = await c.req.json().catch(() => ({}));
  const log = async (event: string) => {
    const done = await (await change(db, row, { json: row.data, event, actor: "account" })).run();
    if (!done.meta.changes) throw refuse("This workspace changed somewhere else. Try again.", 409);
  };
  // Every request to a service goes through the checked egress: DNS checked, pinned in Node, no redirects.
  const send = ((u: URL | string, init: RequestInit) => (c.env.EGRESS ?? checkedFetch)(String(u), init)) as typeof fetch;
  const open = async (r: Row) => {
    const token = await unseal(secret, "integration token", row.id, r.id, r.sealed);
    const cfg = JSON.parse(r.config) as z.infer<typeof config>;
    return { token, cfg, connector: connectors[kinds[r.kind].connector]({ token, target: r.target, config: { project: cfg.project ?? "", issueType: cfg.issueType ?? "Task", allowPublic: !!cfg.allowPublic, job: cfg.job ?? "", artifact: cfg.artifact ?? "" }, send }) };
  };
  const failed = async (r: Row, e: unknown) => {
    // Connector errors name the service and status, never the token or the answer.
    const message = e instanceof ConnectorError || e instanceof z.ZodError ? (e instanceof z.ZodError ? e.issues[0].message : e.message) : "The service could not be reached.";
    await db.prepare("UPDATE integrations SET failed=? WHERE id=?").bind(new Date(now).toISOString() + " · " + message, r.id).run();
    return message;
  };
  if (step === "add") {
    const input = z
      .object({ kind: z.enum(Object.keys(kinds) as [Kind, ...Kind[]]), name, target: z.string().max(300), token: z.string().trim().min(8).max(500), config: config.default({}) })
      .parse(body);
    const id = crypto.randomUUID(),
      where = target(input.kind, input.target);
    if (input.kind === "jira" && !/^[A-Z][A-Z0-9_]{1,20}$/.test(input.config.project ?? "")) throw refuse("Give the Jira project key, like SEC.");
    if (input.kind === "jira" && !input.token.includes(":")) throw refuse("Give the Jira token as email:api-token.");
    if (input.kind === "gitlab-findings" && (!input.config.job || !input.config.artifact)) throw refuse("Name the job and the report's path in its artifacts.");
    const { n } = (await db.prepare("SELECT count(*) n FROM integrations WHERE space=?").bind(row.id).first<{ n: number }>())!;
    if (n >= 10) throw refuse("A workspace can have 10 integrations.");
    if (await db.prepare("SELECT 1 FROM integrations WHERE space=? AND name=?").bind(row.id, input.name).first()) throw refuse("That name is taken.");
    await db
      .prepare("INSERT INTO integrations(id,space,kind,name,target,config,sealed,created) VALUES(?,?,?,?,?,?,?,?)")
      .bind(id, row.id, input.kind, input.name, where, JSON.stringify(input.config), await seal(secret, "integration token", row.id, id, input.token), now)
      .run();
    await log("Integration added · " + input.kind + " · " + input.name);
    return c.json({ id });
  }
  const pick = z.object({ id: z.string().max(100) }).parse(body);
  const r = await db.prepare("SELECT id,kind,name,target,config,sealed FROM integrations WHERE id=? AND space=?").bind(pick.id, row.id).first<Row>();
  if (!r) throw refuse("That integration does not exist.");
  if (step === "drop") {
    await db.prepare("DELETE FROM integrations WHERE id=?").bind(r.id).run();
    await log("Integration removed · " + r.kind + " · " + r.name);
    return c.json({ ok: true });
  }
  const tracker = "web:" + r.name;
  const marker = async (ticket: string) => "xenon-" + (await sha256([row.id, ticket, tracker].join(":"))).slice(0, 24);
  if (step === "test") {
    try {
      const { connector } = await open(r);
      // Reading only: a marker that exists nowhere, or one pull of findings.
      if (connector.ticket) await connector.ticket.find("xenon-" + "0".repeat(24));
      else await connector.pull!({ repository: r.target, ref: JSON.parse(r.config).ref });
      await db.prepare("UPDATE integrations SET used=?,failed=NULL WHERE id=?").bind(now, r.id).run();
      return c.json({ ok: true });
    } catch (e) {
      return c.json({ ok: false, error: await failed(r, e) });
    }
  }
  if (step === "pull") {
    if (kinds[r.kind].role !== "source") throw refuse("That integration gives no findings.");
    try {
      const { connector, cfg } = await open(r);
      const pulled = await connector.pull!({ repository: r.target, ref: cfg.ref });
      const { report, dropped } = normalize(pulled.report);
      await db.prepare("UPDATE integrations SET used=?,failed=NULL WHERE id=?").bind(now, r.id).run();
      // The browser imports it through the usual path, so the log and checks are the same.
      return c.json({ report, dropped, unavailable: pulled.unavailable ?? [] });
    } catch (e) {
      throw refuse(await failed(r, e));
    }
  }
  if (step === "send" || step === "recheck") {
    if (kinds[r.kind].role !== "tracker") throw refuse("That integration takes no tickets.");
    const { ticket: id } = z.object({ ticket: z.string().regex(/^TK-\d{1,6}$/) }).parse(body);
    const t = (JSON.parse(row.data) as State).tickets.find((x) => x.ticket === id);
    if (!t?.ticket) throw refuse("That ticket does not exist.");
    const mark = await marker(t.ticket);
    const { connector, cfg } = await open(r);
    const tickets = connector.ticket!;
    const settle = async (url: string) => {
      await db.prepare("UPDATE exports SET url=?,created=? WHERE space=? AND ticket=? AND tracker=?").bind(url, now, row.id, t.ticket, tracker).run();
      await db.prepare("UPDATE integrations SET used=?,failed=NULL WHERE id=?").bind(now, r.id).run();
      await log("Ticket sent · " + t.ticket + " · " + r.name);
      return c.json({ url });
    };
    if (step === "recheck") {
      const pending = await db.prepare("SELECT url FROM exports WHERE space=? AND ticket=? AND tracker=?").bind(row.id, t.ticket, tracker).first<{ url: string }>();
      if (pending?.url !== "pending") throw refuse("That ticket is not waiting to be confirmed.");
      const there = await tickets.find(mark).catch(() => undefined);
      if (there) return settle(there.url);
      await db.prepare("DELETE FROM exports WHERE space=? AND ticket=? AND tracker=? AND url='pending'").bind(row.id, t.ticket, tracker).run();
      return c.json({ url: null, note: "No ticket with its marker was found, so it can be sent again. Search can lag a little behind." });
    }
    // Taken first: of two clicks at once, only one goes on.
    const took = await db
      .prepare("INSERT OR IGNORE INTO exports(space,ticket,tracker,url,job,created) VALUES(?,?,?,'pending','web',?)")
      .bind(row.id, t.ticket, tracker, now)
      .run();
    if (!took.meta.changes) {
      const had = await db.prepare("SELECT url FROM exports WHERE space=? AND ticket=? AND tracker=?").bind(row.id, t.ticket, tracker).first<{ url: string }>();
      return c.json(had?.url === "pending" ? { pending: true } : { url: had?.url, again: true });
    }
    const ticket: Ticket = {
      ticket: t.ticket, finding: t.finding.id, level: t.finding.level, action: t.action, check: t.check, owner: t.owner,
      link: (c.env.XENON_ORIGIN ?? "") + "/", ...(cfg.sharePath ? { path: t.finding.path } : {}),
    };
    try {
      const there = await tickets.find(mark);
      return settle(there?.url ?? (await tickets.create(ticket, mark)).url);
    } catch (e) {
      const status = (e as { status?: number }).status;
      const message = await failed(r, e);
      // A clear refusal made nothing: free the slot. Anything else may have: keep it until checked.
      if (status && status >= 400 && status < 500) {
        await db.prepare("DELETE FROM exports WHERE space=? AND ticket=? AND tracker=? AND url='pending'").bind(row.id, t.ticket, tracker).run();
        throw refuse(message);
      }
      return c.json({ pending: true, error: message + " The ticket may or may not have been made: use Check again before sending it again." });
    }
  }
  throw refuse("That request is not valid.");
});
