#!/usr/bin/env node
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { client, config } from "../../packages/shared/client.ts";
import { compare, parse } from "../../packages/reports/index.ts";
import { describe, normalize } from "../../packages/reports/normalize.ts";
import { github } from "../../packages/connectors/github.ts";
import { gitlab } from "../../packages/connectors/gitlab.ts";
import {
  scan,
  scanners,
  toSarif,
  type Run,
  type Scanner,
} from "../../packages/reports/scans.ts";
const [cmd, ...args] = process.argv.slice(2);
const file = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const value = (flag: string) => {
  const i = args.indexOf(flag);
  return i < 0 ? undefined : args[i + 1];
};
const positional = (...flags: string[]) =>
  args.filter((a, i) => !a.startsWith("--") && !flags.some((f) => args[i - 1] === f));
async function main() {
  if (cmd === "login") {
    const { project } = await client().state();
    if (process.env.XENON_KEY) {
      const temp = config + "." + crypto.randomUUID();
      writeFileSync(
        temp,
        JSON.stringify({
          key: process.env.XENON_KEY,
          url: process.env.XENON_URL ?? "http://127.0.0.1:8787",
        }),
        { mode: 0o600, flag: "wx" },
      );
      renameSync(temp, config);
    }
    return { project };
  }
  if (cmd === "compare" && args.length === 2)
    return compare(await parse(normalize(file(args[0])).report), await parse(normalize(file(args[1])).report));
  if (cmd === "import") {
    // Normalized here, so a real report larger than the server's 1 MB limit still fits.
    const { report, dropped } = normalize(file(args[0]));
    const followUp = args.includes("--follow-up");
    const s = await client().change(followUp ? "compare" : "import", { report, dropped });
    const left = (followUp ? s.afterDropped : s.dropped) ?? [];
    if (left.length) process.stderr.write("Left out: " + describe(left) + "\n");
    if (!followUp) return { findings: s.findings.length, left: left.length ? describe(left) : undefined };
    const c = compare(s.findings, s.after ?? []);
    return { persistent: c.persistent.length, missing: c.missing.length, added: c.added.length, left: left.length ? describe(left) : undefined };
  }
  if (cmd === "analyze") {
    const max = value("--max");
    return (
      await client().change("analyze", {
        goal: positional("--max").join(" ") || undefined,
        ...(max ? { maxProposals: Number(max) } : {}),
      })
    ).run;
  }
  if (cmd === "verify")
    return (await client().change("verify")).verification;
  if (cmd === "scan") {
    const target = value("--target") ?? ".";
    const names = positional("--target") as Scanner[];
    const runs: Run[] = [];
    for (const name of names.length ? names : (Object.keys(scanners) as Scanner[])) {
      if (!Object.hasOwn(scanners, name))
        throw Error("Unknown scanner: " + name);
      try {
        runs.push(scan(name, target));
      } catch (e) {
        if (names.length) throw e;
        process.stderr.write(name + " skipped: " + (e as Error).message + "\n");
      }
    }
    if (!runs.length) throw Error("No scanner is available.");
    const { report, dropped } = toSarif(runs);
    await parse(report);
    const output = "scan-" + Date.now() + ".sarif";
    writeFileSync(output, JSON.stringify(report, null, 2));
    const summary = {
      file: output,
      target,
      dropped,
      runs: runs.map((r) => ({ tool: r.tool.driver.name, results: r.results.length })),
    };
    if (args.includes("--import"))
      return {
        ...summary,
        imported: (await client().change("import", { report })).findings.length,
      };
    if (args.includes("--follow-up")) {
      const s = await client().change("compare", { report });
      return {
        ...summary,
        missing: compare(s.findings, s.after ?? []).missing.length,
        added: compare(s.findings, s.after ?? []).added.length,
      };
    }
    return summary;
  }
  if (cmd === "pull" && args[0] === "github" && args[1]) {
    // A read-only token of its own: XENON_GIT_TOKEN can push.
    const token = process.env.XENON_GITHUB_READ_TOKEN;
    if (!token) throw Error("Set XENON_GITHUB_READ_TOKEN to a token that can read security alerts, and nothing more.");
    const pulled = await github({}).pull!({ repository: args[1], ref: value("--ref"), token });
    const { report, dropped } = normalize(pulled.report);
    const found = await parse(report);
    const output = "pull-github-" + Date.now() + ".sarif";
    writeFileSync(output, JSON.stringify(report, null, 2), { mode: 0o600 });
    const summary = {
      file: output,
      repository: args[1],
      findings: found.length,
      // Switched off or not allowed: not the same as no findings.
      unavailable: pulled.unavailable?.length ? pulled.unavailable : undefined,
      left: dropped.length ? describe(dropped) : undefined,
    };
    if (args.includes("--import"))
      return { ...summary, imported: (await client().change("import", { report, dropped })).findings.length };
    if (args.includes("--follow-up")) {
      const s = await client().change("compare", { report, dropped });
      const c = compare(s.findings, s.after ?? []);
      return { ...summary, missing: c.missing.length, added: c.added.length };
    }
    return summary;
  }
  if (cmd === "pull" && args[0] === "gitlab" && args[1]) {
    const token = process.env.XENON_GITLAB_READ_TOKEN;
    if (!token) throw Error("Set XENON_GITLAB_READ_TOKEN to a token that can read the project's job artifacts, and nothing more.");
    const pulled = await gitlab({ config: { job: value("--job") ?? "", artifact: value("--artifact") ?? "" } }).pull!({ repository: args[1], ref: value("--ref"), token });
    const { report, dropped } = normalize(pulled.report);
    const found = await parse(report);
    const output = "pull-gitlab-" + Date.now() + ".sarif";
    writeFileSync(output, JSON.stringify(report, null, 2), { mode: 0o600 });
    const summary = { file: output, project: args[1], findings: found.length, left: dropped.length ? describe(dropped) : undefined };
    if (args.includes("--import"))
      return { ...summary, imported: (await client().change("import", { report, dropped })).findings.length };
    if (args.includes("--follow-up")) {
      const s = await client().change("compare", { report, dropped });
      const c = compare(s.findings, s.after ?? []);
      return { ...summary, missing: c.missing.length, added: c.added.length };
    }
    return summary;
  }
  if (cmd === "runner") return (await import("./runner.ts")).runner(args);
  if (cmd === "findings" || cmd === "tickets")
    return (await client().state())[cmd];
  throw Error(
    "xenon login | import file [--follow-up] | analyze [goal] [--max n] | verify | pull github owner/repo [--ref branch] [--import|--follow-up] | pull gitlab https://host/group/project --job name --artifact path [--ref branch] [--import|--follow-up] | scan [--target dir] [--import|--follow-up] [semgrep|trivy|npm-audit…] | findings | tickets | compare before after | runner",
  );
}
main()
  .then((x) => x === undefined || console.log(JSON.stringify(x, null, 2)))
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
