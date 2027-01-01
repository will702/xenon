import { app } from "../apps/api/index.ts";
import { migrate, sqlite } from "../apps/server/bindings.ts";
import type { View } from "../packages/shared/state.ts";
import type { Engine } from "../packages/providers/index.ts";
/** Not in the model table, so its price is unknown. */
export const model: Engine = { provider: "gemini", model: "gemini-test", key: "fake" };
export function harness(extra: object = {}) {
  const { db, d1: DB } = sqlite(":memory:");
  migrate(db, "migrations");
  const uploads = new Map<string, string>();
  const REPORTS = {
    put: (key: string, value: string) => uploads.set(key, value),
    list: ({ prefix = "" } = {}) => ({
      objects: [...uploads.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((key) => ({ key })),
      truncated: false,
    }),
    delete: (keys: string[]) => keys.forEach((k) => uploads.delete(k)),
    get: (key: string) => (uploads.has(key) ? { text: async () => uploads.get(key) } : undefined),
  } as unknown as R2Bucket;
  const env = {
    DB,
    REPORTS,
    LIMIT: { limit: async () => ({ success: true }) },
    ...extra,
  };
  function browser() {
    let cookie = "";
    return async (path: string, body?: unknown, key?: string) => {
      const res = await app.request(
        "http://localhost/api/" + path,
        {
          method: body ? "POST" : "GET",
          body: JSON.stringify(body),
          headers: {
            "content-type": "application/json",
            ...(key ? { authorization: "Bearer " + key } : { cookie }),
          },
        },
        env,
      );
      if (res.headers.has("set-cookie"))
        cookie = res.headers.get("set-cookie")!.split(";")[0];
      return res;
    };
  }
  return { browser, uploads, db, env, app, bindings: env };
}
/** The harness browser keeps one cookie; this one keeps them all, like a real one. */
export function jar(h: ReturnType<typeof harness>) {
  const cookies = new Map<string, string>();
  const go = async (path: string, body?: object) => {
    const res = await h.app.request(
      "http://localhost/api/" + path,
      {
        method: body ? "POST" : "GET",
        body: JSON.stringify(body),
        headers: {
          "content-type": "application/json",
          cookie: [...cookies].map(([k, v]) => k + "=" + v).join("; "),
        },
      },
      h.env,
    );
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";"),
        at = pair.indexOf("=");
      if (/max-age=0/i.test(line)) cookies.delete(pair.slice(0, at));
      else cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return res;
  };
  return { go, cookies, state: async () => (await (await go("state")).json()) as View };
}
