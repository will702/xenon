import { z } from "zod";
import { levels } from "./index.ts";
/** What `parse` accepts. Raising them needs the state size and model cost worked out first. */
export const limits = { runs: 8, results: 200, label: 160, message: 3000 };
/** Why results were left out. Codes travel between client and server; the text is for people. */
export const reasons = {
  "over-limit": "results over the limit of 200, the lowest levels first",
  "late-run": "results in runs after the 8th",
  "no-results": "runs without a results list, so their tool may not have run",
  "no-tool": "runs without a tool name",
  "no-rule": "results without a rule",
  "no-message": "results without a message",
} as const;
export type Reason = keyof typeof reasons;
export type Dropped = { code: Reason; count: number }[];
export const dropped = z
  .array(z.object({ code: z.enum(Object.keys(reasons) as [Reason, ...Reason[]]), count: z.number().int().min(1).max(1e6) }))
  .max(Object.keys(reasons).length);
/** Results with no file or URL at all keep this place, so they are not lost. */
export const nowhere = "(no location)";
const text = z.string().catch("");
const loose = z.object({
  version: z.literal("2.1.0", { error: "Only SARIF 2.1.0 can be imported. The version field says otherwise." }),
  runs: z.array(z.unknown(), { error: "This is not a SARIF report: it has no runs." }).min(1, "This report has no runs."),
});
type Rule = { id?: unknown; shortDescription?: { text?: unknown }; fullDescription?: { text?: unknown }; messageStrings?: Record<string, { text?: unknown }> };
type Raw = {
  ruleId?: unknown; ruleIndex?: unknown; rule?: { id?: unknown; index?: unknown };
  level?: unknown;
  message?: { text?: unknown; id?: unknown; arguments?: unknown[] };
  partialFingerprints?: unknown;
  locations?: { physicalLocation?: { artifactLocation?: { uri?: unknown; index?: unknown }; region?: { startLine?: unknown } } }[];
};
type Run = {
  tool?: { driver?: { name?: unknown; rules?: Rule[] } };
  artifacts?: { location?: { uri?: unknown } }[];
  invocations?: unknown[];
  results?: unknown;
};
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
/** Long names keep their start and end, so two different ones stay apart. */
const fit = (s: string, max = limits.label) => (s.length <= max ? s : s.slice(0, max / 2) + "…" + s.slice(-(max / 2 - 1)));
const at = <T>(list: T[] | undefined, i: unknown) =>
  Array.isArray(list) && Number.isInteger(i) && (i as number) >= 0 ? list[i as number] : undefined;
/**
 * Make a real-world SARIF report fit what `parse` accepts, and say what was left out.
 * A report that `parse` already accepts comes out with the same findings and keys.
 */
