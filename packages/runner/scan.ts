import { scanners, toSarif, type Run, type Scanner } from "../reports/scans.ts";
import { openSandbox, proxyImage, pull, type Command } from "./sandbox.ts";
import type { Work } from "./git.ts";
/** Pinned, so a scan today and one next month use the same program. */
const images = {
  semgrep: "semgrep/semgrep@sha256:2408c330d17e5454690bb878ecbe48161ca20dca131c763128f0dc4b01e27d40",
  trivy: "aquasec/trivy@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36",
} as const;
const rulesUrl = "https://semgrep.dev/c/p/default";
/** Downloaded once, so a scan before and one after a fix use the same rules. */
let kept: Promise<Buffer> | undefined;
const rules = () => (kept ??= download().catch((e) => ((kept = undefined), Promise.reject(e))));
async function download() {
  const res = await fetch(rulesUrl, { redirect: "error", signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw Error("The Semgrep rules could not be downloaded (" + res.status + ").");
  return Buffer.from(await res.arrayBuffer());
}
/**
 * Scan exactly the recorded files, in a sandbox nothing else has run in. Rules and
 * vulnerability data are downloaded before the code goes in, and the network is off
 * while it is there. npm audit has to ask the registry, so it only gets the two
 * package files.
 */
export async function scanWork(name: Scanner, work: Work, signal?: AbortSignal): Promise<Run> {
  if (!Object.hasOwn(scanners, name)) throw Error("Unknown scanner: " + String(name).slice(0, 40));
  const box = await openSandbox(proxyImage, { disk: 2560, memory: 3072 });
  const run = async (c: Command, ok = [0]) => {
    const r = await box.run({ ...c, report: true, signal });
    if (r.stopped) throw Error(name + " was stopped: " + r.stopped + ".");
    if (!ok.includes(r.code)) throw Error(name + " failed with exit code " + r.code + ".");
    return r.output;
  };
  try {
    if (name === "npm-audit") {
      const files = (await work.list()).filter((f) => f === "package.json" || f === "package-lock.json");
      if (files.length < 2) throw Error("npm-audit needs a package.json and a package-lock.json.");
      await box.fill(await work.tar("", files));
      const command = ["npm", "audit", "--json", "--registry=https://registry.npmjs.org/"];
      // It exits with 1 whenever it finds something.
      return scanners[name].convert(await run({ command, network: ["registry.npmjs.org"] }, [0, 1]));
    }
    const image = images[name];
    await pull(image);
    let command: string[];
    if (name === "semgrep") {
      await box.write("rules.yml", await rules());
      command = ["semgrep", "scan", "--sarif", "--quiet", "--metrics=off", "--disable-version-check", "--jobs=2", "--disable-nosem", "--no-git-ignore", "--max-target-bytes=0", "--config=../rules.yml", "."];
    } else {
      const cache = "--cache-dir=/work/cache";
      await run({
        command: ["trivy", "image", "--download-db-only", "--no-progress", cache],
        image,
        // The download is larger than /tmp.
        env: { TMPDIR: "/work" },
        network: ["mirror.gcr.io", "ghcr.io", "pkg-containers.githubusercontent.com"],
      });
      command = ["trivy", "fs", "--format=sarif", "--quiet", "--offline-scan", "--skip-db-update", "--skip-java-db-update", "--skip-check-update", "--config=/work/none.yaml", "--ignorefile=/work/none", cache, "."];
    }
    await box.fill(await work.tar("code/"));
    // The code being scanned does not get to say what to skip.
    await run({ command: ["find", "code", "-name", ".semgrepignore", "-delete"] });
    // Without this file Semgrep skips folders like vendor/, dist/ and test/.
    await box.write("code/.semgrepignore", "# nothing\n");
    await box.write("none.yaml", "{}");
    await box.write("none", "");
    return scanners[name].convert(await run({ command, image, folder: "code" }));
  } finally {
    await box.close();
  }
}
export { toSarif };
