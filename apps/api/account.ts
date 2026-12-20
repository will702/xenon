import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { z } from "zod";
import { allowed, needsRecent, type Actor } from "../../packages/policy/index.ts";
import { sha256 as digest } from "../../packages/shared/seal.ts";
import type { State } from "../../packages/shared/state.ts";
import { sweep } from "../../packages/jobs/index.ts";
import { change, createSpace, erase, sample } from "./space.ts";
import type { Env } from "./index.ts";
type C = Context<{ Bindings: Env }>;
export type Space = {
  id: string;
  version: number;
  data: string;
  head: string | null;
  owner: string | null;
};
export type Session = { id: string; user: string; verified: number };
export const guestCookie = "xenon_session";
const cookie = "xenon_account";
const day = 86400000;
const life = 7 * day;
/** How long a passkey check counts as recent. */
const fresh = 10 * 60000;
const forever = 8640000000000000;
const most = 20;
const refuse = (message: string, status: 400 | 401 | 403 | 409 = 400) =>
  new HTTPException(status, { message });
/** Passkeys belong to one site, so the server must be told which one it is. */
export const site = (c: C) => {
  const on = (c.env.XENON_FEATURES ?? "").split(",").some((v) => v.trim() === "accounts");
  const origin = c.env.XENON_ORIGIN;
  return on && origin && new URL(c.req.url).origin === origin
    ? { origin, rp: new URL(origin).hostname }
    : undefined;
};
const options = (c: C) => ({
  httpOnly: true,
  secure: c.req.url.startsWith("https:"),
  sameSite: "Strict" as const,
  path: "/api",
});
/** The workspace this browser may use: the account's open one, else the guest one. */
export async function locate(c: C): Promise<{ row: Space; session?: Session } | undefined> {
  const db = c.env.DB,
    now = Date.now();
  const token = getCookie(c, cookie);
  if (token && site(c)) {
    const session = await db
      .prepare("SELECT id,user,verified,space FROM sessions WHERE id=? AND expires>?")
      .bind(await digest(token), now)
      .first<Session & { space: string }>();
    const row =
      session &&
      (await db
        .prepare("SELECT * FROM spaces WHERE id=? AND owner=?")
        .bind(session.space, session.user)
        .first<Space>());
    if (row) return { row, session };
  }
  const guest = getCookie(c, guestCookie);
  // A workspace that moved into an account no longer opens with its old cookie.
  const row =
    guest &&
    (await db
      .prepare("SELECT * FROM spaces WHERE id=? AND owner IS NULL AND expires>?")
      .bind(await digest(guest), now)
      .first<Space>());
  return row ? { row } : undefined;
}
export const actor = (session?: Session): Actor => (session ? "account" : "owner");
/** Deny unless the policy allows it and, where it says so, the passkey was just used. */
export function demand(session: Session | undefined, action: string) {
  if (!allowed(actor(session), action))
    throw refuse(session ? "That request is not valid." : "Sign in first.", session ? 400 : 401);
  if (needsRecent(action) && Date.now() - (session?.verified ?? 0) > fresh)
    throw refuse("Confirm it is you with your passkey, then try again.", 403);
}
async function challenge(c: C, kind: string, value: string, user?: string, space?: string) {
  await c.env.DB.prepare("INSERT INTO challenges(id,kind,user,space,expires) VALUES(?,?,?,?,?)")
    .bind(await digest(value), kind, user ?? null, space ?? null, Date.now() + 5 * 60000)
    .run();
}
/** Read and burn the challenge the browser signed. */
async function redeem(c: C, kind: string, response: { response: { clientDataJSON: string } }) {
  let value: unknown;
  try {
    const raw = response.response.clientDataJSON.replace(/-/g, "+").replace(/_/g, "/");
    value = JSON.parse(atob(raw)).challenge;
  } catch {
    // Falls through to the same refusal as an unknown challenge.
  }
  const found =
    typeof value === "string" &&
    (await c.env.DB.prepare("DELETE FROM challenges WHERE id=? AND kind=? AND expires>? RETURNING user,space")
      .bind(await digest(value), kind, Date.now())
      .first<{ user: string | null; space: string | null }>());
  if (!found) throw refuse("That passkey request has expired. Try again.");
  return { ...found, value: value as string };
}
export const signed = z.looseObject({
  id: z.string().max(1400),
  response: z.looseObject({ clientDataJSON: z.string().max(8000) }),
});
/** Verify a passkey's signature over `challenge`. */
export async function check(
  c: C,
  here: { origin: string; rp: string },
  response: z.infer<typeof signed>,
  challenge: string,
) {
  const known = await c.env.DB.prepare("SELECT * FROM passkeys WHERE id=?")
    .bind(response.id)
    .first<{ id: string; user: string; key: string; counter: number }>();
  const result =
    known &&
    (await verifyAuthenticationResponse({
      response: response as never,
      expectedChallenge: challenge,
      expectedOrigin: here.origin,
      expectedRPID: here.rp,
      requireUserVerification: true,
      credential: { id: known.id, publicKey: toBytes(known.key), counter: known.counter },
    }).catch(() => undefined));
  if (!known || !result?.verified) throw refuse("That passkey was not accepted.", 401);
  const { newCounter } = result.authenticationInfo;
  const count = c.env.DB.prepare("UPDATE passkeys SET counter=? WHERE id=? AND counter<=?").bind(
    newCounter,
    known.id,
    newCounter,
  );
  return { known, count };
}
/** A new session, replacing the one in this browser. */
async function session(c: C, user: string, space: string) {
  const token = crypto.randomUUID() + crypto.randomUUID(),
    now = Date.now(),
    old = getCookie(c, cookie);
  return {
    statements: [
      c.env.DB.prepare(
        "INSERT INTO sessions(id,user,space,verified,expires) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM spaces WHERE id=? AND owner=?)",
      ).bind(await digest(token), user, space, now, now + life, space, user),
      ...(old
        ? [c.env.DB.prepare("DELETE FROM sessions WHERE id=?").bind(await digest(old))]
        : []),
    ],
    commit: () => setCookie(c, cookie, token, { ...options(c), maxAge: life / 1000 }),
  };
}
const toText = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const toBytes = (s: string) => Uint8Array.from(atob(s), (x) => x.charCodeAt(0));
export const account = new Hono<{ Bindings: Env }>();
account.get("/", async (c) => {
  const here = site(c);
  if (!here) return c.json({ enabled: false });
  const found = await locate(c);
  if (!found?.session) return c.json({ enabled: true });
  const { user, verified } = found.session;
  const spaces = await c.env.DB.prepare(
    "SELECT id,json_extract(data,'$.project') name,changed FROM spaces WHERE owner=? ORDER BY rowid",
  )
    .bind(user)
    .all<{ id: string; name: string; changed: string }>();
  const keys = await c.env.DB.prepare("SELECT created FROM passkeys WHERE user=? ORDER BY created")
    .bind(user)
    .all<{ created: number }>();
  return c.json({
    enabled: true,
    signedIn: true,
    recent: Date.now() - verified <= fresh,
    passkeys: keys.results.map((k) => k.created),
    workspaces: spaces.results.map((s) => ({ ...s, open: s.id === found.row.id })),
  });
});
account.post("/:step", async (c) => {
  const here = site(c),
    step = c.req.param("step");
  if (!here) throw refuse("This server has no accounts.");
  const db = c.env.DB,
    now = Date.now();
  const body: unknown = await c.req.json().catch(() => ({}));
  const found = await locate(c);
  if (step === "signin-options") {
    const request = await generateAuthenticationOptions({
      rpID: here.rp,
      userVerification: "required",
    });
    await challenge(c, "signin", request.challenge);
    return c.json(request);
  }
  if (step === "signin") {
    const response = signed.parse(body);
    const { value } = await redeem(c, "signin", response);
    const { known, count } = await check(c, here, response, value);
    const same = found?.session?.user === known.user ? found.row.id : undefined;
    let space =
      same ??
      (
        await db
          .prepare("SELECT id FROM spaces WHERE owner=? ORDER BY changed DESC LIMIT 1")
          .bind(known.user)
          .first<{ id: string }>()
      )?.id;
    space ??= await createSpace(db, await sample(), forever, known.user);
    const next = await session(c, known.user, space);
    await db.batch([
      count,
      ...next.statements,
    ]);
    next.commit();
    return c.json({ ok: true });
  }
  if (step === "signout") {
    const token = getCookie(c, cookie);
    if (token) await db.prepare("DELETE FROM sessions WHERE id=?").bind(await digest(token)).run();
    deleteCookie(c, cookie, options(c));
    return c.json({ ok: true });
  }
  if (!found) throw refuse("This workspace session has expired.", 401);
  const { row } = found,
    mine = found.session;
  if (step === "register-options" || step === "register") {
    // A guest makes an account. A signed-in person adds a passkey to theirs.
    demand(mine, mine ? "passkey" : "register");
  } else demand(mine, step);
  if (step === "register-options") {
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(body);
    const user = mine?.user ?? crypto.randomUUID();
    const existing = mine
      ? (await db.prepare("SELECT id FROM passkeys WHERE user=?").bind(user).all<{ id: string }>())
          .results
      : [];
    const request = await generateRegistrationOptions({
      rpName: "Xenon",
      rpID: here.rp,
      // Shown by the password manager. The server does not keep it.
      userName: name,
      userID: new TextEncoder().encode(user),
      excludeCredentials: existing,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    await challenge(c, "register", request.challenge, user, row.id);
    return c.json(request);
  }
  if (step === "register") {
    const response = signed.parse(body);
    const { user, space, value } = await redeem(c, "register", response);
    if (!user || space !== row.id || (mine && mine.user !== user))
      throw refuse("That passkey request has expired. Try again.");
    const result = await verifyRegistrationResponse({
      response: response as never,
      expectedChallenge: value,
      expectedOrigin: here.origin,
      expectedRPID: here.rp,
      requireUserVerification: true,
    }).catch(() => undefined);
    if (!result?.verified) throw refuse("That passkey was not accepted.", 401);
    const { credential } = result.registrationInfo;
    // Every row depends on owning the workspace, so a lost race leaves nothing behind.
    const owned = " WHERE EXISTS(SELECT 1 FROM spaces WHERE id=? AND owner=?)";
    const save = db
      .prepare("INSERT INTO passkeys(id,user,key,counter,transports,created) SELECT ?,?,?,?,?,?" + owned)
      .bind(
        credential.id,
        user,
        toText(credential.publicKey),
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        now,
        row.id,
        user,
      );
    if (mine) {
      await save.run();
      return c.json({ ok: true });
    }
    const next = await session(c, user, row.id);
    const [moved] = await db.batch([
      await change(db, row, {
        json: row.data,
        event: "Workspace moved into an account",
        actor: "account",
        owner: user,
        expires: forever,
      }),
      db.prepare("INSERT INTO users(id,created) SELECT ?,?" + owned).bind(user, now, row.id, user),
      save,
      ...next.statements,
    ]);
    if (!moved.meta.changes)
      throw refuse("This workspace changed somewhere else. Reload and try again.", 409);
    next.commit();
    return c.json({ ok: true });
  }
  const { user, id } = mine!;
  const open = (space: string) =>
    db
      .prepare(
        "UPDATE sessions SET space=? WHERE id=? AND EXISTS(SELECT 1 FROM spaces WHERE id=? AND owner=?)",
      )
      .bind(space, id, space, user)
      .run();
  if (step === "open") {
    const { space } = z.object({ space: z.string().max(100) }).parse(body);
    if (!(await open(space)).meta.changes) throw refuse("That workspace does not exist.");
    return c.json({ ok: true });
  }
  if (step === "create") {
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(body);
    const count = await db
      .prepare("SELECT count(*) n FROM spaces WHERE owner=?")
      .bind(user)
      .first<{ n: number }>();
    if (count!.n >= most) throw refuse("An account can hold " + most + " workspaces.");
    const data: State = {
      project: name,
      demo: false,
      report: crypto.randomUUID(),
      findings: [],
      tickets: [],
      decisions: [],
    };
    await open(await createSpace(db, data, forever, user));
    return c.json({ ok: true });
  }
  if (step === "remove") {
    const { confirm } = z.object({ confirm: z.string() }).parse(body);
    const { project } = JSON.parse(row.data) as State;
    if (confirm !== project) throw refuse("Type the workspace name exactly to delete it.");
    await sweep(db, row.id, now);
    const busy = await db
      .prepare("SELECT 1 FROM steps WHERE space=? AND status IN ('running','unknown') LIMIT 1")
      .bind(row.id)
      .first();
    // Deleting it now would erase the only record of something that may have happened.
    if (busy) throw refuse("A job step is running or its result is unknown. Settle it first.", 409);
    const next =
      (
        await db
          .prepare("SELECT id FROM spaces WHERE owner=? AND id<>? ORDER BY changed DESC LIMIT 1")
          .bind(user, row.id)
          .first<{ id: string }>()
      )?.id ?? (await createSpace(db, await sample(), forever, user));
    // Move every session off it first, or they would lose their way back.
    await db
      .prepare("UPDATE sessions SET space=? WHERE user=? AND space=?")
      .bind(next, user, row.id)
      .run();
    await erase(c.env, row.id);
    return c.json({ ok: true });
  }
  throw refuse("That request is not valid.");
});
