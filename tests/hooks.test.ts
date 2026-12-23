import { expect, it } from "vitest";
import { connectors, event } from "../packages/connectors/index.ts";
import { deliver, tries } from "../apps/api/events.ts";
import { erase } from "../apps/api/space.ts";
import { purge } from "../apps/api/index.ts";
import { harness, jar } from "./harness.ts";
import { passkey } from "./passkey.ts";
import { examples } from "./connectors.test.ts";
import { service, type Answer } from "./services.ts";
const origin = "http://localhost";
const secret = "s".repeat(40);
const read = async (res: Response) => (await res.json()) as any;
/** The delivery that starts after the answer runs on its own; let it finish. */
const settle = () => new Promise((done) => setTimeout(done, 100));
const slackUrl = "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXXXXXXXXXX";
const discordUrl = "https://discord.com/api/webhooks/123456789012/abcdefghijklmnopqrstuvwxyz-0123";
const plainUrl = "https://hooks.example.com/xenon/7f3a";
async function setup(answer: () => Answer = () => ({ status: 204 })) {
  const out = service((r) => answer());
  const h = harness({ XENON_FEATURES: "accounts,jobs,sites,webhooks", XENON_ORIGIN: origin, XENON_SECRET: secret, EGRESS: (url: string, init: RequestInit) => out.send(url, init) });
  const web = jar(h),
    key = passkey(origin);
  await web.go("session", {});
  expect((await web.go("account/register", key.create(await read(await web.go("account/register-options", { name: "t" }))))).status).toBe(200);
  const space = String(h.db.prepare("SELECT space FROM sessions ORDER BY rowid DESC LIMIT 1").get()!.space);
  const state = async () => read(await web.go("state"));
  const add = async (kind: string, url: string, events = ["report.imported", "ticket.approved"]) => web.go("hooks/add", { kind, url, events });
  const report = (title: string) => ({
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "t" } }, results: [{ ruleId: "R", level: "error", message: { text: title }, locations: [{ physicalLocation: { artifactLocation: { uri: "src/secret-path.js" } } }] }] }],
  });
  const row = (sql: string, ...a: unknown[]) => h.db.prepare(sql).get(...(a as string[])) as any;
  return { h, web, space, out, state, add, report, row };
}
it("takes only public https webhook addresses of the right kind, and keeps them sealed", async () => {
  const t = await setup();
  for (const [kind, url] of [
    ["webhook", "http://hooks.example.com/x"], ["webhook", "https://10.0.0.1/x"], ["webhook", "https://localhost/x"],
    ["webhook", "https://hooks.example.com/x?token=1"], ["webhook", "https://user:pw@hooks.example.com/x"],
    ["slack", "https://hooks.slack.com.evil.example/services/T/B/x"], ["discord", plainUrl], ["slack", discordUrl],
  ])
    expect((await t.add(kind, url)).status, url).toBe(400);
  const made = await read(await t.add("webhook", plainUrl));
  expect(made.signing).toMatch(/^[A-Za-z0-9+/]{40,}=*$/);
  expect(await read(await t.add("slack", slackUrl))).not.toHaveProperty("signing");
  expect((await t.add("discord", discordUrl)).status).toBe(200);
  const { hooks } = await read(await t.web.go("hooks"));
  expect(hooks.map((h: any) => h.host)).toEqual(["hooks.example.com", "hooks.slack.com", "discord.com"]);
  // The address is nowhere in the database or in what the page gets.
  const all = JSON.stringify(t.h.db.prepare("SELECT * FROM hooks").all()) + JSON.stringify(hooks);
  for (const url of [plainUrl, slackUrl, discordUrl]) expect(all).not.toContain(new URL(url).pathname);
  // Guests, client keys and other actors cannot manage hooks.
  const guest = jar(t.h);
  await guest.go("session", {});
  expect((await guest.go("hooks/add", { kind: "webhook", url: plainUrl, events: ["fix.state"] })).status).toBe(401);
  const off = harness({ XENON_FEATURES: "accounts", XENON_ORIGIN: origin, XENON_SECRET: secret });
  expect((await jar(off).go("hooks")).status).toBe(400);
});
it("sends only the contract's fields, signed, after the change went through", async () => {
  const t = await setup();
  const { signing } = await read(await t.add("webhook", plainUrl));
  await t.add("slack", slackUrl);
  const s = await t.state();
  // A secret in a finding's title, and its path, must never leave.
  expect((await t.web.go("import", { version: s.version, report: t.report("password=hunter2 in src/secret-path.js") })).status).toBe(200);
  await settle();
  const posts = t.out.seen.filter((r) => r.method === "POST");
  expect(posts.map((r) => r.url.host).sort()).toEqual(["hooks.example.com", "hooks.slack.com"]);
  const plain = posts.find((r) => r.url.host === "hooks.example.com")!;
  const body = JSON.parse(plain.body);
  expect(event.parse(body)).toEqual(body);
  expect(body).toMatchObject({ type: "report.imported", levels: { error: 1 }, link: origin + "/" });
  for (const r of posts) {
    expect(r.body).not.toContain("hunter2");
    expect(r.body).not.toContain("secret-path");
  }
  // The receiver can check the signature with the secret it was shown once.
  const [, at, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(plain.headers["x-xenon-signature"])!;
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(signing), (c) => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(at + "." + plain.body))), (b) => b.toString(16).padStart(2, "0")).join("");
  expect(mac).toBe(want);
  expect(plain.headers["x-xenon-event-id"]).toBe(body.id);
  // A change that did not go through queues nothing.
  const before = t.row("SELECT count(*) n FROM outbox").n;
  expect((await t.web.go("import", { version: s.version, report: t.report("again") })).status).toBe(409);
  expect(t.row("SELECT count(*) n FROM outbox").n).toBe(before);
});
it("never lets a dead destination fail the change, tries again later, and gives up visibly", async () => {
  let answer: Answer = { status: 500 };
  const t = await setup(() => answer);
  await t.add("webhook", plainUrl);
  const s = await t.state();
  expect((await t.web.go("import", { version: s.version, report: t.report("x") })).status).toBe(200);
  await settle();
  let now = Date.now();
  const first = t.row("SELECT * FROM outbox");
  expect(first).toMatchObject({ status: "pending", attempts: 1, last: "The webhook answered 500." });
  // Not before its time.
  const posts = () => t.out.seen.filter((r) => r.method === "POST").length;
  const sent = posts();
  await deliver(t.h.env as never, { now: now + 1000 });
  expect(posts()).toBe(sent);
  // A 429 waits as long as it was asked to.
  answer = { status: 429, headers: { "retry-after": "900" } };
  now = first.next;
  await deliver(t.h.env as never, { now });
  expect(t.row("SELECT next FROM outbox").next).toBe(now + 900000);
  answer = { drop: true };
  for (let i = 0; i < tries; i++) {
    now = t.row("SELECT next FROM outbox").next;
    await deliver(t.h.env as never, { now });
  }
  expect(t.row("SELECT status,attempts FROM outbox")).toMatchObject({ status: "failed", attempts: tries });
  const [hook] = (await read(await t.web.go("hooks"))).hooks;
  expect(hook.failed).toContain("could not be reached");
  expect(hook.given).toBe(1);
}, 30000);
it("sends the same event again after a break, so the receiver can tell by its ID", async () => {
  let seen = 0;
  const t = await setup(() => (++seen === 1 ? { drop: true } : { status: 200 }));
  await t.add("webhook", plainUrl);
  await t.web.go("import", { version: (await t.state()).version, report: t.report("x") });
  await settle();
  // As if the process died after sending: the lease runs out and it goes again.
  t.h.db.prepare("UPDATE outbox SET next=0").run();
  await deliver(t.h.env as never);
  const ids = t.out.seen.filter((r) => r.method === "POST").map((r) => r.headers["x-xenon-event-id"]);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(1);
  expect(t.row("SELECT status FROM outbox").status).toBe("sent");
});
it("asks Discord to wait, tests a hook on request, and forgets everything with the workspace", async () => {
  const t = await setup();
  await t.add("discord", discordUrl, ["fix.state"]);
  const [hook] = (await read(await t.web.go("hooks"))).hooks;
  expect(await read(await t.web.go("hooks/test", { id: hook.id }))).toEqual({ ok: true });
  const post = t.out.seen.find((r) => r.method === "POST")!;
  expect(post.url.searchParams.get("wait")).toBe("true");
  expect(JSON.parse(post.body).allowed_mentions).toEqual({ parse: [] });
  expect((await t.web.go("hooks/switch", { id: hook.id, on: false })).status).toBe(200);
  await erase(t.h.env as never, t.space);
  expect(t.row("SELECT count(*) n FROM hooks").n + t.row("SELECT count(*) n FROM outbox").n).toBe(0);
});
it("writes a message for every event and target, where nothing outside can become a link or a mention", () => {
  const hostile = "<!channel> @everyone [x](https://evil.example) `";
  for (const target of ["slack", "discord", "webhook"] as const)
    for (const e of [...examples, { ...examples[2], check: hostile } as typeof examples[number]]) {
      const body = connectors[target]().message!(e);
      const text = JSON.stringify(body);
      expect(text.length, target + " " + e.type).toBeGreaterThan(10);
      if (target === "slack") {
        expect(text).not.toContain("<!channel>");
        expect((body as any).blocks[0].text.verbatim).toBe(true);
      }
      if (target === "discord") {
        expect((body as any).allowed_mentions).toEqual({ parse: [] });
        expect((body as any).content.length).toBeLessThanOrEqual(2000);
        // Inside one code span: no link, no mention, no stray backtick.
        if (e.type === "site.problem" && e.check === hostile) expect((body as any).content).toContain("`<!channel> @everyone [x](https://evil.example) '`");
      }
      if (target === "webhook") expect(body).toEqual(e);
    }
});
it("leases each row at its own time, takes a few per hook, and does not mind a large answer", async () => {
  let answer: Answer = { status: 500 };
  const t = await setup(() => answer);
  await t.add("webhook", plainUrl);
  for (let i = 0; i < 5; i++) await t.web.go("import", { version: (await t.state()).version, report: t.report("x" + i) });
  await settle();
  const due = () => t.h.db.prepare("UPDATE outbox SET next=1").run();
  const posts = () => t.out.seen.filter((r) => r.method === "POST").length;
  due();
  const before = posts();
  await deliver(t.h.env as never, { limit: 100 });
  expect(posts() - before).toBe(3);
  // More than the 64 KB the connectors read: the receiver has it all the same.
  answer = { status: 200, text: "x".repeat(1 << 20) };
  due();
  await deliver(t.h.env as never, { space: t.space });
  expect(t.row("SELECT count(*) n FROM outbox WHERE status='sent'").n).toBe(5);
});
it("forgets old deliveries, and adds no hook when its log entry cannot be written", async () => {
  const t = await setup();
  await t.add("webhook", plainUrl);
  await t.web.go("import", { version: (await t.state()).version, report: t.report("x") });
  await settle();
  // Someone else writes between reading the workspace and adding the hook.
  const db = t.h.env.DB,
    batch = db.batch.bind(db);
  db.batch = (async (list: D1PreparedStatement[]) => {
    db.batch = batch;
    t.h.db.prepare("UPDATE spaces SET version=version+1 WHERE id=?").run(t.space);
    return batch(list);
  }) as typeof db.batch;
  expect((await t.add("slack", slackUrl)).status).toBe(409);
  expect(t.row("SELECT count(*) n FROM hooks WHERE kind='slack'").n).toBe(0);
  await purge(t.h.env as never, Date.now() + 29 * 86400000);
  expect(t.row("SELECT count(*) n FROM outbox").n).toBe(1);
  await purge(t.h.env as never, Date.now() + 31 * 86400000);
  // Last, since this far ahead the session has expired too.
  expect(t.row("SELECT count(*) n FROM outbox").n).toBe(0);
});
