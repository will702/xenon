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
  const remove = async () => {
    const { out } = await docker(["ps", "-aq", "--filter", "label=" + label + "=" + id]);
    const ids = out.toString().split("\n").filter(Boolean);
    if (ids.length) await docker(["rm", "-f", ...ids]);
    await docker(["network", "rm", volume]);
    await docker(["volume", "rm", "-f", volume]);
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
  /** A network with no way out except a proxy that knows the allowed hosts. */
  async function gate(hosts: string[]) {
    if (!hosts.length || !hosts.every((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)))
      throw Error("That list of hosts is not valid.");
    const name = keeper.replace("-keeper", "-proxy");
    await must([
      "network", "create", "--internal", ...tags(id),
      "--ipv6=false", "--opt", "com.docker.network.bridge.gateway_mode_ipv4=isolated", volume,
    ]);
    const close = async () => {
      await docker(["rm", "-f", name]);
      await docker(["network", "rm", volume]);
    };
    try {
      await must([
        "run", "-d", "--name", name, ...cage(id, { ...l, memory: 128, processes: 64 }),
        "-e", "ALLOW=" + hosts.join(","), "--entrypoint", "node", proxyImage, "-e", proxySource,
      ], { ms: 10 * 60000 });
      await must(["network", "connect", "--alias", "proxy", volume, name]);
    } catch (e) {
      await close();
      throw e;
    }
    return close;
  }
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
      if (!c.command.length) throw Error("There is no command.");
      const name = volume + "-" + crypto.randomUUID().slice(0, 8);
      const close = c.network && (await gate(c.network));
      const proxy = "http://proxy:3128";
      const env = {
        HOME: "/tmp",
        CI: "1",
        ...c.env,
        ...(c.network ? { HTTPS_PROXY: proxy, https_proxy: proxy } : {}),
      };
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
            "--network", c.network ? volume : "none",
            "-v", mount + (c.readOnly ? ",ro" : ""),
            "-w", c.folder ? "/work/" + safePath(c.folder) : "/work",
            ...Object.entries(env).flatMap(([k, v]) => ["-e", k + "=" + v]),
            ...Object.keys(c.secrets ?? {}).flatMap((k) => ["-e", k]),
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
        await close?.();
      }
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
