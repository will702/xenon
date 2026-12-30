import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { z } from "zod";
import { audit, type AuditSession } from "../agent/audit.ts";
import type { Usage } from "../agent/loop.ts";
import { redactCode } from "../reports/index.ts";
import { toSarif } from "../reports/scans.ts";
import type { Engine } from "../providers/types.ts";
import { label } from "../providers/index.ts";
import { sha256 } from "../shared/seal.ts";
import { exec } from "./exec.ts";
import { openRepo, type Token, type Work } from "./git.ts";
import { proxyImage, openSandbox } from "./sandbox.ts";
import { project, type Project } from "./session.ts";
import { securityAudit, skill as fetchSkill } from "./skills.ts";

/** What one audit of a project came to, and where it is kept. */
export type Audited = {
  /** Where the report and the run are kept on this machine. */
  dir: string;
  /** The commit that was read. */
  base: string;
  /** The skill that was followed, and the commit of it. */
  skill: { name: string; commit: string };
  model: string;
  /** SARIF 2.1.0, as a report holds it. */
  sarif: string;
  usage: Usage;
  units: number;
  /** Findings more than a report holds. */
  dropped: number;
  /** Why it is not whole, when it is not. */
  stopped?: string;
};
/** The project's branch as this machine has it: fetched, at its head, and nothing written to it. */
const checkout = async (p: Project, o: { home: string; token?: Token }) => {
  const repo = await openRepo(join(o.home, "repos", (await sha256(p.source)).slice(0, 32)), p.source, { token: o.token });
  const base = await repo.fetch(p.branch);
  return { base, work: await repo.work(base) };
};
/** The audit's view of the checkout: text only, secrets hidden before anything is cut, and nothing written. */
const reading = (work: Work): AuditSession => {
  const file = async (path: string, max = 4 << 20) => {
    const raw = await work.read(path, max);
    if (!raw) throw Error("There is no file at " + path + ".");
    try {
      return redactCode(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw)).split("\n");
    } catch {
      throw Error(path + " is not UTF-8 text.");
    }
  };
  return {
    list: () => work.list(),
    async read(path, from = 1, lines = Infinity) {
      const all = await file(path);
      return { text: all.slice(from - 1, from - 1 + lines).join("\n"), lines: all.length };
    },
    async search(words) {
      // A line inside a private key looks harmless by itself, so whole files are cleaned first.
      const files = new Map<string, string[]>(), found: string[] = [];
      for (const { path, line } of await work.search(words)) {
        const all = files.get(path) ?? (await file(path, 16 << 20));
        files.set(path, all);
        found.push(`${path}:${line}:${all[line - 1] ?? ""}`.slice(0, 400));
      }
      return found;
    },
  };
};
/** In the sandbox, where each thing is: the checkout, and the planner's own output. The skill sits beside them under its own name. */
const inside = { repo: "/work/repo", out: "/work/out" };
/**
 * One audit of a project's code with the security-audit skill, as `xenon runner audit` runs it. The
 * branch is fetched and read as it stands; the skill is fetched once at the commit Xenon reviewed; and
 * the skill's planner runs in a sandbox of its own, with the skill and the checkout in it and no
 * network. Reviewers read the checkout through a session that hides secrets and writes nothing.
 * The report is kept on this machine under `<home>/audits`.
 */
export async function auditProject(
  given: z.input<typeof project>,
  o: {
    /** The project's name in projects.json, for its folder. */
    name: string;
    home: string;
    engine: Engine;
    token?: Token;
    signal?: AbortSignal;
    log?: (line: string) => void;
    atOnce?: number;
    most?: number;
    ms?: number;
    /** For a test: the checkout, how a sandbox opens, how the skill is fetched, and how files are packed. */
    checkout?: typeof checkout;
    open?: typeof openSandbox;
    skill?: typeof fetchSkill;
    pack?: (bin: string, args: string[], options?: Parameters<typeof exec>[2]) => ReturnType<typeof exec>;
  },
): Promise<Audited> {
  const log = o.log ?? (() => {});
  const p = project.parse(given);
  if (!/^[\w][\w .-]{0,59}$/.test(o.name)) throw Error("That project has no name a folder can have.");
  if (!p.shareCode) throw Error('A model would see the code of this project. Set "shareCode": true for it first.');
  const { base, work } = await (o.checkout ?? checkout)(p, { home: o.home, token: o.token });
  const got = await (o.skill ?? fetchSkill)(o.home, securityAudit, { log });
  // A planner has no network and nothing of this machine in it but what it is given.
  const box = await (o.open ?? openSandbox)(proxyImage, { disk: 1024, memory: 1024, processes: 256, life: 6 * 3600000 });
  try {
    // The skill's own folder, by its name, beside the checkout. On a Mac, tar adds a file of its own beside
    // every file that carries extended attributes: none of those go.
    if (basename(got.dir) !== securityAudit.name) throw Error("The skill is not in a folder of its own name.");
    const packed = await (o.pack ?? exec)("tar", ["-cf", "-", "-C", dirname(got.dir), securityAudit.name], { ms: 60000, max: 64 << 20, env: { ...process.env, COPYFILE_DISABLE: "1" } });
    if (packed.code) throw Error("The skill could not be packed to go into the sandbox: " + packed.err.trim().slice(0, 200));
    if (packed.cut) throw Error("The skill is too much to take into the sandbox.");
    await box.fill(packed.out);
    await box.fill(await work.tar("repo/"));
    await box.write("out/.keep", "");
    const run = async (command: string[]): Promise<string> => {
      // Not as a tool that prints a report: what it says on its error stream is the only saying of why it failed.
      const r = await box.run({ command: ["node", ...command], ms: 10 * 60000, ...(o.signal ? { signal: o.signal } : {}) });
      if (r.stopped === "time") throw Error("The skill's planner did not finish in ten minutes.");
      if (r.stopped === "memory") throw Error("The skill's planner ran out of memory: this project is more than it can plan here.");
      if (r.stopped) throw Error("It was called off.");
      if (r.code) throw Error("The skill's planner failed (exit " + r.code + "): " + (r.output.trim().split("\n").at(-1) ?? "").slice(0, 300));
      const made = await box.read("out/plan.json", 16 << 20);
      if (!made) throw Error("The skill's planner wrote no plan.");
      return made.toString("utf8");
    };
    const out = await audit(reading(work), o.engine, {
      skill: { ...got, dir: "/work/" + securityAudit.name },
      plan: { repo: inside.repo, out: inside.out },
      run,
      atOnce: o.atOnce,
      most: o.most,
      ms: o.ms,
      signal: o.signal,
      log,
    });
    const { report, dropped } = toSarif([out.run]);
    const sarif = JSON.stringify(report, null, 2);
    const model = label(o.engine) + " " + o.engine.model, skill = { name: got.name, commit: got.commit };
    const dir = join(o.home, "audits", o.name + "-" + new Date().toISOString().replace(/[:.]/g, "-"));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "report.sarif"), sarif, { mode: 0o600 });
    // How it went, for whoever reads the report later: which commit, which skill, what it cost.
    writeFileSync(join(dir, "run.json"), JSON.stringify({ project: o.name, base, skill, model, units: out.units, usage: out.usage, dropped, stopped: out.stopped ?? null }, null, 2), { mode: 0o600 });
    return { dir, base, skill, model, sarif, usage: out.usage, units: out.units, dropped, ...(out.stopped ? { stopped: out.stopped } : {}) };
  } finally {
    await box.close();
  }
}
