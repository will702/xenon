import before from "../../fixtures/before.json" with { type: "json" };
import { parse } from "../../packages/reports/index.ts";
import { genesis, seal, sha256 as digest } from "../../packages/shared/seal.ts";
import type { State } from "../../packages/shared/state.ts";
import { HTTPException } from "hono/http-exception";
import type { Env } from "./index.ts";
export const sample = async (): Promise<State> => ({
  project: "PasarKita",
  demo: true,
  report: crypto.randomUUID(),
  findings: await parse(before),
  tickets: [],
  decisions: [],
});
/** Insert a workspace with its first ledger entry. Returns its ID. */
export async function createSpace(
  db: D1Database,
  data: State,
  expires: number,
  owner?: string,
  token: string = crypto.randomUUID(),
) {
  const id = await digest(token),
    json = JSON.stringify(data),
    entry = {
      prev: genesis,
      version: 0,
      created: new Date().toISOString(),
      event: data.demo ? "Workspace opened with the PasarKita sample" : "Workspace opened",
      digest: await digest(json),
      format: 2,
      actor: owner ? "account" : "guest",
    },
    head = await seal(entry);
  await db
    .prepare(
      "INSERT INTO spaces(id,data,event,expires,changed,digest,head,mark,actor,owner) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(id, json, entry.event, expires, entry.created, entry.digest, head, head, entry.actor, owner ?? null)
    .run();
  return id;
}
/** The only way a workspace changes: one sealed entry, and only if nobody else got there first. */
export async function change(
  db: D1Database,
  row: { id: string; version: number; head: string | null },
  next: {
    json: string;
    event: string;
    /** Who did it: guest, account or client. */
    actor: string;
    /** Hash of a report stored with this change. */
    evidence?: string;
    client?: string;
    owner?: string;
    expires?: number;
  },
) {
  const entry = {
    prev: row.head ?? genesis,
    version: row.version + 1,
    created: new Date().toISOString(),
    event: next.event,
    digest: await digest(next.json),
    format: 2,
    actor: next.actor,
    evidence: next.evidence ?? null,
  };
  const head = await seal(entry);
  // `head` is unique to this change, so other statements in its batch can depend on it.
  const statement = db
    .prepare(
      "UPDATE spaces SET data=?,event=?,changed=?,digest=?,head=?,mark=?,actor=?,evidence=?,version=version+1,client=coalesce(?,client),owner=coalesce(?,owner),expires=coalesce(?,expires) WHERE id=? AND version=?",
    )
    .bind(
      next.json,
      next.event,
      entry.created,
      entry.digest,
      head,
      head,
      entry.actor,
      entry.evidence,
      next.client ?? null,
      next.owner ?? null,
      next.expires ?? null,
      row.id,
      row.version,
    );
  return Object.assign(statement, { head });
}
/** Delete a workspace with its log, lease and report copies. */
export async function erase(env: Pick<Env, "DB" | "REPORTS">, id: string) {
  let cursor: string | undefined;
  do {
    const page = await env.REPORTS.list({ prefix: id + "/", cursor });
    if (page.objects.length) await env.REPORTS.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  await env.DB.batch(
    [
      "DELETE FROM history WHERE space=?",
      "DELETE FROM leases WHERE space=?",
      "DELETE FROM keys WHERE space=?",
      "DELETE FROM anchors WHERE space=?",
      "DELETE FROM approvals WHERE space=?",
      "DELETE FROM steps WHERE space=?",
      "DELETE FROM jobs WHERE space=?",
      "DELETE FROM runners WHERE space=?",
      "DELETE FROM fixes WHERE space=?",
      "DELETE FROM proofs WHERE space=?",
      "DELETE FROM sites WHERE space=?",
      "DELETE FROM outbox WHERE space=?",
      "DELETE FROM hooks WHERE space=?",
      "DELETE FROM integrations WHERE space=?",
      "DELETE FROM exports WHERE space=?",
      "DELETE FROM spaces WHERE id=?",
    ].map((sql) => env.DB.prepare(sql).bind(id)),
  );
}
/** One holder at a time. Around model runs, so limits cannot be multiplied. */
export async function leased<T>(db: D1Database, space: string, run: () => Promise<T>): Promise<T> {
  const holder = crypto.randomUUID(),
    now = Date.now();
  // Longer than any run may take, so one that crashed frees itself.
  const lease = await db
    .prepare(
      "INSERT INTO leases(space,holder,expires) VALUES(?,?,?) ON CONFLICT(space) DO UPDATE SET holder=excluded.holder,expires=excluded.expires WHERE leases.expires<?",
    )
    .bind(space, holder, now + 180000, now)
    .run();
  if (!lease.meta.changes)
    throw new HTTPException(409, { message: "The agent is already working in this workspace." });
  try {
    return await run();
  } finally {
    await db.prepare("DELETE FROM leases WHERE space=? AND holder=?").bind(space, holder).run();
  }
}
