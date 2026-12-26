import { z } from "zod";
import { covers, ports as opened, web, type Charter, type Intensity } from "./charter.ts";
import { clip, entry, type Entry } from "../reports/sarif.ts";
import { redact } from "../reports/index.ts";
import { exec } from "./exec.ts";
import { held, keep, have as stashed, type Stash } from "./stash.ts";
import { pull, type Command, type Network, type Sandbox } from "./sandbox.ts";
import { leaks, places, telling } from "./words.ts";
import type { Tool } from "../providers/types.ts";
/**
 * The belt. Each tool takes typed input, and Xenon writes its command line from that: a model
 * never hands one over. Every tool works only through the engagement's proxy, so the network's
 * rules hold whatever a tool would do by itself. What a tool prints is read here too, so what it
 * found reaches the report even when the model stops halfway.
 */
export type Ask = {
  box: Sandbox;
  net: Network;
  charter: Charter;
  home: string;
  /** This call's own name inside the workspace. */
  id: string;
  /** Milliseconds left to the engagement. */
  left: number;
};
export type Found = { found: Entry[]; said: unknown; /** What is kept as evidence, when it is not all the tool printed. */ kept?: string };
/** What the session sees of a tool. `input` decides what `build` is given. */
export type Belt = {
  say: Tool;
  /** The lowest intensity that may run it. */
  least: Intensity;
  /** The longest one call may take. */
  minutes: number;
  /** What this machine needs before the tool can run: its images, and a file from the stash. */
  needs?: { images?: readonly string[]; file?: Stash };
  /** Exit codes that mean it did its work. Zero always does. */
  ok?: readonly number[];
  input: z.ZodTypeAny;
  ready?: (box: Sandbox, c: Charter, home: string) => Promise<void>;
  build: (a: any, x: Ask) => Promise<Command>;
  /** A command without network whose output is what the tool wrote to a file. */
  take?: (a: any, x: Ask) => string[];
  read: (out: string, file: string, x: Ask, a: any) => Found;
};
/** The type a tool is written with. */
type Worn<I> = Omit<Belt, "input" | "build" | "take"> & {
  input: z.ZodType<I>;
  build: (a: I, x: Ask) => Promise<Command>;
  take?: (a: I, x: Ask) => string[];
  read: (out: string, file: string, x: Ask, a: I) => Found;
};
/** Pinned, so a test today and one next month use the same program. */
export const images = {
  httpx: "projectdiscovery/httpx@sha256:2dece1996bc88c191c0ec179c9fb4c8d04e3df5abb69584ee13a907ff0200360",
  katana: "projectdiscovery/katana@sha256:5ef26e3fe506130acd818f098e63c4b295b399af501df29a9509d5c872b5e456",
  nuclei: "projectdiscovery/nuclei@sha256:582d5546902e67052097cb2d07296c642d50a1afc5e44623cb038845df9a32eb",
  dalfox: "ghcr.io/hahwul/dalfox@sha256:d96c50f558c4162eb03d37cec226b4edb5765680f01a3a086ada140485702100",
  python: "library/python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f",
} as const;
const one = z.string().trim().min(1).max(2000);
const address = one.refine((s) => !/\s/.test(s), "An address has no spaces in it.");
const threads = (c: Charter) => Math.max(1, Math.min(c.rps, 20));
/** Says in every request who is asking, so the target's log tells its owner what happened. */
const agent = (c: Charter) => "User-Agent: xenon-engagement/" + c.name;
const bare = (c: Charter) => agent(c).slice(12);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lines = (out: string): any[] =>
  out.split("\n").flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
const json = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
};
/** The place a finding names, without what was asked of it. */
const where = (u: unknown) => {
  const s = String(u ?? "");
  const cut = s.search(/[?#]/);
  return clip(cut < 0 ? s : s.slice(0, cut), 160);
};
/**
 * An address a tool may be pointed at. Its host has to be among the charter's targets, its port
 * one the intensity opens, and no path one the charter excluded.
 */
export function place(c: Charter, given: string): URL {
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(given) ? given : "http://" + given);
  } catch {
    throw Error("That is not an address.");
  }
  if (u.username || u.password) throw Error("Give an address without a password in it.");
  if (!covers(c.targets, u.hostname)) throw Error(clip(u.hostname, 80) + " is not among the targets of this engagement.");
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  if (!opened[c.intensity].includes(port)) throw Error("Port " + port + " is not open at the intensity of this engagement.");
  const paths = [u.pathname];
  try {
    paths.push(decodeURIComponent(u.pathname));
  } catch {
    // Left as it is.
  }
  if (c.excludedPaths.some((x) => paths.some((p) => p === x || p.startsWith(x.endsWith("/") ? x : x + "/"))))
    throw Error("That path is excluded from this engagement.");
  return u;
}
/** Whether an address that answered is one worth a finding. A site that answers any path with its page is a site, not a leak. */
export function exposed(url: string, status: number, type = ""): Entry | undefined {
  if (![200, 203, 206].includes(status)) return;
  const path = new URL(url).pathname, hit = telling.find((t) => t.on.test(path));
  if (!hit || (!hit.page && /text\/html/i.test(type))) return;
  return entry("exposed-" + hit.id, hit.why + " Asked for " + path + ", it answered " + status + ".", where(url), hit.level);
}
/** A stashed file goes into the workspace and is unpacked there, never on this machine. */
async function unpack(box: Sandbox, name: Stash, home: string, command: string) {
  await box.write("belt/" + name + ".tar.gz", held(name, home));
  const r = await box.run({ command: ["sh", "-c", command] });
  if (r.code) throw Error(name + " could not be unpacked in the sandbox (exit " + r.code + ").");
}
/**
 * An image is here or the tool does not run. `xenon runner belt --get` brings them beforehand: a
 * download in the middle of an engagement could not be called off, and would not be checked for.
 */
