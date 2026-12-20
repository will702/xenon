import { execFileSync } from "node:child_process";
import { levels } from "./index.ts";
export type Entry = {
  ruleId: string;
  level?: string;
  message: { text: string };
  locations: {
    physicalLocation: {
      artifactLocation: { uri: string };
      region?: { startLine: number };
    };
  }[];
};
/** `rules`, `artifacts` and `invocations` say what a scan covered, not only what it found. */
export type Run = {
  tool: { driver: { name: string; rules?: { id: string }[] } };
  artifacts?: { location: { uri: string } }[];
  invocations?: { executionSuccessful: boolean }[];
  results: Entry[];
};
/** Keeps an upload under its size limit. What is cut counts as not proven. */
const most = 2000;
const clip = (s: unknown, max: number) =>
  String(s ?? "")
    .replace(/[\x00-\x1f\u202a-\u202e]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const uri = (u: unknown) => {
  let s = String(u ?? "");
  try {
    s = decodeURIComponent(s);
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  return clip(s.replace(/^file:\/\//, "").replace(/^\/+/, ""), 160);
};
const severity = (s: unknown) => {
  const v = String(s ?? "").toLowerCase();
  return ["critical", "high", "error"].includes(v)
    ? "error"
    : ["medium", "moderate", "warning"].includes(v)
      ? "warning"
      : ["low", "note", "info"].includes(v)
        ? "note"
        : "none";
};
const entry = (
  ruleId: string,
  text: string,
  path: string,
  level: string,
  startLine?: number,
): Entry | undefined =>
  ruleId && text && path
    ? {
        ruleId,
        level,
        message: { text },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: path },
              ...(startLine ? { region: { startLine } } : {}),
            },
          },
        ],
      }
    : undefined;
type RawResult = {
  ruleId?: string;
  level?: string;
  message?: { text?: string };
  locations?: {
    physicalLocation?: {
      artifactLocation?: { uri?: string };
      region?: { startLine?: number };
    };
  }[];
};
type Raw = {
  tool?: { driver?: { rules?: { id?: string; shortDescription?: { text?: string } }[] } };
  artifacts?: { location?: { uri?: string } }[];
  invocations?: { executionSuccessful?: boolean }[];
  results?: RawResult[];
};
const sarif =
  (tool: string) =>
  (out: string): Run => {
    const data = JSON.parse(out) as { runs?: Raw[] };
    const run = data.runs?.[0] ?? {};
    const rules = new Map(
      (run.tool?.driver?.rules ?? []).map((r, i) => [
        r.id ?? String(i),
        r.shortDescription?.text,
      ]),
    );
    const place = (r: RawResult) => r.locations?.[0]?.physicalLocation;
    const ids = [...rules.keys()].map((id) => clip(id, 160)).filter(Boolean);
    const files = (run.artifacts ?? []).map((a) => uri(a.location?.uri)).filter(Boolean);
    const ended = (run.invocations ?? []).flatMap(({ executionSuccessful }) =>
      typeof executionSuccessful === "boolean" ? [{ executionSuccessful }] : [],
    );
    return {
      tool: {
        driver: {
          name: tool,
          ...(ids.length ? { rules: ids.slice(0, most).map((id) => ({ id })) } : {}),
        },
      },
      ...(files.length
        ? { artifacts: files.slice(0, most).map((f) => ({ location: { uri: f } })) }
        : {}),
      ...(ended.length ? { invocations: ended } : {}),
      results: (run.results ?? []).flatMap((r) => {
        const row = entry(
          clip(r.ruleId, 160),
          clip(r.message?.text, 3000) || clip(rules.get(r.ruleId ?? ""), 3000),
          uri(place(r)?.artifactLocation?.uri),
          severity(r.level),
          place(r)?.region?.startLine,
        );
        return row ? [row] : [];
      }),
    };
  };
const npmAudit = (out: string): Run => {
  type Advisory = { title?: string; name?: string; cwe?: string[] };
  const data = JSON.parse(out) as {
    vulnerabilities?: Record<
      string,
      { severity?: string; range?: string; name?: string; via?: (Advisory | string)[] }
    >;
  };
  return {
    tool: { driver: { name: "npm-audit", rules: [{ id: "npm-audit" }] } },
    artifacts: [{ location: { uri: "package.json" } }],
    results: Object.values(data.vulnerabilities ?? {}).flatMap((v) => {
      const advisories = (v.via ?? []).filter((a) => typeof a === "object");
      const title =
        [...new Set(advisories.map((a) => a.title ?? a.name).filter(Boolean))].join("; ") ||
        (v.via ?? []).join(", ");
      const row = entry(
        "npm-audit",
        clip(
          [v.name, title, advisories.flatMap((a) => a.cwe ?? [])[0], v.range]
            .filter(Boolean)
            .join(" · "),
          3000,
        ),
        "package.json",
        severity(v.severity),
      );
      return row ? [row] : [];
    }),
  };
};
export const scanners = {
  semgrep: {
    bin: "semgrep",
    args: (target: string) => ["scan", "--sarif", "--metrics=off", "--config", "p/default", target],
    convert: sarif("semgrep"),
  },
  trivy: {
    bin: "trivy",
    args: (target: string) => ["fs", "--format", "sarif", "--quiet", target],
    convert: sarif("trivy"),
  },
  "npm-audit": {
    bin: process.platform === "win32" ? "npm.cmd" : "npm",
    args: () => ["audit", "--json"],
    cwd: (target: string) => target,
    convert: npmAudit,
  },
} as const;
export type Scanner = keyof typeof scanners;
export function scan(name: Scanner, target = "."): Run {
  const s = scanners[name];
  const run = (args: string[], cwd?: string) =>
    execFileSync(s.bin, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 180000,
      maxBuffer: 64 << 20,
    });
  try {
    run(["--version"]);
  } catch {
    throw Error(name + " is not installed or cannot be run.");
  }
  let out: string;
  try {
    out = run(s.args(target), "cwd" in s ? s.cwd(target) : undefined);
  } catch (e) {
    const err = e as { status?: number; stdout?: string };
    // npm audit exits with status 1 whenever it finds vulnerabilities.
    if (name !== "npm-audit" || err.status !== 1 || !err.stdout)
      throw Error(name + " failed with exit code " + (err.status ?? "?") + ".");
    out = err.stdout;
  }
  return s.convert(out);
}
export function toSarif(runs: Run[]) {
  const all = runs.flatMap((run) => run.results.map((result) => ({ run, result })));
  all.sort(
    (a, b) =>
      levels.indexOf(a.result.level ?? "unknown") -
      levels.indexOf(b.result.level ?? "unknown"),
  );
  const kept = all.slice(0, 200);
  const report = {
    version: "2.1.0",
    runs: runs.map(({ tool, artifacts, ...run }, i) => {
      const results = kept.filter((k) => k.run === runs[i]).map((k) => k.result);
      // A dropped result would look fixed, so such a run proves no coverage.
      const whole = results.length === runs[i].results.length;
      return {
        ...run,
        tool: whole ? tool : { driver: { name: tool.driver.name } },
        ...(whole && artifacts ? { artifacts } : {}),
        results,
      };
    }),
  };
  return { report, dropped: all.length - kept.length };
}
