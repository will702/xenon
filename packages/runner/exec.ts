import { spawn } from "node:child_process";
export type Options = {
  input?: Buffer | string;
  ms?: number;
  signal?: AbortSignal;
  /** Bytes of output to keep: the first and last half. */
  max?: number;
  env?: NodeJS.ProcessEnv;
};
export type Output = { code: number; out: Buffer; err: string; cut: number };
/** Run a trusted program on this machine. Arguments never pass through a shell. */
export function exec(bin: string, args: string[], o: Options = {}) {
  return new Promise<Output>((done, fail) => {
    // Its own process group, so stopping it also stops the helpers it started.
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], env: o.env, detached: true });
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // It ended just now.
      }
    };
    const timer = setTimeout(kill, o.ms ?? 120000);
    o.signal?.addEventListener("abort", kill);
    if (o.signal?.aborted) kill();
    const half = (o.max ?? 64 << 20) >> 1;
    const head: Buffer[] = [],
      tail: Buffer[] = [];
    let size = 0,
      rest = 0,
      cut = 0,
      err = "";
    // An endless log must not fill our memory.
    child.stdout.on("data", (b: Buffer) => {
      const room = Math.max(0, half - size);
      if (room) head.push(b.subarray(0, room));
      size += Math.min(room, b.length);
      if (b.length <= room) return;
      tail.push(b.subarray(room));
      rest += b.length - room;
      while (rest - tail[0].length >= half) {
        cut += tail[0].length;
        rest -= tail.shift()!.length;
      }
    });
    child.stderr.on("data", (b: Buffer) => (err = (err + b).slice(-4000)));
    child.stdin.on("error", () => {});
    const end = () => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", kill);
    };
    child.on("error", (e) => (end(), fail(e)));
    child.on("close", (code) => {
      end();
      const last = Buffer.concat(tail),
        extra = Math.max(0, last.length - half);
      done({ code: code ?? -1, out: Buffer.concat([...head, last.subarray(extra)]), err, cut: cut + extra });
    });
    child.stdin.end(o.input);
  });
}
