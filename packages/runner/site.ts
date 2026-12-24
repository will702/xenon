import { lookup, resolveTxt } from "node:dns/promises";
import { request as plain, type IncomingHttpHeaders } from "node:http";
import { request as secure } from "node:https";
import { connect, type TLSSocket } from "node:tls";
import { setTimeout as sleep } from "node:timers/promises";
import { checkAddresses } from "../providers/address.ts";
/** `ok` is null when the check could not tell. Details never hold content or cookie values. */
export type Result = { check: string; ok: boolean | null; detail: string };
export type Answer = {
  status: number;
  headers: IncomingHttpHeaders;
  cookies: string[];
  body: Buffer;
  protocol?: string | null;
  expires?: number;
};
/** The person turned the checks off, or nobody can say that they are still on. */
export class Stopped extends Error {}
/** Replaced only by tests, which have no public site. */
export type Door = {
  resolve?: (host: string) => Promise<string[]>;
  txt?: (name: string) => Promise<string[][]>;
  advisories?: typeof fetch;
  pause?: number;
  to?: { address: string; port: number; plainPort: number; ca: string };
};
const resolveAll = async (host: string) => (await lookup(host, { all: true })).map((a) => a.address);
/** The only way out to a site: GET, one host, public addresses, one request at a time. */
export function visitor(host: string, o: Door & { go: () => Promise<void>; signal?: AbortSignal; most?: number }) {
  let count = 0,
    last = 0;
  async function turn() {
    if (++count > (o.most ?? 60)) throw new Stopped("This check reached its limit of requests.");
    const wait = last + (o.pause ?? 1000) - Date.now();
    if (wait > 0) await sleep(wait, undefined, { signal: o.signal }).catch(() => {});
    if (o.signal?.aborted) throw new Stopped("The check was stopped here.");
    // Ask after waiting, so a stop in the meantime counts.
    await o.go();
    last = Date.now();
    const found = await (o.resolve ?? resolveAll)(host);
    if (o.to) return o.to.address;
    checkAddresses(found);
    // The request goes to this address, so the name cannot change its answer in between.
    return found.find((a) => !a.includes(":")) ?? found[0];
  }
  return {
    host,
    async get(path: string, x: { origin?: string; max?: number; http?: boolean } = {}): Promise<Answer> {
      const url = new URL(path, "https://" + host);
      if (url.origin !== "https://" + host) throw Error("That address is on another host.");
      const address = await turn(),
        max = x.max ?? 64_000;
      return new Promise((done, fail) => {
        const req = (x.http ? plain : secure)(
          {
            host: address,
            ...(x.http ? {} : { servername: host, ca: o.to?.ca }),
            port: x.http ? (o.to?.plainPort ?? 80) : (o.to?.port ?? 443),
            path: url.pathname + url.search,
            method: "GET",
            agent: false,
            signal: AbortSignal.any([AbortSignal.timeout(15000), ...(o.signal ? [o.signal] : [])]),
            headers: { host, "user-agent": "xenon-check", accept: "*/*", ...(x.origin ? { origin: x.origin } : {}) },
          },
          (res) => {
            const parts: Buffer[] = [];
            let size = 0;
            const tls = x.http ? undefined : (res.socket as TLSSocket);
            const protocol = tls?.getProtocol(),
              expires = tls && Date.parse(tls.getPeerCertificate().valid_to);
            const end = () =>
              done({
                status: res.statusCode!, headers: res.headers, cookies: res.headers["set-cookie"] ?? [],
                body: Buffer.concat(parts).subarray(0, max), protocol, expires,
              });
            res.on("data", (b: Buffer) => {
              parts.push(b);
              if ((size += b.length) < max) return;
              end();
              res.destroy();
            });
            res.on("end", end);
            res.on("error", fail);
          },
        );
        req.on("error", (e) => fail(o.signal?.aborted ? new Stopped("The check was stopped here.") : e));
        req.end();
      });
    },
    /** Whether the site still accepts TLS 1.0 or 1.1. Only a handshake; nothing is sent. */
    async oldTls(): Promise<boolean> {
      const address = await turn();
      return new Promise((done) => {
        const socket = connect({
          host: address, port: o.to?.port ?? 443, servername: host, rejectUnauthorized: false,
          minVersion: "TLSv1", maxVersion: "TLSv1.1", ciphers: "DEFAULT@SECLEVEL=0",
        });
        const end = (old: boolean) => (socket.destroy(), done(old));
        socket.setTimeout(10000, () => end(false));
        socket.on("secureConnect", () => end(true));
        socket.on("error", () => end(false));
      });
    },
  };
}
export type Visitor = ReturnType<typeof visitor>;
export const proofFile = "/.well-known/xenon-site.txt";
/** How the site shows that it belongs to whoever holds this token, or undefined. */
export async function owned(v: Visitor, token: string, txt: Door["txt"] = resolveTxt) {
  const wanted = "xenon-site=" + token;
  const records = await txt("_xenon." + v.host).catch(() => []);
  if (records.some((r) => r.join("") === wanted)) return "DNS";
  try {
    const a = await v.get(proofFile, { max: 1000 });
    if (a.status === 200 && a.body.toString().trim() === wanted) return "file";
  } catch (e) {
    if (e instanceof Stopped) throw e;
  }
}
/** Files that should never be public, and what shows that it is really one of them. */
const secretFiles: [string, (b: Buffer) => boolean][] = [
  ["/.git/HEAD", (b) => /^(ref: refs\/|[0-9a-f]{40}\s*$)/.test(b.toString())],
  ["/.env", (b) => env(b)],
  ["/.env.production", (b) => env(b)],
  ["/.DS_Store", (b) => b.subarray(4, 8).toString() === "Bud1"],
  ["/.svn/wc.db", (b) => b.toString("latin1").startsWith("SQLite format 3")],
  ["/phpinfo.php", (b) => b.toString().includes("<title>phpinfo()") || b.toString().includes("PHP Version")],
];
const env = (b: Buffer) => !/<(!doctype|html)/i.test(b.toString()) && /^(export )?[A-Z][A-Z0-9_]*=/m.test(b.toString());
/** Libraries that name their version in the address or the first lines of a script. */
const libraries = ["jquery", "bootstrap", "lodash", "moment", "axios", "vue", "handlebars", "dompurify", "angular"];
export function versions(text: string) {
  const found = new Map<string, string>();
  for (const name of libraries) {
    const m = new RegExp("(?:^|[^a-z])" + name + "(?:\\.js|\\.min)?(?:@|/|-| v| JavaScript Library v)(\\d+\\.\\d+\\.\\d+)(?![\\w.-]*(?:alpha|beta|rc))", "i").exec(text);
    if (m) found.set(name, m[1]);
  }
  return found;
}
const origin = "https://xenon-check.invalid";
/** Look, never touch. Every request is a GET that any visitor could make. */
/** `each` hears about every result as soon as it is known, before the whole check ends. */
export async function inspect(v: Visitor, advisories: typeof fetch = fetch, signal?: AbortSignal, each?: (r: Result) => void): Promise<Result[]> {
  // One page that breaks off says nothing about the others. Some servers hang up on purpose.
  const look = (path: string, x?: Parameters<Visitor["get"]>[1]) =>
    v.get(path, x).catch((e) => {
      if (e instanceof Stopped) throw e;
      return undefined;
    });
  const out: Result[] = [];
  const add = (check: string, ok: boolean | null, detail: string) => {
    const r = { check, ok, detail: detail.slice(0, 500) };
    out.push(r);
    each?.(r);
  };
  let home: Answer;
  try {
    home = await v.get("/", { origin, max: 1 << 20 });
  } catch (e) {
    if (e instanceof Stopped) throw e;
    const { code = "", message } = e as Error & { code?: string };
    const cert = /CERT|SELF_SIGNED|UNABLE_TO|ALTNAME/.test(code);
    add(cert ? "Certificate" : "Connection", cert ? false : null, cert ? "Browsers do not trust the certificate: " + code : "The site did not answer: " + (code || message));
    return out;
  }
  const days = Math.floor((home.expires! - Date.now()) / 86400000);
  add("Certificate", days >= 14, "Trusted, and valid for " + days + " more days.");
  const old = await v.oldTls();
  add("TLS version", !old, old ? "The site still accepts TLS 1.0 or 1.1." : "Uses " + home.protocol + ". No older version than TLS 1.2 was accepted.");
  try {
    const a = await v.get("/", { http: true, max: 1000 });
    const to = a.headers.location ?? "";
    const ok = a.status >= 300 && a.status < 400 && to.startsWith("https://");
    add("HTTP redirect", ok, ok ? "Plain HTTP leads to HTTPS." : "Plain HTTP answers " + a.status + " instead of leading to HTTPS.");
  } catch (e) {
    if (e instanceof Stopped) throw e;
    add("HTTP redirect", true, "Nothing answers over plain HTTP.");
  }
  const cors = home.headers["access-control-allow-origin"],
    withCookies = home.headers["access-control-allow-credentials"] === "true";
  add("CORS", cors !== origin, cors === origin ? "The home page lets any other site read it" + (withCookies ? ", with the visitor's cookies." : ".") : "The home page does not open itself to an unknown site.");
  for (let hops = 0; home.status >= 300 && home.status < 400; hops++) {
    const given = home.headers.location ?? "";
    const to = URL.canParse(given, "https://" + v.host) ? new URL(given, "https://" + v.host) : undefined;
    if (!to || hops === 3) {
      add("Home page", null, "Its redirects lead nowhere, so its headers were not judged.");
      return out;
    }
    if (to.origin !== "https://" + v.host) {
      add("Home page", null, "It leads to another host, which is not checked. Add that host if it is yours.");
      return out;
    }
    const cookies = home.cookies;
    const next = await look(to.pathname + to.search, { max: 1 << 20 });
    if (!next) {
      add("Home page", null, "The page it redirects to did not answer.");
      return out;
    }
    home = next;
    home.cookies.push(...cookies);
  }
  const h = (name: string) => String(home.headers[name] ?? "");
  const csp = h("content-security-policy");
  const age = Number(/max-age=(\d+)/i.exec(h("strict-transport-security"))?.[1] ?? 0);
  add("Strict-Transport-Security", age >= 15552000, age ? "max-age is " + age + " seconds. Half a year or more is wanted." : "Missing.");
  add("Content-Security-Policy", !!csp, csp ? "Present. Its rules were not judged." : "Missing.");
  add("X-Content-Type-Options", h("x-content-type-options").toLowerCase() === "nosniff", h("x-content-type-options") ? "Present." : "Missing.");
  const framed = /frame-ancestors/i.test(csp) || /^(deny|sameorigin)$/i.test(h("x-frame-options"));
  add("Framing", framed, framed ? "Other sites cannot put this page in a frame, or only chosen ones." : "Any site can put this page in a frame.");
  add("Referrer-Policy", !!h("referrer-policy"), h("referrer-policy") ? "Present." : "Missing. Browsers then use their own default.");
  const weak = home.cookies.flatMap((c) => {
    const lacks = ["Secure", "HttpOnly", "SameSite"].filter((w) => !new RegExp(";\\s*" + w + "(\\s*(=|;)|\\s*$)", "i").test(c));
    return lacks.length ? [(/^\s*([\w.-]{1,60})=/.exec(c)?.[1] ?? "A cookie with an unusual name") + " lacks " + lacks.join(", ")] : [];
  });
  add("Cookies", !weak.length, weak.length ? weak.join("; ") : home.cookies.length ? "Every cookie on the home page is protected." : "The home page sets no cookies.");
  const exposed: string[] = [],
    silent: string[] = [];
  for (const [path, real] of secretFiles) {
    const a = await look(path, { max: 4000 });
    if (!a) silent.push(path);
    else if (a.status === 200 && real(a.body)) exposed.push(path);
  }
  add("Exposed files", !exposed.length, exposed.length ? "Anyone can read " + exposed.join(", ") + ". Treat what is in there as leaked." :  "None of the " + (secretFiles.length - silent.length) + " usual ones that answered are public." + (silent.length ? " No answer for " + silent.join(", ") + "." : ""));
  // Bounded, so that a hostile page cannot keep this busy.
  const html = home.body.subarray(0, 256_000).toString();
  const scripts = [...html.matchAll(/<script\b[^>]{0,1000}?\ssrc=["']?([^"'\s>]{1,2000})/gi)].flatMap((m) => (URL.canParse(m[1], "https://" + v.host) ? [new URL(m[1], "https://" + v.host)] : []));
  const used = new Map<string, string>(),
    maps: string[] = [];
  for (const url of scripts) for (const [name, version] of versions(url.href)) used.set(name, version);
  const mine = scripts.filter((u) => u.origin === "https://" + v.host).slice(0, 5);
  for (const url of mine) {
    const a = await look(url.pathname + url.search, { max: 5 << 20 });
    if (a?.status !== 200) continue;
    const code = a.body.toString();
    for (const [name, version] of versions(code.slice(0, 2000))) used.set(name, version);
    const named = String(a.headers.sourcemap ?? /\/\/[#@] ?sourceMappingURL=(\S+)\s*$/.exec(code.slice(-2000))?.[1] ?? "");
    if (named.startsWith("data:")) {
      maps.push(url.pathname);
      continue;
    }
    const map = new URL(named && URL.canParse(named, url) ? named : url.pathname + ".map", url);
    if (map.origin !== url.origin) continue;
    const m = await look(map.pathname + map.search, { max: 2000 });
    if (m?.status === 200 && /^\s*(\)\]\}'[^\n]*\n)?\s*\{/.test(m.body.toString()) && /"(version|mappings|sources)"\s*:/.test(m.body.toString())) maps.push(map.pathname);
  }
  add("Source maps", !maps.length, maps.length ? "Anyone can read the original source through " + maps.join(", ") : "None were found for the " + mine.length + " scripts looked at.");
  const bad: string[] = [],
    unknown: string[] = [];
  for (const [name, version] of used) {
    try {
      // Only the name and version of a public library leave this machine.
      const res = await advisories("https://api.osv.dev/v1/query", {
        method: "POST", redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version, package: { name, ecosystem: "npm" } }),
      });
      if (!res.ok) throw Error();
      const { vulns = [] } = (await res.json()) as { vulns?: { id: string }[] };
      if (vulns.length) bad.push(name + " " + version + " (" + vulns.slice(0, 3).map((x) => String(x.id).slice(0, 40)).join(", ") + ")");
    } catch {
      unknown.push(name + " " + version);
    }
  }
  add(
    "Known-vulnerable libraries",
    bad.length ? false : unknown.length || !used.size ? null : true,
    bad.length ? "Has known advisories: " + bad.join("; ") : unknown.length ? "Could not look up " + unknown.join(", ") + "." : used.size ? [...used].map((u) => u.join(" ")).join(", ") + " has no known advisory." : "No library names its version here, so nothing could be looked up.",
  );
  const banner = [h("server"), h("x-powered-by")].filter((b) => /\d+\.\d+/.test(b));
  add("Version banners", !banner.length, banner.length ? "The site tells everyone which software it runs: " + banner.join(", ").slice(0, 200) : "No software version in the headers.");
  return out;
}
