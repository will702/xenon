import { z } from "zod";
import { exec, type Options } from "./exec.ts";
import { proxySource } from "./proxy.ts";
/**
 * One sandbox is a size-capped, in-memory workspace plus a keeper container that
 * holds it. Every command runs in a container of its own, so stopping it always
 * works. No host folder, Docker socket, SSH agent or variable is ever passed in.
 *
 * What this does not give: containers share the kernel of the machine (or of
 * Docker's virtual machine) that runs them, so a kernel bug could let code out.
 */
export type Limits = {
  /** Megabytes of memory per command, and of disk for the whole workspace. */
  memory: number;
  disk: number;
  cpus: number;
  processes: number;
  /** Per command. */
  ms: number;
  /** How long the sandbox may exist at all. */
  life: number;
  /** Bytes of output kept per command: the start and the end. */
  output: number;
};
export const defaults: Limits = {
  memory: 2048,
  disk: 1024,
  cpus: 2,
  processes: 512,
  ms: 10 * 60000,
  life: 2 * 3600000,
  output: 100_000,
};
export type Result = {
  code: number;
  output: string;
  /** Why it was stopped, if it did not end by itself. */
  stopped?: "time" | "memory" | "cancelled";
};
export const proxyImage = "node:24-slim";
const user = "65532";
const label = "xenon.sandbox";
/** Names carry no time, so every object says when its sandbox was opened. */
const since = "xenon.since";
const docker = (args: string[], o?: Options) => exec("docker", args, o);
async function must(args: string[], o?: Options) {
  const r = await docker(args, o);
  if (r.code) throw Error("docker " + args[0] + " failed: " + r.err.trim().slice(0, 300));
  return r.out;
}
export async function available(): Promise<string | undefined> {
  try {
    const r = await docker(["version", "--format", "{{.Server.Version}}"], { ms: 15000 });
    const version = r.out.toString().trim();
    if (r.code || !version) return "Docker is not running.";
    return Number(version.split(".")[0]) < 28 ? "Docker 28 or newer is needed." : undefined;
  } catch {
    return "Docker is not installed or not answering.";
  }
}
const tags = (id: string) => ["--label", label + "=" + id, "--label", since + "=" + Date.now()];
/** The same cage for every container, including the trusted ones. */
const cage = (id: string, l: Limits) => [
  "--rm",
  "--init",
  ...tags(id),
  "--read-only",
  "--user", user + ":" + user,
  "--cap-drop", "ALL",
  "--security-opt", "no-new-privileges",
  "--pids-limit", String(l.processes),
  "--memory", l.memory + "m",
  "--memory-swap", l.memory + "m",
  "--cpus", String(l.cpus),
  "--ulimit", "core=0",
  "--ulimit", "nofile=8192",
  "--ipc", "none",
  "--hostname", "sandbox",
  "--log-driver", "none",
  "--tmpfs", "/tmp:rw,nosuid,nodev,size=256m,mode=1777",
];
/** A path inside the workspace: relative, and never part of Git's own data. */
export function safePath(path: string) {
  const parts = path.split("/");
  if (
    !path ||
    path.length > 500 ||
    /[\x00-\x1f\\:]/.test(path) ||
    parts.some((p) => !p || p === "." || p === ".." || /^\.git$/i.test(p.replace(/[. ]+$/, "")))
  )
    throw Error("That path is not allowed: " + JSON.stringify(path.slice(0, 100)));
  return path;
}
const image = (name: string) => {
  if (!/^[a-z0-9][\w./:@-]{0,200}$/i.test(name)) throw Error("That image name is not valid.");
  return name;
};
/** Whether an image is on this machine, asked of Docker only: nothing is asked for from anywhere. */
export const here = (image: string): Promise<boolean> =>
  exec("docker", ["image", "inspect", image], { ms: 30000 }).then((r) => r.code === 0, () => false);
