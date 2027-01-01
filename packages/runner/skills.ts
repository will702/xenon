import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { exec, type Options } from "./exec.ts";
/** One agent skill, on this machine at exactly one commit, so what runs is what was reviewed. */
export type Skill = {
  name: string;
  dir: string;
  commit: string;
  /** Text of one file of the skill, by path relative to the skill's directory. */
  read(path: string): string;
};
export type SkillSpec = {
  name: string;
  url: string;
  commit: string;
  /** Where the skill is inside its repository, when the repository holds more than the skill. */
  inside?: string;
};
/** The reviewed version of Cloudflare's MIT-licensed security-audit skill. */
export const securityAudit: SkillSpec = {
  name: "security-audit",
  url: "https://github.com/cloudflare/security-audit-skill",
  commit: "ff8913ca900023b4b50b7d0db54fb9c321d7d29f",
  inside: "skills/security-audit",
};
/** A URL never holds a password; a local skill source must be a full folder path. */
const source = (url: string) => {
  if (isAbsolute(url) && !/[\x00-\x1f]/.test(url)) return url;
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (parsed?.protocol !== "https:" || parsed.username || parsed.password)
    throw Error("Use an https address without a password, or a full folder path.");
  return parsed.href;
};
const run = async (args: string[], o: Options = {}) => {
  const r = await exec("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    ...o,
    env: {
      PATH: process.env.PATH,
      LC_ALL: "C",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  if (r.code) throw Error("git " + args[0] + " failed: " + r.err.trim().slice(0, 300));
  return r.out.toString().trim();
};
const mostBytes = 2 << 20;
/** The text of a file of the skill. A path may not leave the skill's directory. */
const text = (dir: string, path: string) => {
  if (!path || isAbsolute(path) || path.includes("\\") || path.split("/").some((p) => !p || p === "." || p === ".."))
    throw Error("That path is not a file of the skill.");
  const file = resolve(dir, ...path.split("/"));
  if (file !== dir && !file.startsWith(dir + sep)) throw Error("That path leaves the skill directory.");
  const stats = statSync(file, { throwIfNoEntry: false });
  if (!stats?.isFile()) throw Error("There is no file at " + path + " in the skill.");
  if (stats.size > mostBytes) throw Error("That file of the skill is too large to read.");
  return readFileSync(file, "utf8");
};
/**
 * Makes sure `<home>/skills/<spec.name>` is at exactly `spec.commit`. Clones or checks out if needed;
 * refuses anything else. Every step runs `git` from this repo's `exec`: argv arrays, no hooks, no
 * configuration of the machine, no prompts.
 */
export async function skill(home: string, spec: SkillSpec, o: { log?: (line: string) => void } = {}): Promise<Skill> {
  if (!/^[0-9a-f]{40}$/.test(spec.commit)) throw Error("Pin the skill to a full commit SHA.");
  const log = o.log ?? (() => {});
  const root = join(home, "skills", spec.name);
  // A repository can hold more than the skill: the skill is the folder that holds SKILL.md, at `inside`.
  if (spec.inside && !/^[\w.-]+(\/[\w.-]+)*$/.test(spec.inside)) throw Error("The skill's place inside its repository is a relative path of plain names.");
  const dir = spec.inside ? join(root, ...spec.inside.split("/")) : root;
  const where = source(spec.url);
  const install = async () => {
    log("Fetching " + spec.name + " at " + spec.commit.slice(0, 12));
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true, mode: 0o700 });
    await run(["clone", "--quiet", "--no-checkout", where, root], { ms: 10 * 60000 });
    await run(["-C", root, "checkout", "--detach", "--quiet", spec.commit]);
  };
  const state = async () => {
    try {
      return {
        at: await run(["-C", root, "rev-parse", "HEAD"]),
        dirty: await run(["-C", root, "status", "--porcelain", "--", "."]),
      };
    } catch {
      return { at: "", dirty: "" };
    }
  };
  let now = await state();
  // The wrong commit, or a checkout that someone edited, is not the reviewed text: start over.
  if (now.at !== spec.commit || now.dirty) await install();
  now = await state();
  if (now.at !== spec.commit || now.dirty)
    throw Error(spec.name + " is at " + now.at.slice(0, 12) + (now.dirty ? " with local changes" : "") + ", not at the reviewed commit.");
  if (!existsSync(join(dir, "SKILL.md"))) throw Error("There is no skill at " + (spec.inside ?? ".") + " in " + spec.name + " at " + now.at.slice(0, 12) + ".");
  log(spec.name + " at " + now.at.slice(0, 12));
  return { name: spec.name, dir, commit: spec.commit, read: (path) => text(dir, path) };
}
export type ScriptCall =
  | { which: "plan"; repo: string; out: string; scope?: string[]; exclude?: string[]; maxFiles?: number; maxBytes?: number; budget?: number }
  | { which: "validate"; file: string; repo?: string }
  | { which: "merge"; plan: string; results: string; out: string; repo?: string; sarif?: string; baseline?: string; checkPackets?: string; verdicts?: string }
  | { which: "cross-unit"; report: string; out: string; plan?: string; packets?: string; replies?: string; repo?: string }
  | { which: "final-report"; out: string; repo?: string; also?: string[] };
