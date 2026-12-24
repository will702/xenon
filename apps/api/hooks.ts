import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { eventTypes, type EventType } from "../../packages/connectors/index.ts";
import { checkBase } from "../../packages/providers/address.ts";
import { demand, locate, site } from "./account.ts";
import { deliver, hooksOn, kinds, queueTest, sealUrl, signingKey, type Kind } from "./events.ts";
import { change } from "./space.ts";
import type { Env } from "./index.ts";
const refuse = (message: string, status: 400 | 401 | 409 = 400) => new HTTPException(status, { message });
/** Where events go. Passkey accounts only: a guest or a client key never reaches this. */
export const hooks = new Hono<{ Bindings: Env }>();
hooks.all("/:step?", async (c) => {
  const step = c.req.param("step") ?? "hooks";
  if (!site(c) || !hooksOn(c.env)) throw refuse("This server sends no webhooks.");
  const found = c.req.header("authorization") ? undefined : await locate(c);
  if (!found?.session) throw refuse("Sign in first.", 401);
  const { row, session } = found,
    db = c.env.DB,
    now = Date.now();
  demand(session, step === "hooks" ? "hooks" : "hook-" + step);
  if (c.req.method === "GET" && step === "hooks") {
    const list = await db
      .prepare(
        `SELECT h.id,h.kind,h.host,h.events,h.enabled,h.failed,h.sent,h.created,
          (SELECT count(*) FROM outbox o WHERE o.hook=h.id AND o.status='pending') pending,
          (SELECT count(*) FROM outbox o WHERE o.hook=h.id AND o.status='failed') given
         FROM hooks h WHERE h.space=? ORDER BY h.created`,
      )
      .bind(row.id)
      .all<{ events: string }>();
    return c.json({ events: eventTypes, hooks: list.results.map((h) => ({ ...h, events: JSON.parse(h.events) })) });
  }
  if (c.req.method !== "POST") throw refuse("That request is not valid.");
  const body: unknown = await c.req.json().catch(() => ({}));
  const known = (id: string) => db.prepare("SELECT id,host,kind FROM hooks WHERE id=? AND space=?").bind(id, row.id).first<{ id: string; host: string; kind: Kind }>();
  /** The change and its log entry together, or neither. `then` statements end with `mine`. */
  const logged = async (event: string, then: (mine: string, binds: unknown[]) => D1PreparedStatement[]) => {
    const entry = await change(db, row, { json: row.data, event, actor: "account" });
    const [done] = await db.batch([entry, ...then(" EXISTS(SELECT 1 FROM spaces WHERE id=? AND head=?)", [row.id, entry.head])]);
    if (!done.meta.changes) throw refuse("This workspace changed somewhere else. Try again.", 409);
  };
  if (step === "add") {
    const input = z
      .object({
        kind: z.enum(Object.keys(kinds) as [Kind, ...Kind[]]),
        url: z.string().trim().max(500),
        events: z.array(z.enum(eventTypes as [EventType, ...EventType[]])).min(1).max(eventTypes.length),
      })
      .parse(body);
    // A typed address: public HTTPS only, no query, nothing local. DNS is checked again when sending.
    let url: string;
    try {
      url = checkBase(input.url);
    } catch {
      throw refuse("Give a public https address without a query string.");
    }
    if (!kinds[input.kind].test(url)) throw refuse("That is not a " + input.kind + " webhook address.");
    const { n } = (await db.prepare("SELECT count(*) n FROM hooks WHERE space=?").bind(row.id).first<{ n: number }>())!;
    if (n >= 10) throw refuse("A workspace can have 10 webhooks.");
    const id = crypto.randomUUID(),
      host = new URL(url).host;
    const sealed = await sealUrl(c.env.XENON_SECRET!, row.id, id, url);
    await logged("Webhook added · " + input.kind + " · " + host, (mine, binds) => [
      db
        .prepare("INSERT INTO hooks(id,space,kind,host,events,sealed,created) SELECT ?,?,?,?,?,?,? WHERE" + mine)
        .bind(id, row.id, input.kind, host, JSON.stringify([...new Set(input.events)]), sealed, now, ...binds),
    ]);
    // The URL is never shown again. A plain webhook's receiver needs this to check signatures.
    return c.json({ id, ...(input.kind === "webhook" ? { signing: await signingKey(c.env.XENON_SECRET!, row.id, id) } : {}) });
  }
  const { id } = z.object({ id: z.string().max(100) }).parse(body);
  const hook = await known(id);
  if (!hook) throw refuse("That webhook does not exist.");
  if (step === "test") {
    // A real message through the real path: unsealing, signing, DNS check and sending.
    await queueTest(c.env, db, row.id, id, now).run();
    const sent = await deliver(c.env, { space: row.id, now });
    const after = await db.prepare("SELECT failed FROM hooks WHERE id=?").bind(id).first<{ failed: string | null }>();
    const last = await db.prepare("SELECT last FROM outbox WHERE hook=? ORDER BY created DESC LIMIT 1").bind(id).first<{ last: string | null }>();
    return c.json({ ok: sent > 0 && !last?.last, error: last?.last ?? after?.failed ?? undefined });
  }
  if (step === "switch") {
    const { on } = z.object({ on: z.boolean() }).parse(body);
    await logged((on ? "Webhook turned on · " : "Webhook turned off · ") + hook.kind + " · " + hook.host, (mine, binds) => [
      db.prepare("UPDATE hooks SET enabled=?,failed=CASE WHEN ? THEN NULL ELSE failed END WHERE id=? AND" + mine).bind(on ? 1 : 0, on ? 1 : 0, id, ...binds),
      // Nothing piles up while a hook is off.
      ...(on ? [] : [db.prepare("DELETE FROM outbox WHERE hook=? AND status='pending' AND" + mine).bind(id, ...binds)]),
    ]);
    return c.json({ ok: true });
  }
  if (step === "drop") {
    await logged("Webhook removed · " + hook.kind + " · " + hook.host, (mine, binds) => [
      db.prepare("DELETE FROM outbox WHERE hook=? AND" + mine).bind(id, ...binds),
      db.prepare("DELETE FROM hooks WHERE id=? AND" + mine).bind(id, ...binds),
    ]);
    return c.json({ ok: true });
  }
  throw refuse("That request is not valid.");
});
