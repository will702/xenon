import { execFile } from "node:child_process";
import { generateKeyPairSync, sign as nodeSign, verify as nodeVerify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { checkpoint } from "../apps/api/checkpoint.ts";
import { checkAnchors, fromDer, logged, pem, sign, toDer, type Signed } from "../packages/shared/checkpoint.ts";
import { genesis, seal, sha256, verifyChain, type Entry } from "../packages/shared/seal.ts";
import { harness, jar } from "./harness.ts";
import { passkey } from "./passkey.ts";
const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    privateKey,
    secret: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    open: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
};
const publisher = pair(),
  rekor = pair();
const settings = {
  XENON_FEATURES: "accounts,checkpoints",
  XENON_ORIGIN: "http://localhost",
  XENON_CHECKPOINT_KEY: publisher.secret,
  XENON_CHECKPOINT_REPO: "example/ledger",
  XENON_CHECKPOINT_TOKEN: "git-token-123",
  XENON_CHECKPOINT_LOG: "https://log.example",
};
const read = async (res: Response) => (await res.json()) as any;
/** GitHub and the transparency log, in memory. `lose` drops the answer after the work is done. */
function world() {
  const git = new Map<string, string>(),
    log = new Map<string, object>();
  const w = { git, log, lose: 0, calls: [] as string[] };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname, host } = new URL(url);
    w.calls.push((init.method ?? "GET") + " " + host);
    const answer = (body: object, status: number, headers = {}) => {
      if (init.method && w.lose-- > 0) throw Error("connection lost");
      return Response.json(body, { status, headers });
    };
    if (host === "api.github.com") {
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer git-token-123");
      if (init.method !== "PUT")
        return git.has(pathname) ? Response.json({ content: git.get(pathname) }) : Response.json({}, { status: 404 });
      if (git.has(pathname)) return answer({}, 422);
      git.set(pathname, JSON.parse(String(init.body)).content);
      return answer({}, 201);
    }
    if (init.method !== "POST") return Response.json(log.get(pathname.split("/").at(-1)!));
    const body = btoa(JSON.stringify(JSON.parse(String(init.body)))),
      id = await sha256(body);
    if (log.has(id)) return answer({}, 409, { location: "/api/v1/log/entries/" + id });
    const entry = { body, integratedTime: 1790000000, logID: "aa", logIndex: log.size };
    const signedEntryTimestamp = nodeSign("sha256", Buffer.from(JSON.stringify(entry)), rekor.privateKey).toString("base64");
    log.set(id, { [id]: { ...entry, verification: { signedEntryTimestamp, inclusionProof: {} } } });
    return answer(log.get(id)!, 201);
  });
  return w;
}
async function member(h: ReturnType<typeof harness>) {
  const web = jar(h),
    key = passkey("http://localhost");
  await web.go("session", {});
  const options = await read(await web.go("account/register-options", { name: "t" }));
  expect((await web.go("account/register", key.create(options))).status).toBe(200);
  return web;
}
const publish = (h: ReturnType<typeof harness>) => checkpoint(h.env as never, new Date("2026-12-18T00:00:00Z"), rekor.open);
const files = (w: ReturnType<typeof world>) =>
  [...w.git].sort().map(([, v]) => Buffer.from(v, "base64").toString());
