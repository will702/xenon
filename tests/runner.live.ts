/** The whole path with real processes: npm run build && node tests/runner.live.ts. Needs Docker. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chromium } from "playwright";
import { bodies, type Turn } from "./fakes.ts";
const top = mkdtempSync(join(tmpdir(), "xenon-live-")),
  url = "http://localhost:8823",
  source = join(top, "shop"),
  remote = join(top, "remote.git"),
  home = join(top, "home");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
for (const dir of [source, home]) mkdirSync(dir);
writeFileSync(join(source, "total.js"), "export const total = (a, b) => a - b;\n");
writeFileSync(join(source, "total.test.js"), 'import test from "node:test";\nimport assert from "node:assert";\nimport { total } from "./total.js";\ntest("adds", () => assert.equal(total(2, 2), 4));\n');
writeFileSync(join(source, "package.json"), '{"name":"shop","type":"module","scripts":{"test":"node --test"}}');
git(source, "init", "-q");
git(source, "add", "-A");
git(source, "commit", "-qm", "one");
git(top, "clone", "-q", "--bare", source, remote);
writeFileSync(join(home, "projects.json"), JSON.stringify({
  shop: { source, remote, test: ["npm", "test"], shareCode: true, into: git(source, "rev-parse", "--abbrev-ref", "HEAD"),
    infra: { dir: "infra", state: "runner", providers: ["terraform.io/builtin/terraform"], hosts: [], read: { CLOUD_TOKEN: "XENON_T_READ" }, write: { CLOUD_TOKEN: "XENON_T_WRITE" } } },
  private: { source },
}));
const env = { ...process.env, XENON_HOME: home, XENON_GIT_TOKEN: "synthetic-git-token", XENON_T_READ: "synthetic-read-token", XENON_T_WRITE: "synthetic-write-token" };
const wait = async (what: string, ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 120; i++) {
    if (await ok()) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw Error("timed out: " + what);
};
const start = (file: string, args: string[], extra: object = {}) => {
  const child = spawn(process.execPath, [file, ...args], { env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  const out = { text: "" };
  for (const s of [child.stdout, child.stderr]) s.on("data", (b) => (out.text += b));
  return { child, out };
};
const server = start("apps/server/main.ts", [], { PORT: "8823", DATA_DIR: join(top, "data"), RATE_LIMIT: "500", XENON_FEATURES: "accounts,jobs,sites,infra,webhooks,integrations", XENON_SECRET: "s".repeat(40), XENON_ORIGIN: url });
const browser = await chromium.launch();
const mcp = new Client({ name: "live", version: "1" });
let runner: ReturnType<typeof start> | undefined;
try {
  await wait("server", () => fetch(url + "/api/health").then((r) => r.ok, () => false));
  const page = await browser.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await page.goto(url);
  await page.getByRole("link", { name: "Open workspace" }).first().click();
  await page.getByText("24 report entries").waitFor();
  await page.evaluate(() => { location.hash = "console/connect"; });
  await page.getByRole("button", { name: "Keep this workspace" }).click();
  await page.getByText("Signed in with 1 passkey").waitFor();
  // Shown at once after signing in, without reloading the page.
  await page.getByRole("button", { name: "Add webhook" }).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Connect GitHub Issues" }).waitFor();
  await page.getByRole("list", { name: "Live probing" }).waitFor();
  await page.getByLabel("Name of the machine").fill("laptop");
  await page.getByRole("button", { name: "Pair a runner" }).click();
  const shown = await page.locator("pre", { hasText: "runner pair" }).innerText();
  const code = shown.trim().split("\n")[1];
  const cli = (...args: string[]) =>
    JSON.parse(execFileSync(process.execPath, ["apps/cli/main.ts", "runner", ...args], { env: { ...env, XENON_PAIR_CODE: code }, encoding: "utf8" }));
  assert.equal(cli("pair", url).passkeys, 1);
  runner = start("apps/cli/main.ts", ["runner", "start"]);
  await wait("runner", () => runner!.out.text.includes("is waiting"));
  // A coding agent does the work over MCP.
  await mcp.connect(new StdioClientTransport({
    command: process.execPath, args: ["apps/mcp/main.ts"],
    env: { ...getDefaultEnvironment(), XENON_HOME: home, XENON_KEY: "unused", XENON_URL: url },
  }));
  const call = async (name: string, args: object = {}) => {
    const r = (await mcp.callTool({ name, arguments: args as Record<string, unknown> }, undefined, { timeout: 120000 })) as { isError?: boolean; content: { text: string }[] };
    return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
  };
  assert.match((await call("read_file", { path: "total.js" })).error, /open_work first/);
  assert.ok((await call("open_work", { project: "private", branch: "xenon/x" })).error);
  assert.ok((await call("open_work", { project: "shop", branch: "main" })).error);
  await call("open_work", { project: "shop", branch: "xenon/total" });
  assert.notEqual((await call("run_tests")).exitCode, 0);
  assert.deepEqual(await call("edit_file", { path: "total.js", old: "a - b", new: "a + b" }), { ok: true });
  assert.equal((await call("run_tests")).exitCode, 0);
  const { commit } = await call("git_commit", { message: "fix: add instead of subtract" });
  for (const name of ["git_push", "push", "approve"]) assert.ok((await call(name)).error, name);
  await mcp.close();
  // A person asks for the push and approves it.
  cli("push", "shop", "xenon/total");
  const approve = page.getByRole("button", { name: "Approve with passkey" });
  await approve.waitFor({ timeout: 15000 });
  assert.equal(git(remote, "branch", "--list", "xenon/*"), "");
  const plan = await page.locator("pre", { hasText: "Push one branch" }).innerText();
  assert.ok(plan.includes(commit) && plan.includes("M total.js"));
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "overflow at " + width);
    if (process.env.SHOTS) await page.locator("section", { has: page.locator("#runner-title") }).screenshot({ path: join(process.env.SHOTS, `runner-${width}.png`) });
  }
  await approve.click();
  await wait("push", () => git(remote, "branch", "--list", "xenon/*") !== "");
  assert.equal(git(remote, "rev-parse", "xenon/total"), commit);
  await page.getByText("Recent work").waitFor({ timeout: 15000 });
  // Now a model fixes an imported finding. It is scripted, but speaks the real protocol.
  await page.getByRole("button", { name: "Create key" }).click();
  const client = await page.locator("figure", { hasText: "will not be shown again" }).locator("pre").innerText();
  const report = join(top, "report.sarif");
  writeFileSync(report, JSON.stringify({ version: "2.1.0", runs: [{ tool: { driver: { name: "custom" } }, results: [{ ruleId: "wrong-operator", level: "error", message: { text: "Total subtracts" }, locations: [{ physicalLocation: { artifactLocation: { uri: "total.js" }, region: { startLine: 1 } } }] }] }] }));
  const asClient = { ...env, XENON_KEY: client.trim(), XENON_URL: url };
  execFileSync(process.execPath, ["apps/cli/main.ts", "import", report], { env: asClient });
  const [{ id }] = JSON.parse(execFileSync(process.execPath, ["apps/cli/main.ts", "findings"], { env: asClient, encoding: "utf8" }));
  // The seeded test fails on the old code, so start from a repository where it does not exist yet.
  git(source, "rm", "-q", "total.test.js");
  writeFileSync(join(source, "other.test.js"), 'import test from "node:test";\ntest("runs", () => {});\n');
  git(source, "add", "-A");
  git(source, "commit", "-qm", "two");
  const turns: Turn[] = [
    [{ name: "read_file", args: { path: "total.js" } }],
    [
      { name: "edit_file", args: { path: "total.test.js", new: 'import test from "node:test";\nimport assert from "node:assert";\nimport { total } from "./total.js";\ntest("adds", () => assert.equal(total(2, 2), 4));\n' } },
      { name: "edit_file", args: { path: "total.js", old: "a - b", new: "a + b" } },
    ],
    [{ name: "submit_fix", args: { cause: "total.js subtracts", summary: "It adds now", risk: "None known" } }],
  ];
  let turn = 0;
  const seen: string[] = [];
  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push(body + JSON.stringify(req.headers));
    res.setHeader("content-type", "application/json");
    const probing = body.includes("connection test");
    if (body.includes('"stream":true')) return res.writeHead(400).end("{}");
    res.end(JSON.stringify(bodies.compatible(probing ? (body.includes("ping") ? [{ name: "ping", args: { word: "xenon" } }] : '{"word":"xenon"}') : turns[turn++])));
  }).listen(8828, "127.0.0.1");
  const fixing = start("apps/cli/main.ts", ["runner", "fix", "shop", id], { ...asClient, XENON_MODEL_PROVIDER: "compatible", XENON_MODEL: "scripted", XENON_MODEL_BASE: "http://127.0.0.1:8828/v1" });
  await wait("fix", () => fixing.child.exitCode !== null);
  model.close();
  assert.equal(fixing.child.exitCode, 0, fixing.out.text);
  assert.match(fixing.out.text, /"state": "test-verified"/);
  assert.match(fixing.out.text, /now goes to a model on this machine/);
  await page.getByText(id + " · Test-verified").click({ timeout: 15000 });
  await page.getByText("Remaining risk: None known").waitFor();
  if (process.env.SHOTS) await page.locator("section", { has: page.locator("#runner-title") }).screenshot({ path: join(process.env.SHOTS, "fixes.png") });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  // A Terraform change: merged code, the plan on the screen, a passkey, then the apply.
  mkdirSync(join(source, "infra"));
  writeFileSync(join(source, "infra", "main.tf"), 'resource "terraform_data" "shop" {\n  input = "open"\n}\n');
  git(source, "add", "-A");
  git(source, "commit", "-qm", "infra");
  git(source, "push", "-q", remote, "HEAD");
  const planned = cli("infra", "shop");
  assert.ok(planned.job, JSON.stringify(planned));
  const change = page.locator(".job", { hasText: "Change infrastructure with Terraform" });
  await change.getByText("create terraform_data.shop").waitFor({ timeout: 15000 });
  assert.ok(!readdirSync(join(home, "infra")).some((f) => f.endsWith(".tfstate")));
  await change.getByRole("button", { name: "Approve with passkey" }).click();
  await wait("apply", () => existsSync(join(home, "infra")) && readdirSync(join(home, "infra")).some((f) => f.endsWith(".tfstate")));
  await page.getByText("Checked afterwards: the code and what is there agree.").waitFor({ state: "attached", timeout: 30000 });
  assert.match(cli("infra", "shop").done, /Nothing to change/);
  // The sites screen. The runner's part is played here, because there is no public site to visit.
  await page.getByLabel("Host name of the site").fill("shop.example.com");
  await page.getByRole("button", { name: "Add and allow checks" }).click();
  await page.getByText("shop.example.com · Not proven yet").waitFor();
  await page.getByText(/^xenon-site=[0-9a-f-]{36}$/).waitFor();
  const asRunner = async (step: string, body: object) => {
    const { key } = JSON.parse(readFileSync(join(home, "runner.json"), "utf8"));
    const res = await fetch(url + "/api/runner/" + step, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + key }, body: JSON.stringify({ host: "shop.example.com", ...body }) });
    assert.equal(res.status, 200, await res.text());
  };
  // A file proof: the server checks DNS proofs itself, and there is no real record here.
  await asRunner("site-proof", { how: "file" });
  await asRunner("site-report", { live: commit, results: [{ check: "Certificate", ok: true, detail: "Trusted, and valid for 60 more days." }, { check: "Cookies", ok: false, detail: "id lacks Secure" }, { check: "Known-vulnerable libraries", ok: null, detail: "No library names its version here, so nothing could be looked up." }] });
  await page.getByText("shop.example.com · 1 problem").click({ timeout: 15000 });
  await page.getByText("Problem · Cookies: id lacks Secure").waitFor();
  // Probe now: until a runner has asked about the site, nobody can be sent.
  const probe = page.getByRole("button", { name: "Probe now" });
  await page.getByText("No runner knows this site yet.", { exact: false }).waitFor();
  assert.ok(await probe.isDisabled());
  await asRunner("site", {});
  await page.getByText("Checked by laptop.").waitFor({ timeout: 15000 });
  await probe.click();
  // The real runner takes the job. Its projects.json has no site for this host, so it refuses.
  await page.getByText("Failed: No project on this runner checks shop.example.com.").waitFor({ timeout: 30000 });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "overflow at " + width);
    if (process.env.SHOTS) await page.locator("section", { has: page.locator("#runner-title") }).screenshot({ path: join(process.env.SHOTS, `sites-${width}.png`) });
  }
  await page.getByRole("button", { name: "Stop checks" }).click();
  await page.getByText("shop.example.com · Stopped").waitFor();
  await page.getByRole("button", { name: "Remove shop.example.com" }).click();
  await page.getByText("shop.example.com · Stopped").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Revoke laptop" }).click();
  await wait("revoked runner stops", () => runner!.child.exitCode !== null);
  assert.deepEqual(problems, []);
  // No credential ended up in the server's data, its log or the runner's log.
  const { key } = JSON.parse(readFileSync(join(home, "runner.json"), "utf8"));
  const files = readdirSync(join(top, "data"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  const everything = files.map((f) => readFileSync(join(f.parentPath, f.name), "latin1")).join() + server.out.text + runner.out.text;
  for (const secret of [key, code, env.XENON_GIT_TOKEN, env.XENON_T_READ, env.XENON_T_WRITE, client.trim()]) assert.ok(!everything.includes(secret) && !seen.join().includes(secret));
  assert.equal(execFileSync("docker", ["ps", "-aq", "--filter", "label=xenon.sandbox"], { encoding: "utf8" }).trim(), "");
  console.log("Runner workflow OK");
} catch (e) {
  console.error(server.out.text.slice(-1500), runner?.out.text.slice(-1500));
  throw e;
} finally {
  await mcp.close().catch(() => {});
  await browser.close();
  server.child.kill();
  runner?.child.kill();
  rmSync(top, { recursive: true, force: true });
}
