/** A stand-in for an outside service, in the style of tests/fakes.ts: routes answer like the real API. */
export type Seen = { method: string; url: URL; headers: Record<string, string>; body: string };
export type Answer = { status?: number; json?: unknown; text?: string; headers?: Record<string, string>; hang?: boolean; drop?: boolean };
export type Route = (r: Seen) => Answer | undefined;
export function service(...routes: Route[]) {
  const seen: Seen[] = [];
  const send = (async (input: URL | RequestInfo, init: RequestInit = {}) => {
    const r: Seen = {
      method: init.method ?? "GET",
      url: new URL(String(input)),
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: typeof init.body === "string" ? init.body : "",
    };
    seen.push(r);
    // As in Workers, which throws on "error".
    if (init.redirect !== "manual") throw Error("redirects must be asked for as manual");
    const a = routes.map((route) => route(r)).find(Boolean) ?? { status: 404, json: { message: "Not Found" } };
    if (a.drop) throw new TypeError("fetch failed: socket hang up at " + r.url.href);
    if (a.hang)
      return new Promise<Response>((_, fail) => init.signal?.addEventListener("abort", () => fail(init.signal!.reason)));
    const body = a.text ?? (a.json === undefined ? "" : JSON.stringify(a.json));
    return new Response(a.status === 204 ? null : body, { status: a.status ?? 200, headers: { "content-type": "application/json", ...a.headers } });
  }) as typeof fetch;
  return { send, seen };
}
/** Every way an answer can go wrong. The token appears in each, so a leak would show. */
export const failures = (token: string): Answer[] => [
  { status: 500, json: { message: "internal error for " + token } },
  { status: 401, text: "bad token " + token },
  { status: 403, json: { error: token } },
  { status: 429, headers: { "retry-after": "2" }, text: token },
  { status: 302, headers: { location: "https://elsewhere.example/" + token } },
  { drop: true },
  { status: 200, text: "not json " + token },
  { status: 200, text: token + "x".repeat(2 << 20) },
];
