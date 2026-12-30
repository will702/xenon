import { z } from "zod";
import { merge, normalize, type Dropped } from "../../packages/reports/normalize.ts";
import { align, compare, parse } from "../../packages/reports/index.ts";
import { coverage } from "../../packages/reports/coverage.ts";
import type { State } from "../../packages/shared/state.ts";
import { sha256 as digest } from "../../packages/shared/seal.ts";
import type { Raised } from "./events.ts";
/**
 * Read a SARIF report, keep a copy, and make it the workspace's report or its follow-up.
 * Changes `data`. Returns what the caller writes to the ledger. Throws plain Errors
 * with fixed text, so it works the same from a request and from a runner's report.
 */
export async function importReport(
  store: R2Bucket,
  space: string,
  data: State,
  raw: unknown,
  /** What the client left out of a big report. Only shown, never trusted further. */
  told: Dropped = [],
  mode: "import" | "compare" = "import",
  demo = false,
) {
  let normal: ReturnType<typeof normalize>;
  try {
    normal = normalize(raw);
  } catch (e) {
    throw Error(e instanceof z.ZodError ? e.issues[0].message : (e as Error).message);
  }
  const findings = await parse(normal.report).catch(() => {
    throw Error("This report could not be read after normalizing it. Use a SARIF 2.1.0 report.");
  });
  const left = merge(told, normal.dropped),
    lost = left.reduce((n, d) => n + d.count, 0);
  const report = crypto.randomUUID();
  const copy = JSON.stringify(findings);
  const evidence = await digest(copy);
  await store.put(space + "/" + report, copy);
  const raised: Raised[] = [];
  let event: string;
  if (mode === "import") {
    data.demo = demo;
    data.findings = findings;
    data.report = report;
    delete data.run;
    delete data.after;
    delete data.coverage;
    delete data.verification;
    data.decisions = [];
    data.chat = [];
    if (left.length) data.dropped = left;
    else delete data.dropped;
    delete data.afterDropped;
    const levels: Record<string, number> = {};
    for (const f of findings) levels[f.level] = (levels[f.level] ?? 0) + 1;
    raised.push({ type: "report.imported", levels });
    event = "Report imported · " + findings.length + " findings · " + (lost ? lost + " left out · " : "") + report;
  } else {
    data.after = align(data.findings, findings);
    // The normalized report: a run that lost results there proves no coverage.
    data.coverage = coverage(normal.report, compare(data.findings, findings).missing);
    delete data.verification;
    if (left.length) data.afterDropped = left;
    else delete data.afterDropped;
    event =
      "Follow-up loaded · " +
      compare(data.findings, findings).missing.length +
      " not seen · " +
      (lost ? lost + " left out · " : "") +
      report;
  }
  return { event, evidence, raised };
}
