import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { checkBase } from "../../packages/providers/address.ts";
import { find } from "../../packages/providers/models.ts";
import {
  label,
  missing,
  providers,
  type Connection,
  type Engine,
  type Fetch,
} from "../../packages/providers/index.ts";
import { demand, type Session } from "./account.ts";
import type { Env } from "./index.ts";
import type { State, View } from "../../packages/shared/state.ts";
export type Settings = {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GEMINI_THINKING?: string;
  /** Encrypts model keys in the browser's cookie. At least 32 characters. */
  XENON_SECRET?: string;
  /** Comma-separated: providers, custom-url, accounts. */
  XENON_FEATURES?: string;
  /** The one address people sign in at, such as https://xenon.example.com. */
  XENON_ORIGIN?: string;
  /** Node only: a fetch that connects to the address it checked. */
  EGRESS?: Fetch;
};
const name = "xenon_model";
const text = new TextEncoder();
const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const features = (env: Settings) => {
  const on = new Set((env.XENON_FEATURES ?? "").split(",").map((v) => v.trim()));
  const own = on.has("providers") && (env.XENON_SECRET?.length ?? 0) >= 32;
  return { own, custom: own && on.has("custom-url") };
};
async function cipher(secret: string) {
  const raw = await crypto.subtle.importKey("raw", text.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: text.encode("xenon model key v1") },
    raw,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
/** Ties a sealed key to one workspace, provider and host, so it opens nowhere else. */
const bound = (space: string, c: Connection, saved: boolean) =>
  text.encode(
    JSON.stringify([space, c.provider, c.base ? new URL(c.base).host : "", ...(saved ? ["saved"] : [])]),
  );
async function sealKey(secret: string, space: string, c: Connection, key: string, saved: boolean) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: bound(space, c, saved) },
    await cipher(secret),
    text.encode(key),
  );
  return base64(new Uint8Array([...iv, ...new Uint8Array(data)]));
}
async function openKey(secret: string, space: string, c: Connection, sealed: string, saved: boolean) {
  try {
    const data = bytes(sealed);
    return new TextDecoder().decode(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: data.slice(0, 12), additionalData: bound(space, c, saved) },
        await cipher(secret),
        data.slice(12),
      ),
    );
  } catch {
    return undefined;
  }
}
type C = Context<{ Bindings: Env }>;
const options = (c: C) => ({
  httpOnly: true,
  secure: c.req.url.startsWith("https:"),
  sameSite: "Strict" as const,
  path: "/api",
});
const drop = (c: C, space: string) =>
  c.env.DB.prepare("DELETE FROM keys WHERE space=?").bind(space).run();
/** Remove the key wherever it is kept. */
export async function disconnect(c: C, space: string) {
  forget(c);
  await drop(c, space);
}
export const forget = (c: C) => void deleteCookie(c, name, options(c));
/** Which model serves this request. A chosen model that cannot run is reported
 * as blocked; it never falls back to another model or to local rules. */
export async function choose(
  c: C,
  space: string,
  data: State,
  client: boolean,
  testing = false,
  session?: Session,
): Promise<{ engine?: Engine; view: View["engine"] }> {
  const env = c.env,
    on = features(env),
    allows = { ...on, save: on.own && !!session },
    chosen = data.connection;
  if (chosen) {
    const view: View["engine"] = { source: "own", name: label(chosen), model: chosen.model, allows };
    const blocked = (reason: string) => ({ view: { ...view, blocked: reason } });
    if (!allows.own)
      return blocked("Your own model is turned off on this server. Disconnect it to continue.");
    if (chosen.base && !allows.custom)
      return blocked("Custom model addresses are turned off on this server.");
    const stored = await env.DB.prepare("SELECT sealed FROM keys WHERE space=?")
      .bind(space)
      .first<{ sealed: string }>();
    if (client && !stored)
      return blocked(
        "This workspace uses a model key that stays in the browser. Run this from the web.",
      );
    const sealed = stored?.sealed ?? getCookie(c, name);
    const key = sealed && (await openKey(env.XENON_SECRET!, space, chosen, sealed, !!stored));
    if (stored) view.saved = true;
    if (!key) return blocked(
        stored
          ? "The saved model key can no longer be opened. Enter it again."
          : "Enter the model key again. It is kept only until the browser closes.",
      );
    if (!testing) {
      const lacks = chosen.tested && !chosen.tested.error ? missing(chosen.tested) : [];
      if (lacks.length)
        return blocked("This model cannot run the agent: it has no " + lacks.join(" or ") + ".");
      if (!find(chosen) && (!chosen.tested || chosen.tested.error))
        return blocked("Xenon does not know this model. Test the connection first.");
    }
    const { provider, model, base } = chosen;
    return { engine: { provider, model, base, key, fetch: env.EGRESS }, view };
  }
  if (env.GEMINI_API_KEY) {
    const thinking = env.GEMINI_THINKING ? Number(env.GEMINI_THINKING) : NaN;
    const engine: Engine = {
      provider: "gemini",
      // gemini-2.5-flash, the old default, is retired and already routed here.
      model: env.GEMINI_MODEL || "gemini-3.5-flash-lite",
      key: env.GEMINI_API_KEY,
      ...(Number.isFinite(thinking) ? { thinking } : {}),
    };
    return {
      engine,
      view: { source: "server", name: label(engine), model: engine.model, allows },
    };
  }
  return { view: { source: "rules", allows } };
}
const input = z
  .object({
    provider: z.enum(providers),
    model: z.string().trim().regex(/^[\w./:@-]{1,120}$/),
    base: z.string().trim().max(300).optional(),
    save: z.string().optional(),
    key: z.string().trim().regex(/^[\x21-\x7e]{8,500}$/),
  })
  .refine((v) => (v.provider === "compatible") === !!v.base);
/** Remember the model in the workspace. Its key stays in this browser session,
 * unless someone signed in asks to save it. */
export async function connect(
  c: C,
  space: string,
  data: State,
  body: unknown,
  session?: Session,
) {
  const allows = features(c.env);
  const refuse = (message: string) => new HTTPException(400, { message });
  if (!allows.own) throw refuse("This server does not accept your own model key.");
  const parsed = input.safeParse(body);
  // Never echo the input: it holds the key.
  if (!parsed.success) throw refuse("Check the provider, model, address and key.");
  const { key, provider, model } = parsed.data,
    save = !!parsed.data.save;
  if (save) demand(session, "save-key");
  if (provider === "compatible" && !allows.custom)
    throw refuse("Custom model addresses are turned off on this server.");
  let base: string | undefined;
  try {
    base = parsed.data.base && checkBase(parsed.data.base);
  } catch {
    throw refuse("Use a public HTTPS address. Private and local addresses are blocked.");
  }
  data.connection = { provider, model, ...(base ? { base } : {}) };
  const sealed = await sealKey(c.env.XENON_SECRET!, space, data.connection, key, save);
  return {
    event:
      "Model set to " + label(data.connection) + " · " + model + (save ? " · key saved" : ""),
    // Called once the change is stored, so a lost race never swaps the key.
    commit: async () => {
      if (!save) {
        await drop(c, space);
        return setCookie(c, name, sealed, options(c));
      }
      deleteCookie(c, name, options(c));
      await c.env.DB.prepare(
        "INSERT INTO keys(space,sealed) VALUES(?,?) ON CONFLICT(space) DO UPDATE SET sealed=excluded.sealed",
      )
        .bind(space, sealed)
        .run();
    },
  };
}
