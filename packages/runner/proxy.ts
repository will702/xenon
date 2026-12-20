/**
 * Runs in its own container as plain JavaScript, so it uses nothing from this
 * repository. It only tunnels to port 443 of the listed hosts.
 */
export const proxySource = `
const http = require("node:http"), net = require("node:net");
const hosts = new Set(process.env.ALLOW.split(","));
const server = http.createServer((req, res) => { res.writeHead(403); res.end("blocked"); });
server.on("connect", (req, client, head) => {
  const [host, port] = req.url.split(":");
  const ok = port === "443" && hosts.has(host.toLowerCase());
  console.log((ok ? "allow " : "block ") + req.url.slice(0, 200));
  client.on("error", () => {});
  if (!ok) return client.end("HTTP/1.1 403 Forbidden\\r\\n\\r\\n");
  const up = net.connect(443, host, () => {
    client.write("HTTP/1.1 200 OK\\r\\n\\r\\n");
    up.write(head); up.pipe(client); client.pipe(up);
  });
  up.on("error", () => client.destroy());
  client.on("close", () => up.destroy());
});
server.listen(3128, () => console.log("ready"));
`;
