import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { redactCode } from "../reports/index.ts";
import type { Work } from "./git.ts";
import { openSandbox, type Command } from "./sandbox.ts";
/** Pinned, so the program that made a plan is the one that applies it. */
export const terraformImage = "hashicorp/terraform@sha256:6d6999dfef9c3b8c2e2b34bd13cd8c5f856b17565933d505c62add4893891a0f";
const host = z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
/** Which variable Terraform sees, and which variable of the runner holds its value. */
const tokens = z.record(z.string().regex(/^[A-Z_][A-Z0-9_]{0,80}$/), z.string().regex(/^[A-Z_][A-Z0-9_]{0,80}$/));
/**
 * Terraform, for any provider. The defaults are for Cloudflare; another cloud is
 * other values here, not other code.
 */
export const infra = z.strictObject({
  /** The folder of the repository with the Terraform files. */
  dir: z.string().regex(/^(\.|[\w][\w./-]{0,200})$/).default("."),
  environment: z.string().regex(/^[\w-]{1,60}$/).default("production"),
  image: z.string().default(terraformImage),
  /** Only these may be installed. A provider is a program that gets the token. */
  providers: z.array(z.string()).min(1).default(["registry.terraform.io/cloudflare/cloudflare"]),
  /** Reachable while providers are downloaded. No token is there then. */
  registries: z.array(host).min(1).default(["registry.terraform.io", "releases.hashicorp.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]),
  /** Reachable while a token is there: the cloud, and where the state is kept. */
  hosts: z.array(host).default(["api.cloudflare.com"]),
  read: tokens.default({ CLOUDFLARE_API_TOKEN: "XENON_CF_READ_TOKEN" }),
  write: tokens.default({ CLOUDFLARE_API_TOKEN: "XENON_CF_WRITE_TOKEN" }),
  /** `runner` keeps the state file on this machine. Only for trying things out: a killed apply loses it. */
  state: z.enum(["remote", "runner"]).default("remote"),
});
export type Infra = z.infer<typeof infra>;
export type Change = { address: string; kind: "create" | "update" | "destroy" | "replace"; lines: string[] };
type Rec = { [k: string]: unknown };
type Raw = {
  resource_changes?: {
    address: string;
    previous_address?: string;
    deposed?: string;
    change: { actions: string[]; importing?: unknown; before?: Rec | null; after?: Rec | null; after_unknown?: unknown; before_sensitive?: unknown; after_sensitive?: unknown };
  }[];
  output_changes?: { [name: string]: { actions: string[]; before?: unknown; after?: unknown; before_sensitive?: unknown; after_sensitive?: unknown } };
  configuration?: { provider_config?: { [k: string]: { full_name?: string } }; root_module?: Module };
};
type Module = { resources?: { address: string; provisioners?: unknown[] }[]; module_calls?: { [k: string]: { module?: Module } } };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** A value in a fixed order, with every part Terraform marks as sensitive replaced. */
function masked(v: unknown, marks: unknown, hide: (v: unknown) => string): unknown {
  if (marks === true) return hide(v);
  if (Array.isArray(v)) return v.map((x, i) => masked(x, (marks as unknown[] | undefined)?.[i], hide));
  if (v && typeof v === "object")
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, masked((v as Rec)[k], (marks as Rec | undefined)?.[k], hide)]));
  return v;
}
const show = (v: unknown) => {
  const s = JSON.stringify(v) ?? "null";
  // Cut for the eye only: the hash says which value it was.
  return s.length > 80 ? `${s.slice(0, 60)}… (${s.length} characters, SHA-256 ${sha(s).slice(0, 16)})` : s;
};
const unknown = (u: unknown): boolean => u === true || (!!u && typeof u === "object" && Object.values(u).some(unknown));
const builtin = "terraform.io/builtin/terraform";
/** Why this configuration may not run with a token, or nothing. */
export function refusal(plan: Raw, cfg: Pick<Infra, "providers">): string | undefined {
  const used = Object.values(plan.configuration?.provider_config ?? {}).map((p) => p.full_name ?? "unknown");
  const odd = used.find((p) => p !== builtin && !cfg.providers.includes(p));
  if (odd) return "The provider " + odd.slice(0, 100) + " is not allowed for this project.";
  const walk = (m?: Module): string | undefined =>
    m?.resources?.find((r) => r.provisioners?.length)?.address ??
    Object.values(m?.module_calls ?? {}).map((c) => walk(c.module)).find(Boolean);
  const runs = walk(plan.configuration?.root_module);
  if (runs) return runs.slice(0, 100) + " has a provisioner, which runs commands that no plan shows.";
}
/**
 * What a plan would do. `digest` covers every value, so two plans that read the same
 * here but differ somewhere are still two plans. Sensitive values enter it only
 * through `key`, which never leaves this machine.
 */
