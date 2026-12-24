import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as plain, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as secure } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Door } from "../packages/runner/site.ts";
export const host = "shop.example.com";
export type Page = { status?: number; headers?: Record<string, string | string[]>; body?: string; drop?: boolean; hang?: boolean };
/** A site on this machine that believes it is shop.example.com. */
export async function site(pages: { [path: string]: Page | ((req: IncomingMessage) => Page) }, tls: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), "xenon-cert-"));
  // A file, not /dev/stdin: on Linux Node passes stdin as a socket, which openssl cannot open.
  writeFileSync(join(dir, "cnf"), `[req]\ndistinguished_name=d\n[d]\n[v]\nsubjectAltName=DNS:${host}\nbasicConstraints=critical,CA:TRUE\n`);
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "90", "-subj", "/CN=" + host,
    "-keyout", join(dir, "key"), "-out", join(dir, "cert"), "-extensions", "v", "-config", join(dir, "cnf")],
    { stdio: "ignore" });
  const key = readFileSync(join(dir, "key")), cert = readFileSync(join(dir, "cert"), "utf8");
  rmSync(dir, { recursive: true });
  const seen: { method: string; url: string; host?: string; at: number }[] = [];
  const answer = (req: IncomingMessage, res: ServerResponse) => {
    seen.push({ method: req.method!, url: req.url!, host: req.headers.host, at: Date.now() });
    const found = pages[req.url!] ?? pages["*"] ?? { status: 404, body: "no" };
    const p = typeof found === "function" ? found(req) : found;
    if (p.hang) return;
    if (p.drop) return void req.socket.destroy();
    res.writeHead(p.status ?? 200, p.headers).end(p.body ?? "");
  };
  const servers = [secure({ key, cert, ...tls }, answer), plain((_, res) => res.writeHead(301, { location: "https://" + host + "/" }).end())];
  await Promise.all(servers.map((s) => new Promise<void>((done) => s.listen(0, "127.0.0.1", done))));
  const [port, plainPort] = servers.map((s) => (s.address() as AddressInfo).port);
  const door: Door = {
    pause: 0, txt: async () => [], resolve: async () => ["93.184.215.14"],
    advisories: (async () => Response.json({})) as unknown as typeof fetch,
    to: { address: "127.0.0.1", port, plainPort, ca: cert },
  };
  return { pages, seen, door, close: () => servers.forEach((s) => (s.closeAllConnections(), s.close())) };
}
