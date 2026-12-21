import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { View } from "./state.ts";
export const config = join(homedir(), ".xenon.json");
/** Keys only travel over HTTPS, or inside this machine. */
export function origin(url: string) {
  const base = new URL(url);
  if (
    base.protocol !== "https:" &&
    !(base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname))
  )
    throw Error("HTTPS is required");
  return base.origin;
}
export function client() {
  const { url, key } = process.env.XENON_KEY
    ? {
        key: process.env.XENON_KEY,
        url: process.env.XENON_URL ?? "http://127.0.0.1:8787",
      }
    : JSON.parse(readFileSync(config, "utf8"));
  const base = origin(url);
  async function call(path: string, body?: object) {
    const response = await fetch(base + "/api/" + path, {
      redirect: "error",
      method: body ? "POST" : "GET",
      headers: {
        authorization: "Bearer " + key,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const result = (await response.json()) as View & { error: string };
    if (!response.ok) throw Object.assign(Error(result.error), { status: response.status });
    return result;
  }
  const state = (): Promise<View> => call("state");
  return {
    state,
    /** Requests that need no workspace version: reading sites, starting a check. */
    get: (path: string) => call(path) as Promise<unknown>,
    post: (path: string, body: object) => call(path, body) as Promise<unknown>,
    /**
     * Another client may change the workspace between reading its version and sending:
     * two CI runs at once, for example. Read again and retry a few times, then give up.
     */
    async change(action: string, input: object = {}, tries = 3) {
      for (let i = 1; ; i++) {
        const { version } = await state();
        try {
          await call(action, { ...input, version });
          return state();
        } catch (e) {
          if ((e as { status?: number }).status !== 409 || i >= tries) throw e;
          await new Promise((done) => setTimeout(done, 200 * i + Math.random() * 300));
        }
      }
    },
  };
}