const hereAlready = async (image: string) => {
  if (!(await here(image))) throw Error("The image " + image.split("@")[0].split("/").pop() + " is not on this machine. Run: xenon runner belt --get");
};
/** Everything an address is made of before its path: what a scan is pointed at. */
const origin = (u: URL) => u.origin + "/";

/** What usually runs on a port. */
const service: Record<number, string> = {
  21: "FTP", 22: "SSH", 23: "Telnet", 25: "SMTP", 53: "DNS", 80: "HTTP", 110: "POP3", 135: "RPC", 139: "NetBIOS", 143: "IMAP",
  443: "HTTPS", 445: "SMB", 587: "SMTP", 993: "IMAPS", 995: "POP3S", 1433: "MSSQL", 1521: "Oracle", 2375: "Docker API", 2379: "etcd",
  3000: "HTTP", 3306: "MySQL", 3389: "Remote Desktop", 5000: "HTTP", 5432: "PostgreSQL", 5672: "AMQP", 5900: "VNC", 6379: "Redis",
  8000: "HTTP", 8008: "HTTP", 8080: "HTTP", 8081: "HTTP", 8443: "HTTPS", 8888: "HTTP", 9000: "HTTP", 9092: "Kafka", 9200: "Elasticsearch",
  10250: "Kubelet", 11211: "Memcached", 27017: "MongoDB",
};
/** Ports meant for a private network. Open to the internet, each is worth a word. */
const inner = new Set([21, 23, 25, 110, 135, 139, 445, 1433, 1521, 2375, 2379, 3306, 3389, 5432, 5900, 6379, 9200, 10250, 11211, 27017]);
/**
 * A connect scan that can only go through the proxy: it asks the proxy for a tunnel and reads its
 * answer. Nothing is ever sent through one, and nothing is dialled by any other way.
 */
