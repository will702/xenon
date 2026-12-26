import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { redact } from "../reports/index.ts";
import type { Entry } from "../reports/sarif.ts";
import type { Tool } from "../providers/types.ts";
import type { Charter } from "./charter.ts";
import { belt, offered, type Ask, type Name } from "./belt.ts";
import { beltTool } from "../policy/index.ts";
import { available, openSandbox, proxyImage, type ScopeRules } from "./sandbox.ts";
import { rulesFor } from "./scope.ts";
import { sha256 } from "../shared/seal.ts";
/** What a tool said, kept whole on this machine. Only a quote of it may leave. */
export type Evidence = {
  /** The call's number in the engagement. */
  n: number;
  tool: Name;
  /** What it was told, as it was told. */
  args: unknown;
  at: number;
  ms: number;
  code: number;
  stopped?: string;
  /** The hosts of the charter it was pointed at. */
  hosts: string[];
  /** What it printed, with anything that looks like a secret removed: the only copy a model sees. */
  shown: string;
  /** The same, whole, for a person with access to this machine. */
  raw: string;
};
export type Engagement = {
  /** What the model is offered: the tools of the belt, at the intensity signed. */
  tools: Tool[];
  names: Name[];
  /** One call at a time. Each is checked, run inside the charter, read, and kept as evidence. */
  call(name: string, args: unknown): Promise<unknown>;
  /** Whether a quote stands in what a tool printed about that host. */
  seen(quote: string, host: string): boolean;
  /** Run one call again exactly as it was, and say whether its quote showed again. */
  replay(e: Evidence, quote: string): Promise<boolean | undefined>;
  evidence: () => Evidence[];
  /** What the proxy let through and what it refused, as its own log tells it. */
  egress(): Promise<string>;
  /** Why it stopped itself, when it did. */
  problem(): string | undefined;
  /** What the tools found by themselves, whether or not a model did anything with it. */
  harvest: () => { name: Name; results: Entry[] }[];
  /** Keep everything on this machine, where only this user can read it. */
  save(report: string, log: string, summary: unknown): Promise<string>;
  close(): Promise<void>;
};
/** A cookie's value is a session. Tools print it in JSON, plain or escaped, so it is cut out by itself. */
const cookie = /((?:set[-_])?cookie\\*"\s*:\s*\\*")((?:[^"\\]|\\.)*?)(\\*")/gi;
/** Remove what looks like a secret from every string, deep, before any of it reaches a model. */
const scrub = (v: unknown): unknown =>
  typeof v === "string"
    ? redact(v.replace(cookie, "$1[redacted]$3"))
    : Array.isArray(v)
      ? v.map(scrub)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, w]) => [k, scrub(w)]))
        : v;
/** Enough of a tool's output to hold every finding and its proof, not enough to fill memory. */
const most = 600_000;
const either = (text: string) => (text.length > most ? text.slice(0, most >> 1) + `\n[${text.length - most} characters left out]\n` + text.slice(-(most >> 1)) : text);
/** Every name in what a tool was told that the charter covers. */
const pointed = (c: Charter, args: unknown) => {
  const text = JSON.stringify(args) ?? "";
  const tokens = text.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b|\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/gi) ?? [];
  // An address is one only when each of its numbers fits; a name is checked against the charter as it is.
  const fits = (t: string) => (!/^\d+\.\d+\.\d+\.\d+(\/\d+)?$/.test(t) || t.split(/[./]/).every((p) => Number(p) < 256));
  return [...new Set(tokens.map((t) => t.toLowerCase()).filter((t) => fits(t) && coversTarget(c, t)))];
};
const coversTarget = (c: Charter, t: string) =>
  c.targets.some((o) => (o.kind === "cidr" ? o.cidr === t || inRange(t, o.cidr) : o.kind === "host" ? o.host === t : t === o.domain || t.endsWith("." + o.domain)));
const inRange = (ip: string, cidr: string) => {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false;
  const [net, bits] = cidr.split("/"), whole = (s: string) => s.split(".").reduce((n, o) => n * 256 + Number(o), 0) >>> 0;
  const mask = bits === "0" ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0;
  return ((whole(ip) & mask) >>> 0) === ((whole(net) & mask) >>> 0);
};
/**
 * One engagement's session: a sandbox whose only way out is a proxy told the charter's rules,
 * with the belt in it. Whatever a tool does, it stays inside what was signed.
 */
