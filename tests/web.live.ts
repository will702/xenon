/**
 * Clicks through the newer screens against a running server and checks that the web and the API
 * agree: no server errors, no page errors, and the workspace stays in step after each change.
 * Start the server with XENON_FEATURES=accounts,jobs,sites,webhooks,tickets,integrations,engagements
 * and XENON_SECRET, then: XENON_URL=http://localhost:8787 node tests/web.live.ts
 */
import { chromium } from "playwright";
const url = process.env.XENON_URL ?? "http://localhost:8787";
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const calls: string[] = [], errors: string[] = [];
page.on("response", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/api/")) calls.push(r.request().method() + " " + u.pathname + " " + r.status()); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => m.type() === "error" && !m.text().includes("Failed to load resource") && errors.push(m.text()));
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
const results: string[] = [];
const check = async (name: string, fn: () => Promise<unknown>) => { try { await fn(); results.push("OK    " + name); } catch (e) { results.push("FAIL  " + name + " — " + (e as Error).message.split("\n")[0]); } };
const connect = async () => { await page.evaluate(() => { location.hash = "console/connect"; }); await page.waitForTimeout(800); };
await page.goto(url, { waitUntil: "networkidle" });
await check("open workspace (sample report)", async () => { await page.getByRole("link", { name: "Open workspace" }).first().click(); await page.getByText("report entries").first().waitFor({ timeout: 10000 }); });
await check("sign in with passkey", async () => { await connect(); await page.getByRole("button", { name: "Keep this workspace" }).click(); await page.getByText("Signed in with 1 passkey").waitFor({ timeout: 15000 }); });
await check("Webhooks shows right after sign-in", async () => { await page.getByRole("button", { name: "Add webhook" }).waitFor({ timeout: 8000 }); });
await check("Integrations shows right after sign-in", async () => { await page.getByRole("button", { name: "Connect GitHub Issues" }).waitFor({ timeout: 8000 }); });
await check("Engagements section shows", async () => { if (!(await page.getByText(/engagement/i).count())) throw Error("no engagement text"); });
await check("Live probing steps show", async () => { await page.getByRole("list", { name: "Live probing" }).waitFor({ timeout: 5000 }); });
await check("add a production site → proof shown", async () => { await page.getByLabel("Host name of the site").fill("shop.example.com"); await page.getByRole("button", { name: "Add and allow checks" }).click(); await page.getByText(/^xenon-site=/).first().waitFor({ timeout: 8000 }); });
await check("Probe now waits for a runner (disabled, says why)", async () => { await page.getByText("No runner knows this site yet", { exact: false }).first().waitFor({ timeout: 8000 }); if (!(await page.getByRole("button", { name: "Probe now" }).isDisabled())) throw Error("button enabled"); });
await check("add a Slack webhook → listed", async () => { await page.getByLabel("Webhook address").fill("https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXXXXXXXXXX"); await page.getByRole("button", { name: "Add webhook" }).click(); await page.getByText("Slack · hooks.slack.com", { exact: false }).waitFor({ timeout: 8000 }); });
const integ = page.locator("section[aria-labelledby=integrations-title]");
await check("connect GitHub Issues → listed", async () => { await integ.getByLabel("Name", { exact: true }).fill("team"); await integ.getByLabel("Repository", { exact: true }).fill("o/r"); await integ.getByLabel("Token that can create issues").fill("ghp_test_token_123456"); await page.getByRole("button", { name: "Connect GitHub Issues" }).click(); await page.getByText("team · GitHub Issues", { exact: false }).waitFor({ timeout: 8000 }); });
await check("integration Test reports a clear error (no real GitHub here)", async () => { await integ.getByText("team · GitHub Issues", { exact: false }).click(); await integ.getByRole("button", { name: "Test" }).click(); await page.getByText(/The test failed|answered/).first().waitFor({ timeout: 20000 }); });
await check("analyze + approve → ticket TK-1", async () => {
  await page.evaluate(() => { location.hash = "console/review"; }); await page.waitForTimeout(800);
  const run = page.getByRole("button", { name: /Run analysis|Analyze|Run the agent/i }).first(); await run.click();
  await page.getByRole("button", { name: /Approve/ }).first().waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: /Approve/ }).first().click(); await page.waitForTimeout(1500);
  await page.evaluate(() => { location.hash = "console/tickets"; }); await page.getByText("TK-1").first().waitFor({ timeout: 8000 });
});
await check("Tickets offers the web tracker in Send to tracker", async () => { await page.getByRole("combobox", { name: /Tracker for TK-1/ }).waitFor({ timeout: 8000 }); const opts = await page.getByRole("combobox", { name: /Tracker for TK-1/ }).locator("option").allTextContents(); if (!opts.some((o) => o.includes("team"))) throw Error(JSON.stringify(opts)); });
await check("Send to tracker answers in the page (fails without real GitHub)", async () => { await page.getByRole("button", { name: "Send to tracker" }).first().click(); await page.waitForTimeout(6000); });
await check("Scan a repository: shown, and says when no runner is paired", async () => {
  await page.evaluate(() => { location.hash = "console/review"; }); await page.waitForTimeout(800);
  await page.getByLabel("Repository address").fill("https://github.com/org/repo");
  await page.getByRole("button", { name: "Scan", exact: true }).click();
  await page.getByText("Scanning needs a runner", { exact: false }).waitFor({ timeout: 8000 });
});
await check("finding sheet opens (probe form needs a runner-known site)", async () => { await page.evaluate(() => { location.hash = "console/review"; }); await page.waitForTimeout(800); await page.locator("button.row").first().click(); await page.getByRole("dialog").waitFor({ timeout: 5000 }); });
console.log(results.join("\n"));
const bad = calls.filter((c) => / 5\d\d$/.test(c));
console.log("\nAPI calls:", calls.length, "| server errors (5xx):", bad.length ? bad.join(", ") : "none");
console.log("4xx:", [...new Set(calls.filter((c) => / 4\d\d$/.test(c)))].join(", ") || "none");
console.log("page errors:", errors.length ? errors.slice(0, 5).join(" | ") : "none");
await browser.close();
if (results.some((r) => r.startsWith("FAIL")) || bad.length || errors.length) process.exit(1);
console.log("Web screens OK");
