/**
 * Runs in its own container as plain JavaScript, so it uses nothing from this
 * repository: `isPublic` and `v4` below are the text of the functions in
 * packages/providers/address.ts, so there is one rule for what is public.
 * The environment decides what may leave the sandbox: `ALLOW` lists names,
 * `*.domain` wildcards (the domain itself counts) and IPv4 ranges; `PORTS`
 * lists ports (443 only, when absent); `PIN` pins names to addresses, so DNS is
 * never asked for them; `RPS` caps new connections a second. A name found under
 * a wildcard is resolved here and kept only while every answer is public.
 * CONNECT tunnels and absolute-URI HTTP requests follow the same rules; anything
 * else is refused.
 */
import { isPublic, v4 } from "../providers/address.ts";
export const proxySource = `
const http = require("node:http"), net = require("node:net"), dns = require("node:dns").promises;
const v4 = ${v4.toString()};
const isPublic = ${isPublic.toString()};
// One line per decision on stdout, and the last 500 kept for /xenon-log.
const lines = [], counts = { allowed: 0, blocked: 0 };
const note = (host, port, ok, why) => {
  counts[ok ? "allowed" : "blocked"]++;
  lines.push({ at: Date.now(), host, port, ok, why });
  if (lines.length > 500) lines.shift();
  console.log((ok ? "allow " : "block ") + host + ":" + port + (ok ? "" : " " + why));
};
const isV4 = (s) => /^(\\d{1,3}\\.){3}\\d{1,3}$/.test(s) && s.split(".").every((n) => Number(n) < 256);
const whole = (ip) => { const [a, b, c, d] = ip.split(".").map(Number); return (((a << 24) | (b << 16) | (c << 8) | d) >>> 0); };
const inRange = (ip, cidr) => {
  const at = cidr.indexOf("/"), net = cidr.slice(0, at), size = Number(cidr.slice(at + 1));
  if (!isV4(ip) || !isV4(net) || !(size >= 0 && size <= 32)) return false;
  const mask = size ? (0xffffffff << (32 - size)) >>> 0 : 0;
  return ((whole(ip) & mask) >>> 0) === ((whole(net) & mask) >>> 0);
};
const rules = (process.env.ALLOW || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean).map((e) =>
  e.startsWith("*.") ? { base: e.slice(2), wild: true } : e.includes("/") ? { cidr: e } : { name: e }
);
const ports = new Set(
  (process.env.PORTS === undefined || process.env.PORTS.trim() === "" ? ["443"] : process.env.PORTS.split(","))
    .map((p) => Number(p.trim())).filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535)
);
// While pins exist, a name may only leave towards one of them, so DNS is never asked for it.
const pin = Object.create(null);
const pinning = process.env.PIN !== undefined;
if (pinning)
  for (const part of process.env.PIN.split(";")) {
    const at = part.indexOf("="), name = at < 0 ? "" : part.slice(0, at).trim().toLowerCase();
    const ips = (at < 0 ? "" : part.slice(at + 1)).split(",").map((s) => s.trim()).filter(isV4);
    if (name && ips.length) pin[name] = ips;
  }
const inScope = (host) =>
  rules.some((r) => (r.cidr ? inRange(host, r.cidr) : r.wild ? host === r.base || host.endsWith("." + r.base) : host === r.name));
const refuse = (host, port) => {
  if (!ports.has(port)) return "that port is not in scope";
  if (isV4(host)) return inScope(host) ? "" : "that address is not in scope";
  if (!inScope(host)) return "that host is not in scope";
  if (pinning && !(pin[host] || []).length) return "that host has no pinned address";
  return "";
};
// At most RPS new connections a second, paced by waiting, never by refusing.
const rps = /^\\d+$/.test((process.env.RPS || "").trim()) ? Number(process.env.RPS) : 0;
const started = [];
let chain = Promise.resolve();
const pace = () => {
  const next = chain.then(() => new Promise((done) => {
    const go = () => {
      const now = Date.now();
      while (started.length && now - started[0] >= 1000) started.shift();
      if (!rps || started.length < rps) { if (rps) started.push(now); return done(); }
      setTimeout(go, Math.max(1, started[0] + 1010 - now));
    };
    go();
  }));
  chain = next.catch(() => {});
  return next;
};
// A name under a wildcard was never resolved by the runner, so it is resolved here and kept
// for five minutes, and only while every answer is public: one private answer refuses the name.
const found = new Map();
const under = (host) => rules.some((r) => r.wild && (host === r.base || host.endsWith("." + r.base)));
const targets = async (host) => {
  if (isV4(host)) return [host];
  if (Object.hasOwn(pin, host)) return pin[host];
  if (!pinning) return [host];
  if (!under(host)) return [];
  const had = found.get(host);
  if (had && Date.now() - had.at < 300000) return had.four;
  let four = [];
  try {
    if ((await dns.lookup(host, { all: true })).every((a) => isPublic(a.address)))
      four = (await dns.lookup(host, { all: true, family: 4 })).map((a) => a.address);
  } catch {}
  found.set(host, { at: Date.now(), four });
  return four;
};
const server = http.createServer((req, res) => {
  res.on("error", () => {});
  req.on("error", () => {});
  try {
    const raw = String(req.url || "");
    if (req.method === "GET" && raw === "/xenon-log") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ allowed: counts.allowed, blocked: counts.blocked, lines }));
    }
    let u;
    try { u = new URL(raw); } catch { u = undefined; }
    const host = u ? u.hostname.toLowerCase() : "", port = u ? Number(u.port || 80) : 0;
    const refused = !u || u.protocol !== "http:" || !host ? "that request could not be parsed" : refuse(host, port);
    if (refused) {
      note(host, port, false, refused);
      res.writeHead(403);
      return res.end("blocked");
    }
    pace().then(() => targets(host)).then((to) => {
      let told = false;
      const fail = () => {
        if (!told) { told = true; note(host, port, false, "could not connect"); }
        try { res.writeHead(502); res.end("bad gateway"); } catch {}
      };
      const attempt = (i) => {
        if (i >= to.length) return fail();
        const up = http.request({ host: to[i], port, method: req.method, path: u.pathname + u.search, headers: req.headers });
        let sent = false;
        up.on("socket", (s) => s.once("connect", () => { sent = true; req.pipe(up); }));
        up.on("response", (back) => {
          if (!told) { told = true; note(host, port, true, "allowed"); }
          back.on("error", () => res.destroy());
          const head = { ...back.headers };
          for (const h of ["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection"]) delete head[h];
          res.writeHead(back.statusCode || 502, head);
          back.pipe(res);
        });
        up.on("error", () => {
          up.destroy();
          if (!sent && i + 1 < to.length) return attempt(i + 1);
          fail();
        });
      };
      attempt(0);
    }).catch(() => { try { res.writeHead(403); res.end("blocked"); } catch {} });
  } catch {
    try { res.writeHead(403); res.end("blocked"); } catch {}
  }
});
server.on("clientError", (_, socket) => socket.end("HTTP/1.1 400 Bad Request\\r\\n\\r\\n"));
server.on("connect", (req, client, head) => {
  client.on("error", () => {});
  try {
    const raw = String(req.url || ""), at = raw.lastIndexOf(":");
    const host = at < 1 ? "" : raw.slice(0, at).trim().toLowerCase();
    const rest = at < 0 ? "" : raw.slice(at + 1), port = /^[0-9]{1,5}$/.test(rest) ? Number(rest) : 0;
    const refused = !host || port < 1 || port > 65535 ? "that request could not be parsed" : refuse(host, port);
    if (refused) {
      note(host, port, false, refused);
      return client.end("HTTP/1.1 403 Forbidden\\r\\n\\r\\n");
    }
    pace().then(() => targets(host)).then((to) => {
      if (client.destroyed) return;
      const open = (i) => {
        if (i >= to.length) {
          note(host, port, false, "could not connect");
          return client.end("HTTP/1.1 502 Bad Gateway\\r\\n\\r\\n");
        }
        const up = net.connect({ host: to[i], port });
        let made = false;
        up.on("error", () => { up.destroy(); made ? client.destroy() : open(i + 1); });
        up.on("connect", () => {
          made = true;
          note(host, port, true, "allowed");
          client.write("HTTP/1.1 200 OK\\r\\n\\r\\n");
          up.write(head);
          up.pipe(client);
          client.pipe(up);
          client.on("close", () => up.destroy());
        });
      };
      open(0);
    }).catch(() => client.destroy());
  } catch {
    try { client.end("HTTP/1.1 403 Forbidden\\r\\n\\r\\n"); } catch {}
  }
});
server.listen(3128, () => console.log("ready"));
`;
