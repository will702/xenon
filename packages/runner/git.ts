import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { exec, type Options } from "./exec.ts";
import { safePath } from "./sandbox.ts";
/**
 * The supervisor's own bare copy of a repository. It has no hooks, no filters and
 * none of the repository's settings, and it never checks files out on this machine.
 * Commits are built from edits recorded here, so what a build script changes inside
 * the sandbox cannot get into one.
 */
const none = "0".repeat(40);
/** Attributes in a repository could otherwise hide files from the sandbox or rewrite them. */
const attributes =
  "* -export-ignore -export-subst -filter -text -ident -eol -working-tree-encoding\n";
const branchName = /^xenon\/[a-z0-9](?:[a-z0-9_-]|\.(?!\.|lock$|$)){0,80}$/;
/** Where a repository may be read from or pushed to. A URL never holds a password. */
export function remote(where: string) {
  if (isAbsolute(where) && !/[\x00-\x1f]/.test(where)) return where;
  const url = URL.canParse(where) ? new URL(where) : undefined;
  if (url?.protocol !== "https:" || url.username || url.password)
    throw Error("Use an https address without a password, or a full folder path.");
  return url.href;
}
/** Sent to this host only. */
export type Token = { host: string; value: string };
export type Change = { path: string; content: string | Buffer | null };
/** The token travels in the environment: arguments are visible to other programs. */
export const credentials = (where: string, token?: Token): NodeJS.ProcessEnv =>
  token && where.startsWith("https:") && new URL(where).host === token.host
    ? {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `http.https://${token.host}/.extraHeader`,
        GIT_CONFIG_VALUE_0:
          "Authorization: Basic " + Buffer.from("x-access-token:" + token.value).toString("base64"),
      }
    : {};
