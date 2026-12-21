#!/usr/bin/env node
// Server Node.js untuk Xenon: API Hono yang sama dengan Worker,
// ditambah berkas statis dari dist/. Dipakai oleh Dockerfile.
import { serve, type HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { app, purge, type Env } from "../api/index.ts";
import { checkpoint } from "../api/checkpoint.ts";
import { deliver } from "../api/events.ts";
import { folder, limiter, migrate, pinnedFetch, sqlite } from "./bindings.ts";

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "127.0.0.1";
const data = resolve(process.env.DATA_DIR ?? "data");
const dist = resolve(process.env.STATIC_DIR ?? "dist");
const trustProxy = process.env.TRUST_PROXY === "1";

mkdirSync(data, { recursive: true });
const { db, d1 } = sqlite(join(data, "xenon.db"));
const applied = migrate(db, resolve("migrations"));
if (applied.length) console.log("migrasi:", applied.join(", "));

// Accounts, runners and jobs only answer on the exact origin. Behind the
// Caddy profile that is https://DOMAIN, so use it when nothing else is set.
const origin =
  process.env.XENON_ORIGIN ||
  (process.env.DOMAIN ? "https://" + process.env.DOMAIN : undefined);
const features = (process.env.XENON_FEATURES ?? "")
  .split(",")
  .map((v) => v.trim());
if (features.includes("accounts") && !origin)
  console.warn(
    "Peringatan: fitur accounts aktif tetapi XENON_ORIGIN (atau DOMAIN) kosong. Akun, runner, jobs, sites dan infra akan menolak semua permintaan.",
  );
if (features.includes("jobs") && !features.includes("accounts"))
  console.warn("Peringatan: fitur jobs perlu fitur accounts.");

const env: Env = {
  DB: d1,
  REPORTS: folder(join(data, "reports")),
  LIMIT: limiter(
    Number(process.env.RATE_LIMIT ?? 30),
    Number(process.env.RATE_PERIOD ?? 60),
  ),
  RUNNER_LIMIT: limiter(
    Number(process.env.RUNNER_RATE_LIMIT ?? 300),
    Number(process.env.RATE_PERIOD ?? 60),
  ),
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || undefined,
  GEMINI_MODEL: process.env.GEMINI_MODEL || undefined,
  GEMINI_THINKING: process.env.GEMINI_THINKING || undefined,
  XENON_SECRET: process.env.XENON_SECRET || undefined,
  XENON_FEATURES: process.env.XENON_FEATURES || undefined,
  XENON_ORIGIN: origin,
  XENON_CHECKPOINT_KEY: process.env.XENON_CHECKPOINT_KEY || undefined,
  XENON_CHECKPOINT_REPO: process.env.XENON_CHECKPOINT_REPO || undefined,
  XENON_CHECKPOINT_TOKEN: process.env.XENON_CHECKPOINT_TOKEN || undefined,
  XENON_CHECKPOINT_LOG: process.env.XENON_CHECKPOINT_LOG || undefined,
  EGRESS: pinnedFetch,
};

// Header keamanan dari apps/web/public/_headers (sumber yang sama dengan Cloudflare).
const security = Object.fromEntries(
  readFileSync(resolve("apps/web/public/_headers"), "utf8")
    .split("\n")
    .filter((l) => /^\s+\S+:/.test(l))
    .map((l) => {
      const i = l.indexOf(":");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);

const root = new Hono<{ Bindings: HttpBindings }>();
root.use("*", async (c, next) => {
  const start = performance.now();
  await next();
  for (const [k, v] of Object.entries(security)) c.header(k, v);
  if (c.req.path.startsWith("/api/") && c.req.path !== "/api/health")
    console.log(
      c.req.method,
      c.req.path,
      c.res.status,
      Math.round(performance.now() - start) + "ms",
    );
});
root.all("/api/*", (c) => {
  // API memakai cf-connecting-ip untuk rate limit dan URL untuk cek Origin.
  // Header dari klien tidak dipercaya; isi ulang dari soket atau proxy.
  const headers = new Headers(c.req.raw.headers);
  headers.delete("cf-connecting-ip");
  const url = new URL(c.req.url);
  let ip = c.env.incoming.socket.remoteAddress ?? "unknown";
  if (trustProxy) {
    const forwarded = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
    if (forwarded) ip = forwarded;
    const proto = headers.get("x-forwarded-proto");
    if (proto === "https" || proto === "http") url.protocol = proto;
  }
  headers.set("cf-connecting-ip", ip);
  const req = c.req.raw;
  return app.fetch(
    new Request(url, {
      method: req.method,
      headers,
      body: req.body,
      // @ts-expect-error opsi Node untuk body berupa stream
      duplex: "half",
    }),
    env,
  );
});
root.get("/_headers", (c) => c.notFound());
root.use("/*", serveStatic({ root: dist }));
root.get("*", serveStatic({ path: join(dist, "index.html") }));

const purgeNow = () =>
  purge(env)
    .then((n) => n && console.log("pembersihan:", n, "ruang kedaluwarsa"))
    .catch((e) => console.error("pembersihan gagal", e));
const checkpointNow = () =>
  checkpoint(env)
    .then((n) => n && console.log("checkpoint:", n))
    .catch((e) => console.error("checkpoint gagal", e));
const hourly = () => {
  purgeNow();
  checkpointNow();
};
hourly();
const timer = setInterval(hourly, 60 * 60 * 1000);
// Webhook deliveries that failed are tried again on their own schedule; this only looks often enough.
const retry = setInterval(() => void deliver(env, { limit: 100 }).catch((e) => console.error("pengiriman gagal", e)), 60 * 1000);

const server = serve({ fetch: root.fetch, port, hostname: host }, (info) =>
  console.log(
    `Xenon di http://${host}:${info.port} · data ${data} · Gemini ${env.GEMINI_API_KEY ? "aktif" : "mati (mode aturan)"}`,
  ),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    clearInterval(timer);
    clearInterval(retry);
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
