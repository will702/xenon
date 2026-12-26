import { createInterface } from "node:readline";
import { client, origin } from "../../packages/shared/client.ts";
import { fix } from "../../packages/agent/fix.ts";
import { label, missing, probe } from "../../packages/providers/index.ts";
import { find } from "../../packages/providers/models.ts";
import { engine, home, projects, token } from "../../packages/runner/config.ts";
import { available, tidy } from "../../packages/runner/sandbox.ts";
import { gather, standing } from "../../packages/runner/belt.ts";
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
xenon runner infra <project> [commit]
                                   Plan a Terraform change from merged code and ask for approval
xenon runner push <project> <branch>
                                   Ask for approval to push a xenon/* branch
xenon runner belt [--get]          Say what this machine can test with; --get brings what is missing
                                   (images and three checked files, about 1.5 GB)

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
  if (cmd === "belt") {
    if (args.some((a) => a !== "--get")) throw Error(usage);
    if (args.includes("--get")) await gather(home);
    const problem = await available();
    const tools = await standing(home);
    for (const t of tools) note((t.needs.length ? "missing " : "ready   ") + t.name.padEnd(11) + "from " + t.least + (t.needs.length ? "   needs " + t.needs.join(", ") : ""));
    let model = "not set, so the tools run by themselves";
    try {
      model = engine().model;
    } catch {
      // Said as it is.
    }
    note("model    " + model);
    return {
      docker: problem ?? "running",
      tools: tools.map((t) => ({ tool: t.name, from: t.least, ...(t.needs.length ? { needs: t.needs } : {}) })),
      model,
    };
  }
  if (cmd !== "push" && cmd !== "pr" && cmd !== "start" && cmd !== "fix" && cmd !== "check" && cmd !== "infra") throw Error(usage);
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