/** Offline is fine when the image is already here. */
export async function pull(name: string) {
  if (!(await docker(["image", "inspect", image(name)])).code) return;
  await must(["pull", "-q", "--", name], { ms: 20 * 60000 });
}
export type Command = {
  command: string[];
  /** Another image, for a scanner. */
  image?: string;
  /** Hosts that may be reached over HTTPS. Without it there is no network at all. */
  network?: string[];
  env?: Record<string, string>;
  /**
   * Like `env`, but the values are not in a command line. Whoever can use Docker on
   * this machine can still read them while the command runs. Only for a token the work needs.
   */
  secrets?: Record<string, string>;
  ms?: number;
  signal?: AbortSignal;
  /** Keep only this output, without the error stream. For tools that print a report. */
  report?: boolean;
  readOnly?: boolean;
  /** Where in the workspace to run it. */
  folder?: string;
};
/** The network rules for a scope: what an open engagement may reach, with names pinned to addresses. */
export type ScopeRules = {
  /** Names, `*.domain` wildcards and IPv4 ranges. */
  hosts: string[];
  /** Ports that may be dialled. */
  ports: number[];
  /** New connections a second, at most. */
  rps?: number;
  /** Addresses per name, tried in order; DNS is never asked for a pinned name. */
  pinned?: Record<string, string[]>;
};
const dnsName = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const octetsFit = (s: string) => s.split(".").every((n) => Number(n) < 256);
const address = z.string().regex(/^(\d{1,3}\.){3}\d{1,3}$/, "Give an IPv4 address.").refine(octetsFit, "Give an IPv4 address.");
/** A host entry is a name, a `*.domain`, or an IPv4 range of 1 to 32 bits. */
const ruleOk = (s: string) =>
  dnsName.test(s) ||
  (s.startsWith("*.") && dnsName.test(s.slice(2))) ||
  (/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(s) && octetsFit(s.split("/")[0]) && Number(s.split("/")[1]) >= 1 && Number(s.split("/")[1]) <= 32);