const connect = `
const http = require("node:http"), fs = require("node:fs");
const [proxy, input, rate] = process.argv.slice(1);
const at = new URL(proxy), { targets, ports } = JSON.parse(fs.readFileSync(input, "utf8")), rps = Number(rate);
const jobs = targets.flatMap((host) => ports.map((port) => [host, port]));
let next = 0;
const window = [];
const pace = async () => {
  for (;;) {
    const now = Date.now();
    while (window.length && now - window[0] >= 1000) window.shift();
    if (window.length < rps) return window.push(now);
    await new Promise((done) => setTimeout(done, window[0] + 1010 - now));
  }
};
const ask = (host, port) =>
  new Promise((done) => {
    const t0 = Date.now();
    const q = http.request({
      host: at.hostname, port: Number(at.port || 80), method: "CONNECT", path: host + ":" + port,
      headers: { host: host + ":" + port }, agent: false,
    });
    let settled = false;
    const end = (state) => {
      if (settled) return;
      settled = true;
      q.destroy();
      done({ host, port, state, ms: Date.now() - t0 });
    };
    // The proxy answers 200 for an open port, 502 for a closed one and 403 for one out of scope.
    // Node reports every answer to CONNECT as a connection, so the code decides.
    q.setTimeout(8000, () => end("no answer"));
    // A tunnel it lets go of can still fail after that; nothing of it is an error of the scan.
    q.on("connect", (res, socket) => { socket.on("error", () => {}); socket.destroy(); res.on("error", () => {}); end(res.statusCode === 200 ? "open" : res.statusCode === 502 ? "closed" : "refused"); });
    q.on("response", (res) => { res.on("error", () => {}); res.resume(); end(res.statusCode === 502 ? "closed" : "refused"); });
    q.on("error", () => end("no answer"));
    q.end();
  });
let open = 0, unanswered = 0, refused = 0;
(async () => {
  const worker = async () => {
    while (next < jobs.length) {
      await pace();
      const r = await ask(...jobs[next++]);
      if (r.state === "open") open++;
      else if (r.state === "no answer") unanswered++;
      else if (r.state === "refused") refused++;
      if (r.state !== "closed") process.stdout.write(JSON.stringify(r) + "\\n");
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs.length, Math.max(8, rps * 2)) }, worker));
  process.stdout.write(JSON.stringify({ done: jobs.length, total: jobs.length, open, unanswered, refused }) + "\\n");
})().catch((e) => {
  // However it ended, the last line says how far it got, so a whole scan is told from a cut one.
  process.stdout.write(JSON.stringify({ done: next, total: jobs.length, open, unanswered, refused, trouble: String((e && e.message) || e).slice(0, 200) }) + "\\n");
  process.exit(1);
});
`;
const every = (cidr: string) => {
  const [net, bits] = cidr.split("/");
  const base = net.split(".").reduce((n, o) => n * 256 + Number(o), 0), size = 2 ** (32 - Number(bits));
  return Array.from({ length: size }, (_, i) => [(base + i) >>> 24, ((base + i) >>> 16) & 255, ((base + i) >>> 8) & 255, (base + i) & 255].join("."));
};
const scanInput = z.strictObject({
  targets: z.array(address.min(4).max(253)).min(1).max(20),
  /** `web`: the ports a server answers on. `all`: every port the intensity opens, which takes far longer. */
  ports: z.enum(["web", "all"]).default("all"),
});
const port_scan: Worn<z.infer<typeof scanInput>> = {
  say: {
    name: "port_scan",
    description:
      "Ask which ports answer on hosts of the charter. It says which are open and what usually runs there, and nothing is sent through them. Start with ports `web`, which takes seconds; `all` asks every port the engagement opens, which takes minutes per host. A range of addresses takes far longer than one host.",
    parameters: {
      type: "object",
      properties: {
        targets: { type: "array", items: { type: "string" }, description: "Up to 20 host names, IPv4 addresses or ranges, each among the charter's targets." },
        ports: { type: "string", enum: ["web", "all"], description: "web: the ports a server answers on. all: every port the engagement opens." },
      },
      required: ["targets"],
    },
  },
  least: "passive",
  minutes: 25,
  input: scanInput,
  async build({ targets, ports: wanted }, x) {
    const c = x.charter;
    const hosts = targets.flatMap((t) => {
      // A range is taken as the charter wrote it; a name or an address has to be covered by it.
      if (t.includes("/")) {
        if (!c.targets.some((o) => o.kind === "cidr" && o.cidr === t)) throw Error("That range is not among the targets of this engagement.");
        return every(t);
      }
      if (!covers(c.targets, t)) throw Error("That host is not among the targets of this engagement.");
      return [t];
    });
    // Half of what the time and rate allow, since a port that never answers holds a request for seconds.
    const budget = c.rps * Math.max(60, (x.left - 60000) / 1000) * 0.5;
    let list = wanted === "web" ? web : opened[c.intensity];
    const cut = hosts.length * list.length > budget;
    if (cut) list = web;
    if (hosts.length * list.length > budget) throw Error(hosts.length + " hosts are too many to scan in the time left. Scan fewer at a time.");
    await x.box.write("in/" + x.id + ".json", JSON.stringify({ targets: hosts, ports: list }));
    return { command: ["node", "-e", connect, x.net.proxy, "in/" + x.id + ".json", String(c.rps)], report: true };
  },
  read(out) {
    const rows = lines(out);
    const open = rows.filter((r) => r.state === "open") as { host: string; port: number }[];
    const end = rows.find((r) => r.done) as { done: number; total?: number; unanswered: number; refused: number; trouble?: string } | undefined;
    const hosts = [...new Set(open.map((r) => r.host))].map((host) => ({
      host,
      ports: open
        .filter((r) => r.host === host)
        .map((r) => r.port)
        .sort((a, b) => a - b)
        .map((port) => (service[port] ? port + " (" + service[port] + ")" : String(port))),
    }));
    const found = open.flatMap((r) =>
      inner.has(r.port)
        ? entry("port-open-" + r.port, (service[r.port] ?? "Port " + r.port) + " answers on " + r.host + ". It is meant for a private network, not the internet.", "tcp://" + r.host + ":" + r.port, "warning") ?? []
        : [],
    );
    return {
      found,
      said: { hosts, scanned: end?.done, ...(end?.unanswered ? { noAnswer: end.unanswered } : {}), ...(end?.refused ? { refusedByScope: end.refused } : {}), ...(!end || (end.total && end.done < end.total)
          ? { stopped: "It was stopped before every port was asked: " + (end?.done ?? 0) + " of " + (end?.total ?? "its") + (end?.trouble ? ". " + clip(end.trouble, 160) : "") + "." }
          : {}) },
    };
  },
};
const probeInput = z.strictObject({ urls: z.array(address.min(4).max(2000)).min(1).max(50) });
const http_probe: Worn<z.infer<typeof probeInput>> = {
  say: {
    name: "http_probe",
    description:
      "Ask up to 50 web addresses once each: what answers, with which status, title, server, software, redirect target and response headers. It flags missing security headers, a server that names its version and cookies without protection. It changes nothing.",
    parameters: {
      type: "object",
      properties: {
        urls: { type: "array", items: { type: "string" }, description: "Addresses like shop.example.com, shop.example.com:8443 or https://shop.example.com/. Without a scheme, both http and https are tried." },
      },
      required: ["urls"],
    },
  },
  least: "passive",
  minutes: 5,
  needs: { images: [images.httpx] },
  input: probeInput,
  ready: async () => hereAlready(images.httpx),
  async build({ urls }, x) {
    const c = x.charter;
    const list = [
      ...new Set(
        urls.flatMap((given) => {
          const said = /^https?:\/\//i.test(given), u = place(c, given), port = u.port ? ":" + u.port : "";
          // Without a scheme both are tried, where the intensity opens the port.
          return (said ? [u.protocol] : ["http:", "https:"])
            .map((s) => s + "//" + u.hostname + port + "/")
            .filter((at) => opened[c.intensity].includes(Number(new URL(at).port || (at.startsWith("https:") ? 443 : 80))));
        }),
      ),
    ];
    if (!list.length) throw Error("None of those addresses is on a port that is open at the intensity of this engagement.");
    await x.box.write("in/" + x.id + ".txt", list.join("\n") + "\n");
    return {
      image: images.httpx,
      command: [
        "httpx", "-l", "in/" + x.id + ".txt", "-json", "-irh", "-sc", "-cl", "-title", "-server", "-td", "-location", "-cdn", "-probe",
        "-duc", "-nc", "-silent", "-no-stdin", "-nfs", "-retries", "1", "-timeout", "10", "-maxr", "3",
        "-rl", String(c.rps), "-t", String(threads(c)), "-H", agent(c),
      ],
      report: true,
    };
  },
  read(out) {
    type Row = {
      url: string;
      status_code: number;
      failed?: boolean;
      title?: string;
      webserver?: string;
      tech?: string[];
      cdn_name?: string;
      header?: Record<string, unknown>;
    };
    const found: Entry[] = [], seen = new Set<string>();
    // httpx writes header names with underscores.
    const answers = (lines(out) as Row[]).map((r) => {
      const h = Object.fromEntries(Object.entries(r.header ?? {}).map(([k, v]) => [k.replace(/_/g, "-").toLowerCase(), String(v)]));
      const at = r.url, https = at.startsWith("https:"), ok = !r.failed && r.status_code < 500;
      const add = (id: string, level: "error" | "warning" | "note", text: string) => {
        const e = entry(id, text, where(at), level);
        if (e) found.push(e);
      };
      if (ok && !seen.has(at)) {
        seen.add(at);
        const power = h["x-powered-by"];
        if (/\d+\.\d+/.test(h.server ?? "") || power)
          add("http-server-version", "note", "The server says what it runs: " + [h.server, power ? "X-Powered-By: " + power : ""].filter(Boolean).map((s) => clip(s, 60)).join(", ") + ". A version helps an attacker pick a known weakness.");
        if (https && !h["strict-transport-security"]) add("http-no-hsts", "warning", "No Strict-Transport-Security header on an HTTPS address. A browser may still try HTTP first.");
        if (r.status_code === 200) {
          if (!h["x-frame-options"] && !/frame-ancestors/i.test(h["content-security-policy"] ?? ""))
            add("http-framing-open", "warning", "The page can be shown inside another site: no X-Frame-Options and no frame-ancestors.");
          if (!h["x-content-type-options"]) add("http-no-nosniff", "note", "No X-Content-Type-Options header.");
        }
        // What a cookie is set to is no evidence to keep; its flags are.
        for (const cookie of (h["set-cookie"] ?? "").split(/,(?=\s*[^;,\s=]+=[^;]*)/).filter(Boolean)) {
          const name = clip(cookie.split("=")[0], 60);
          if (https && !/;\s*secure\b/i.test(cookie)) add("http-cookie-no-secure", "warning", "A cookie is set without Secure on an HTTPS address: " + name + ".");
          if (!/;\s*httponly\b/i.test(cookie)) add("http-cookie-no-httponly", "note", "A cookie is set without HttpOnly, so a script on the page can read it: " + name + ".");
        }
      }
      return {
        url: at,
        status: r.status_code,
        ...(r.failed ? { failed: true } : {}),
        title: r.title,
        server: r.webserver,
        tech: r.tech,
        cdn: r.cdn_name,
        headers: Object.fromEntries(
          ["server", "x-powered-by", "strict-transport-security", "content-security-policy", "x-frame-options", "x-content-type-options", "www-authenticate", "location", "allow"]
            .filter((k) => h[k])
            .map((k) => [k, clip(h[k], 160)]),
        ),
      };
    });
    return { found, said: { answers } };
  },
};
const crawlInput = z.strictObject({
  url: address,
  depth: z.number().int().min(1).max(3).default(2),
  pages: z.number().int().min(1).max(500).default(150),
});
const crawl: Worn<z.infer<typeof crawlInput>> = {
  say: {
    name: "crawl",
    description:
      "Follow the links from one page, asking for what a browser would ask for and never filling in a form. It lists the pages and files found, with the forms and parameters on them, and flags a public file that should not be public. Other hosts are not followed.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Where to start." },
        depth: { type: "integer", description: "How many links away to follow, 1 to 3." },
        pages: { type: "integer", description: "At most how many pages to ask for, up to 500." },
      },
      required: ["url"],
    },
  },
  least: "passive",
  minutes: 15,
  needs: { images: [images.katana] },
  input: crawlInput,
  ready: async () => hereAlready(images.katana),
  async build({ url, depth, pages }, x) {
    const c = x.charter, u = place(c, url);
    u.hash = "";
    return {
      image: images.katana,
      command: [
        "katana", "-u", u.href, "-d", String(depth), "-jsonl", "-or", "-nc", "-duc",
        "-rl", String(c.rps), "-c", String(threads(c)), "-timeout", "10", "-retry", "1", "-proxy", x.net.proxy,
        "-kf", "all", "-mdp", String(pages), "-mrs", "200000", "-ct", Math.max(1, Math.min(15, Math.floor((x.left - 30000) / 60000))) + "m",
        "-H", agent(c), "-fs", "fqdn",
        ...c.excludedPaths.flatMap((p) => ["-cos", "^https?://[^/]+" + escape(p) + "([/?#].*)?$"]),
      ],
      report: true,
    };
  },
  read(out) {
    const rows = lines(out).filter((r) => r.request?.endpoint && r.response);
    const found: Entry[] = [], seen = new Set<string>(), pages: object[] = [], forms: object[] = [];
    const parameters = new Map<string, Set<string>>();
    for (const r of rows) {
      const at = String(r.request.endpoint), status = Number(r.response.status_code), type = String(r.response.headers?.["Content-Type"] ?? "");
      const body = String(r.response.body ?? ""), fresh = !seen.has(at);
      seen.add(at);
      if (fresh) {
        const e = exposed(at, status, type);
        if (e) found.push(e);
        const u = new URL(at);
        if (!parameters.has(u.pathname)) parameters.set(u.pathname, new Set());
        for (const [k] of u.searchParams) parameters.get(u.pathname)!.add(k);
      }
      // The pages themselves are not kept; what a person could type into them is.
      if (body && /text\/html/i.test(type))
        for (const m of body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
          const action = /action\s*=\s*["']?([^"'\s>]*)/i.exec(m[1])?.[1] ?? "";
          const fields = [...new Set([...m[2].matchAll(/<(?:input|select|textarea)\b[^>]*\bname\s*=\s*["']?([\w\[\].-]+)/gi)].map((f) => f[1]))];
          if (fields.length)
            forms.push({ page: where(at), action: clip(action, 120) || where(at), method: (/\bmethod\s*=\s*["']?(\w+)/i.exec(m[1])?.[1] ?? "GET").toUpperCase(), fields });
        }
      if (fresh && !/\.(css|js|mjs|png|jpe?g|gif|svg|ico|woff2?|ttf|map|mp4|webm|pdf)(\?|$)/i.test(at))
        pages.push({ url: clip(at, 300), status, ...(type ? { type: clip(type.split(";")[0], 40) } : {}), ...(r.request.tag && r.request.tag !== "root" ? { from: r.request.tag } : {}) });
    }
    return {
      found,
      said: {
        pages: pages.slice(0, 400),
        more: Math.max(0, pages.length - 400),
        forms: forms.slice(0, 60),
        parameters: [...parameters].filter(([, names]) => names.size).slice(0, 100).map(([path, names]) => ({ path, names: [...names] })),
        flagged: found.map((f) => f.message.text),
      },
      kept: lines(out).map((r) => JSON.stringify({ request: r.request, response: r.response && { status_code: r.response.status_code, headers: r.response.headers, content_length: r.response.content_length } })).join("\n"),
    };
  },
};
const templatesDir = "/work/belt/templates";
const root = templatesDir + "/http";
/** What no engagement runs, at any intensity: it floods, guesses, sprays at other services, or asks a third party to witness. */
const never = "dos,flood,local,fuzz,bruteforce,txt-service,credential-stuffing,token-spray,oast,headless,file,file-upload,fileupload,code,authenticated";
/** What only an intrusive engagement runs: payloads that may run on the target, default-password logins, and waits that load it. */
const heavy = "intrusive,default-login,default-logins,time-based-sqli";
/**
 * What no engagement runs either, whatever it was told: a template that says it crashes, panics or
 * exhausts a target, or that changes what the target keeps. Upstream tags six templates `dos`; its
 * own words name eighty, so the words are looked for. One that only reads a version stays.
 */
const crashing = "active crash|crash(es|ed|ing)?|denial.of.service|out.of.memory|memory.exhaust|resource.exhaust|\\boom\\b|panics? the";
const passive = "^[[:space:]]+tags:.*[[:space:],]passive([[:space:],]|$)";
const changing = "^[[:space:]]+method: (PUT|DELETE|PATCH)";
/**
 * The template folders of each pass. An engagement has a rate and a time, so the scanner is
 * pointed at one kind of weakness at a time, the most telling kinds first.
 */
const passes: Record<"exposures" | "misconfiguration" | "panels" | "takeovers" | "software" | "all", string[]> = {
  // Files and pages that should not be public, and weaknesses any site can have.
  exposures: ["exposures", "vulnerabilities/generic"],
  misconfiguration: ["misconfiguration"],
  // Panels that should not face the internet and, at intrusive, their default passwords.
  panels: ["exposed-panels", "default-logins"],
  takeovers: ["takeovers"],
  // Weaknesses of software the probe recognised, picked by tag.
  software: ["cves", "vulnerabilities", "technologies", "miscellaneous"],
  all: [],
};
/** Folders of templates that have no place in an engagement of Xenon's. */
const folders = ["fuzzing", "osint", "javascript", "honeypot", "global-matchers", "credential-stuffing", "token-spray", "iot", "cnvd"];
/**
 * Templates upstream keeps out of a default scan because their matches are weak. Upstream finds them by
 * their place in a templates directory of its own, and an engagement has none: its templates are unpacked
 * in the sandbox and pointed at. So they are left out here by hand, with every other exclusion, and a test
 * keeps this the same as upstream's list, for every folder a pass runs.
 */
const weak = [
  "cves/2019/CVE-2019-14696.yaml",
  "cves/2021/CVE-2021-28164.yaml",
  "miscellaneous/crypto-address-detect.yaml",
  "vulnerabilities/wp-functions-php-disclosure.yaml",
];
/** Findings that only say what a site is, which the probe tool tells in a line. */
const noise = new Set(["tech-detect", "http-missing-headers", "waf-detect", "networking", "http-trace", "ip-api", "whois", "detect-charset"]);
/**
 * A name of software as the scanner's tags are written: lower case, without the version that follows
 * a colon, and with nothing but letters, digits, dots and dashes. The probe reports "PHP:7.4.3".
 */
export const softwareTag = (s: string) => s.trim().toLowerCase().split(":")[0].replace(/[^a-z0-9.-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const vulnInput = z.strictObject({
  target: address,
  severities: z.array(z.enum(["unknown", "low", "medium", "high", "critical"])).min(1).max(5).default(["unknown", "low", "medium", "high", "critical"]),
  pass: z.enum(["exposures", "misconfiguration", "panels", "takeovers", "software", "all"]).default("exposures"),
  /** Names of software as the probe reported them, for the `software` pass. */
  software: z
    .array(z.string().transform(softwareTag).pipe(z.string().regex(/^[a-z0-9][a-z0-9.-]{0,40}$/)))
    .max(12)
    .default([]),
});
const vuln_scan: Worn<z.infer<typeof vulnInput>> = {
  say: {
    name: "vuln_scan",
    description:
      "Check one web address against known weaknesses by template, one kind at a time, since each pass sends hundreds or thousands of requests and takes minutes. `exposures`: files and pages that should not be public. `panels`: administrative panels, and at intrusive their default passwords. `takeovers`. `misconfiguration`. `software`: the weaknesses of software the probe recognised, so give its names. `all` runs everything, which at a low rate can take an hour. Run a pass once per address.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "One address, like https://shop.example.com/. A path is not kept." },
        severities: { type: "array", items: { type: "string", enum: ["unknown", "low", "medium", "high", "critical"] }, description: "Which severities to report. All but info, unless you say otherwise." },
        pass: { type: "string", enum: ["exposures", "panels", "takeovers", "misconfiguration", "software", "all"] },
        software: { type: "array", items: { type: "string" }, description: "For the software pass: the names the probe reported, like wordpress or nginx." },
      },
      required: ["target", "pass"],
    },
  },
  least: "standard",
  minutes: 40,
  needs: { images: [images.nuclei], file: "templates" },
  input: vulnInput,
  ready: async (box, _c, home) => {
    await unpack(box, "templates", home, "mkdir -p belt/templates && tar -xzf belt/templates.tar.gz -C belt/templates --strip-components=1 --wildcards 'nuclei-templates-10.5.4/http' 'nuclei-templates-10.5.4/.nuclei-ignore'");
    await hereAlready(images.nuclei);
  },
  async build({ target, severities, pass, software }, x) {
    const c = x.charter, at = origin(place(c, target)), full = c.intensity === "intrusive";
    if (pass === "software" && !software.length) throw Error("The software pass needs the names the probe reported. Run http_probe first.");
    const within = passes[pass].filter((d) => full || d !== "default-logins");
    const dirs = within.map((d) => root + "/" + d);
    // Templates that would ask for an excluded path are left out whole: a template cannot be told to skip one.
    const banned = c.excludedPaths.length
      ? await x.box.run({ command: ["grep", "-rlF", ...c.excludedPaths.flatMap((p) => ["-e", p]), "--", root] })
      : undefined;
    // At standard nothing may change the target, so a template that says it is not safe is left out too.
    const unsafe = full ? undefined : await x.box.run({ command: ["grep", "-rlE", "^[[:space:]]+unsafe: true", "--", root] });
    // What would crash the target or change what it keeps is left out at every intensity.
    const over = pass === "all" ? [root] : dirs;
    const [words, versions, writes] = await Promise.all([
      x.box.run({ command: ["grep", "-rlEi", crashing, "--", ...over] }),
      x.box.run({ command: ["grep", "-rlE", passive, "--", ...over] }),
      x.box.run({ command: ["grep", "-rlE", changing, "--", ...over] }),
    ]);
    for (const r of [banned, unsafe, words, versions, writes]) if (r && r.code > 1) throw Error("The templates are not in the sandbox as they should be.");
    const kept = (r: { code: number; output: string }) => new Set(r.code === 0 ? r.output.trim().split("\n").filter(Boolean) : []);
    const onlyReads = kept(versions);
    // Everything outside the pass is left out, as are the folders that never run and upstream's weak matches.
    const outside = pass === "all" ? folders : [...folders, ...Object.values(passes).flat().filter((d) => !within.includes(d))];
    const skip = [
      ...[...new Set([...outside, ...weak])].map((p) => root + "/" + p),
      ...(banned?.code === 0 ? banned.output.trim().split("\n").filter(Boolean) : []),
      ...(unsafe?.code === 0 ? unsafe.output.trim().split("\n").filter(Boolean) : []),
      ...[...kept(words)].filter((f) => !onlyReads.has(f)).sort(),
      ...kept(writes),
    ];
    await x.box.write("in/" + x.id + ".txt", skip.join("\n") + "\n");
    return {
      image: images.nuclei,
      command: [
        "nuclei", "-u", at, ...(dirs.length ? ["-t", dirs.join(",")] : ["-t", root]), "-et", "in/" + x.id + ".txt",
        ...(pass === "software" ? ["-tags", software.join(",")] : []),
        "-s", severities.join(","), "-etags", [never, ...(full ? [] : heavy.split(","))].join(","),
        // Printed as it is found, so what was found is there when the time runs out.
        // Its own count of what it asked and what failed comes last, in one line: a pass whose requests
        // mostly failed checked little, and that must not read as a clean bill of health.
        // Not silent: silent would also hide the count of its own requests. What it logs goes to the error stream, which is not kept.
        // And no check for a newer scanner, templates or ignore list: on a start it would fetch those.
        "-jsonl", "-nc", "-ni", "-duc", "-no-stdin", "-stats", "-si", "10",
        "-rl", String(c.rps), "-c", String(Math.max(1, Math.min(c.rps, 10))), "-bs", "1",
        "-timeout", "10", "-retries", "1", "-mt", Math.max(1, Math.floor((x.left - 20000) / 60000)) + "m", "-proxy", x.net.proxy, "-H", agent(c),
      ],
      // The scanner reads upstream's own list of weak templates from the configuration directory of its own, so
      // it is told where that is: beside the templates, where the list was unpacked. Without it, it logs an
      // error on every run, and that would stand in the evidence as if something had gone wrong.
      env: { NUCLEI_CONFIG_DIR: templatesDir },
      // Its logs come along with what it found: only there does it say how many of its own requests failed.
      report: false,
    };
  },
  read(out) {
    const all = lines(out);
    const rows = all.filter((r) => r["template-id"]);
    const mine = all.filter((r) => !r["template-id"] && r.requests !== undefined && r.errors !== undefined).pop() as { requests?: string; errors?: string } | undefined;
    const asked = Number(mine?.requests ?? 0), failed = Number(mine?.errors ?? 0);
    const blind =
      asked >= 20 && failed * 2 > asked
        ? "More than half of its " + asked + " requests failed (" + failed + "): it checked little, and nothing found here means little. The target may be down, slow, or refusing it."
        : undefined;
    const kept = rows.filter(
      (r) =>
        !noise.has(r["template-id"]) &&
        (r.info?.severity !== "info" || /\/(exposures|misconfiguration|exposed-panels|default-logins|takeovers|vulnerabilities|cves)\//.test(String(r["template-path"]))),
    );
    const found = kept.flatMap((r) => {
      const cls = r.info?.classification ?? {}, proof = (r["extracted-results"] ?? []).map(String).join(", ");
      const ids = [cls["cve-id"], ...(Array.isArray(cls["cwe-id"]) ? cls["cwe-id"] : [cls["cwe-id"]])]
        .flat()
        .filter((v) => typeof v === "string")
        .map((v) => v.toUpperCase());
      return (
        entry(
          "nuclei-" + clip(r["template-id"], 100),
          clip(r.info?.name, 200) +
            " [" + r.info?.severity + "] at " + where(r["matched-at"]) +
            (ids.length ? " (" + ids.slice(0, 6).join(", ") + ")" : "") +
            (proof ? ". Evidence: " + clip(proof, 300) : "") +
            (r.info?.remediation ? ". Fix: " + clip(String(r.info.remediation), 300) : ""),
          where(r["matched-at"] ?? r.url),
          r.info?.severity === "critical" || r.info?.severity === "high" ? "error" : r.info?.severity === "medium" ? "warning" : "note",
        ) ?? []
      );
    });
    return {
      found,
      said: {
        total: kept.length,
        asked,
        failed,
        ...(blind ? { blind } : {}),
        findings: kept.slice(0, 80).map((r) => ({
          id: r["template-id"],
          name: r.info?.name,
          severity: r.info?.severity,
          tags: r.info?.tags,
          at: r["matched-at"],
          evidence: ((r["extracted-results"] ?? []) as unknown[]).slice(0, 5).map((v) => clip(String(v), 200)),
          matcher: r["matcher-name"],
        })),
      },
    };
  },
};
const fuzzInput = z.strictObject({ url: address, list: z.enum(["places", "leaks"]).default("places") });
const fuzz: Worn<z.infer<typeof fuzzInput>> = {
  say: {
    name: "fuzz",
    description:
      "Ask for a few hundred names under one address, one after another, and list what answers: pages nobody links to, and files that should not be public. Only GET requests. An address that answers everything with one page is calibrated out.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "A folder, like https://shop.example.com/. Its path ends with a slash." },
        list: { type: "string", enum: ["places", "leaks"], description: "places asks for pages and panels; leaks asks for files that should never be public." },
      },
      required: ["url"],
    },
  },
  least: "intrusive",
  minutes: 10,
  needs: { file: "ffuf" },
  input: fuzzInput,
  ready: (box, _c, home) => unpack(box, "ffuf", home, "mkdir -p belt/ffuf && tar -xzf belt/ffuf.tar.gz -C belt/ffuf ffuf"),
  async build({ url, list }, x) {
    const c = x.charter, u = place(c, url);
    u.search = "";
    u.hash = "";
    if (!u.pathname.endsWith("/")) u.pathname += "/";
    // A name that would land on an excluded path never reaches the list.
    const words = (list === "leaks" ? leaks : places).filter((w) => {
      const path = u.pathname + w.split("?")[0];
      return !c.excludedPaths.some((p) => path === p || path.startsWith(p.endsWith("/") ? p : p + "/"));
    });
    await x.box.write("in/" + x.id + ".txt", words.join("\n") + "\n");
    return {
      command: [
        "/work/belt/ffuf/ffuf", "-u", u.href + "FUZZ", "-w", "in/" + x.id + ".txt", "-json", "-noninteractive",
        "-mc", "200,204,301,302,307,308,401,403,405", "-ac", "-ic", "-rate", String(c.rps), "-t", String(Math.max(1, Math.min(c.rps, 40))),
        "-maxtime", String(Math.max(30, Math.floor((x.left - 20000) / 1000))), "-timeout", "10", "-H", agent(c),
      ],
      report: true,
    };
  },
  read(out) {
    const rows = lines(out).filter((r) => r.url && r.status !== undefined);
    const found = rows.flatMap((r) => exposed(String(r.url), Number(r.status), String(r["content-type"] ?? "")) ?? []);
    return {
      found,
      said: {
        total: rows.length,
        answered: rows.slice(0, 300).map((r) => ({ url: clip(String(r.url), 300), status: r.status, type: r["content-type"], size: r.length })),
        flagged: found.map((f) => f.message.text),
      },
    };
  },
};
const xssInput = z.strictObject({ url: address });
const xss_check: Worn<z.infer<typeof xssInput>> = {
  say: {
    name: "xss_check",
    description:
      "Test the parameters of one GET address for reflected cross-site scripting, with harmless markers. Give it an address that takes input, like /search?q=word. Nothing is stored on the target and no callback server is asked.",
    parameters: {
      type: "object",
      properties: { url: { type: "string", description: "One address with a parameter in it." } },
      required: ["url"],
    },
  },
  least: "intrusive",
  minutes: 10,
  needs: { images: [images.dalfox] },
  // Dalfox ends with 1 when it found something.
  ok: [1],
  input: xssInput,
  ready: async () => hereAlready(images.dalfox),
  async build({ url }, x) {
    const c = x.charter, u = place(c, url);
    u.hash = "";
    return {
      image: images.dalfox,
      command: [
        "/app/dalfox", "scan", u.href, "--format", "sarif", "--output", "out/" + x.id + ".sarif", "--no-color", "-S",
        "--user-agent", bare(c), "--timeout", "10", "--scan-timeout", String(Math.max(20, Math.floor((x.left - 20000) / 1000))),
        "--rate-limit", String(c.rps), "--retries", "1", "--proxy", x.net.proxy, "--workers", String(Math.max(1, Math.min(c.rps, 8))),
        "--max-payloads-per-param", "120", "--waf-bypass", "off", "--skip-waf-probe",
      ],
      report: true,
    };
  },
  take: (_a, x) => ["cat", "out/" + x.id + ".sarif"],
  read(out, file) {
    const results = (json(file).runs?.[0]?.results ?? []) as {
      ruleId?: string;
      message?: { text?: string };
      locations?: { physicalLocation?: { artifactLocation?: { uri?: string } } }[];
      properties?: { type?: string; param?: string; payload?: string };
    }[];
    // V: verified. A: a script on the page reads a parameter unsafely. R: reflected, which may be nothing.
    const kept = results.filter((r) => ["V", "A", "R"].includes(r.properties?.type ?? ""));
    const found = kept.flatMap((r) =>
      entry(
        "dalfox-xss-" + String(r.properties?.type).toLowerCase(),
        clip(r.message?.text, 700) + (r.properties?.payload ? " Payload: " + clip(r.properties.payload, 200) : ""),
        where(r.locations?.[0]?.physicalLocation?.artifactLocation?.uri),
        r.properties?.type === "V" ? "error" : r.properties?.type === "A" ? "warning" : "note",
      ) ?? [],
    );
    return {
      found,
      said: {
        vulnerable: kept.filter((r) => r.properties?.type === "V").length,
        findings: kept.map((r) => ({ kind: r.properties?.type, parameter: r.properties?.param, payload: r.properties?.payload, what: clip(r.message?.text, 400) })),
        ...(!results.length ? { clean: "No parameter of that address reflected a script." } : {}),
      },
    };
  },
};
const sqliInput = z.strictObject({
  url: address,
  parameter: z.string().trim().regex(/^[\w[\].-]{1,60}$/, "Give one parameter name.").optional(),
});
const sqli_check: Worn<z.infer<typeof sqliInput>> = {
  say: {
    name: "sqli_check",
    description:
      "Check the parameters of one GET address for SQL injection, by detection only: nothing is read from the database, written to it or run on the server. Give an address with a parameter in it, like /item?id=1. It answers with the parameters that are injectable, the technique and the database.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "One address with a parameter in it." },
        parameter: { type: "string", description: "Only test this parameter. All of them otherwise." },
      },
      required: ["url"],
    },
  },
  least: "intrusive",
  minutes: 12,
  needs: { images: [images.python], file: "sqlmap" },
  input: sqliInput,
  ready: async (box, _c, home) => {
    await unpack(box, "sqlmap", home, "mkdir -p belt/sqlmap && tar -xzf belt/sqlmap.tar.gz -C belt/sqlmap --strip-components=1");
    await hereAlready(images.python);
  },
  async build({ url, parameter }, x) {
    const c = x.charter, u = place(c, url);
    u.hash = "";
    if (!u.search) throw Error("Give an address with a parameter in it, like /item?id=1.");
    // Level 1 and risk 1 with boolean and error techniques: detection, and nothing that waits on the database.
    return {
      image: images.python,
      command: [
        "python", "/work/belt/sqlmap/sqlmap.py", "-u", u.href, "--batch", "--output-dir", "out/" + x.id, "--flush-session",
        "--level", "1", "--risk", "1", "--technique", "BE", "--smart", "--timeout", "10", "--retries", "1",
        // Batch answers what a person would to stay at detection: do not exploit, do not widen the tests.
        "--answers", "exploit=N,include all tests=N,use those=Y",
        "--user-agent", bare(c), "--disable-coloring", "--no-cast", "--parse-errors", "--time-sec", "5",
        "--proxy", x.net.proxy, "--threads", "1", ...(parameter ? ["-p", parameter] : []),
      ],
      report: true,
    };
  },
  take: (_a, x) => ["sh", "-c", "cat out/" + x.id + "/*/log"],
  read(out, file, x, a) {
    const log = (file || out).replace(/\x1b\[[0-9;]*m/g, "");
    const points = [...log.matchAll(/Parameter: (\S+) \((\w+)\)\s*\n\s*Type: ([^\n]+)\s*\n\s*Title: ([^\n]+)\s*\n\s*Payload: ([^\n]+)/g)];
    const found = points.flatMap((p) =>
      entry(
        "sqlmap-sqli",
        "Parameter " + p[1] + " (" + p[2] + ") is injectable: " + clip(p[4], 120) + ". Detected by sqlmap at level 1 and risk 1; nothing was read from the database. Payload: " + clip(p[5], 200) + ".",
        where(place(x.charter, a.url).href),
        "error",
      ) ?? [],
    );
    return {
      found,
      said: {
        vulnerable: points.map((p) => ({ parameter: p[1], place: p[2], type: clip(p[4], 120), payload: clip(p[5], 200) })),
        database: /back-end DBMS: ([^\n]+)/.exec(log)?.[1],
        requests: Number(/total of (\d+) HTTP/.exec(log)?.[1] ?? 0),
        ...(!points.length
          ? { clean: /do not appear to be injectable/.test(log) ? "None of its parameters appears to be injectable." : "sqlmap gave no verdict. Read its output." }
          : {}),
      },
    };
  },
};
const names = ["port_scan", "http_probe", "crawl", "vuln_scan", "fuzz", "xss_check", "sqli_check"] as const;
export type Name = (typeof names)[number];
export const belt: Record<Name, Belt> = { port_scan, http_probe, crawl, vuln_scan, fuzz, xss_check, sqli_check };
const rank: Record<Intensity, number> = { passive: 0, standard: 1, intrusive: 2 };
/** What one tool still needs before it can run on this machine. */
const missing = async (n: Name, home: string, here: (image: string) => Promise<boolean>): Promise<string[]> => {
  const need = belt[n].needs;
  return [
    ...(need?.file && !stashed(need.file, home) ? [need.file] : []),
    ...(need?.images ? (await Promise.all(need.images.map(here))).flatMap((ok, i) => (ok ? [] : [need.images![i]])) : []),
  ];
};
const here =
  (image: string): Promise<boolean> =>
  exec("docker", ["image", "inspect", image], { ms: 30000 }).then((r) => r.code === 0, () => false);
/**
 * What this machine can run of the belt, checked rather than assumed: every image a tool needs
 * is here, and its stashed file is here and what its hash says.
 */
export async function present(home: string, look: (image: string) => Promise<boolean> = here): Promise<Name[]> {
  const out: Name[] = [];
  for (const n of names) if (!(await missing(n, home, look)).length) out.push(n);
  return out;
}
/** Every tool, with the lowest intensity that may run it and what it still needs here. */
export async function standing(home: string, look: (image: string) => Promise<boolean> = here) {
  return Promise.all(
    names.map(async (n) => ({ name: n, least: belt[n].least, ...(belt[n].say.parameters?.properties ? { tells: Object.keys(belt[n].say.parameters.properties) } : {}), needs: await missing(n, home, look) })),
  );
}
/** The tools an engagement may use, as its model is offered them: what this machine has, at the intensity that was signed. */
export const offered = (c: Charter, have: readonly Name[]): Tool[] =>
  names.filter((n) => have.includes(n) && rank[c.intensity] >= rank[belt[n].least]).map((n) => belt[n].say);
/** Bring the whole belt to this machine: files downloaded and checked, images pulled. */
export async function gather(home: string, get: typeof fetch = fetch) {
  for (const file of ["ffuf", "sqlmap", "templates"] as const) await keep(file, home, get);
  for (const image of Object.values(images)) await pull(image);
}
