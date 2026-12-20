import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { exec } from "../packages/runner/exec.ts";
import { credentials, openRepo, remote } from "../packages/runner/git.ts";
let top: string, source: string;
const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const hook = (dir: string, name: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\ntouch '${top}/OWNED-${name}'\n`);
  chmodSync(join(dir, name), 0o755);
};
/** A repository that tries to run code or hide files wherever Git lets it. */
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "xenon-git-"));
  source = join(top, "source");
  mkdirSync(source);
  sh(source, "init", "-q", "-b", "main");
  writeFileSync(join(source, "app.js"), "const a = 1;\n");
  writeFileSync(join(source, "run.sh"), "echo hi\n");
  chmodSync(join(source, "run.sh"), 0o755);
  writeFileSync(join(source, "hidden.txt"), "hidden $Format:%H$\n");
  writeFileSync(join(source, ".gitattributes"), "hidden.txt export-ignore export-subst\n*.js filter=evil diff=evil\n");
  symlinkSync("/etc/passwd", join(source, "link"));
  sh(source, "add", "-A");
  sh(source, "commit", "-qm", "one");
  for (const name of ["post-checkout", "reference-transaction", "pre-commit", "post-commit", "pre-push"])
    hook(join(source, ".git/hooks"), name);
  const evil = `touch '${top}/OWNED-config'`;
  for (const [k, v] of [["filter.evil.clean", evil], ["filter.evil.smudge", evil], ["diff.evil.command", evil], ["diff.evil.textconv", evil], ["core.fsmonitor", evil], ["uploadpack.packObjectsHook", evil]])
    sh(source, "config", k, v);
  rmSync(top + "/OWNED-reference-transaction", { force: true });
});
afterEach(() => {
  expect(readdirSync(top).filter((f) => f.startsWith("OWNED"))).toEqual([]);
  rmSync(top, { recursive: true, force: true });
});
it("edits, searches and commits without running anything from the repository", async () => {
  const repo = await openRepo(join(top, "own.git"), source);
  const w = await repo.work(await repo.fetch());
  expect(await w.list()).toEqual([".gitattributes", "app.js", "hidden.txt", "link", "run.sh"]);
  expect(await w.search("CONST a")).toEqual([{ path: "app.js", line: 1, text: "const a = 1;" }]);
  expect(await w.search("$(touch x) -e")).toEqual([]);
  // Nothing is hidden from the sandbox or rewritten on the way.
  const tar = (await w.tar()).toString("latin1");
  expect(tar).toContain("hidden $Format:%H$");
  await w.edit([
    { path: "app.js", content: "const a = 2;\n" },
    { path: "run.sh", content: "echo bye\n" },
    { path: "new dir/ñ.js", content: "x\n" },
    { path: "hidden.txt", content: null },
  ]);
  expect(String(await w.read("app.js"))).toBe("const a = 2;\n");
  const diff = await w.diff();
  expect(diff).toContain("+const a = 2;");
  expect(diff).not.toContain("old mode");
  const id = await w.commit("xenon/f-1", "fix: one\n\n--not an option");
  expect(await repo.branch("xenon/f-1")).toBe(id);
  expect(sh(repo.dir, "log", "-1", "--format=%P %an %s", id)).toBe(w.base + " Xenon fix: one");
  // The person's own repository did not change.
  expect(sh(source, "branch", "--list", "xenon/*")).toBe("");
});
it("refuses paths and branches that reach outside the work", async () => {
  const repo = await openRepo(join(top, "own.git"), source);
  const w = await repo.work(await repo.fetch("main"));
  const before = w.tree();
  for (const path of [".git/config", "../x", "/etc/x", "a/.GIT/hooks/x", "git~1/x", "link", "link/x", "app.js/x"])
    await expect(w.edit([{ path: "ok.txt", content: "x" }, { path, content: "x" }]), path).rejects.toThrow();
  expect(w.tree()).toBe(before);
  await expect(w.read("link")).rejects.toThrow("plain file");
  expect(await w.read("missing")).toBeUndefined();
  await expect(w.commit("xenon/a", "m")).rejects.toThrow("nothing to commit");
  await w.edit([{ path: "a", content: "a" }]);
  for (const name of ["main", "xenon/", "xenon/../main", "xenon/a..b", "xenon/a.lock", "xenon/a.", "refs/heads/main", "xenon/a b", "xenon/-x/y"])
    await expect(w.commit(name, "m"), name).rejects.toThrow("xenon/*");
  for (const ref of ["--upload-pack=touch", "a b", "+main", "main:refs/heads/x"])
    await expect(repo.fetch(ref), ref).rejects.toThrow("not valid");
  for (const bad of ["http://example.com/a", "https://u:p@example.com/a", "ext::sh -c id", "git@example.com:a", "--upload-pack=x", "relative"])
    expect(() => remote(bad), bad).toThrow("https address");
});
it("does not overwrite a branch that moved", async () => {
  const repo = await openRepo(join(top, "own.git"), source);
  const start = await repo.fetch();
  const [a, b] = [await repo.work(start), await repo.work(start)];
  await a.edit([{ path: "a", content: "a" }]);
  await b.edit([{ path: "b", content: "b" }]);
  const first = await a.commit("xenon/f", "a");
  await expect(b.commit("xenon/f", "b")).rejects.toThrow("other commits");
  // Work that starts from the branch continues it.
  const c = await repo.work(first);
  await c.edit([{ path: "c", content: "c" }]);
  const last = await c.commit("xenon/f", "c");
  expect(await repo.branch("xenon/f")).toBe(last);
});
it("pushes one exact commit, only over the state that was approved", async () => {
  const origin = join(top, "origin.git");
  sh(top, "clone", "-q", "--bare", source, origin);
  const repo = await openRepo(join(top, "own.git"), source, { token: { host: "example.com", value: "synthetic-token" } });
  const start = await repo.fetch();
  const save = async (from: string, file: string) => {
    const w = await repo.work(from);
    await w.edit([{ path: file, content: file }]);
    return w.commit("xenon/p", file);
  };
  const one = await save(start, "one"),
    two = await save(one, "two");
  expect(await repo.live(origin, "xenon/p")).toBeUndefined();
  await repo.push(origin, "xenon/p", one);
  expect(await repo.live(origin, "xenon/p")).toBe(one);
  expect(await repo.push(origin, "xenon/p", two)).toBe(false);
  await expect(repo.push(join(top, "gone.git"), "xenon/p", two)).rejects.toThrow("push failed");
  await repo.push(origin, "xenon/p", two, one);
  await expect(repo.push(origin, "xenon/p", one, two)).rejects.toThrow("drop commits");
  await expect(repo.push(origin, "main", two, start)).rejects.toThrow("xenon/*");
  expect(await repo.live(origin, "xenon/p")).toBe(two);
  expect(sh(origin, "rev-parse", "main")).toBe(start);
  // The token is not saved anywhere. grep exits with 1 when it finds nothing.
  expect(() => execFileSync("grep", ["-r", "synthetic-token", repo.dir])).toThrow(expect.objectContaining({ status: 1 }));
});
it("sends the token to one host only", () => {
  const token = { host: "github.com", value: "synthetic" };
  expect(credentials("https://github.com/a/b.git", token).GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraHeader");
  for (const where of ["https://example.com/a", "https://github.com.example.com/a", "https://github.com:8443/a", "/local/github.com"])
    expect(credentials(where, token), where).toEqual({});
  expect(credentials("https://github.com/a")).toEqual({});
});
it("keeps its copy private", async () => {
  const repo = await openRepo(join(top, "own.git"), source);
  expect(existsSync(join(repo.dir, "hooks"))).toBe(false);
  expect(execFileSync("stat", [process.platform === "darwin" ? "-f%Lp" : "-c%a", repo.dir], { encoding: "utf8" }).trim()).toBe("700");
});
it("stops helpers along with the program, and keeps both ends of long output", async () => {
  const file = join(top, "late");
  const r = await exec("sh", ["-c", `(sleep 2; touch '${file}') & wait`], { ms: 300 });
  expect(r.code).toBe(-1);
  await new Promise((done) => setTimeout(done, 2500));
  expect(existsSync(file)).toBe(false);
  const long = await exec("sh", ["-c", "echo START; yes | head -c 3000000; echo END"], { max: 1000 });
  expect(long.out.length).toBe(1000);
  expect(String(long.out)).toMatch(/^START[\s\S]*END\n$/);
  expect(long.cut).toBe(3000000 + 10 - 1000);
});
