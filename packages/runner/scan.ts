import { ignoreFiles, scanners, toSarif, type Run, type Scanner } from "../reports/scans.ts";
import { openSandbox, proxyImage, pull, type Command } from "./sandbox.ts";
import type { Work } from "./git.ts";
/** Pinned, so a scan today and one next month use the same program. */
const images = {
  semgrep: "semgrep/semgrep@sha256:2408c330d17e5454690bb878ecbe48161ca20dca131c763128f0dc4b01e27d40",
  trivy: "aquasec/trivy@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36",
  gitleaks: "zricethezav/gitleaks@sha256:cdbb7c955abce02001a9f6c9f602fb195b7fadc1e812065883f695d1eeaba854",
  "osv-scanner": "ghcr.io/google/osv-scanner@sha256:f7ba4be68bac8086b1f88fd598fdca1ca67239c79ad2c2b5c78e03a82e5187c4",
  checkov: "bridgecrew/checkov@sha256:4c2c3b67f09867ef2843a03d8ba82adf712eb93ea3584c1708c24ed584f6da17",
} as const;
/** Files OSV-Scanner reads dependencies from. Only these go in while its database downloads. */
const lockfiles = new Set([
  "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "requirements.txt", "poetry.lock", "Pipfile.lock", "uv.lock",
  "go.mod", "Cargo.lock", "Gemfile.lock", "composer.lock", "pom.xml", "gradle.lockfile", "packages.lock.json",
  "pubspec.lock", "mix.lock", "conan.lock",
]);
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
  /** The code being scanned does not get to say what to skip. */
  const tidy = async () => {
    await run({ command: ["find", "code", "(", ...ignoreFiles.flatMap((f, i) => (i ? ["-o", "-name", f] : ["-name", f])), ")", "-delete"] });
    // Without this file Semgrep skips folders like vendor/, dist/ and test/.
    await box.write("code/.semgrepignore", "# nothing\n");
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
    let ok = [0];
    if (name === "osv-scanner") {
      // The database first, with only the lockfiles in the box; then the code, offline.
      const files = (await work.list()).filter((f) => lockfiles.has(f.split("/").pop()!));
      if (!files.length) return { tool: { driver: { name } }, results: [] };
      await box.fill(await work.tar("deps/", files));
      const cache = { OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY: "/work/osv" };
      await run({
        command: ["/osv-scanner", "scan", "source", "--offline-vulnerabilities", "--download-offline-databases", "--format=sarif", "-r", "deps"],
        image, env: cache, network: ["osv-vulnerabilities.storage.googleapis.com"],
      }, [0, 1, 128]);
      await run({ command: ["rm", "-rf", "deps"] });
      command = ["/osv-scanner", "scan", "source", "--offline-vulnerabilities", "--format=sarif", "-r", "."];
      ok = [0, 1];
      await box.fill(await work.tar("code/"));
      await tidy();
      const r = await box.run({ command, image, env: cache, folder: "code", report: true, signal });
      if (r.stopped) throw Error(name + " was stopped: " + r.stopped + ".");
      // 128: none of the files names a package, so there is nothing to look up.
      if (r.code === 128) return { tool: { driver: { name } }, results: [] };
      if (!ok.includes(r.code)) throw Error(name + " failed with exit code " + r.code + ".");
      // It names files by their place in the box, not in the repository.
      return scanners[name].convert(r.output.replace(/(file:\/\/)?\/work\/code\//g, ""));
    }
    if (name === "gitleaks") {
      command = ["gitleaks", "dir", ".", "--report-format", "sarif", "--report-path", "-", "--redact", "--no-banner", "--exit-code", "0", "--ignore-gitleaks-allow", "--log-level", "error"];
    } else if (name === "checkov") {
      // Its SARIF only goes to a file: stdout carries a banner. Fixed text, nothing from the code.
      command = ["sh", "-c", "checkov -d . -o sarif --output-file-path /work/checkov --skip-download --soft-fail --quiet >/dev/null 2>&1; cat /work/checkov/results_sarif.sarif"];
    } else if (name === "semgrep") {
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
    await tidy();
    await box.write("none.yaml", "{}");
    await box.write("none", "");
    return scanners[name].convert(await run({ command, image, folder: "code" }, ok));
  } finally {
    await box.close();
  }
}
export { toSarif };