export function normalize(input: unknown) {
  const { runs } = loose.parse(input);
  const gone = new Map<Reason, number>();
  const drop = (code: Reason, n = 1) => n > 0 && gone.set(code, (gone.get(code) ?? 0) + n);
  type Kept = { run: number; ref: string; level: number; result: object };
  const kept: Kept[] = [];
  const out: { tool: object; artifacts?: unknown; invocations?: unknown; whole: boolean; results: object[] }[] = [];
  for (const [i, value] of runs.entries()) {
    const run = (value && typeof value === "object" ? value : {}) as Run;
    const size = Array.isArray(run.results) ? run.results.length : 0;
    if (!Array.isArray(run.results)) {
      drop("no-results");
      continue;
    }
    const name = str(run.tool?.driver?.name);
    if (!name) {
      drop("no-tool");
      continue;
    }
    if (out.length === limits.runs) {
      drop("late-run", size);
      continue;
    }
    const rules = Array.isArray(run.tool?.driver?.rules) ? run.tool!.driver!.rules! : [];
    const n = out.length;
    let whole = true;
    for (const [j, item] of (run.results as unknown[]).entries()) {
      const r = (item && typeof item === "object" ? item : {}) as Raw;
      const rule = at(rules, r.rule?.index ?? r.ruleIndex);
      const ruleId = fit(str(r.ruleId) || str(r.rule?.id) || str(rule?.id));
      if (!ruleId) {
        drop("no-rule");
        whole = false;
        continue;
      }
      const known = rules.find((x) => str(x.id) === ruleId) ?? rule;
      const id = str(r.message?.id);
      const template = id && known?.messageStrings && Object.hasOwn(known.messageStrings, id) ? str(known.messageStrings[id].text) : "";
      const args = Array.isArray(r.message?.arguments) ? r.message!.arguments! : [];
      const message = (
        str(r.message?.text) ||
        template.replace(/\{(\d+)\}/g, (all, k) => (args[Number(k)] === undefined ? all : String(args[Number(k)]))) ||
        str(known?.shortDescription?.text) ||
        str(known?.fullDescription?.text)
      ).slice(0, limits.message);
      if (!message) {
        drop("no-message");
        whole = false;
        continue;
      }
      // The first place that names a file or URL, directly or through the run's artifacts.
      const places = Array.isArray(r.locations) ? r.locations : [];
      const where = places
        .map((p) => p?.physicalLocation)
        .map((p) => ({ p, uri: str(p?.artifactLocation?.uri) || str(at(run.artifacts, p?.artifactLocation?.index)?.location?.uri) }))
        .find((x) => x.uri);
      const line = where?.p?.region?.startLine;
      const level = typeof r.level === "string" && ["error", "warning", "note", "none"].includes(r.level) ? r.level : undefined;
      kept.push({
        run: n,
        ref: `runs[${i}].results[${j}]`,
        level: levels.indexOf(level ?? "unknown"),
        result: {
          ruleId,
          ...(level ? { level } : {}),
          message: { text: message },
          ...(r.partialFingerprints !== undefined ? { partialFingerprints: r.partialFingerprints } : {}),
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: fit(where?.uri ?? nowhere) },
                ...(Number.isInteger(line) && (line as number) > 0 ? { region: { startLine: line } } : {}),
              },
            },
          ],
          xenonRef: `runs[${i}].results[${j}]`,
        },
      });
    }
    // Only what says what the scan covered: rule help and descriptions can be megabytes.
    const ids = rules.map((x) => str(x?.id)).filter(Boolean);
    const files = (Array.isArray(run.artifacts) ? run.artifacts : []).map((a) => str(a?.location?.uri)).filter(Boolean);
    const ended = (Array.isArray(run.invocations) ? run.invocations : []).flatMap((v) => {
      const ok = (v as { executionSuccessful?: unknown })?.executionSuccessful;
      return typeof ok === "boolean" ? [{ executionSuccessful: ok }] : [];
    });
    out.push({
      tool: { driver: { name, ...(ids.length ? { rules: ids.slice(0, 5000).map((id) => ({ id })) } : {}) } },
      artifacts: files.length ? files.slice(0, 5000).map((uri) => ({ location: { uri } })) : undefined,
      invocations: ended.length ? ended : undefined,
      whole: whole && ids.length <= 5000 && files.length <= 5000,
      results: [],
    });
  }
  // Order is kept unless something has to go; then the most severe stay.
  const chosen =
    kept.length > limits.results
      ? [...kept].sort((a, b) => a.level - b.level).slice(0, limits.results)
      : kept;
  drop("over-limit", kept.length - chosen.length);
  const stay = new Set(chosen);
  for (const k of kept)
    if (stay.has(k)) out[k.run].results.push(k.result);
    else out[k.run].whole = false;
  const report = {
    version: "2.1.0" as const,
    runs: out.map(({ tool, artifacts, invocations, whole, results }) => {
      const driver = (tool as { driver: { name: string } }).driver;
      // A result left out would look fixed, so such a run proves no coverage.
      return {
        tool: whole ? tool : { driver: { name: driver.name } },
        ...(whole && artifacts ? { artifacts } : {}),
        ...(invocations ? { invocations } : {}),
        results,
      };
    }),
  };
  if (!report.runs.length) throw Error("No run in this report can be imported: " + describe([...gone].map(([code, count]) => ({ code, count }))));
  return { report, dropped: [...gone].map(([code, count]) => ({ code, count })) as Dropped };
}
/** For people: "3 results without a rule; 40 results over the limit …". */
export const describe = (d: Dropped) => d.map((x) => x.count + " " + reasons[x.code]).join("; ");
/** Two lists of what was left out, as one. */
export const merge = (a: Dropped, b: Dropped): Dropped => {
  const all = new Map<Reason, number>();
  for (const x of [...a, ...b]) all.set(x.code, (all.get(x.code) ?? 0) + x.count);
  return [...all].map(([code, count]) => ({ code, count }));
};
