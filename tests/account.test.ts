import { expect, it, vi } from "vitest";
import { purge } from "../apps/api/index.ts";
import { verifyChain, type Entry } from "../packages/shared/seal.ts";
import { fake } from "./fakes.ts";
import { harness, jar } from "./harness.ts";
import { passkey } from "./passkey.ts";
const origin = "http://localhost";
const on = { XENON_FEATURES: "accounts", XENON_ORIGIN: origin };
type Web = ReturnType<typeof jar>;
type Key = ReturnType<typeof passkey>;
const read = async (res: Response) => (await res.json()) as any;
async function register(web: Web, key: Key) {
  const options = await read(await web.go("account/register-options", { name: "Test" }));
  return web.go("account/register", key.create(options));
}
async function signIn(web: Web, key: Key) {
  const options = await read(await web.go("account/signin-options", {}));
  return web.go("account/signin", key.get(options));
}
async function member(h: ReturnType<typeof harness>) {
  const web = jar(h),
    key = passkey(origin);
  await web.go("session", {});
  expect((await register(web, key)).status).toBe(200);
  return { web, key };
}
const later = (ms: number) => vi.useFakeTimers({ now: Date.now() + ms, toFake: ["Date"] });
it("turns a guest workspace into an account and keeps its ledger", async () => {
  const h = harness(on),
    web = jar(h),
    key = passkey(origin);
  await web.go("session", {});
  await web.go("analyze", { version: 0 });
  const guest = web.cookies.get("xenon_session")!;
  expect((await register(web, key)).status).toBe(200);
  const state = await web.state();
  expect(state.version).toBe(2);
  expect(state.run!.drafts).toHaveLength(3);
  const proof = await read(await web.go("proof"));
  expect(await verifyChain(proof.entries as Entry[], proof.state)).toMatchObject({ ok: true, sealed: 3 });
  // The old guest cookie no longer opens it.
  const old = jar(h);
  old.cookies.set("xenon_session", guest);
  expect((await old.go("state")).status).toBe(401);
  // Another browser gets in with the passkey.
  const second = jar(h);
  expect((await signIn(second, key)).status).toBe(200);
  expect((await second.state()).version).toBe(2);
  // Neither cookie value is stored.
  const token = second.cookies.get("xenon_account")!;
  expect(JSON.stringify(h.db.prepare("SELECT * FROM sessions").all())).not.toContain(token);
  // Signing out ends the session on the server, not only in the browser.
  await second.go("account/signout", {});
  expect(second.cookies.has("xenon_account")).toBe(false);
  second.cookies.set("xenon_account", token);
  expect((await second.go("state")).status).toBe(401);
  expect((await web.go("state")).status).toBe(200);
  // The workspace outlives the sessions, which do expire.
  expect(await purge(h.env as never, Date.now() + 400 * 86400000)).toBe(0);
  expect((await web.go("state")).status).toBe(401);
  expect((await signIn(web, key)).status).toBe(200);
  expect((await web.state()).version).toBe(2);
});
it("refuses replayed, foreign, unverified and unknown passkey answers", async () => {
  const h = harness(on),
    { key } = await member(h),
    web = jar(h);
  const options = async () => read(await web.go("account/signin-options", {}));
  const used = key.get(await options());
  expect((await web.go("account/signin", used)).status).toBe(200);
  await web.go("account/signout", {});
  expect((await web.go("account/signin", used)).status).toBe(400);
  expect((await web.go("account/signin", key.get(await options(), "https://evil.example"))).status).toBe(401);
  // Present, but the person was not checked by PIN or fingerprint.
  expect((await web.go("account/signin", key.get(await options(), origin, 0x01))).status).toBe(401);
  expect((await web.go("account/signin", passkey(origin).get(await options()))).status).toBe(401);
  const forged = { ...passkey(origin).get(await options()), id: key.id, rawId: key.id };
  expect((await web.go("account/signin", forged)).status).toBe(401);
  expect((await web.go("account/signin", key.get({ challenge: "bWFkZS11cA" }))).status).toBe(400);
  // A registration challenge cannot be used to sign in.
  await web.go("session", {});
  const other = await read(await web.go("account/register-options", { name: "x" }));
  expect((await web.go("account/signin", key.get(other))).status).toBe(400);
  const slow = key.get(await options());
  later(6 * 60000);
  try {
    expect((await web.go("account/signin", slow)).status).toBe(400);
  } finally {
    vi.useRealTimers();
  }
  expect(web.cookies.has("xenon_account")).toBe(false);
});
it("keeps accounts apart", async () => {
  const h = harness(on),
    a = await member(h),
    b = await member(h);
  const id = (await read(await a.web.go("account"))).workspaces[0].id as string;
  expect((await b.web.go("account/open", { space: id })).status).toBe(400);
  expect(JSON.stringify(await read(await b.web.go("account")))).not.toContain(id);
  // Even a session row pointing at someone else's workspace opens nothing.
  h.db.prepare("UPDATE sessions SET space=? WHERE space<>?").run(id, id);
  expect((await b.web.go("state")).status).toBe(401);
  expect((await a.web.go("state")).status).toBe(200);
});
it("manages workspaces and asks for the passkey again before anything lasting", async () => {
  const h = harness(on),
    { web, key } = await member(h);
  expect((await web.go("account/create", { name: "Payments" })).status).toBe(200);
  expect(await web.state()).toMatchObject({ project: "Payments", demo: false, findings: [] });
  expect((await web.go("account/remove", { confirm: "payments" })).status).toBe(400);
  later(11 * 60000);
  try {
    expect((await web.go("account/remove", { confirm: "Payments" })).status).toBe(403);
    expect((await web.go("account/register-options", { name: "x" })).status).toBe(403);
    expect((await web.go("state")).status).toBe(200);
    await signIn(web, key);
    // Confirming keeps the workspace that was open.
    expect((await web.state()).project).toBe("Payments");
    expect((await web.go("account/remove", { confirm: "Payments" })).status).toBe(200);
  } finally {
    vi.useRealTimers();
  }
  expect((await web.state()).project).toBe("PasarKita");
  expect(h.db.prepare("SELECT count(*) n FROM spaces").get()!.n).toBe(1);
  expect(h.db.prepare("SELECT count(DISTINCT space) n FROM history").get()!.n).toBe(1);
  const spare = passkey(origin);
  expect((await register(web, spare)).status).toBe(200);
  expect((await signIn(jar(h), spare)).status).toBe(200);
});
it("leaves nothing behind when two sign-ups race for one workspace", async () => {
  const h = harness(on),
    web = jar(h);
  await web.go("session", {});
  const twin = jar(h);
  twin.cookies.set("xenon_session", web.cookies.get("xenon_session")!);
  const results = await Promise.all([register(web, passkey(origin)), register(twin, passkey(origin))]);
  expect(results.map((r) => r.status).filter((s) => s === 200)).toHaveLength(1);
  for (const table of ["users", "passkeys", "sessions"])
    expect(h.db.prepare("SELECT count(*) n FROM " + table).get()!.n, table).toBe(1);
});
it("keeps guests and client keys out of account actions, and stays off unless configured", async () => {
  const h = harness(on),
    guest = jar(h);
  await guest.go("session", {});
  for (const step of ["open", "create", "remove"])
    expect((await guest.go("account/" + step, { name: "x", space: "x", confirm: "PasarKita" })).status).toBe(401);
  for (const env of [{}, { XENON_FEATURES: "accounts" }, { ...on, XENON_ORIGIN: "https://xenon.example.com" }]) {
    const web = jar(harness(env));
    await web.go("session", {});
    expect(await read(await web.go("account"))).toEqual({ enabled: false });
    expect((await web.go("account/signin-options", {})).status).toBe(400);
    expect((await web.go("state")).status).toBe(200);
  }
});
it("saves a model key for an account only, encrypted, and lets its client key use it", async () => {
  const secret = "sk-test-KEY0123456789",
    own = { XENON_FEATURES: "accounts,providers", XENON_SECRET: "s".repeat(32), XENON_ORIGIN: origin };
  const h = harness(own),
    guest = jar(h),
    choice = { provider: "anthropic", model: "claude-opus-5-5", key: secret, save: "on" };
  await guest.go("session", {});
  expect((await guest.go("connect", { version: 0, ...choice })).status).toBe(401);
  const { web, key } = await member(h);
  later(11 * 60000);
  try {
    expect((await web.go("connect", { version: 1, ...choice })).status).toBe(403);
    await signIn(web, key);
    expect((await web.go("connect", { version: 1, ...choice })).status).toBe(200);
  } finally {
    vi.useRealTimers();
  }
  expect(web.cookies.has("xenon_model")).toBe(false);
  const dump = () => JSON.stringify(["keys", "spaces", "history"].map((t) => h.db.prepare("SELECT * FROM " + t).all()));
  expect(dump()).not.toContain(secret);
  expect(JSON.stringify(await web.state())).not.toContain(secret);
  const { key: bearer } = await read(await web.go("key", { version: 2 }));
  const { sent } = fake("anthropic", () => [{ name: "inventory" }]);
  const run = await h.browser()("analyze", { version: 3 }, bearer);
  vi.unstubAllGlobals();
  expect(run.status).toBe(503);
  expect(sent[0].headers["x-api-key"]).toBe(secret);
  // Copied to another workspace, the row opens nothing.
  const other = await member(h);
  await other.web.go("connect", { version: 1, ...choice, key: "another-key" });
  h.db.exec("UPDATE keys SET sealed=(SELECT sealed FROM keys ORDER BY rowid LIMIT 1)");
  expect((await other.web.state()).engine.blocked).toContain("can no longer be opened");
  expect((await web.state()).engine).toMatchObject({ saved: true });
  // Choosing a session key, disconnecting and deleting all remove the saved one.
  const count = () => h.db.prepare("SELECT count(*) n FROM keys").get()!.n;
  await web.go("connect", { version: 3, ...choice, save: undefined });
  expect(count()).toBe(1);
  await other.web.go("disconnect", { version: 2 });
  expect(count()).toBe(0);
  await web.go("connect", { version: 4, ...choice });
  expect(count()).toBe(1);
  await web.go("account/remove", { confirm: "PasarKita" });
  expect(count()).toBe(0);
});
