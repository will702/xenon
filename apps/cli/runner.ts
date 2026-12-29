import { createInterface } from "node:readline";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { client, origin } from "../../packages/shared/client.ts";
import { fix } from "../../packages/agent/fix.ts";
import { label, missing, probe } from "../../packages/providers/index.ts";
import { find } from "../../packages/providers/models.ts";
import { engine, home, projects, token } from "../../packages/runner/config.ts";
import { available, tidy } from "../../packages/runner/sandbox.ts";
import { gather, standing } from "../../packages/runner/belt.ts";
import { build, images as served, needed, servers } from "../../packages/runner/servers.ts";
import { rea } from "../../packages/runner/rea.ts";
import { reach } from "../../packages/runner/artex.ts";
import { auditProject } from "../../packages/runner/audit.ts";
import type { Run } from "../../packages/reports/scans.ts";
import { clip } from "../../packages/reports/sarif.ts";
import { openSession } from "../../packages/runner/session.ts";
import { loadIdentity, saveIdentity, supervisor, type Call } from "../../packages/runner/supervisor.ts";
const usage = `xenon runner pair <url>            Pair with the code from Connect (asked for, or XENON_PAIR_CODE)
xenon runner start                 Wait for approved work and do it
xenon runner work <project> <branch>
                                   Use the code tools in a sandbox: one "tool {json}" per line
xenon runner fix <project> <finding>
                                   Let a model fix one finding, check the result, and ask for a pull request
xenon runner pr <project> <branch>  Ask again for the pull request of a fix
xenon runner check <project>       Look at the production site of a project now
xenon runner audit <project> [--import|--follow-up]
                                   Read the project's code with the security-audit skill and report what
                                   it finds; --import makes it the workspace's report, --follow-up a
                                   report to compare with it. Kept under ${home}/audits
xenon runner infra <project> [commit]
                                   Plan a Terraform change from merged code and ask for approval
xenon runner push <project> <branch>
                                   Ask for approval to push a xenon/* branch
xenon runner belt [--get]          Say what this machine can test with; --get brings what is missing
                                   (images, three checked files and two images built here, about 6.5 GB)
xenon runner rea <path> [--json]   Say what a program is made of, without running it: a binary,
                                   a JavaScript or Electron application. The answer is written under
                                   ${home}/rea; --json prints it

Projects are listed in ${home}/projects.json`;
const post = (url: string, key?: string): Call => async (step, body) => {
  const res = await fetch(origin(url) + "/api/runner/" + step, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
    body: JSON.stringify(body),
  });
  const out = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw Error(out.error ?? "The server answered " + res.status + ".");
  return out;
};
/** Without control characters: a file in a diff could otherwise rewrite the screen. */
const note = (line: string) =>
  process.stderr.write(line.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "?") + "\n");
