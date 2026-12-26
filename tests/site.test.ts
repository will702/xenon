import { afterEach, expect, it } from "vitest";
import { isHost } from "../packages/providers/address.ts";
import { project } from "../packages/runner/session.ts";
import { inspect, owned, Stopped, versions, visitor, type Door } from "../packages/runner/site.ts";
import { host, site, type Page } from "./site.ts";
const open: { close: () => void }[] = [];
afterEach(() => open.splice(0).forEach((s) => s.close()));
const start = async (...a: Parameters<typeof site>) => {
  const s = await site(...a);
  open.push(s);
  return s;
};
const go = async () => {};
const good: Record<string, string | string[]> = {
  "strict-transport-security": "max-age=31536000", "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "set-cookie": ["id=secret-value; Secure; HttpOnly; SameSite=Lax"],
};
const look = async (pages: Record<string, Page | ((r: any) => Page)>, door: Partial<Door> = {}) => {
  const s = await start(pages);
  const d = { ...s.door, ...door };
  const results = await inspect(visitor(host, { ...d, go }), d.advisories);
  return { s, results, of: (check: string) => results.find((r) => r.check === check)! };
};
it("finds nothing wrong with a careful site, and only ever reads", async () => {
  // Every unknown page answers with the app itself, as many sites do.
  const app = { headers: good, body: '<!doctype html><script src="/a.js"></script>FOO=1' };
  const { s, results } = await look({ "/": app, "/a.js": { body: "/*! jQuery v3.7.1 */" }, "*": app });
  expect(results.filter((r) => r.ok === false)).toEqual([]);
  expect(results.map((r) => r.check)).toEqual(expect.arrayContaining(["Certificate", "TLS version", "HTTP redirect", "CORS", "Cookies", "Exposed files", "Source maps", "Known-vulnerable libraries"]));
  expect(new Set(s.seen.map((r) => r.method + " " + r.host))).toEqual(new Set(["GET " + host]));
});
it("finds each problem, and repeats no content", async () => {
  const { results, of } = await look({
    "/": (req) => ({
      headers: { "set-cookie": ["id=secret-value; Path=/secure"], "access-control-allow-origin": req.headers.origin, "access-control-allow-credentials": "true", server: "nginx/1.18.0" },
      body: '<script src="https://cdn.example.net/jquery-3.4.1.min.js"></script><script src="/app.js"></script>',
    }),
    "/.env": { body: "DB_PASSWORD=secret-value\n" },
    "/.git/HEAD": { body: "ref: refs/heads/main\n" },
    "/app.js": { body: "x()\n//# sourceMappingURL=app.js.map" },
    "/app.js.map": { body: '{"version":3,"sources":["secret-value.ts"]}' },
  }, { advisories: (async (_: string, init: RequestInit) => Response.json(String(init.body).includes("jquery") ? { vulns: [{ id: "GHSA-x" }] } : {})) as never });
  for (const check of ["CORS", "Strict-Transport-Security", "Content-Security-Policy", "X-Content-Type-Options", "Framing", "Referrer-Policy", "Cookies", "Exposed files", "Source maps", "Known-vulnerable libraries", "Version banners"])
    expect(of(check).ok, check).toBe(false);
  expect(of("Exposed files").detail).toContain("/.git/HEAD, /.env.");
  expect(of("Cookies").detail).toBe("id lacks Secure, HttpOnly, SameSite");
  expect(of("Known-vulnerable libraries").detail).toContain("jquery 3.4.1 (GHSA-x)");
  expect(JSON.stringify(results)).not.toContain("secret-value");
});
it("says so when it cannot know", async () => {
  const { of } = await look({ "/": { body: '<script src="/jquery-3.4.1.js"></script>' } }, { advisories: (async () => { throw Error("offline"); }) as never });
  expect(of("Known-vulnerable libraries")).toMatchObject({ ok: null, detail: "Could not look up jquery 3.4.1." });
});
it("keeps going when single pages break off, and reports no cookie value", async () => {
  const s = await start({
    "/": { status: 302, headers: { location: "/en" } }, "/en": { status: 302, headers: { location: "/en/" } },
    "/en/": { headers: { "set-cookie": ["s3cr3t-value; Secure"] }, body: '<script src="/.//x.example.net/a.js"></script><script src="/a.js"></script>' },
    "/.env": { drop: true }, "/a.js": { drop: true },
  });
  const results = await inspect(visitor(host, { ...s.door, go }), s.door.advisories);
  const of = (c: string) => results.find((r) => r.check === c)!;
  expect(of("Exposed files")).toMatchObject({ ok: true, detail: expect.stringContaining("No answer for /.env.") });
  expect(of("Cookies").detail).toContain("unusual name lacks HttpOnly");
  expect(JSON.stringify(results)).not.toContain("s3cr3t");
  const far = await look({ "/": { body: '<script src="/b.js"></script>' }, "/b.js": { body: "x\n//# sourceMappingURL=https://other.example.com/far.map" } });
  expect(far.s.seen.map((r) => r.url)).not.toContain("/far.map");
  const loop = await look({ "*": { status: 302, headers: { location: "/" } } });
  expect(loop.results.at(-1)).toMatchObject({ check: "Home page", ok: null });
});
it("is not kept busy by a hostile page", async () => {
  for (const body of ["<script ".repeat(131072), '<script src="' + "jquery-".repeat(140000)]) {
    const at = Date.now();
    await look({ "/": { body } });
    expect(Date.now() - at).toBeLessThan(3000);
  }
});
it("stays on its host", async () => {
  const s = await start({ "/": { status: 302, headers: { location: "https://other.example.com/login" } } });
  const v = visitor(host, { ...s.door, go });
  const results = await inspect(v, s.door.advisories);
  expect(results.at(-1)).toMatchObject({ check: "Home page", ok: null });
  expect(s.seen).toHaveLength(1);
  for (const bad of ["//other.example.com/", "https://other.example.com/", "http://" + host + "/", "\\\\other.example.com"])
    await expect(v.get(bad), bad).rejects.toThrow("another host");
  for (const bad of ["localhost", "127.0.0.1", "10.0.0.1", "a.internal", "shop.example.com:8443", "shop.example.com/x", "u@shop.example.com", "SHOP.example.com", "[::1]", ""])
    expect(isHost(bad), bad).toBe(false);
  expect(() => project.parse({ source: "/x", site: { host, probes: { X: { path: "//evil.example.com/", status: 200 } } } })).toThrow();
});
it("never connects to a private address", async () => {
  for (const list of [["127.0.0.1"], ["169.254.169.254"], ["93.184.215.14", "10.0.0.1"], []]) {
    const v = visitor(host, { pause: 0, go, resolve: async () => list });
    await expect(v.get("/"), list.join()).rejects.toThrow();
  }
});
it("refuses an untrusted certificate without reading on", async () => {
  const s = await start({ "/": { body: "x" } }), other = await start({});
  const results = await inspect(visitor(host, { ...s.door, to: { ...s.door.to!, ca: other.door.to!.ca }, go }), s.door.advisories);
  expect(results).toMatchObject([{ check: "Certificate", ok: false }]);
  expect(s.seen).toEqual([]);
});
it("notices old TLS", async () => {
  const s = await start({ "/": {} }, { minVersion: "TLSv1", ciphers: "DEFAULT@SECLEVEL=0" });
  expect(await visitor(host, { ...s.door, go }).oldTls()).toBe(true);
  const now = await start({ "/": {} });
  expect(await visitor(host, { ...now.door, go }).oldTls()).toBe(false);
});
it("waits between requests, stops when told, and has a limit", async () => {
  const s = await start({ "*": {} });
  const slow = visitor(host, { ...s.door, pause: 200, go });
  for (let i = 0; i < 3; i++) await slow.get("/" + i);
  expect(s.seen[2].at - s.seen[0].at).toBeGreaterThan(350);
  let on = true;
  const v = visitor(host, { ...s.door, go: async () => { if (!on) throw new Stopped("off"); } });
  await v.get("/");
  on = false;
  await expect(v.get("/")).rejects.toThrow("off");
  expect(s.seen).toHaveLength(4);
  const stop = new AbortController();
  const waiting = visitor(host, { ...s.door, pause: 60000, go, signal: stop.signal });
  await waiting.get("/");
  const next = waiting.get("/");
  stop.abort();
  await expect(next).rejects.toBeInstanceOf(Stopped);
  const few = visitor(host, { ...s.door, go, most: 2 });
  await few.get("/");
  await few.get("/");
  await expect(few.get("/")).rejects.toThrow("limit");
});
it("takes only an exact proof of ownership", async () => {
  const s = await start({ "*": { body: "<html>xenon-site=abc</html>" } });
  const v = visitor(host, { ...s.door, go });
  expect(await owned(v, "abc", async () => [])).toBeUndefined();
  expect(await owned(v, "abc", async () => [["xenon-site=abcd"]])).toBeUndefined();
  expect(await owned(v, "abc", async (name) => (name === "_xenon." + host ? [["other"], ["xenon-site=", "abc"]] : []))).toBe("DNS");
  s.pages["/.well-known/xenon-site.txt"] = { body: "xenon-site=abc\n" };
  expect(await owned(v, "abc", async () => [])).toBe("file");
  expect(await owned(v, "other", async () => [])).toBeUndefined();
});
it("reads versions from addresses and banners only", () => {
  expect([...versions("https://cdn.example.net/npm/bootstrap@4.3.1/dist/js/bootstrap.min.js")]).toEqual([["bootstrap", "4.3.1"]]);
  expect([...versions("/*! jQuery v3.5.0 | (c) */")]).toEqual([["jquery", "3.5.0"]]);
  expect([...versions("jQuery UI 1.2 vue-router@4.0.1 jquery-migrate-3.3.2.js")]).toEqual([]);
});
it("tells about each result as soon as it is known", async () => {
  const s = await start({ "/": { headers: good, body: "hi" }, "*": { status: 404 } });
  const heard: { check: string; requests: number }[] = [];
  const results = await inspect(visitor(host, { ...s.door, go }), s.door.advisories, undefined, (r) =>
    heard.push({ check: r.check, requests: s.seen.length }),
  );
  expect(heard.map((h) => h.check)).toEqual(results.map((r) => r.check));
  // The first result was known while there were pages still to ask for.
  expect(heard[0].requests).toBeLessThan(s.seen.length);
});
