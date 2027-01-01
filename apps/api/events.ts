import { z } from "zod";
import { connectors, event as schema, http, RateLimited, type Event, type EventType } from "../../packages/connectors/index.ts";
import { checkedFetch } from "../../packages/providers/address.ts";
import type { Env } from "./index.ts";
/** Kinds of destination, and the URLs each accepts. Query strings are refused: the code adds what it needs. */
export const kinds = {
  slack: /^https:\/\/hooks\.slack\.com\/services\/[\w/]{10,200}$/,
  discord: /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{5,30}\/[\w-]{20,200}$/,
  webhook: /^https:\/\/[^?#\s]{4,500}$/,
} as const;
export type Kind = keyof typeof kinds;
/** Tries before a delivery is given up and shown as failed. */
export const tries = 8;
const text = new TextEncoder();
const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const hooksOn = (env: Env) =>
  (env.XENON_FEATURES ?? "").split(",").some((v) => v.trim() === "webhooks") && (env.XENON_SECRET?.length ?? 0) >= 32;
/** A key of its own for each purpose, from the server's secret. */
async function derive(secret: string, info: string, use: "seal" | "sign") {
  const raw = await crypto.subtle.importKey("raw", text.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: text.encode(info) },
    raw,
    use === "seal" ? { name: "AES-GCM", length: 256 } : { name: "HMAC", hash: "SHA-256", length: 256 },
    use === "sign",
    use === "seal" ? ["encrypt", "decrypt"] : ["sign"],
  );
}
/** Seal a secret for one purpose, bound to the workspace and the item, so it opens nowhere else. */
export async function seal(secret: string, purpose: string, space: string, id: string, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bound(space, id) }, await derive(secret, "xenon " + purpose + " v1", "seal"), text.encode(value));
  return base64(iv) + "." + base64(new Uint8Array(data));
}
export async function unseal(secret: string, purpose: string, space: string, id: string, sealed: string) {
  const [iv, data] = sealed.split(".").map(bytes);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: bound(space, id) }, await derive(secret, "xenon " + purpose + " v1", "seal"), data));
}
/** Bound to the workspace and the hook, so a sealed URL opens nowhere else. */
const bound = (space: string, hook: string) => text.encode(JSON.stringify([space, hook]));
export async function sealUrl(secret: string, space: string, hook: string, url: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bound(space, hook) }, await derive(secret, "xenon webhook url v1", "seal"), text.encode(url));
  return base64(iv) + "." + base64(new Uint8Array(data));
}
async function openUrl(secret: string, space: string, hook: string, sealed: string) {
  const [iv, data] = sealed.split(".").map(bytes);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: bound(space, hook) }, await derive(secret, "xenon webhook url v1", "seal"), data);
  return new TextDecoder().decode(plain);
}
/** The secret a receiver checks signatures with. Shown once, when the hook is made. */
export async function signingKey(secret: string, space: string, hook: string) {
  const key = await derive(secret, "xenon webhook signing v1 " + JSON.stringify([space, hook]), "sign");
  return base64(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
}
/** `X-Xenon-Signature: t=<seconds>,v1=<hex HMAC-SHA-256 of "t.body">`. */
export async function sign(secret: string, space: string, hook: string, body: string, at: number) {
  const key = await derive(secret, "xenon webhook signing v1 " + JSON.stringify([space, hook]), "sign");
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, text.encode(at + "." + body)));
  return "t=" + at + ",v1=" + Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}
export type Raised = { type: EventType } & Record<string, unknown>;
/**
 * Statements that queue `raised` for every enabled hook of the workspace that wants it.
 * `when` is a condition the change itself makes true, so an event is only queued if its
 * change went through: put these in the same batch.
 */
