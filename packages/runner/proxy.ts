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
 * else is refused. On port 53 it answers DNS for the tools, with the addresses
 * it would dial for names in scope, and nothing for other names.
 */
import { isPublic, v4 } from "../providers/address.ts";
export const proxySource = `
const http = require("node:http"), net = require("node:net"), dns = require("node:dns").promises;
const v4 = ${v4.toString()};
const isPublic = ${isPublic.toString()};
// One line per decision on stdout, and the last 500 kept for /xenon-log. An address that could not be
// connected to is counted apart: it was neither let through nor refused, as a closed port is in a scan of
// every port, and ten thousand of those would leave no room for anything else. What was refused is the
// evidence a person looks for afterwards, so no line of what was allowed pushes one of those out, and
// the same refusal made again is one line that says how many times: a browser asks its maker for a
// dozen services on every start, and each of those would be a line.
const lines = [], again = new Map(), counts = { allowed: 0, blocked: 0, failed: 0 };
const note = (host, port, ok, why) => {
  const failed = !ok && why === "could not connect";
  counts[failed ? "failed" : ok ? "allowed" : "blocked"]++;
  if (!failed) {
    const key = ok ? "" : host + ":" + port + " " + why, had = key && again.get(key);
    if (had) {
      had.n = (had.n ?? 1) + 1;
      had.at = Date.now();
    } else {
      const line = { at: Date.now(), host, port, ok, why };
      lines.push(line);
      if (key) again.set(key, line);
      if (lines.length > 500) {
        // The oldest of what was allowed; when there is none, the oldest of all.
        const i = lines.findIndex((l) => l.ok);
        const gone = lines.splice(Math.max(0, i), 1)[0];
        if (!gone.ok) again.delete(gone.host + ":" + gone.port + " " + gone.why);
      }
    }
  }
  console.log((ok ? "allow " : failed ? "fail " : "block ") + host + ":" + port + (ok ? "" : " " + why));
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
const under = (host) => rules.some((r) => r.wild && (host === r.base || host.endsWith("." + r.base)));
const refuse = (host, port) => {
  if (!ports.has(port)) return "that port is not in scope";
  if (isV4(host)) return inScope(host) || lives(host) ? "" : "that address is not in scope";
  if (!inScope(host)) return "that host is not in scope";
  // A pinned name is dialled at its pin and a name under a wildcard is resolved here; nothing else leaves.
  if (pinning && !Object.hasOwn(pin, host) && !under(host)) return "that host has no pinned address";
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
// A name under a wildcard was never resolved by the runner, so it is resolved here and kept for
// five minutes, and only while every answer is public: one private answer leaves it without any.
const found = new Map();
const resolve4 = async (host) => {
  if (isV4(host)) return [host];
  if (Object.hasOwn(pin, host)) return pin[host];
  const had = found.get(host);
  if (had && Date.now() - had.at < 300000) return had.four;
  let four = [], missed = false;
  try {
    const all = await dns.lookup(host, { all: true });
    if (all.every((a) => isPublic(a.address))) four = all.filter((a) => !a.address.includes(":")).map((a) => a.address);
  } catch { missed = true; }
  found.set(host, { at: Date.now(), four, missed });
  return four;
};
// An address a tool writes itself is in scope exactly when it is where a name in scope lives.
const lives = (ip) => Object.values(pin).some((ips) => ips.includes(ip)) || [...found.values()].some((f) => f.four.includes(ip));
const targets = async (host) => {
  if (isV4(host)) return [host];
  // Without pins, as in an install, the name is dialled as it is.
  if (!pinning) return [host];
  return Object.hasOwn(pin, host) || under(host) ? resolve4(host) : [];
};
const server = http.createServer((req, res) => {
  res.on("error", () => {});
  req.on("error", () => {});
  try {
    const raw = String(req.url || "");
    if (req.method === "GET" && raw === "/xenon-log") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ allowed: counts.allowed, blocked: counts.blocked, failed: counts.failed, lines }));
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
        const up = http.request({ host: to[i], port, method: req.method, path: u.pathname + u.search, headers: req.headers, timeout: 20000 });
        let sent = false;
        up.on("timeout", () => up.destroy());
        up.on("socket", (s) => {
          // Connections to a target are kept, so a socket handed over may be connected already.
          const go = () => { sent = true; req.pipe(up); };
          s.connecting ? s.once("connect", go) : go();
        });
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
        let made = false, tried = false;
        // A port that never answers is let go of, so it cannot hold a connection open for good.
        const wait = setTimeout(() => up.destroy(), 10000);
        const shut = () => {
          if (tried) return;
          tried = true;
          clearTimeout(wait);
          up.destroy();
          made ? client.destroy() : open(i + 1);
        };
        up.on("error", shut);
        up.on("close", () => { if (!made) shut(); });
        up.on("connect", () => {
          clearTimeout(wait);
          made = true;
          note(host, port, true, "allowed");
          // More than a status line. A raw client reads that line, then looks five bytes ahead for another
          // one, before it writes anything into the tunnel; with two bytes to read it would wait for the
          // tunnel's other end to close, and every request of that kind would hold a worker for a minute.
          client.write("HTTP/1.1 200 Connection Established\\r\\nProxy-Agent: xenon\\r\\n\\r\\n");
          up.write(head);
          up.pipe(client);
          client.pipe(up);
          client.on("close", () => up.destroy());
          up.on("close", () => client.destroy());
        });
      };
      open(0);
    }).catch(() => client.destroy());
  } catch {
    try { client.end("HTTP/1.1 403 Forbidden\\r\\n\\r\\n"); } catch {}
  }
});
// A request whose head never ends is let go of after seconds, not after Node's minute. The
// scanner sends hand-written requests of that shape which its own client would have finished;
// through a proxy they arrive as they are written, and each would hold a worker for the minute.
server.headersTimeout = 5000;
server.requestTimeout = 30000;
server.connectionsCheckingInterval = 1000;
// A connection that answered is kept for a while, so a tool that reuses one does not meet a closed end.
server.keepAliveTimeout = 30000;
server.listen(3128, () => console.log("ready"));
// The tools cannot resolve anything where they are. So this answers, for names in scope only,
// with the addresses this proxy would dial to. To a tool, nothing else exists.
const resolver = require("node:dgram").createSocket("udp4");
const question = (buf) => {
  try {
    if (buf.length < 17 || buf.readUInt16BE(4) !== 1 || buf[2] & 0x80) return;
    let at = 12;
    const labels = [];
    while (at < buf.length && buf[at]) {
      const n = buf[at];
      if (n > 63 || at + 1 + n > buf.length) return;
      labels.push(buf.toString("ascii", at + 1, at + 1 + n));
      at += 1 + n;
    }
    if (at + 5 > buf.length) return;
    return { type: buf.readUInt16BE(at + 1), name: labels.join(".").toLowerCase(), end: at + 5 };
  } catch { return; }
};
const answer = (buf, q, code, ips) => {
  const head = Buffer.alloc(12);
  buf.copy(head, 0, 0, 2);
  // A reply, authoritative, with the question's opcode and recursion bit kept, and no answer but these.
  head.writeUInt16BE(0x8400 | ((buf[2] & 0x79) << 8) | (code & 0xf), 2);
  head.writeUInt16BE(1, 4);
  head.writeUInt16BE(ips.length, 6);
  return Buffer.concat([head, buf.subarray(12, q.end), ...ips.map((ip) => {
    const r = Buffer.alloc(16);
    r.writeUInt16BE(0xc00c, 0); r.writeUInt16BE(1, 2); r.writeUInt16BE(1, 4); r.writeUInt32BE(60, 6); r.writeUInt16BE(4, 10);
    ip.split(".").forEach((n, i) => { r[12 + i] = Number(n); });
    return r;
  })]);
};
resolver.on("message", (buf, from) => {
  const q = question(buf);
  if (!q) return;
  const back = (code, ips = []) => resolver.send(answer(buf, q, code, ips), from.port, from.address, () => {});
  // Only addresses are asked for here; other records of a name in scope simply have none.
  if (q.type !== 1) return back(0);
  // A name has addresses only where the proxy would dial it: at a pin, or under a wildcard. Anything else does not exist.
  if (!under(q.name) && (pinning ? !Object.hasOwn(pin, q.name) : !inScope(q.name))) return back(3);
  resolve4(q.name).then(
    (ips) => back(ips.length ? 0 : found.get(q.name).missed ? 2 : 0, ips),
    () => back(2),
  );
});
resolver.on("error", () => {});
try { resolver.bind(53); } catch {}
`;
