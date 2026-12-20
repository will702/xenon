import { z } from "zod";
import { clean, type Finding } from "./index.ts";
export type Coverage = { status: "covered" | "not_covered" | "unknown"; reason: string };
const many = <T extends z.ZodType>(item: T) =>
  z.array(item.nullable().catch(null)).optional().catch(undefined);
// The report already passed `parse`. These parts are optional, so anything odd
// in them counts as missing, never as proof.
const shape = z.object({
  runs: z.array(
    z.object({
      tool: z.object({
        driver: z.object({ name: z.string(), rules: many(z.object({ id: z.string() })) }),
      }),
      artifacts: many(z.object({ location: z.object({ uri: z.string() }) })),
      invocations: many(z.object({ executionSuccessful: z.boolean() })),
    }),
  ),
});
/** A name that cleaning changed can look the same as another one, so it proves nothing. */
const exact = (raw: string) => {
  const name = raw.trim();
  return name.length < 160 && !name.includes("[redacted]") && clean(name) === name ? name : null;
};
/** For findings a follow-up no longer shows: did that scan look for them at all? */
export function coverage(report: unknown, missing: Finding[]): Record<string, Coverage> {
  const runs = shape.parse(report).runs.map((r) => ({
    tool: clean(r.tool.driver.name.trim()),
    named: exact(r.tool.driver.name) !== null,
    rules: new Set(r.tool.driver.rules?.map((v) => v && exact(v.id))),
    files: new Set(r.artifacts?.map((v) => v && exact(v.location.uri.trim().split(/[?#]/)[0]))),
    failed: !!r.invocations?.some((v) => v?.executionSuccessful === false),
  }));
  const judge = (f: Finding): Coverage => {
    const same = runs.filter((r) => r.tool === f.tool);
    if (!same.length)
      return { status: "not_covered", reason: "The follow-up has no scan by " + f.tool + "." };
    const good = same.filter((r) => !r.failed);
    if (!good.length)
      return { status: "not_covered", reason: "The follow-up scan by " + f.tool + " reported a failure." };
    if (good.some((r) => r.named && r.rules.has(f.rule) && r.files.has(f.path)))
      return { status: "covered", reason: "The follow-up ran this rule and scanned this file." };
    return {
      status: "unknown",
      reason: good.some((r) => r.rules.has(f.rule))
        ? "The follow-up does not say it scanned this file."
        : "The follow-up does not say it ran this rule.",
    };
  };
  return Object.fromEntries(missing.map((f) => [f.id, judge(f)]));
}