export const scopeRules = z.strictObject({
  hosts: z.array(z.string().max(300).refine(ruleOk, "Each host must be a name, a *.domain or an IPv4 range.")).min(1).max(100),
  ports: z.array(z.number().int().min(1).max(65535)).min(1).max(10000),
  rps: z.number().int().min(1).max(1000).optional(),
  pinned: z
    .record(
      z.string().max(253).regex(/^[a-z0-9-]+(\.[a-z0-9-]+)*$/, "Give a host name."),
      z.array(address).min(1).max(20),
    )
    .optional(),
});
/** Check engagement network rules, or throw with a plain reason. */
export function checkRules(rules: ScopeRules): ScopeRules {
  try {
    return scopeRules.parse(rules);
  } catch {
    throw Error("Those network rules are not valid.");
  }
}
/** A network that stays open for a whole engagement: every command joins it, and the proxy keeps its decisions. */
export type Network = {
  run(c: Command): Promise<Result>;
  /** The proxy by its address on the network, for a tool that must be told one by hand. */
  proxy: string;
  /** The proxy's recent decisions, as the /xenon-log JSON. */
  log(): Promise<string>;
  /**
   * A server that stays up while the network does and talks over its input and output, started by the
   * caller as a process from `command`. It is caged as every command is, and has no workspace to write to.
   */
  serve(c: Command): Promise<{ command: string[]; kill(): Promise<void> }>;
  close(): Promise<void>;
};
export async function openSandbox(base: string, limits: Partial<Limits> = {}) {
  const l = { ...defaults, ...limits };
  const problem = await available();
  // Never fall back to running anything on the machine itself.
  if (problem) throw Error(problem + " Nothing was run.");
  image(base);
  const id = crypto.randomUUID(),
    volume = "xenon-" + id,
    keeper = volume + "-keeper",
    // Without nocopy, Docker gives an empty workspace the owner and files of the image.
    mount = volume + ":/work:nocopy";
  // Set while a scope's network and proxy exist, so nothing else may create a second one.
  let open: (() => Promise<void>) | undefined;
  const remove = async () => {
    const { out } = await docker(["ps", "-aq", "--filter", "label=" + label + "=" + id]);
    const ids = out.toString().split("\n").filter(Boolean);
    if (ids.length) await docker(["rm", "-f", ...ids]);
    await docker(["network", "rm", volume]);
    await docker(["volume", "rm", "-f", volume]);
    open = undefined;
  };
  try {
    for (const name of new Set([base, proxyImage])) await pull(name);
    await must([
      "volume", "create", ...tags(id), "--driver", "local",
      "--opt", "type=tmpfs", "--opt", "device=tmpfs",
      "--opt", `o=size=${l.disk}m,uid=${user},gid=${user},mode=0700,nosuid,nodev`,
      volume,
    ]);
    // It ends by itself, and with it the workspace, even if we are killed.
    await must([
      "run", "-d", "--name", keeper, ...cage(id, { ...l, memory: 512 }), "--network", "none",
      "-v", mount, "-w", "/work", "--entrypoint", "sleep", base, String(Math.ceil(l.life / 1000)),
    ]);
  } catch (e) {
    await remove();
    throw e;
  }
  const inside = (args: string[], o?: Options) =>
    must(["exec", ...(o?.input === undefined ? [] : ["-i"]), keeper, ...args], o);
  /** The proxy env for the old per-command list of plain hosts. */
  const listEnv = (hosts: string[]) => {
    if (!hosts.length || !hosts.every((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)))
      throw Error("That list of hosts is not valid.");
    return ["ALLOW=" + hosts.join(",")];
  };
  /**
   * A network with no way out except a proxy told, through `env`, what may leave. One is open at a time.
   * With `dns`, the proxy also answers name lookups on port 53. That is tried the way a tool asks,
   * and the address the tools are to ask comes back.
   */
  const gate = async (env: string[], dns = false) => {
    if (open) throw Error("Close the open scope first.");
    const name = keeper.replace("-keeper", "-proxy");
    await must([
      "network", "create", "--internal", ...tags(id),
      "--ipv6=false", "--opt", "com.docker.network.bridge.gateway_mode_ipv4=isolated", volume,
    ]);
    const close = async () => {
      open = undefined;
      await docker(["rm", "-f", name]);
      await docker(["network", "rm", volume]);
    };
    let resolver = "";
    try {
      await must([
        "run", "-d", "--name", name, ...cage(id, { ...l, memory: 128, processes: 64 }),
        // Port 53 is a privileged one, and the proxy does not run as root.
        ...(dns ? ["--sysctl", "net.ipv4.ip_unprivileged_port_start=0"] : []),
        ...env.flatMap((e) => ["-e", e]), "--entrypoint", "node", proxyImage, "-e", proxySource,
      ], { ms: 10 * 60000 });
      await must(["network", "connect", "--alias", "proxy", volume, name]);
      if (dns) {
        resolver = (
          await must(["inspect", name, "--format", `{{with index .NetworkSettings.Networks "${volume}"}}{{.IPAddress}}{{end}}`])
        )
          .toString()
          .trim();
        if (!resolver) throw Error("The proxy has no address on the engagement network.");
        // Through Docker's own resolver, as every tool asks. A name out of scope must come back as
        // missing, which only the proxy could have said; no answer means no tool will ever resolve one.
        const asked = (
          await must([
            "run", ...cage(id, { ...l, memory: 64, processes: 16 }), "--network", volume, "--dns", resolver,
            "--entrypoint", "node", proxyImage, "-e", `
const r = new (require("node:dns").Resolver)();
r.setServers(["127.0.0.11"]);
r.resolve4("xenon-probe.invalid", (e) => { console.log(e && e.code === "ENOTFOUND" ? "up" : "down " + (e ? e.code : "answered")); process.exit(0); });
setTimeout(() => { console.log("down timeout"); process.exit(0); }, 10000);`,
          ])
        )
          .toString()
          .trim();
        if (asked !== "up") throw Error("The proxy does not answer name lookups. Nothing was run.");
      }
    } catch (e) {
      await close();
      throw e;
    }
    open = close;
    return { close, resolver };
  };
  /** One command in a container of its own, on the network `net`, with `env` and, perhaps, more of Docker's own arguments. */
  const start = async (c: Command, net: string, env: Record<string, string>, own: string[] = []): Promise<Result> => {
    if (!c.command.length) throw Error("There is no command.");
    const name = volume + "-" + crypto.randomUUID().slice(0, 8);
    const limit = AbortSignal.timeout(c.ms ?? l.ms);
    const signal = c.signal ? AbortSignal.any([limit, c.signal]) : limit;
    const kill = () => void docker(["rm", "-f", name]).catch(() => {});
    signal.addEventListener("abort", kill);
    try {
      // The shell only joins the two output streams. The command is passed as arguments.
      const args = c.report ? c.command : ["sh", "-c", 'exec "$@" 2>&1', "sh", ...c.command];
      const r = await docker(
        [
          "run", "--name", name, ...cage(id, l),
          "--network", net,
          "-v", mount + (c.readOnly ? ",ro" : ""),
          "-w", c.folder ? "/work/" + safePath(c.folder) : "/work",
          ...Object.entries(env).flatMap(([k, v]) => ["-e", k + "=" + v]),
          ...Object.keys(c.secrets ?? {}).flatMap((k) => ["-e", k]),
          ...own,
          "--entrypoint", args[0], image(c.image ?? base), ...args.slice(1),
        ],
        { ms: l.life, max: c.report ? 32 << 20 : l.output, ...(c.secrets ? { env: { ...process.env, ...c.secrets } } : {}) },
      );
      if (c.report && r.cut) throw Error("The report is too large.");
      const text = r.out.toString("utf8");
      const half = l.output >> 1;
      return {
        code: r.code,
        output: r.cut
          ? text.slice(0, half) + `\n[${r.cut} bytes left out]\n` + text.slice(-half)
          : text || (r.code >= 125 ? r.err : ""),
        ...(signal.aborted
          ? { stopped: c.signal?.aborted ? ("cancelled" as const) : ("time" as const) }
          : r.code === 137
            ? { stopped: "memory" as const }
            : {}),
      };
    } finally {
      signal.removeEventListener("abort", kill);
      await docker(["rm", "-f", name]);
    }
  };
  return {
    id,
    /** Unpack a tar stream into the workspace. */
    fill: (tar: Buffer) => inside(["tar", "-x", "--no-same-owner", "-f", "-"], { input: tar }),
    async read(path: string, max = 2 << 20) {
      const r = await docker(["exec", keeper, "cat", "--", safePath(path)], { max });
      if (r.cut) throw Error("That file is too large to read.");
      return r.code ? undefined : r.out;
    },
    async write(path: string, content: string | Buffer) {
      safePath(path);
      // The workspace is untrusted: a link there may only lead to somewhere in this container.
      await inside(["sh", "-c", 'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"', "sh", "./" + path], {
        input: content,
      });
    },
    /** Copy in everything another sandbox holds. It cannot be changed from here. */
    async copy(from: { id: string }) {
      await must([
        "run", "--name", volume + "-copy", ...cage(id, l), "--network", "none", "-v", mount,
        "-v", "xenon-" + from.id + ":/from:nocopy,ro", "--entrypoint", "cp", base, "-a", "/from/.", "/work/",
      ], { ms: 10 * 60000 });
    },
    async remove(path: string) {
      await inside(["rm", "-f", "--", "./" + safePath(path)]);
    },
    async run(c: Command): Promise<Result> {
      const close = c.network && (await gate(listEnv(c.network))).close;
      try {
        const proxy = "http://proxy:3128";
        return await start(c, c.network ? volume : "none", {
          HOME: "/tmp",
          CI: "1",
          ...c.env,
          ...(c.network ? { HTTPS_PROXY: proxy, https_proxy: proxy } : {}),
        });
      } finally {
        await close?.();
      }
    },
    /** A network that stays open for a whole engagement. The caller vetted `rules`: every pinned address is public unless it said otherwise. */
    async scope(rules: ScopeRules): Promise<Network> {
      const v = checkRules(rules);
      const env = ["ALLOW=" + v.hosts.join(","), "PORTS=" + v.ports.join(",")];
      if (v.rps) env.push("RPS=" + String(v.rps));
      if (v.pinned) env.push("PIN=" + Object.entries(v.pinned).map(([n, ips]) => n + "=" + ips.join(",")).join(";"));
      const { close, resolver } = await gate(env, true);
      const proxy = "http://" + resolver + ":3128";
    // A tool resolves names through the proxy and through nothing else, so it learns of the scope and no more.
    const own = ["--dns", resolver];
    // What every container on this network is told: home in memory, no questions asked, and one way out.
    const inside = (extra: Record<string, string> = {}) => ({
      HOME: "/tmp",
      CI: "1",
      ...extra,
      HTTP_PROXY: proxy,
      http_proxy: proxy,
      HTTPS_PROXY: proxy,
      https_proxy: proxy,
    });
      return {
        proxy,
        run: (c: Command) => start(c, volume, { ...inside(c.env) }, own),
        serve: async (c: Command) => {
          if (!c.command.length) throw Error("There is no command.");
          const name = volume + "-" + crypto.randomUUID().slice(0, 8);
          return {
            command: [
              "docker", "run", "-i", "--name", name, ...cage(id, l),
              "--network", volume,
              "-w", "/tmp",
              ...Object.entries(inside(c.env)).flatMap(([k, v]) => ["-e", k + "=" + v]),
              ...own,
              "--entrypoint", c.command[0], image(c.image ?? base), ...c.command.slice(1),
            ],
            kill: () => docker(["rm", "-f", name]).then(() => {}, () => {}),
          };
        },
        log: async () =>
          (
            await must([
              "exec", keeper.replace("-keeper", "-proxy"), "node", "-e",
              "fetch('http://127.0.0.1:3128/xenon-log').then((r) => r.text()).then((t) => process.stdout.write(t))",
            ])
          ).toString("utf8"),
        close,
      };
    },
    close: remove,
  };
}
/** Whether a command of that sandbox is still running, for example after its runner was killed. */
export async function busy(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return false;
  const out = await must(["ps", "--filter", "label=" + label + "=" + id, "--format", "{{.Names}}"]);
  return out.toString().split("\n").some((n) => n && !/-(keeper|proxy|copy)$/.test(n));
}
export type Sandbox = Awaited<ReturnType<typeof openSandbox>>;
/**
 * Remove what a killed runner left behind. Keepers end on their own, so only
 * sandboxes without a running keeper are touched, and not while one may be starting.
 */
export async function tidy(age = 30 * 60000) {
  const list = async (args: string[]) =>
    (await docker([...args, "--filter", "label=" + label, "--format", `{{.Label "${since}"}} {{.Name${args[0] === "ps" ? "s" : ""}}}`])).out
      .toString()
      .split("\n")
      .flatMap((line) => {
        const [time, name = ""] = line.split(" ");
        const box = /^xenon-[0-9a-f-]{36}/.exec(name)?.[0];
        return box ? [{ name, box, old: Date.now() - Number(time) >= age }] : [];
      });
  const boxes = await list(["ps", "-a"]);
  const alive = new Set(
    (await list(["ps"])).filter((b) => b.name.endsWith("-keeper")).map((b) => b.box),
  );
  const gone = (b: { box: string; old: boolean }) => b.old && !alive.has(b.box);
  for (const b of boxes.filter(gone)) await docker(["rm", "-f", b.name]);
  for (const kind of ["network", "volume"])
    for (const b of (await list([kind, "ls"])).filter(gone)) await docker([kind, "rm", b.name]);
}
