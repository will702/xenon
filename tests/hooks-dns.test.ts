import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
// A public-looking name that DNS points at this machine.
vi.mock("node:dns", async (real) => {
  const dns = await real<typeof import("node:dns")>();
  return {
    ...dns,
    lookup: (host: string, o: unknown, done: (e: Error | null, list: { address: string; family: number }[]) => void) =>
      host === "hooks.example.com" ? done(null, [{ address: "127.0.0.1", family: 4 }]) : dns.lookup(host, o as never, done as never),
  };
});
const { pinnedFetch } = await import("../apps/server/bindings.ts");
const { deliver } = await import("../apps/api/events.ts");
const { harness, jar } = await import("./harness.ts");
const { passkey } = await import("./passkey.ts");
it("refuses a webhook whose name leads to a private address, without connecting", async () => {
  let reached = 0;
  const local = createServer((_, res) => (reached++, res.end("ok")));
  await new Promise<void>((done) => local.listen(443, "127.0.0.1", done).on("error", () => done()));
  try {
    const h = harness({ XENON_FEATURES: "accounts,jobs,webhooks", XENON_ORIGIN: "http://localhost", XENON_SECRET: "s".repeat(40), EGRESS: pinnedFetch });
    const web = jar(h), key = passkey("http://localhost");
    await web.go("session", {});
    await web.go("account/register", key.create(await (await web.go("account/register-options", { name: "t" })).json()));
    // The name itself is public, so it is accepted; the address is checked each time it is used.
    expect((await web.go("hooks/add", { kind: "webhook", url: "https://hooks.example.com/in", events: ["report.imported"] })).status).toBe(200);
    const [hook] = ((await (await web.go("hooks")).json()) as any).hooks;
    const test = (await (await web.go("hooks/test", { id: hook.id })).json()) as any;
    expect(test.ok).toBe(false);
    expect(test.error).toContain("could not be reached");
    await deliver(h.env as never);
    expect(reached).toBe(0);
  } finally {
    local.close();
  }
});