const folders: string[] = [];
async function tool(proof: object, published?: string[], key = publisher.open, extra: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "xenon-verify-"));
  folders.push(dir);
  const ledger = join(dir, "ledger");
  writeFileSync(ledger, JSON.stringify(proof));
  writeFileSync(join(dir, "key.pem"), pem(key));
  published?.forEach((f, i) => f && writeFileSync(join(dir, String(i + 1).padStart(8, "0") + ".json"), f));
  const args = ["apps/verify/main.ts", ledger, ...(published ? ["--key", join(dir, "key.pem"), "--checkpoints", dir] : []), ...extra];
  return promisify(execFile)(process.execPath, args).then(
    ({ stdout }) => ({ code: 0, out: stdout }),
    (e) => ({ code: e.code as number, out: e.stdout + e.stderr }),
  );
}
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** What a dishonest operator can do: change the past and seal everything again. */
async function rebuild(entries: Entry[]) {
  let prev = genesis;
  const out = [];
  for (const e of entries) {
    const next = { ...e, prev, event: e.version === 1 ? "Nothing happened" : e.event };
    out.push({ ...next, hash: (prev = await seal(next)) });
  }
  return out;
}
it("signs in the form the rest of the world reads", async () => {
  for (let i = 0; i < 40; i++) {
    const s = await sign(publisher.secret, "body " + i);
    expect(s.key).toBe(publisher.open);
    expect(nodeVerify("sha256", Buffer.from(s.body), pem(s.key), Buffer.from(s.signature, "base64"))).toBe(true);
    const der = Uint8Array.from(Buffer.from(s.signature, "base64"));
    expect(toDer(fromDer(der))).toEqual(der);
    expect(() => fromDer(der.slice(0, -1))).toThrow();
  }
});
it("seals who acted and which report was stored, and still reads older entries", async () => {
  const h = harness(),
    web = jar(h);
  await web.go("session", {});
  await web.go("import", { version: 0, demo: true });
  const { key } = await read(await web.go("key", { version: 1 }));
  await h.browser()("analyze", { version: 2 }, key);
  const { entries, state } = (await read(await web.go("proof"))) as { entries: Entry[]; state: string };
  expect(entries.map((e) => [e.format, e.actor])).toEqual([[2, "guest"], [2, "guest"], [2, "guest"], [2, "client"]]);
  expect(entries[1].evidence).toBe(await sha256([...h.uploads.values()][0]));
  for (const change of [{ actor: "guest" }, { evidence: "00" }, { format: null }]) {
    const copy = structuredClone(entries);
    Object.assign(copy[3], change);
    expect(await verifyChain(copy, state)).toMatchObject({ ok: false, broken: 3 });
  }
  // Older code, after a rollback, writes without the new columns.
  const row = h.db.prepare("SELECT id,head,version FROM spaces").get()!;
  const old = { prev: String(row.head), version: 4, created: "t", event: "old code", digest: await sha256("{}") };
  h.db
    .prepare("UPDATE spaces SET data='{}',event=?,changed=?,digest=?,head=?,version=version+1 WHERE id=?")
    .run(old.event, old.created, old.digest, await seal(old), row.id);
  const all = h.db.prepare("SELECT * FROM history ORDER BY version").all() as unknown as Entry[];
  expect(all.at(-1)).toMatchObject({ format: null, actor: null });
  expect(await verifyChain(all, "{}")).toMatchObject({ ok: true, sealed: 5 });
});
it("publishes account ledgers once, and a rebuilt ledger no longer matches", async () => {
  const h = harness(settings),
    w = world();
  const guest = jar(h);
  await guest.go("session", {});
  expect(await publish(h)).toBe(0);
  const web = await member(h);
  await member(h);
  expect(await publish(h)).toBe(1);
  expect(await publish(h)).toBe(0);
  await web.go("analyze", { version: 1 });
  expect(await publish(h)).toBe(1);
  await web.go("compare", { version: 2, demo: true });
  expect([w.git.size, w.log.size]).toEqual([2, 2]);
  const proof = await read(await web.go("proof"));
  expect(proof.checkpoint).toMatchObject({ n: 2, version: 2, url: expect.stringContaining("github.com/example/ledger") });
  const published = files(w);
  // Public files hold hashes only.
  expect(published.join()).not.toMatch(/PasarKita|git-token|payment/);
  expect(published.join()).not.toContain(h.db.prepare("SELECT id FROM spaces LIMIT 1").get()!.id as string);
  const signed = JSON.parse(published[1]) as Signed;
  expect(await logged(signed, proof.checkpoint.log, rekor.open)).toEqual(new Date(1790000000000));
  expect(await logged({ ...signed, body: signed.body + " " }, proof.checkpoint.log, rekor.open)).toBeUndefined();
  expect(await logged(signed, { ...proof.checkpoint.log, integratedTime: 1 }, rekor.open)).toBeUndefined();
  expect(await logged(signed, proof.checkpoint.log)).toBeUndefined();

  const honest = { ...proof, checkpoint: null };
  const good = await tool(honest, published);
  expect(good.out).toContain("Published checkpoints match, up to entry 2.");
  expect(good.out).toContain("Entries after 2 could still be rewritten");
  expect(good.code).toBe(0);
  const { entries, state } = honest as { entries: Entry[]; state: string };
  for (const broken of [
    entries.map((e) => (e.version === 1 ? { ...e, event: "edited" } : e)),
    entries.filter((e) => e.version !== 1),
    [entries[0], entries[2], entries[1], entries[3]],
  ])
    expect(await tool({ entries: broken, state })).toMatchObject({ code: 1, out: expect.stringContaining("BROKEN") });
  // Sealed again from the start, it looks fine alone. The public copy gives it away.
  const forged = { entries: await rebuild(entries), state };
  expect((await tool(forged)).code).toBe(0);
  expect(await tool(forged, published)).toMatchObject({ code: 1, out: expect.stringContaining("published a different entry") });
  // Changing the very first entry gives the ledger a new identity. That is never an OK.
  const first = { entries: await rebuild([{ ...entries[0], created: "2020-01-01T00:00:00.000Z" }, ...entries.slice(1)]), state };
  expect(await tool(first, published)).toMatchObject({ code: 3, out: expect.stringContaining("UNPROVEN") });
  const receipt = ["--receipt", entries[1].hash!];
  expect(await tool(first, undefined, undefined, receipt)).toMatchObject({ code: 1, out: expect.stringContaining("receipt") });
  expect((await tool(honest, undefined, undefined, receipt)).code).toBe(0);
  // The server's own checkpoint counts too, and must be the published one.
  const body = JSON.parse(proof.checkpoint.body);
  for (const change of [{ heads: [[entries[0].hash, 3, "f".repeat(64)]] }, { created: "later" }]) {
    const lie = await sign(publisher.secret, JSON.stringify({ ...body, ...change }));
    expect((await tool({ entries, state, checkpoint: { ...lie, log: null } }, published)).code).toBe(1);
  }
  expect((await tool({ entries, state, checkpoint: { ...proof.checkpoint, log: null } }, published)).code).toBe(0);
  expect((await tool({ entries })).out).toContain("no workspace content");
  // So do checkpoints that were signed by someone else, dropped or cut off at the start.
  expect((await tool(honest, published, pair().open)).out).toContain("not signed with the expected key");
  expect((await tool(honest, ["", published[1]])).out).toContain("first published checkpoint is missing");
  expect((await tool(honest, [published[0], published[0]])).out).toContain("does not follow");
}, 20000);
it("looks before it repeats a publish whose answer was lost", async () => {
  const h = harness(settings),
    w = world();
  await member(h);
  w.lose = 1;
  await expect(publish(h)).rejects.toThrow("connection lost");
  expect([w.git.size, w.log.size]).toEqual([1, 0]);
  w.calls.length = 0;
  w.lose = 1;
  await expect(publish(h)).rejects.toThrow("connection lost");
  expect(w.calls).toEqual(["GET api.github.com", "POST log.example"]);
  await publish(h);
  expect([w.git.size, w.log.size]).toEqual([1, 1]);
  expect(h.db.prepare("SELECT count(*) n FROM checkpoints WHERE git IS NOT NULL AND log IS NOT NULL").get()!.n).toBe(1);
  // A different file already in its place is an alarm, not something to overwrite.
  const [path] = w.git.keys();
  w.git.set(path, btoa("something else"));
  h.db.exec("UPDATE checkpoints SET git=NULL");
  await expect(publish(h)).rejects.toThrow("different checkpoint");
  expect(w.git.get(path)).toBe(btoa("something else"));
});
it("keeps publishing after the signing key is replaced", async () => {
  const h = harness(settings),
    w = world(),
    next = pair();
  const web = await member(h);
  w.lose = 1;
  await expect(publish(h)).rejects.toThrow();
  h.db.exec("UPDATE checkpoints SET git=NULL");
  w.git.clear();
  Object.assign(h.env, { XENON_CHECKPOINT_KEY: next.secret });
  await web.go("analyze", { version: 1 });
  await publish(h);
  const { entries, state } = await read(await web.go("proof"));
  const published = files(w);
  expect(published.map((f) => JSON.parse(f).key)).toEqual([publisher.open, next.open]);
  expect((await tool({ entries, state }, published)).code).toBe(1);
  const both = [publisher.open, next.open];
  expect(await checkAnchors(entries, published.map((f) => JSON.parse(f)), both)).toMatchObject({ ok: true, through: 2 });
});
it("notices when the unsealed start of an old ledger is gone", async () => {
  const list: Entry[] = [];
  for (const version of [3, 4]) {
    const e = { version, created: "t", event: "e", digest: "d", prev: list.at(-1)?.hash ?? genesis };
    list.push({ ...e, hash: await seal(e) });
  }
  const old = [1, 2].map((version) => ({ version, created: "t", event: "e", prev: null, digest: null, hash: null }));
  expect(await verifyChain([...old, ...list])).toMatchObject({ ok: true, unsealed: 2 });
  expect(await verifyChain(list)).toMatchObject({ ok: false, broken: 3 });
});
it("publishes nothing unless it is switched on", async () => {
  for (const off of [{ XENON_FEATURES: "accounts" }, { XENON_CHECKPOINT_KEY: undefined }, { XENON_CHECKPOINT_TOKEN: undefined, XENON_CHECKPOINT_LOG: undefined }]) {
    const h = harness({ ...settings, ...off }),
      w = world();
    await member(h);
    expect(await publish(h)).toBe(0);
    expect(w.calls).toEqual([]);
  }
});