export function changes(plan: Raw, key = "") {
  const hmac = (v: unknown) => "hidden:" + createHmac("sha256", key).update(JSON.stringify(v) ?? "null").digest("hex");
  const notes: string[] = [];
  const list = (plan.resource_changes ?? []).flatMap(({ address, previous_address, deposed, change: c }): Change[] => {
    const acts = c.actions.join(),
      name = address + (deposed ? " (deposed " + deposed + ")" : "");
    const kind = acts === "create" ? "create" : acts === "update" ? "update" : acts === "delete" ? "destroy" : acts.includes("delete") ? "replace" : undefined;
    if (previous_address) notes.push("move " + previous_address + " → " + address);
    if (c.importing) notes.push("import " + address);
    if (!kind) {
      // Not knowing an action must never look like nothing happening.
      if (acts !== "no-op" && acts !== "read") throw Error("This runner does not understand the action " + acts.slice(0, 40) + ".");
      return [];
    }
    const before = c.before ?? {},
      after = c.after ?? {},
      later = (c.after_unknown ?? {}) as Rec;
    const part = (side: Rec, marks: unknown, k: string, hide: (v: unknown) => string) =>
      masked(side[k], marks === true ? true : (marks as Rec | undefined)?.[k], hide);
    const lines = [...new Set([...Object.keys(before), ...Object.keys(after), ...Object.keys(later)])].sort().flatMap((k) => {
      const exact = (side: Rec, marks: unknown) => JSON.stringify(part(side, marks, k, hmac));
      if (!unknown(later[k]) && exact(before, c.before_sensitive) === exact(after, c.after_sensitive)) return [];
      const whole = (marks: unknown) => marks === true || (marks as Rec | undefined)?.[k] === true;
      const seen = (side: Rec, marks: unknown) => (whole(marks) ? "(sensitive)" : show(part(side, marks, k, () => "(sensitive)")));
      const was = seen(before, c.before_sensitive),
        now = later[k] === true ? "(known after apply)" : seen(after, c.after_sensitive) + (unknown(later[k]) ? " (parts known after apply)" : "");
      return [k + ": " + (kind === "create" ? now : kind === "destroy" ? was : was === now ? was + ", changed" : was + " → " + now)];
    });
    const most = 30;
    return [{ address: name, kind, lines: lines.length > most ? [...lines.slice(0, most), `… and ${lines.length - most} more`] : lines }];
  });
  for (const [name, o] of Object.entries(plan.output_changes ?? {}))
    if (o.actions.join() !== "no-op") notes.push("output " + name + ": " + o.actions.join("/"));
  const exact = [
    [...(plan.resource_changes ?? [])]
      .map(({ change: c, ...r }) => ({
        ...r, actions: c.actions, importing: c.importing ?? null, unknown: c.after_unknown ?? null,
        before: masked(c.before, c.before_sensitive, hmac), after: masked(c.after, c.after_sensitive, hmac),
      }))
      .sort((a, b) => (a.address + a.deposed < b.address + b.deposed ? -1 : 1)),
    Object.entries(plan.output_changes ?? {}).sort().map(([name, o]) => [name, o.actions, masked(o.before, o.before_sensitive, hmac), masked(o.after, o.after_sensitive, hmac)]),
  ];
  return { list, notes, digest: sha(JSON.stringify(masked(exact, undefined, hmac))) };
}
export type Planned = ReturnType<typeof changes>;
export type Target = { project: string; remote: string; dir: string; environment: string; commit: string; applied?: string };
const first = "Change infrastructure with Terraform";
const never = "nothing recorded on this runner";
/** The whole change, in the words the person approves and the passkey signs. */
export function infraPlan(t: Target, { list, notes, digest }: Planned) {
  const count = (k: Change["kind"]) => list.filter((c) => c.kind === k).length;
  const safe = (s: string) => (/^[\x20-\x7e→]+$/.test(s) ? s : JSON.stringify(s));
  const name = (c: Change) => "  " + c.kind + " " + safe(c.address);
  const gone = list.filter((c) => c.kind === "destroy" || c.kind === "replace");
  return redactCode(
    [
      first,
      "Project: " + t.project,
      "Remote: " + t.remote,
      "Folder: " + t.dir,
      "Environment: " + t.environment,
      "Commit: " + t.commit,
      "Applied before: " + (t.applied ?? never),
      "Plan SHA-256: " + digest,
      "",
      `Changes: ${list.length} (${count("create")} to create, ${count("update")} to update, ${count("replace")} to replace, ${count("destroy")} to destroy)`,
      ...(gone.length ? ["", "CANNOT BE UNDONE. These are deleted, with whatever they hold:", ...gone.map(name)] : []),
      "",
      ...list.flatMap((c) => [name(c), ...c.lines.map((l) => "      " + l)]),
      ...notes.map((n) => "  " + safe(n)),
      "",
      "What could break: anything that uses what is listed above.",
      "To undo the rest: apply the commit from before" + (t.applied ? ", " + t.applied + "." : ". None is recorded, so write the old values back by hand."),
    ].join("\n"),
  );
}
export const isInfra = (plan: string) => plan.startsWith(first + "\n");
export function readInfra(plan: string): Target {
  const [project, remote, dir, environment, commit, before] = plan.split("\n").slice(1, 7).map((l) => l.slice(l.indexOf(": ") + 2));
  if (!isInfra(plan) || !/^[0-9a-f]{40}$/.test(commit ?? "") || !(before === never || /^[0-9a-f]{40}$/.test(before)))
    throw Error("This runner does not understand that plan.");
  return { project, remote, dir, environment, commit, applied: before === never ? undefined : before };
}
/** The values for one kind of access. Reading and writing must not share a token. */
export function access(cfg: Infra, env: NodeJS.ProcessEnv) {
  const get = (map: Infra["read"]) =>
    Object.fromEntries(
      Object.entries(map).map(([name, from]) => {
        if (!env[from]) throw Error("Set " + from + " on this runner first.");
        return [name, env[from]];
      }),
    );
  const read = get(cfg.read),
    write = get(cfg.write);
  if (Object.values(write).some((v) => Object.values(read).includes(v)))
    throw Error("Reading and changing need two different tokens, and the one for reading must not be able to change anything.");
  return { read, write };
}
/** A token as it is, and as common encodings would carry it inside other text. */
export function traces(token: string) {
  const out = [token, Buffer.from(token).toString("hex"), encodeURIComponent(token), [...token].reverse().join("")];
  for (const pad of [0, 1, 2]) {
    const b = Buffer.concat([Buffer.alloc(pad), Buffer.from(token)]).toString("base64");
    // The ends depend on the neighbours. The middle does not.
    const middle = b.slice(pad ? 4 : 0, b.length - 4);
    out.push(middle, middle.replace(/\+/g, "-").replace(/\//g, "_"));
  }
  return out.filter((t) => t.length >= 8);
}
const file = "xenon.plan",
  rc = ".xenon-terraformrc";
/**
 * Read what is there and make a plan, in a sandbox that reaches only the cloud.
 * The token that can change things is not in here until `apply`.
 *
 * Merged Terraform code is trusted with both tokens: an expression can read them.
 * So nothing Terraform prints goes further than this machine's own log.
 */
export async function planning(
  cfg: Infra,
  work: Work,
  keys: ReturnType<typeof access>,
  o: { state?: Buffer; signal?: AbortSignal; open?: typeof openSandbox; key?: string; lock?: boolean; log?: (line: string) => void } = {},
) {
  const box = await (o.open ?? openSandbox)(cfg.image, { ms: 30 * 60000 });
  const all = [...Object.values(keys.read), ...Object.values(keys.write)];
  const leaks = (s: string) => all.some((v) => traces(v).some((t) => s.includes(t)));
  const scrub = (s: string) => redactCode(all.filter((v) => v.length > 5).reduce((t, v) => t.replaceAll(v, "[hidden]"), s));
  const folder = cfg.dir === "." ? undefined : cfg.dir,
    at = (name: string) => (folder ? folder + "/" : "") + name;
  const net = cfg.hosts.length ? cfg.hosts : undefined;
  const tf = (args: string[], extra: Partial<Command> = {}) =>
    box.run({
      command: ["terraform", ...args], folder, signal: o.signal,
      env: { TF_IN_AUTOMATION: "1", TF_INPUT: "0", CHECKPOINT_DISABLE: "1", TF_CLI_CONFIG_FILE: "/work/" + rc }, ...extra,
    });
  const must = async (what: string, run: Promise<{ code: number; output: string; stopped?: string }>, ok = [0]) => {
    const r = await run;
    if (!r.stopped && ok.includes(r.code)) return r;
    o.log?.(scrub(r.output).slice(-3000));
    throw Error(what + " failed" + (r.stopped ? " (" + r.stopped + ")" : "") + ". What it printed is in this runner's own log and was sent nowhere.");
  };
  /** 0 when the code and what is there agree, 2 when they differ. */
  const differs = async (out: string[] = []) =>
    (await must("terraform plan", tf(["plan", "-input=false", "-no-color", o.lock ? "-lock-timeout=0s" : "-lock=false", "-detailed-exitcode", ...out], { secrets: keys.read, network: net }), [0, 2])).code === 2;
  try {
    await box.fill(await work.tar());
    // A repository must not bring its own providers, plan or settings: Terraform would use them.
    await must("Clearing the folder", box.run({ command: ["rm", "-rf", ".terraform", "terraform.d", file], folder }));
    await must("Clearing the folder", box.run({ command: ["rm", "-rf", rc] }));
    const from = cfg.providers.filter((p) => p !== builtin);
    await box.write(rc, `provider_installation {\n  direct {\n    ${from.length ? "include = " + JSON.stringify(from) : 'exclude = ["*/*/*"]'}\n  }\n}\n`);
    // Providers and modules come down while no token is here.
    const init = await must("terraform init", tf(["init", "-backend=false", "-input=false", "-no-color"], { network: cfg.registries }));
    if (/unauthenticated|self-signed/i.test(init.output)) throw Error("A provider did not come signed from its registry.");
    const found = await box.run({ command: ["find", ".terraform/providers", "-mindepth", "3", "-maxdepth", "3"], folder });
    for (const line of found.code ? [] : found.output.split("\n").filter(Boolean)) {
      const name = line.replace(/^\.terraform\/providers\//, "");
      if (!cfg.providers.includes(name)) throw Error("The provider " + name.slice(0, 100) + " is not allowed for this project.");
    }
    // The plan does not list every provisioner (one in a `removed` block is missing), so the files are read too.
    const search = (names: string[], pattern: string) =>
      must("Reading the Terraform files", box.run({
        command: ["sh", "-c", 'find -L /work -type f \\( ' + names.map((n) => `-name "${n}"`).join(" -o ") + ' \\) -print0 > /tmp/list || exit 3; xargs -0 -r grep -lE -- "$1" < /tmp/list; exit 0', "sh", pattern],
      }));
    const runs = [(await search(["*.tf", "*.tf.json"], "provisioner")).output, (await search(["*.tf.json"], "\\\\u")).output].join("\n").split("\n").filter(Boolean)[0];
    if (runs) throw Error(runs.replace("/work/", "").slice(0, 200) + " mentions a provisioner, or hides text. Provisioners run commands that no plan shows.");
    if (cfg.state === "remote") {
      await must("terraform init", tf(["init", "-input=false", "-no-color"], { secrets: keys.read, network: net }));
      const kept = JSON.parse(String((await box.read(at(".terraform/terraform.tfstate"))) ?? "{}")) as { backend?: { type?: string } };
      if (!kept.backend?.type || kept.backend.type === "local")
        throw Error("This configuration keeps its state in the sandbox, where it would be lost. Give it a remote backend.");
    } else if (o.state) await box.write(at("terraform.tfstate"), o.state);
    const any = await differs(["-out=" + file]);
    const shown = await must("terraform show", box.run({ command: ["terraform", "show", "-json", file], folder, report: true, signal: o.signal, env: { TF_CLI_CONFIG_FILE: "/work/" + rc } }));
    const raw = JSON.parse(shown.output) as Raw;
    const no = refusal(raw, cfg);
    if (no) throw Error(no);
    const planned = changes(raw, o.key);
    const pending = planned.list.length + planned.notes.length;
    if (any !== pending > 0) throw Error("Terraform reports differences that this runner cannot list.");
    if (leaks(JSON.stringify(planned))) throw Error("A token would appear in the plan. The Terraform code reads it; look at that code before anything else.");
    return {
      planned,
      pending,
      id: box.id,
      /** Do exactly what the plan file says, now with the token that can. Returns the state to keep, if any. */
      async apply() {
        const r = await tf(["apply", "-input=false", "-no-color", file], { secrets: keys.write, network: net, ms: 30 * 60000 });
        o.log?.(scrub(r.output).slice(-3000));
        const state = cfg.state === "runner" ? await box.read(at("terraform.tfstate"), 64 << 20) : undefined;
        return { ok: !r.code && !r.stopped, state };
      },
      differs: () => differs(),
      close: box.close,
    };
  } catch (e) {
    await box.close();
    throw e;
  }
}
