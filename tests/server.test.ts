import { it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness } from "./harness.ts";
import { purge } from "../apps/api/index.ts";
import { folder, limiter, migrate, sqlite } from "../apps/server/bindings.ts";
import before from "../fixtures/before.json";
it("reports health and purges only expired spaces with their reports", async () => {
  const { browser, uploads, db, env } = harness();
  const web = browser(),
    other = browser();
  expect((await web("health")).status).toBe(200);
  await web("session", {});
  await other("session", {});
  await web("import", { version: 0, report: before });
  await other("import", { version: 0, report: before });
  expect(uploads.size).toBe(2);
  const [expired] = db.prepare("SELECT id FROM spaces").all();
  db.prepare("UPDATE spaces SET expires=0, version=version+1 WHERE id=?").run(
    String(expired.id),
  );
  expect(await purge(env)).toBe(1);
  expect(uploads.size).toBe(1);
  expect([...uploads.keys()][0].startsWith(String(expired.id))).toBe(false);
  expect(
    db
      .prepare("SELECT count(*) n FROM history WHERE space=?")
      .get(String(expired.id))!.n,
  ).toBe(0);
  const statuses = [(await web("state")).status, (await other("state")).status];
  expect(statuses.sort()).toEqual([200, 401]);
});
it("stores objects in a folder and refuses keys outside it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xenon-"));
  try {
    const bucket = folder(dir);
    await bucket.put("a/1", "x");
    await bucket.put("b/2", "y");
    expect(
      (await bucket.list({ prefix: "a/" })).objects.map((o) => o.key),
    ).toEqual(["a/1"]);
    await bucket.delete(["a/1"]);
    expect((await bucket.list()).objects.map((o) => o.key)).toEqual(["b/2"]);
    await expect(bucket.put("../escape", "z")).rejects.toThrow();
  } finally {
    rmSync(dir, { recursive: true });
  }
});
it("applies migrations once and limits requests per key", async () => {
  const { db } = sqlite(":memory:");
  expect(migrate(db, "migrations")).toEqual(["0001.sql", "0002.sql", "0003.sql", "0004.sql", "0005.sql", "0006.sql", "0007.sql", "0008.sql", "0009.sql", "0010.sql"]);
  expect(migrate(db, "migrations")).toEqual([]);
  const limit = limiter(2, 60);
  const results = [];
  for (let i = 0; i < 3; i++)
    results.push((await limit.limit({ key: "ip" })).success);
  expect(results).toEqual([true, true, false]);
  expect((await limit.limit({ key: "other" })).success).toBe(true);
});