export async function runner([cmd, ...args]: string[]): Promise<unknown> {
  if (cmd === "pair" && args.length === 1) {
    let code = process.env.XENON_PAIR_CODE;
    if (!code) {
      const lines = createInterface({ input: process.stdin, output: process.stderr });
      code = await new Promise<string>((done) => lines.question("Pairing code: ", done));
      lines.close();
    }
    const me = await post(args[0])("pair", { code: code.trim() });
    saveIdentity(home, { ...me, url: origin(args[0]) });
    return { paired: me.id, site: me.origin, passkeys: me.passkeys.length };
  }
  if (cmd === "work" && args.length === 2) {
    const all = projects();
    if (!Object.hasOwn(all, args[0])) throw Error("That project is not in " + home + "/projects.json");
    const stop = new AbortController();
    const session = await openSession(all[args[0]], { home, branch: args[1], token, signal: stop.signal });
    const lines = createInterface({ input: process.stdin });
    process.once("SIGINT", () => (stop.abort(), lines.close()));
    note("Ready. Edits that are not committed are lost when this ends.");
    try {
      for await (const line of lines) {
        if (!line.trim()) continue;
        const [, name, input] = /^\s*(\S+)\s*(.*)$/.exec(line)!;
        let parsed: unknown;
        try {
          parsed = input ? JSON.parse(input) : {};
        } catch {
          console.log(JSON.stringify({ error: "Write the input as JSON." }));
          continue;
        }
        console.log(JSON.stringify(await session.call(name, parsed)));
      }
    } finally {
      await session.close();
    }
    return;
  }
  if (cmd === "rea") {
    const at = args.filter((a) => a !== "--json");
    if (at.length !== 1 || at.length !== args.length - (args.includes("--json") ? 1 : 0)) throw Error(usage);
    const out = await rea(at[0], home);
    if (args.includes("--json")) return JSON.parse(out.summary);
    // Whole, on this machine only: what a program is made of can be a lot, and can hold secrets of its own.
    const dir = join(home, "rea", basename(at[0]).replace(/[^\w.-]+/g, "-").slice(0, 60) + "-" + new Date().toISOString().replace(/[:.]/g, "-"));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const put = (name: string, text: string) => {
      writeFileSync(join(dir, name), text, { mode: 0o600 });
      return join(dir, name);
    };
    const written = [put("summary.json", out.summary), ...(out.complete ? [put("evidence.json", out.complete)] : [])];
    note("Written " + written.join(" and "));
    return { written, next: out.complete ? "summary.json is what to read first; evidence.json is the whole analysis. Run again with --json to print the summary." : "Read it with jq, or run again with --json to print it." };
  }
  if (cmd === "belt") {
    if (args.some((a) => a !== "--get")) throw Error(usage);
    if (args.includes("--get")) {
      await gather(home);
      // Built here, before anything needs them: a build downloads what an image is made of.
      for (const name of Object.keys(servers) as (keyof typeof servers)[]) {
        note("building " + served(home)[name] + " from " + servers[name].file + ", which downloads what it is made of");
        await build(name, home);
      }
    }
    const problem = await available();
    const tools = await standing(home);
    for (const t of tools) note((t.needs.length ? "missing " : "ready   ") + t.name.padEnd(11) + "from " + t.least + (t.needs.length ? "   needs " + t.needs.join(", ") : ""));
    const extra = await Promise.all((Object.keys(servers) as (keyof typeof servers)[]).map(async (name) => ({ name, needs: await needed(name, home) })));
    for (const s of extra)
      note((s.needs.length ? "missing " : "ready   ") + s.name.padEnd(11) + (s.name === "chrome" ? "in an engagement from standard" : "for xenon runner rea") + (s.needs.length ? "   needs " + s.needs.join(", ") + ", built by --get" : ""));
    let model = "not set, so the tools run by themselves";
    try {
      model = engine().model;
    } catch {
      // Said as it is.
    }
    note("model    " + model);
    // ARTEX is a service of its own: nothing of it is built here, only where it is and a token for it.
    let artex = "not set: an engagement with its engine needs XENON_ARTEX_URL and XENON_ARTEX_TOKEN", where: string | null = null;
    try {
      const at = reach();
      if (at) {
        where = at.url;
        artex = "at " + at.url;
      }
    } catch (e) {
      artex = (e as Error).message;
    }
    note("artex    " + artex);
    return {
      docker: problem ?? "running",
      tools: tools.map((t) => ({ tool: t.name, from: t.least, ...(t.needs.length ? { needs: t.needs } : {}) })),
      servers: extra.map((s) => ({ server: s.name, ...(s.needs.length ? { needs: s.needs } : {}) })),
      artex: where,
      model,
    };
  }
  if (cmd !== "push" && cmd !== "pr" && cmd !== "start" && cmd !== "fix" && cmd !== "check" && cmd !== "infra" && cmd !== "audit") throw Error(usage);
  const me = loadIdentity(home);
  if (!me) throw Error("Pair this runner first: xenon runner pair <url>");
  const boss = supervisor({ me, call: post(me.url, me.key), home, projects: projects(), token, log: note });
  if (cmd === "fix") {
    if (args.length !== 2) throw Error(usage);
    const [name, id] = args,
      all = projects(),
      p = Object.hasOwn(all, name) ? all[name] : undefined;
    if (!p) throw Error("That project is not in " + home + "/projects.json");
    if (!p.shareCode) throw Error('A model would see the code of this project. Set "shareCode": true for it first.');
    const finding = (await client().state()).findings.find((f) => f.id === id);
    if (!finding) throw Error("There is no finding " + id + " in the current report.");
    const model = engine();
    if (!find(model)) {
      const lacks = await probe(model);
      if (lacks.error || missing(lacks).length) throw Error(lacks.error ?? "That model lacks " + missing(lacks).join(" and ") + ".");
    }
    note(`Code from ${name} now goes to ${model.local ? "a model on this machine" : label(model)}, model ${model.model}.`);
    const stop = new AbortController();
    const quit = () => stop.abort();
    process.once("SIGINT", quit);
    process.once("SIGTERM", quit);
    const branch = "xenon/" + id.toLowerCase();
    const session = await openSession(p, { home, branch, token, signal: stop.signal, fresh: true });
    let result;
    try {
      result = await fix(session, finding, model, { signal: stop.signal, log: note });
    } finally {
      await session.close();
    }
    await boss.record(name, { title: finding.rule + " in " + finding.path }, result);
    const { proofs, told: _, ...shown } = result;
    for (const x of proofs) note((x.ok ? "ok   " : "note ") + x.check);
    if (!result.commit) return shown;
    if (!p.remote?.startsWith("https://"))
      return { ...shown, next: "Only https remotes on GitHub or GitLab get a pull request. Use `xenon runner push`." };
    const { plan, diff, body, done } = await boss.propose(name, branch, "open-pr");
    note([diff, body, plan].join("\n\n"));
    return { ...shown, next: done ?? "Approve the pull request in Connect while `xenon runner start` is running." };
  }
  if (cmd === "audit") {
    const flags = args.filter((a) => a.startsWith("--")), names = args.filter((a) => !a.startsWith("--"));
    if (names.length !== 1 || flags.length > 1 || flags.some((f) => !["--import", "--follow-up"].includes(f))) throw Error(usage);
    const name = names[0], all = projects(), p = Object.hasOwn(all, name) ? all[name] : undefined;
    if (!p) throw Error("That project is not in " + home + "/projects.json");
    if (!p.shareCode) throw Error('A model would see the code of this project. Set "shareCode": true for it first.');
    const model = engine();
    if (!find(model)) {
      const lacks = await probe(model);
      if (lacks.error || missing(lacks).length) throw Error(lacks.error ?? "That model lacks " + missing(lacks).join(" and ") + ".");
    }
    note("Code from " + name + " now goes to " + (model.local ? "a model on this machine" : label(model)) + ", model " + model.model + ".");
    const stop = new AbortController();
    process.once("SIGINT", () => stop.abort());
    process.once("SIGTERM", () => stop.abort());
    const out = await auditProject(p, { name, home, engine: model, token, signal: stop.signal, log: note });
    // One line each, as the report holds them. Its runs are Xenon's own shape.
    const findings = JSON.parse(out.sarif).runs.flatMap((r: Run) => r.results);
    for (const f of findings) note(((f.level ?? "note") + "       ").slice(0, 7) + (f.locations[0]?.physicalLocation.artifactLocation.uri ?? "") + "  " + clip(f.message.text.split(". ")[0], 160));
    const levels: Record<string, number> = {};
    for (const f of findings) levels[f.level ?? "unknown"] = (levels[f.level ?? "unknown"] ?? 0) + 1;
    const shown = { project: name, commit: out.base, skill: out.skill, model: out.model, units: out.units, findings: findings.length, levels, ...(out.dropped ? { dropped: out.dropped } : {}), usage: out.usage, ...(out.stopped ? { stopped: out.stopped } : {}), kept: out.dir };
    if (!flags.length) return { ...shown, next: "Read " + out.dir + "/report.sarif. Import it with --import, or load it as a follow-up with --follow-up." };
    const handed = await boss.audited(name, { base: out.base, skill: out.skill, model: out.model, units: out.units, ...(out.stopped ? { stopped: out.stopped } : {}), as: flags[0] === "--import" ? "import" : "compare", report: JSON.parse(out.sarif) });
    return { ...shown, levels: flags[0] === "--import" ? handed.levels : levels, next: flags[0] === "--import" ? "It is the workspace's report now: triage it in Connect." : "It is loaded as a follow-up: compare it in Connect." };
  }
  if (cmd === "check") {
    if (args.length !== 1) throw Error(usage);
    const stop = new AbortController();
    process.once("SIGINT", () => stop.abort());
    const { live, results } = await boss.check(args[0], stop.signal);
    for (const r of results) note((r.ok ? "ok       " : r.ok === null ? "unknown  " : "problem  ") + r.check + ": " + r.detail);
    return { live: live ?? null, problems: results.filter((r) => r.ok === false).length };
  }
  if (cmd === "infra") {
    if (args.length < 1 || args.length > 2) throw Error(usage);
    const { plan, ...asked } = await boss.infra(args[0], args[1]);
    note(plan + "\n");
    return { ...asked, next: asked.done ?? "Read the plan, then approve it in Connect while `xenon runner start` is running." };
  }
  if (cmd === "pr") {
    if (args.length !== 2) throw Error(usage);
    const { plan, diff, body, done, ...asked } = await boss.propose(args[0], args[1], "open-pr");
    note([diff, body, plan].join("\n\n"));
    return { ...asked, next: done ?? "Approve it in Connect while `xenon runner start` is running." };
  }
  if (cmd === "push") {
    if (args.length !== 2) throw Error(usage);
    const { plan, diff, body: _, ...asked } = await boss.propose(args[0], args[1]);
    note(diff + "\n" + plan + "\n");
    return { ...asked, next: "Approve it in Connect while `xenon runner start` is running." };
  }
  const problem = await available();
  if (problem) note(problem + " Pushes work, but no code can run.");
  else await tidy();
  let looked = 0;
  let on = true;
  let wake = () => {};
  const halt = new AbortController();
  const stop = () => ((on = false), halt.abort(), wake());
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  note("Runner " + me.id + " is waiting for " + me.url);
  while (on) {
    let more = false;
    try {
      await boss.recover();
      more = await boss.once();
      if (Date.now() - looked > 5 * 60000) {
        looked = Date.now();
        await boss.announce();
        await boss.watch();
        await boss.patrol(halt.signal);
      }
    } catch (e) {
      note((e as Error).message);
      if (/not paired/.test((e as Error).message)) throw e;
    }
    if (!more && on)
      await new Promise<void>((done) => {
        const timer = setTimeout(done, 10000);
        wake = () => (clearTimeout(timer), done());
      });
  }
  return { stopped: true };
}
