#!/usr/bin/env node
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { client, config } from "../../packages/shared/client.ts";
import { compare, parse } from "../../packages/reports/index.ts";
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
    return compare(await parse(file(args[0])), await parse(file(args[1])));
  if (cmd === "import")
    return (await client().change("import", { report: file(args[0]) }))
      .findings;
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
  if (cmd === "runner") return (await import("./runner.ts")).runner(args);
  if (cmd === "findings" || cmd === "tickets")
    return (await client().state())[cmd];
  throw Error(
    "xenon login | import file | analyze [goal] [--max n] | verify | scan [--target dir] [--import|--follow-up] [semgrep|trivy|npm-audit…] | findings | tickets | compare before after | runner",
  );
}
main()
  .then((x) => x === undefined || console.log(JSON.stringify(x, null, 2)))
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