export async function openEngagement(
  c: Charter,
  o: {
    home: string;
    /** The job's id, for the folder everything is kept in. */
    job: string;
    /** The tools this machine has. Everything, when not said. */
    have?: readonly Name[];
    /** How long it may run. The charter's minutes, when not said. */
    ms?: number;
    signal?: AbortSignal;
    open?: typeof openSandbox;
    /** For a test: the rules as they are, and how names resolve. Never honoured elsewhere. */
    rules?: ScopeRules;
    resolve?: (host: string) => Promise<string[]>;
    lab?: string[];
    /** For a test: what says whether Docker is still here. */
    gone?: () => Promise<string | undefined>;
    log?: (line: string) => void;
  },
): Promise<Engagement> {
  const log = o.log ?? (() => {});
  const ms = o.ms ?? c.minutes * 60000;
  const halt = new AbortController();
  const timer = setTimeout(() => halt.abort(), ms);
  const signal = o.signal ? AbortSignal.any([halt.signal, o.signal]) : halt.signal;
  const end = Date.now() + ms;
  const rules = o.rules ?? (await rulesFor(c.targets, c.intensity, { resolve: o.resolve, lab: o.lab }));
  const box = await (o.open ?? openSandbox)(proxyImage, { disk: 1024, memory: 2048 });
  let net: Awaited<ReturnType<typeof box.scope>>;
  try {
    net = await box.scope(rules);
  } catch (e) {
    await box.close();
    throw e;
  }
  const have = (o.have ?? (Object.keys(belt) as Name[])).filter((n): n is Name => Object.hasOwn(belt, n));
  const tools = offered(c, have);
  const names = tools.map((t) => t.name as Name);
  if (!names.length) {
    await net.close();
    await box.close();
    throw Error("This runner has no tool that an engagement of intensity " + c.intensity + " may use. Run: xenon runner belt --get");
  }
  // Where the tools are told what to look at, and where they write what they found.
  await box.write("in/.keep", "");
  await box.write("out/.keep", "");
  let why: string | undefined;
  const found = new Map<Name, Entry[]>(names.map((n) => [n, []]));
  const ready: Partial<Record<Name, Promise<void>>> = {};
  const kept: Evidence[] = [];
  let count = 0, last: Promise<unknown> = Promise.resolve();
  const left = () => end - Date.now();
  const clipOut = (text: string) => String(scrub(text.split("\n").filter((l) => l.trim()).slice(-4).join("\n"))).slice(0, 400);
  /** The work of one call, without the queue. */
  const run = async (name: string, input: unknown, again?: Evidence): Promise<unknown> => {
    if (!names.includes(name as Name) || !beltTool(name)) return { error: "not allowed: " + String(name).slice(0, 40) };
    const t = belt[name as Name];
    const parsed = t.input.safeParse(input ?? {});
    if (!parsed.success) return { error: "invalid arguments: " + z.prettifyError(parsed.error).slice(0, 300) };
    let id = "";
    try {
      await (ready[name as Name] ??= t.ready?.(box, c, o.home));
      // Said as it is: a tool asked for after the end knows which end it was.
      if (o.signal?.aborted) return { error: typeof o.signal.reason === "string" ? o.signal.reason : "It was called off." };
      if (signal.aborted || left() <= 0) return { error: (why ??= "It ran out of the time that was signed.") };
      // Numbered from the first call that runs: one that was refused before is not evidence.
      const next = again?.n ?? count + 1;
      const x: Ask = { box, net, charter: c, home: o.home, id: String(next), left: left() };
      const cmd = await t.build(parsed.data, x);
      if (!again) count = next;
      id = String(next);
      const began = Date.now();
      const r = await net.run({ ...cmd, signal, ms: Math.max(1000, Math.min(cmd.ms ?? t.minutes * 60000, t.minutes * 60000, left())) });
      // 125 and above are Docker's own failures. When it has gone, no tool will run again.
      if (r.code >= 125 && !signal.aborted) {
        const gone = await (o.gone ?? available)();
        if (gone) {
          why = "Docker stopped on this machine during the engagement. " + gone;
          halt.abort();
        }
      }
      // What a tool wrote to a file is read without the network, after it has stopped.
      const file = t.take ? (await box.run({ command: t.take(parsed.data, x), report: true }).catch(() => undefined))?.output ?? "" : "";
      // What a tool printed is evidence whether or not it can be read; a reader that fails says so.
      const read = (() => {
        try {
          return t.read(r.output, file, x, parsed.data) ?? { found: [], said: {} };
        } catch {
          return { found: [], said: { trouble: "Its output could not be read." } };
        }
      })();
      if (!again) found.get(name as Name)!.push(...read.found);
      const raw = either(read.kept ?? r.output) + (file ? "\n[written to a file]\n" + either(file) : "");
      kept.push({
        n: Number(id),
        tool: name as Name,
        args: parsed.data,
        at: began,
        ms: Date.now() - began,
        code: r.code,
        ...(r.stopped ? { stopped: r.stopped } : {}),
        hosts: pointed(c, parsed.data),
        shown: String(scrub(raw)),
        raw,
      });
      log(name + " · " + (Date.now() - began) + " ms" + (read.found.length ? " · " + read.found.length + " found" : ""));
      const said = (scrub(read.said) ?? {}) as object;
      // A tool that ended badly says so itself; a model should not have to guess from silence.
      const trouble = r.stopped
        ? { stopped: "It was stopped: " + r.stopped + "." }
        : r.code && !(t.ok ?? []).includes(r.code)
          ? { trouble: (why ?? "It ended with exit code " + r.code + ". ") + clipOut(raw) }
          : {};
      return { call: id, took: Date.now() - began, ...(again ? { again: true } : {}), ...said, ...trouble };
    } catch (e) {
      return { ...(id ? { call: id } : {}), error: redact((e as Error).message).slice(0, 400) };
    }
  };
  const session: Engagement = {
    tools,
    names,
    call(name, args) {
      const next = last.then(() => run(name, args));
      last = next.catch(() => {});
      return next;
    },
    seen(quote, host) {
      return kept.some((e) => e.hosts.includes(host) && e.shown.includes(quote));
    },
    async replay(e, quote) {
      // Once more, exactly as before, while there is time. Its findings are not counted again.
      if (left() < 60000) return undefined;
      const before = kept.length;
      await run(e.tool, e.args, e);
      return kept.slice(before).some((k) => k.shown.includes(quote));
    },
    evidence: () => kept.slice(),
    egress: () => net.log(),
    problem: () => why,
    harvest: () => [...found].filter(([, r]) => r.length).map(([name, results]) => ({ name, results })),
    async save(report, log, summary) {
      if (!/^[\w-]{1,64}$/.test(o.job)) throw Error("That job has no name a folder can have.");
      const dir = join(o.home, "engagements", o.job);
      mkdirSync(join(dir, "evidence"), { recursive: true, mode: 0o700 });
      const put = (name: string, text: string) => writeFileSync(join(dir, name), text, { mode: 0o600 });
      put("charter.json", JSON.stringify(c, null, 2));
      put("report.sarif", report);
      put("egress.log", log);
      put("run.json", JSON.stringify(summary, null, 2));
      const manifest: { file: string; sha256: string }[] = [], times = new Map<number, number>();
      for (const e of kept) {
        // A call that ran again keeps its number, and its own file: the first run's output is not written over.
        const again = (times.get(e.n) ?? 0) + 1;
        times.set(e.n, again);
        const file = "evidence/" + String(e.n).padStart(3, "0") + "-" + e.tool + (again > 1 ? "-" + again : "") + ".txt";
        put(file, JSON.stringify({ tool: e.tool, args: e.args, at: new Date(e.at).toISOString(), ms: e.ms, code: e.code, stopped: e.stopped ?? null, hosts: e.hosts }) + "\n\n" + e.raw);
        manifest.push({ file, sha256: await sha256(e.raw) });
      }
      put("manifest.json", JSON.stringify({ report: await sha256(report), evidence: manifest }, null, 2));
      return dir;
    },
    async close() {
      clearTimeout(timer);
      await net.close();
      await box.close();
    },
  };
  return session;
}
