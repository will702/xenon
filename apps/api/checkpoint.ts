import { sha256 } from "../../packages/shared/seal.ts";
import {
  logged,
  record,
  rekorKey,
  sign,
  type Body,
  type LogEntry,
  type Signed,
} from "../../packages/shared/checkpoint.ts";
import { leased } from "./space.ts";
import type { Env } from "./index.ts";
/** Heads in one file, and files in one round. */
const size = 500,
  rounds = 10;
export type Publishing = {
  /** A P-256 private key, PKCS #8 as base64. */
  XENON_CHECKPOINT_KEY?: string;
  /** Public GitHub repository, as owner/name, and a token that may write its contents. */
  XENON_CHECKPOINT_REPO?: string;
  XENON_CHECKPOINT_TOKEN?: string;
  /** Transparency log, such as https://rekor.sigstore.dev. Entries there are permanent. */
  XENON_CHECKPOINT_LOG?: string;
};
export const publishes = (env: Env) => {
  const on = (env.XENON_FEATURES ?? "").split(",").some((v) => v.trim() === "checkpoints");
  const git = !!env.XENON_CHECKPOINT_REPO && !!env.XENON_CHECKPOINT_TOKEN,
    log = !!env.XENON_CHECKPOINT_LOG;
  return { git, log, on: on && !!env.XENON_CHECKPOINT_KEY && (git || log) };
};
type Row = { n: number; body: string; signature: string; key: string; git: string | null; log: string | null };
const call = (url: string, init: RequestInit = {}) =>
  fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(30000) });
const encode = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
/** Put the file in the repository. If it is already there, it must be the same one. */
async function toGit(env: Env, n: number, file: string) {
  const path = "checkpoints/" + String(n).padStart(8, "0") + ".json";
  const url = "https://api.github.com/repos/" + env.XENON_CHECKPOINT_REPO + "/contents/" + path;
  const headers = {
    authorization: "Bearer " + env.XENON_CHECKPOINT_TOKEN,
    accept: "application/vnd.github+json",
    "user-agent": "xenon-checkpoint",
    "x-github-api-version": "2022-11-28",
  };
  // Look first: an earlier attempt may have worked without us hearing back.
  const before = await call(url, { headers });
  if (before.status === 404) {
    const put = await call(url, {
      method: "PUT",
      headers,
      body: JSON.stringify({ message: "Checkpoint " + n, content: encode(file) }),
    });
    if (put.status !== 201) throw Error("git " + put.status);
    return path;
  }
  if (before.status !== 200) throw Error("git " + before.status);
  const { content } = (await before.json()) as { content: string };
  if (content.replace(/\s/g, "") !== encode(file)) throw Error("git holds a different checkpoint " + n);
  return path;
}
async function toLog(env: Env, signed: Signed, key: string) {
  const base = new URL(env.XENON_CHECKPOINT_LOG!).origin;
  let res = await call(base + "/api/v1/log/entries", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(await record(signed)),
  });
  // Already logged by an attempt whose answer was lost.
  const known = res.status === 409 && res.headers.get("location")?.split("/").at(-1);
  if (known && /^[0-9a-f]{64,80}$/.test(known))
    res = await call(base + "/api/v1/log/entries/" + known, { headers: { accept: "application/json" } });
  if (!res.ok) throw Error("log " + res.status);
  const [entry] = Object.values((await res.json()) as Record<string, LogEntry>);
  if (!(await logged(signed, entry, key))) throw Error("log answer does not match the checkpoint");
  const { body, integratedTime, logID, logIndex, verification } = entry;
  const { signedEntryTimestamp } = verification;
  return JSON.stringify({ body, integratedTime, logID, logIndex, verification: { signedEntryTimestamp } });
}
/** Sign the heads of account ledgers that changed, then publish whatever is not out yet. */
export async function checkpoint(env: Env, now = new Date(), logKey = rekorKey) {
  const to = publishes(env);
  if (!to.on) return 0;
  return leased(env.DB, "checkpoint", async () => {
    let made = 0;
    while (made < rounds && (await collect(env, now))) made++;
    const { results } = await env.DB.prepare(
      "SELECT n,body,signature,key,git,log FROM checkpoints WHERE (git IS NULL AND ?) OR (log IS NULL AND ?) ORDER BY n LIMIT 50",
    )
      .bind(Number(to.git), Number(to.log))
      .all<Row>();
    for (const row of results) {
      const signed: Signed = { body: row.body, signature: row.signature, key: row.key };
      if (to.git && !row.git)
        await env.DB.prepare("UPDATE checkpoints SET git=? WHERE n=?")
          .bind(await toGit(env, row.n, JSON.stringify(signed)), row.n)
          .run();
      if (to.log && !row.log)
        await env.DB.prepare("UPDATE checkpoints SET log=? WHERE n=?")
          .bind(await toLog(env, signed, logKey), row.n)
          .run();
    }
    return made;
  });
}
async function collect(env: Env, now: Date) {
  const db = env.DB;
  // Guest workspaces expire, so only account ledgers are worth a public record.
  const { results } = await db
    .prepare(
      `SELECT s.id, s.version, s.head,
        (SELECT hash FROM history h WHERE h.space=s.id AND h.hash IS NOT NULL ORDER BY h.version LIMIT 1) log
       FROM spaces s WHERE s.owner IS NOT NULL AND s.head IS NOT NULL
        AND s.version > coalesce((SELECT max(version) FROM anchors a WHERE a.space=s.id), -1)
       ORDER BY s.rowid LIMIT ?`,
    )
    .bind(size)
    .all<{ id: string; version: number; head: string; log: string }>();
  if (!results.length) return false;
  const last = await db
    .prepare("SELECT n,body FROM checkpoints ORDER BY n DESC LIMIT 1")
    .first<{ n: number; body: string }>();
  const body: Body = {
    xenon: "checkpoint-1",
    n: (last?.n ?? 0) + 1,
    created: now.toISOString(),
    prev: last ? await sha256(last.body) : "",
    heads: results.map((r) => [r.log, r.version, r.head]),
  };
  const signed = await sign(env.XENON_CHECKPOINT_KEY!, JSON.stringify(body));
  await db.batch([
    db
      .prepare("INSERT INTO checkpoints(n,created,body,signature,key) VALUES(?,?,?,?,?)")
      .bind(body.n, body.created, signed.body, signed.signature, signed.key),
    db
      .prepare(
        "INSERT INTO anchors(space,version,n) SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),? FROM json_each(?)",
      )
      .bind(body.n, JSON.stringify(results.map((r) => [r.id, r.version]))),
  ]);
  return true;
}
/** The newest published checkpoint that covers this workspace. */
export async function latest(env: Env, space: string) {
  const row = await env.DB.prepare(
    `SELECT c.n,c.created,c.body,c.signature,c.key,c.git,c.log,a.version FROM anchors a JOIN checkpoints c ON c.n=a.n
     WHERE a.space=? AND (c.git IS NOT NULL OR c.log IS NOT NULL) ORDER BY a.version DESC LIMIT 1`,
  )
    .bind(space)
    .first<Row & { created: string; version: number }>();
  return (
    row && {
      ...row,
      log: row.log ? (JSON.parse(row.log) as LogEntry) : null,
      url:
        row.git && env.XENON_CHECKPOINT_REPO
          ? "https://github.com/" + env.XENON_CHECKPOINT_REPO + "/blob/HEAD/" + row.git
          : null,
    }
  );
}
