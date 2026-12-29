import { execFileSync } from "node:child_process";

/**
 * A deliberately weak site, as a container on Docker's default bridge, for tests that need
 * something to test. It answers on 8081 only, and it has the weaknesses the belt should find:
 * files that should not be public, a page that repeats what it is asked, a query that breaks.
 */
export const weakSite = `
const http = require("node:http");
const html = (body, status = 200, head = {}) => [status, { "content-type": "text/html; charset=utf-8", ...head }, body];
const text = (body, type = "text/plain") => [200, { "content-type": type }, body];
// A target must survive whatever a scanner asks of it: a request it cannot parse is answered, not fatal.
const ask = (req, res) => {
  let u;
  try { u = new URL(req.url, "http://x"); } catch { u = new URL("http://x/"); }
  const q = u.searchParams.get("q") ?? "", id = u.searchParams.get("id") ?? "";
    let out;
    if (u.pathname === "/")
      out = html(
        "<html><head><title>Xenon lab for the test suite</title></head><body><a href=\\"/search?q=xenon\\">Search</a> " +
          "<a href=\\"/item?id=1\\">Item</a> <a href=\\"/go\\">Go elsewhere</a> " +
          "<form action=\\"/login\\" method=\\"post\\"><input name=\\"user\\"><input name=\\"pass\\" type=\\"password\\"></form></body></html>",
      );
    else if (u.pathname === "/.env") out = text("DB_PASSWORD=lab-secret-123456\\nAPI_KEY=lab-key-abcdef\\n");
    else if (u.pathname === "/.git/config") out = text("[core]\\n\\trepositoryformatversion = 0\\n");
    else if (u.pathname === "/backup.sql") out = text("CREATE TABLE users (id int, pass text);\\n", "application/sql");
    else if (u.pathname === "/server-status") out = html("Apache Server Status for localhost");
    else if (u.pathname === "/admin") out = html("Restricted", 401, { "www-authenticate": "Basic realm=\\"lab\\"" });
    else if (u.pathname === "/go") out = html("", 302, { location: "https://outside.example.com/" });
    // It repeats what it is asked, as it was asked.
    else if (u.pathname === "/search") out = html("<html><body>Results for " + q + "</body></html>");
    else if (u.pathname === "/item") {
      // A number shows an item. A quote breaks the query, and the server says so to anyone.
      if (id.includes("'"))
        out = html(
          "You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version " +
            "for the right syntax to use near ''" + id + "'' at line 1",
          500,
        );
      else if (/and\\s+1\\s*=\\s*2/i.test(id)) out = html("<html><body>No such item.</body></html>");
      else out = html("<html><body>Item " + id.replace(/[^0-9a-z ]/gi, "") + "</body></html>");
    } else if (req.method !== "GET") out = html("Only GET here.", 405);
    else out = html("Not found", 404);
    res.writeHead(out[0], { "x-powered-by": "PHP/7.4.3", "set-cookie": "sid=abc123; Path=/", ...out[1] });
    res.end(out[2]);
};
http
  .createServer((req, res) => {
    try {
      ask(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end("The lab could not answer that.");
    }
  })
  .listen(8081);
`;

export type Lab = { name: string; ip: string; port: number; stop(): void };
/** The lab, started and waited for until it answers. `stop` removes it. */
export function lab(name = "xenon-test-lab-" + process.pid): Lab {
  const docker = (args: string[]) =>
    execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  docker(["run", "-d", "--rm", "--name", name, "--label", "xenon.lab=" + name, "node:24-slim", "node", "-e", weakSite]);
  const stop = () => {
    try {
      docker(["rm", "-f", name]);
    } catch {
      // Gone already.
    }
  };
  try {
    // It answers a moment after it starts.
    for (let i = 0; ; i++) {
      let up = false;
      try {
        docker(["exec", name, "node", "-e", 'fetch("http://127.0.0.1:8081/").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))']);
        up = true;
      } catch {
        // Not yet.
      }
      if (up) break;
      if (i > 150) throw Error("The lab did not start.");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
    return { name, ip: docker(["inspect", name, "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}"]), port: 8081, stop };
  } catch (e) {
    stop();
    throw e;
  }
}