export async function openRepo(dir: string, source: string, o: { token?: Token } = {}) {
  remote(source);
  const env = (index?: string): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH,
    HOME: dir,
    LC_ALL: "C",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Xenon",
    GIT_AUTHOR_EMAIL: "xenon@localhost",
    GIT_COMMITTER_NAME: "Xenon",
    GIT_COMMITTER_EMAIL: "xenon@localhost",
    ...(index ? { GIT_INDEX_FILE: index } : {}),
  });
  const signed = (where: string) => credentials(where, o.token);
  const run = (args: string[], x: Options = {}) =>
    exec(
      "git",
      [
        "--git-dir=" + dir,
        "-c", "core.hooksPath=/dev/null",
        "-c", "protocol.allow=never",
        "-c", "protocol.https.allow=always",
        "-c", "protocol.file.allow=always",
        "-c", "http.followRedirects=false",
        "-c", "core.protectNTFS=true",
        "-c", "core.protectHFS=true",
        "-c", "gc.auto=0",
        ...args,
      ],
      { env: env(), ...x },
    );
  async function git(args: string[], x?: Options) {
    const r = await run(args, x);
    if (r.code) throw Error("git " + args[0] + " failed: " + r.err.trim().slice(0, 300));
    if (r.cut) throw Error("git " + args[0] + " returned too much.");
    return r.out;
  }
  const text = async (args: string[], x?: Options) => (await git(args, x)).toString().trim();
  if (!existsSync(join(dir, "HEAD"))) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    await git(["init", "-q", "--bare", "--template=", "--object-format=sha1"]);
    mkdirSync(join(dir, "info"), { recursive: true });
  }
  writeFileSync(join(dir, "info", "attributes"), attributes);
  const commitId = (ref: string) => text(["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]);
  return {
    dir,
    /** Read a branch, tag or HEAD from the source. Returns the commit it points to now. */
    async fetch(ref = "HEAD", o: { depth?: number } = {}) {
      if (!/^[\w][\w./-]{0,200}$/.test(ref)) throw Error("That branch name is not valid.");
      const to = "refs/xenon/fetched/" + crypto.randomUUID();
      // A scan needs one commit, not the whole history.
      const depth = o.depth && Number.isInteger(o.depth) && o.depth > 0 ? ["--depth=" + o.depth] : [];
      await git(
        ["fetch", "-q", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", ...depth, source, "+" + ref + ":" + to],
        { ms: 10 * 60000, env: { ...env(), ...signed(source) } },
      );
      return commitId(to);
    },
    /** The commit a `xenon/*` branch has here, if it exists. */
    async branch(name: string) {
      if (!branchName.test(name)) throw Error("Xenon only works on xenon/* branches.");
      const r = await run(["rev-parse", "--verify", "-q", "refs/heads/" + name + "^{commit}"]);
      return r.code ? undefined : r.out.toString().trim();
    },
    /** Start from a commit. Nothing is written to the branch until `commit`. */
    async work(start: string) {
      const base = await commitId(start);
      let tree = await text(["rev-parse", base + "^{tree}"]);
      const entry = async (path: string) => {
        const line = (await git(["ls-tree", "-z", tree, "--", ":(literal)" + safePath(path)])).toString();
        const found = /^(\d+) (\w+) ([0-9a-f]+)\t/.exec(line);
        return found && { mode: found[1], kind: found[2], id: found[3] };
      };
      return {
        base,
        tree: () => tree,
        /** Every file, as a tar stream for the sandbox. */
        tar: (prefix = "", paths: string[] = []) =>
          git(["archive", "--format=tar", "--prefix=" + prefix, tree, "--", ...paths.map((p) => ":(literal)" + p)], { max: 1 << 30 }),
        async list(under = "") {
          const path = under ? [":(literal)" + safePath(under)] : [];
          return (await git(["ls-tree", "-r", "-z", "--name-only", tree, "--", ...path]))
            .toString()
            .split("\0")
            .filter(Boolean);
        },
        async read(path: string, max = 1 << 20) {
          const e = await entry(path);
          if (!e) return undefined;
          if (e.kind !== "blob" || e.mode === "120000") throw Error("That is not a plain file.");
          if (Number(await text(["cat-file", "-s", e.id])) > max) throw Error("That file is too large to read.");
          return git(["cat-file", "blob", e.id]);
        },
        /** Plain text only: a pattern could be made to run forever. */
        async search(words: string, under = "") {
          if (!words || words.length > 200 || /[\0\n]/.test(words)) throw Error("That search is not valid.");
          const path = under ? [":(literal)" + safePath(under)] : [];
          const r = await run(
            ["grep", "-n", "-z", "-I", "-F", "-i", "--no-textconv", "-m", "20", "-e", words, tree, "--", ...path],
            { ms: 30000, max: 100_000 },
          );
          if (r.code > 1) throw Error("The search failed.");
          return r.out
            .toString()
            .split("\n")
            .filter(Boolean)
            .slice(0, 200)
            .map((l) => l.slice(tree.length + 1).split("\0"))
            .filter((l) => l.length === 3)
            .map(([path, line, text]) => ({ path, line: Number(line), text }));
        },
        /** Record edits. All of them apply, or none. `null` deletes. */
        async edit(changes: Change[]) {
          const index = join(dir, "index-" + crypto.randomUUID());
          try {
            const x = { env: env(index) };
            await git(["read-tree", tree], x);
            for (const { path, content } of changes) {
              const e = await entry(path);
              if (e && (e.kind !== "blob" || e.mode === "120000")) throw Error("That is not a plain file.");
              if (content === null) {
                if (!e) throw Error("There is no file to delete at " + path);
                await git(["update-index", "-z", "--index-info"], { ...x, input: `0 ${none}\t${path}\0` });
                continue;
              }
              const id = await text(["hash-object", "-w", "--no-filters", "--stdin"], { input: content });
              await git(["update-index", "--add", "--cacheinfo", `${e?.mode ?? "100644"},${id},${path}`], x);
            }
            tree = await text(["write-tree"], x);
          } finally {
            rmSync(index, { force: true });
          }
        },
        diff: async () =>
          (await git(["diff", "--no-ext-diff", "--no-textconv", "--no-color", base, tree, "--"])).toString(),
        /** Save to a `xenon/*` branch, unless someone else moved it meanwhile. */
        async commit(name: string, message: string) {
          if (!branchName.test(name)) throw Error("Xenon only works on xenon/* branches.");
          if (tree === (await text(["rev-parse", base + "^{tree}"]))) throw Error("There is nothing to commit.");
          const id = await text(["commit-tree", tree, "-p", base, "-F", "-"], { input: message });
          const ref = "refs/heads/" + name;
          const old = await run(["rev-parse", "--verify", "-q", ref]);
          const was = old.code ? none : old.out.toString().trim();
          if (was !== none && was !== base) throw Error("The branch " + name + " has other commits.");
          await git(["update-ref", "--no-deref", ref, id, was]);
          return id;
        },
      };
    },
    /** What a branch points to at the destination right now. */
    async live(to: string, name: string) {
      const out = await text(["ls-remote", "--", remote(to), "refs/heads/" + name], {
        env: { ...env(), ...signed(to) },
        ms: 30000,
      });
      return /^([0-9a-f]{40})\t/.exec(out)?.[1];
    },
    /** Whether a commit holds an older one. Undefined when either is not known here. */
    async contains(commit: string, older: string) {
      for (const c of [commit, older])
        if (!/^[0-9a-f]{40}$/.test(c) || (await run(["cat-file", "-e", c + "^{commit}"])).code) return undefined;
      const r = await run(["merge-base", "--is-ancestor", older, commit]);
      return r.code > 1 ? undefined : !r.code;
    },
    /** The newest commit two commits share. */
    shared: (a: string, b: string) => text(["merge-base", a, b]),
    /** Which files differ, as [A, M or D, path]. */
    async changes(from: string, to: string) {
      const out = (await git(["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to])).toString().split("\0");
      return Array.from({ length: out.length >> 1 }, (_, i) => [out[2 * i], out[2 * i + 1]] as const);
    },
    diff: async (from: string, to: string, path?: string) =>
      (
        await git(["diff", "--no-ext-diff", "--no-textconv", "--no-color", from, to, "--", ...(path ? [":(literal)" + path] : [])])
      ).toString(),
    /**
     * Push one exact commit, only if the branch there is still what was approved.
     * False means the remote refused it. An error means nobody knows yet.
     */
    async push(to: string, name: string, commit: string, expected?: string) {
      if (!branchName.test(name)) throw Error("Xenon only pushes xenon/* branches.");
      if (!/^[0-9a-f]{40}$/.test(commit)) throw Error("That commit is not valid.");
      const ref = "refs/heads/" + name;
      if (expected && (await run(["merge-base", "--is-ancestor", expected, commit])).code)
        throw Error("That push would drop commits.");
      const r = await run(
        ["push", "--porcelain", "--no-verify", "--no-follow-tags", "--recurse-submodules=no",
          `--force-with-lease=${ref}:${expected ?? ""}`, "--", remote(to), commit + ":" + ref],
        { ms: 3 * 60000, env: { ...env(), ...signed(to) } },
      );
      if (!r.code) return true;
      if (/^!\t/m.test(r.out.toString())) return false;
      throw Error("git push failed: " + r.err.trim().slice(0, 300));
    },
  };
}
export type Repo = Awaited<ReturnType<typeof openRepo>>;
export type Work = Awaited<ReturnType<Repo["work"]>>;