export function raise(env: Env, db: D1Database, space: string, raised: Raised[], when: { sql: string; binds: unknown[] }, now = Date.now()) {
  if (!hooksOn(env) || !raised.length) return [];
  const link = (env.XENON_ORIGIN ?? "https://xenon.invalid") + "/";
  return raised.flatMap((r) => {
    // Only the fields of the contract; anything else is dropped here, before it can leave,
    // without failing the change it belongs to.
    const parsed = schema.safeParse({ ...r, id: crypto.randomUUID(), created: new Date(now).toISOString(), link });
    if (!parsed.success) {
      console.warn("event not queued", r.type);
      return [];
    }
    const e: Event = parsed.data;
    return db
      .prepare(
        `INSERT OR IGNORE INTO outbox(event,hook,space,body,next,created)
         SELECT ?,h.id,?,?,?,? FROM hooks h WHERE h.space=? AND h.enabled=1
          AND EXISTS(SELECT 1 FROM json_each(h.events) WHERE value=?) AND ${when.sql}`,
      )
      .bind(e.id, space, JSON.stringify(e), now, now, space, e.type, ...when.binds);
  }) as D1PreparedStatement[];
}
/** One test message to one hook, whatever events it chose. */
export function queueTest(env: Env, db: D1Database, space: string, hook: string, now = Date.now()) {
  const e: Event = schema.parse({ type: "report.imported", levels: {}, id: crypto.randomUUID(), created: new Date(now).toISOString(), link: (env.XENON_ORIGIN ?? "https://xenon.invalid") + "/" });
  return db.prepare("INSERT INTO outbox(event,hook,space,body,next,created) VALUES(?,?,?,?,?,?)").bind(e.id, hook, space, JSON.stringify(e), now, now);
}
/** Later, after the answer: in Workers through waitUntil, in Node by just letting it run. */
export function soon(c: { readonly executionCtx: { waitUntil: (p: Promise<unknown>) => void } }, work: Promise<unknown>) {
  const quiet = work.catch((e) => console.error("delivery", e));
  try {
    c.executionCtx.waitUntil(quiet);
  } catch {
    void quiet;
  }
}
const backoff = (attempts: number) => Math.min(6 * 3600000, 30000 * 2 ** attempts);
type Row = { event: string; hook: string; space: string; body: string; attempts: number; kind: Kind; sealed: string };
/** Send what is due. Each row is leased first, so two workers never send it at once. */
export async function deliver(env: Env, o: { space?: string; limit?: number; now?: number } = {}) {
  if (!hooksOn(env)) return 0;
  const db = env.DB,
    now = o.now ?? Date.now();
  // Across all workspaces, a few per hook, so a slow destination does not hold up the rest.
  const { results } = await db
    .prepare(
      `SELECT * FROM (SELECT o.event,o.hook,o.space,o.body,o.attempts,o.next,h.kind,h.sealed,
         ROW_NUMBER() OVER (PARTITION BY o.hook ORDER BY o.next) turn
       FROM outbox o JOIN hooks h ON h.id=o.hook
       WHERE o.status='pending' AND o.next<=? AND h.enabled=1 ${o.space ? "AND o.space=?" : ""})
       WHERE turn<=? ORDER BY turn,next LIMIT ?`,
    )
    .bind(...[now, ...(o.space ? [o.space] : []), o.space ? 25 : 3, o.limit ?? 12])
    .all<Row>();
  let sent = 0;
  const send = async (r: Row) => {
    // Its own time: in a long run, one taken at the start would lease into the past.
    const now = o.now ?? Date.now();
    const lease = await db
      .prepare("UPDATE outbox SET next=? WHERE event=? AND hook=? AND status='pending' AND next<=? AND attempts=?")
      .bind(now + 120000, r.event, r.hook, now, r.attempts)
      .run();
    if (!lease.meta.changes) return;
    let fail: string | undefined,
      wait: number | undefined;
    try {
      const url = await openUrl(env.XENON_SECRET!, r.space, r.hook, r.sealed);
      const e = schema.parse(JSON.parse(r.body));
      const body = JSON.stringify(connectors[r.kind]().message!(e));
      const at = Math.floor(now / 1000);
      await http({
        service: { slack: "Slack", discord: "Discord", webhook: "The webhook" }[r.kind],
        // Discord answers with the message only when asked to wait, so a failure shows.
        url: r.kind === "discord" ? url + "?wait=true" : url,
        body,
        headers: {
          "content-type": "application/json",
          ...(r.kind === "webhook"
            ? { "x-xenon-event-id": e.id, "x-xenon-event": e.type, "x-xenon-signature": await sign(env.XENON_SECRET!, r.space, r.hook, body, at) }
            : {}),
        },
        // A typed address: DNS is checked, and in Node the connection is pinned to it.
        send: ((u: URL | string, init: RequestInit) => (env.EGRESS ?? checkedFetch)(String(u), init)) as typeof fetch,
        timeout: 15000,
        statusOnly: true,
      });
    } catch (e) {
      fail = e instanceof Error && e.name !== "Error" ? e.message : "The address could not be reached, or it is not public.";
      if (e instanceof RateLimited) wait = e.retryAfter * 1000;
    }
    const attempts = r.attempts + 1;
    if (!fail) {
      sent++;
      await db.batch([
        db.prepare("UPDATE outbox SET status='sent',attempts=?,last=NULL WHERE event=? AND hook=?").bind(attempts, r.event, r.hook),
        db.prepare("UPDATE hooks SET sent=?,failed=NULL WHERE id=?").bind(now, r.hook),
      ]);
    } else if (attempts >= tries) {
      await db.batch([
        db.prepare("UPDATE outbox SET status='failed',attempts=?,last=? WHERE event=? AND hook=?").bind(attempts, fail, r.event, r.hook),
        db.prepare("UPDATE hooks SET failed=? WHERE id=?").bind(new Date(now).toISOString() + " · " + fail, r.hook),
      ]);
    } else
      await db
        .prepare("UPDATE outbox SET attempts=?,last=?,next=? WHERE event=? AND hook=?")
        .bind(attempts, fail, now + (wait ?? backoff(attempts)), r.event, r.hook)
        .run();
  };
  for (let i = 0; i < results.length; i += 5) await Promise.all(results.slice(i, i + 5).map(send));
  return sent;
}