/**
 * The invocation of one script of the skill, as pure data, so the caller can inspect it or run it
 * somewhere else. `input` is always empty: these scripts are zero-dependency Node that reads paths
 * and flags, never stdin. `plan` needs the checkout on disk (`repo`) and a writable `out`, and
 * writes `plan.json` there instead of printing it; `validate` reads the findings from a file
 * (`file`) and, with `repo`, checks each location against the checkout.
 */
export function scripts(pinned: Skill, call: ScriptCall): { command: string[]; input: string } {
  const unit = (script: string, ...flags: (string | number | false | undefined | string[])[]) => {
    const argv = [join(pinned.dir, script)];
    for (const flag of flags) {
      if (!flag && flag !== 0) continue;
      if (Array.isArray(flag)) argv.push(...flag);
      else argv.push(String(flag));
    }
    return argv;
  };
  const pair = (name: string, value?: string | number) => (value === undefined ? false : [name, String(value)]);
  const list = (name: string, values?: string[]) => (values?.length ? values.flatMap((v) => [name, v]) : false);
  switch (call.which) {
    case "plan":
      return {
        command: unit(
          "unit-review/plan-units.cjs",
          "--repo", call.repo,
          "--out", call.out,
          list("--scope", call.scope),
          list("--exclude", call.exclude),
          pair("--max-files", call.maxFiles),
          pair("--max-bytes", call.maxBytes),
          pair("--budget", call.budget),
        ),
        input: "",
      };
    case "validate":
      return {
        command: unit("validate-findings.cjs", pair("--repo", call.repo), call.file),
        input: "",
      };
    case "merge":
      return {
        command: unit(
          "unit-review/merge-units.cjs",
          "--plan", call.plan,
          "--results", call.results,
          "--out", call.out,
          pair("--repo", call.repo),
          pair("--sarif", call.sarif),
          pair("--baseline", call.baseline),
          pair("--check-packets", call.checkPackets),
          pair("--verdicts", call.verdicts),
        ),
        input: "",
      };
    case "cross-unit":
      return {
        command: unit(
          "unit-review/cross-unit.cjs",
          "--report", call.report,
          "--out", call.out,
          pair("--plan", call.plan),
          pair("--packets", call.packets),
          pair("--replies", call.replies),
          pair("--repo", call.repo),
        ),
        input: "",
      };
    case "final-report":
      return { command: unit("unit-review/final-report.cjs", "--out", call.out, pair("--repo", call.repo), list("--also", call.also)), input: "" };
  }
}
