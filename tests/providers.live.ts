// Asks real models to do a real triage of the synthetic report. Costs money.
// Keys come from the environment; a provider without one is reported, not skipped.
//   ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY
//   COMPATIBLE_BASE, COMPATIBLE_MODEL, COMPATIBLE_API_KEY
// Usage: node tests/providers.live.ts [model ...]
import { readFileSync } from "node:fs";
import { pinnedFetch } from "../apps/server/bindings.ts";
import { analyze } from "../packages/agent/index.ts";
import { missing, probe, type Engine, type Provider } from "../packages/providers/index.ts";
import { checkBase } from "../packages/providers/address.ts";
import { models } from "../packages/providers/models.ts";
import { parse } from "../packages/reports/index.ts";
const { env } = process;
const keys: Record<Provider, string | undefined> = {
  anthropic: env.ANTHROPIC_API_KEY,
  openai: env.OPENAI_API_KEY,
  gemini: env.GEMINI_API_KEY,
  compatible: env.COMPATIBLE_API_KEY,
};
const only = process.argv.slice(2);
const targets = (Object.keys(models) as Provider[])
  .flatMap((provider): { provider: Provider; model: string }[] =>
    provider === "compatible"
      ? [{ provider, model: env.COMPATIBLE_MODEL ?? "(COMPATIBLE_MODEL not set)" }]
      : models[provider].map((m) => ({ provider, model: m.id })),
  )
  .filter((t) => !only.length || only.includes(t.model));
const findings = await parse(
  JSON.parse(readFileSync(new URL("../fixtures/before.json", import.meta.url), "utf8")),
);
let failed = 0;
for (const { provider, model } of targets) {
  const key = keys[provider],
    name = provider + " " + model;
  if (!key || (provider === "compatible" && !(env.COMPATIBLE_BASE && env.COMPATIBLE_MODEL))) {
    console.log("UNTESTED", name, "· no key");
    continue;
  }
  try {
    const engine: Engine = {
      provider,
      model,
      key,
      ...(provider === "compatible"
        ? { base: checkBase(env.COMPATIBLE_BASE!), fetch: pinnedFetch }
        : {}),
    };
    const tested = await probe(engine, AbortSignal.timeout(90000));
    if (tested.error) throw Error(tested.error);
    const lacks = missing(tested);
    if (lacks.length) throw Error("no " + lacks.join(" or "));
    const run = await analyze(findings, "Check release blockers", engine);
    if (!run.drafts.length || run.truncated) throw Error(run.stopped ?? "no proposals");
    const { calls, input, output, cost } = run.usage!;
    console.log(
      "PASSED  ", name,
      `· structured ${tested.structured} · streaming ${tested.streaming} · ${run.drafts.length} proposals · ${calls} replies · ${input} in, ${output} out` +
        (cost === undefined ? "" : ` · $${cost.toFixed(4)}`),
    );
  } catch (error) {
    failed++;
    console.log("FAILED  ", name, "·", (error as Error).message);
  }
}
process.exitCode = failed ? 1 : 0;
