import { lstatSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { exec } from "./exec.ts";
import { here, openSandbox } from "./sandbox.ts";
import { images } from "./servers.ts";

/** The most one artifact may be, to be looked at here. */
const most = 512 << 20;

/**
 * What a program is made of, read by REA without running it. A binary gets an overview, with Ghidra
 * behind it; a JavaScript or Electron application gets its whole analysis written to a file and a summary
 * of it printed. The artifact is copied into a sandbox as it stands, links not followed; the sandbox has
 * no network, and nothing else of this machine is in it. Both answers are JSON, whole.
 */
export async function rea(
  path: string,
  home: string,
  o: { image?: string; open?: typeof openSandbox; look?: typeof here; ms?: number } = {},
): Promise<{ summary: string; complete?: string }> {
  const image = o.image ?? images(home).rea;
  if (!(await (o.look ?? here)(image))) throw Error("The image " + image + " is not on this machine. Run: xenon runner belt --get");
  const full = resolve(path);
  const what = lstatSync(full, { throwIfNoEntry: false });
  if (!what) throw Error("There is nothing at " + path + ".");
  // On a Mac, tar adds a file of its own beside every file that carries extended attributes: none of those go.
  const packed = await exec("tar", ["-cf", "-", "-C", dirname(full), basename(full)], { ms: 10 * 60000, max: most, env: { ...process.env, COPYFILE_DISABLE: "1" } });
  if (packed.code) throw Error("It could not be packed to go into the sandbox: " + packed.err.trim().slice(0, 200));
  if (packed.cut) throw Error("It is too much to look at here: more than " + (most >> 20) + " MB.");
  // Ghidra works in memory, and a big program takes its time.
  const box = await (o.open ?? openSandbox)(image, { disk: 2048, memory: 4096, processes: 1024 });
  const whole = "/work/out/evidence.json";
  try {
    await box.fill(packed.out);
    await box.write("out/.keep", "");
    const app = what.isDirectory() || full.endsWith(".asar");
    const r = await box.run({
      image,
      // An application's whole analysis is more than anyone reads at once: REA writes it to a file, and prints a summary.
      command: ["rea", "analyze", "/work/" + basename(full), "--json", ...(app ? ["--detail", "summary", "--evidence_output", whole] : [])],
      report: true,
      ms: o.ms ?? 30 * 60000,
    });
    if (r.stopped === "time") throw Error("REA did not finish in half an hour. A smaller program, or one at a time.");
    if (r.stopped === "memory") throw Error("REA ran out of memory: 4 GB was not enough for this program.");
    if (r.code || !r.output.trimStart().startsWith("{")) throw Error("REA could not read it (exit " + r.code + "): " + r.output.slice(0, 400));
    const complete = app ? (await box.read("out/evidence.json", 256 << 20).catch(() => undefined))?.toString("utf8") : undefined;
    return { summary: r.output, ...(complete ? { complete } : {}) };
  } finally {
    await box.close();
  }
}
