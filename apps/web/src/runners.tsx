import { useCallback, useEffect, useRef, useState } from "react";
import { startAuthentication } from "@simplewebauthn/browser";
import type { View } from "../../../packages/shared/state.ts";
import { plural, request, type Sync } from "./lib.ts";
import { Code } from "./parts.tsx";

type Step = { n: number; action: string; plan: string; hash: string; status: string; gate: string; output: string | null };
type Fix = {
  id: string; finding: string; branch: string | null; target: string | null; model: string;
  cause: string | null; summary: string | null; risk: string | null; reasons: string | null;
  stopped: string | null; verdict: string | null;
  /** A probe the agent suggested, as JSON. A draft until signed. */
  probe: string | null;
  states: { state: string; target: string; evidence: string }[];
};
type Site = {
  host: string; token: string; enabled: number; verified: number | null; how: string | null;
  checked: number | null; live: string | null; results: { check: string; ok: boolean | null; detail: string }[];
  /** The runner that knows this site from its projects.json. */
  runner: string | null;
};
type Result = { check: string; ok: boolean | null; detail: string };
type Progress = { at: number; results: Result[] };
type Info = {
  infra?: boolean;
  sites?: Site[];
  version: number;
  fixes: Fix[];
  runners: { id: string; name: string; seen: number | null }[];
  jobs: { id: string; kind: string; repository: string; domain: string; status: string; steps: Step[] }[];
};
const post = (step: string, body: object) => request(step, body);
const open = ["queued", "running", "unknown"];
const words: Record<string, string> = {
  queued: "Waiting", running: "Running", unknown: "Result unknown", done: "Done", failed: "Failed", cancelled: "Cancelled",
};
const reached: Record<string, string> = {
  patched: "Patched", "test-verified": "Test-verified", proposed: "Pull request open", merged: "Merged",
  deployed: "Deployed", "production-verified": "Production-verified",
};
/** Pull and merge request addresses come from the runner. Anything else stays text. */
const link = (s: string) =>
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+(?=$| )/.exec(s)?.[0] ??
  // A GitLab merge request, on the host the runner's owner wrote down.
  /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/[\w.-]+(?:\/[\w.-]+)+\/-\/merge_requests\/\d+(?=$| )/.exec(s)?.[0];
const checks = (evidence: string) => {
  try {
    return (JSON.parse(evidence) as { check: string; ok: boolean }[]).map((p) => p.check + (p.ok ? " ✓" : "")).join(", ");
  } catch {
    return undefined;
  }
};
/** Same as the server: a runner asks for work every few seconds while it runs. */
const quiet = 2 * 60000;
const ago = (time: number | null) =>
  !time ? "never seen" : Date.now() - time < 60000 ? "online" : "last seen " + new Date(time).toLocaleString("en-GB");

/** Only shown when signed in on a server that runs jobs. */
export function Runners({ state, busy: working, sync }: { state: View; busy: boolean; sync: Sync }) {
  const [info, setInfo] = useState<Info>();
  const [code, setCode] = useState("");
  const [known, setKnown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(
    () => request("jobs").then((v) => setInfo(v as unknown as Info), () => setInfo(undefined)),
    [],
  );
  useEffect(() => {
    void load();
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [load, state]);
  // While a check started here is open, results so far come from a lighter request.
  const checking = !!info?.jobs.some((j) => j.kind === "check-site" && open.includes(j.status));
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const shown = useRef(info?.sites);
  shown.current = info?.sites;
  useEffect(() => {
    if (!checking) return setProgress({});
    const look = () =>
      request("jobs/site-progress").then((v) => {
        const sites = (v as unknown as { sites: { host: string; checked: number | null; progress: Progress | null }[] }).sites;
        setProgress(Object.fromEntries(sites.flatMap((s) => (s.progress ? [[s.host, s.progress]] : []))));
        // A new report is in, so the full page is out of date.
        const before = (host: string) => shown.current?.find((x) => x.host === host)?.checked ?? null;
        if (sites.some((s) => s.checked !== before(s.host))) void load();
      }, () => {});
    void look();
    const timer = setInterval(look, 2000);
    return () => clearInterval(timer);
  }, [checking, load]);
  // Pairing, approvals and the runner itself write to the log, which makes this page out of date.
  const behind = !!info && info.version > state.version;
  useEffect(() => {
    if (behind && !working) void sync();
  }, [behind, working, sync]);
  if (!info) return null;
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      const { name, message } = e as Error;
      setError(name === "NotAllowedError" ? "The passkey request was cancelled or timed out." : message);
    } finally {
      await load();
      setBusy(false);
    }
  };
  const sign = async (options: unknown) => startAuthentication({ optionsJSON: options as never });
  const pair = async (name: string) => {
    await post("account/signin", await sign(await post("account/signin-options", {})));
    setKnown(info.runners.length);
    setCode(((await post("jobs/pair", { name })) as { code: string }).code);
  };
  const approve = async (job: string, s: Step) => {
    const { id, options } = (await post("jobs/approve-options", { job, n: s.n, hash: s.hash })) as unknown as { id: string; options: unknown };
    await post("jobs/approve", { id, response: await sign(options) });
  };
  // A code works once. When a new runner appears, it has been used.
  const unused = code && info.runners.length === known;
  // An engagement waits for its passkey where it was made, in Engage.
  const waiting = info.jobs.filter((j) => open.includes(j.status) && j.kind !== "engagement");
  const past = info.jobs.filter((j) => !open.includes(j.status)).slice(0, 5);
  return (
    <section className="xe-connect-card" aria-labelledby="runner-title">
      <h2 id="runner-title">Runner</h2>
      <p>
        A runner works on code on your own machine. Untrusted code runs in a
        container there, without your credentials. A push or pull request
        needs your passkey, and the runner checks that signature itself. Only on
        that machine can you allow pull requests for verified fixes without
        asking.
      </p>
      {error && <p className="alert" role="alert">{error}</p>}
      {info.runners.length > 0 && (
        <ul className="workspaces">
          {info.runners.map((r) => (
            <li key={r.id}>
              <span>{r.name}</span>
              <span className="hint">{ago(r.seen)}</span>
              <button type="button" className="text-button" disabled={busy} aria-label={"Revoke " + r.name} onClick={() => act(() => post("jobs/revoke", { id: r.id }))}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      {unused ? (
        <Code title="Run this, then enter the code. It works once, for 10 minutes.">
          {`node apps/cli/main.ts runner pair ${location.origin}\n${code}`}
        </Code>
      ) : (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get("name"));
            void act(() => pair(name));
          }}
        >
          <label>
            Name of the machine
            <input name="name" maxLength={60} required />
          </label>
          <button type="submit" className="button" disabled={busy}>Pair a runner</button>
        </form>
      )}
      {waiting.map((j) =>
        j.steps.map((s) => (
          <div key={j.id + s.n} className="job">
            <Code title={words[j.status] + " · " + s.action}>{s.plan}</Code>
            {j.status === "unknown" && <p className="alert">The runner stopped during this step. It will read the remote before anything else happens.</p>}
            <div className="actions">
              {s.status === "pending" && s.gate === "approve" && (
                <button type="button" className="button primary" disabled={busy} onClick={() => act(() => approve(j.id, s))}>
                  Approve with passkey
                </button>
              )}
              {j.status !== "unknown" && (
                <button type="button" className="button quiet" disabled={busy} onClick={() => act(() => post("jobs/cancel", { job: j.id }))}>
                  Cancel
                </button>
              )}
            </div>
          </div>
        )),
      )}
      {info.infra && (
        <>
          <h3>Infrastructure</h3>
          <p>
            A runner can apply Terraform files from merged code. It reads what
            is there with a token that cannot change anything, shows the plan
            above, and marks what cannot be undone. After your passkey it reads
            again, and applies only if the plan is still the same. Both tokens
            stay on that machine. Terraform code you merge can read them, so
            review it like any code that holds a key.
          </p>
        </>
      )}
      {info.sites && (
        <>
          <h3>Production sites</h3>
          <p>
            The runner looks at a site as any visitor could: GET requests only,
            one a second, only to that host. First it checks that the site is
            yours, every time. It never tries to break in.
          </p>
          <ol className="steps" aria-label="Live probing">
            <li>Add the site below.</li>
            <li>Show that it is yours: a TXT record or a file, shown once it is added.</li>
            <li>
              Pair a runner above, list the host under a project&apos;s <code>site</code> in{" "}
              <code>projects.json</code> on that machine, and run <code>xenon runner start</code>.
            </li>
            <li>Press Probe now. Results appear one by one while it checks.</li>
          </ol>
          {info.sites.map((s) => {
            const wrong = s.results.filter((r) => r.ok === false).length;
            // Jobs come newest first: the latest check started here, open or not.
            const probe = info.jobs.find((j) => j.kind === "check-site" && j.steps[0]?.plan === s.host);
            const waiting = !!probe && open.includes(probe.status);
            const runner = info.runners.find((r) => r.id === s.runner);
            const away = !runner || Date.now() - (runner.seen ?? 0) > quiet;
            return (
              <details key={s.host} open={!s.verified}>
                <summary>
                  {s.host} · {!s.enabled ? "Stopped" : !s.verified ? "Not proven yet" : s.checked ? (wrong ? plural(wrong, "problem") : "No problems found") : "Waiting for a check"}
                </summary>
                {!s.verified && (
                  <>
                    <p>
                      Show that it is yours in one of these two ways. Then list
                      the host in projects.json and run{" "}
                      <code>xenon runner check</code>.
                    </p>
                    <Code title={"A TXT record at _xenon." + s.host}>{"xenon-site=" + s.token}</Code>
                    <p className="hint">
                      Or put the same line in a file at{" "}
                      <code>https://{s.host}/.well-known/xenon-site.txt</code>
                    </p>
                  </>
                )}
                {s.checked && (
                  <p className="hint">
                    Checked {new Date(s.checked).toLocaleString()}. {s.live ? "It says it runs " + s.live.slice(0, 10) + "." : "It does not say which commit it runs."}
                  </p>
                )}
                {s.results.length > 0 && (
                  <ul>
                    {[false, null, true].flatMap((ok) => s.results.filter((r) => r.ok === ok)).map((r) => (
                      <li key={r.check}>
                        {r.ok ? "OK" : r.ok === null ? "Unknown" : "Problem"} · {r.check}: {r.detail}
                      </li>
                    ))}
                  </ul>
                )}
                {s.enabled && (
                  <p className="hint" role="status">
                    {!runner
                      ? "No runner knows this site yet. List it under a project's site in projects.json and run xenon runner start."
                      : waiting
                        ? (probe.status === "running" ? "Checking now on " : "Waiting for ") +
                          runner.name +
                          (away && probe.status !== "running" ? ". It looks offline: start xenon runner start on that machine." : ".")
                        : probe
                          ? words[probe.status] + (probe.steps[0]?.output ? ": " + probe.steps[0].output : ".")
                          : "Checked by " + runner.name + (away ? ", which looks offline." : ".")}
                  </p>
                )}
                {waiting && progress[s.host] && (
                  <>
                    <p className="hint">So far, {plural(progress[s.host].results.length, "result")}:</p>
                    <ul aria-live="polite">
                      {progress[s.host].results.map((r, i) => (
                        <li key={i}>
                          {r.ok ? "OK" : r.ok === null ? "Unknown" : "Problem"} · {r.check}: {r.detail}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <div className="actions">
                  {s.enabled && (
                    <button type="button" className="button" disabled={busy || waiting || !runner} onClick={() => act(() => post("jobs/check-now", { host: s.host }))}>
                      {waiting ? "Checking…" : "Probe now"}
                    </button>
                  )}
                  <button type="button" className={s.enabled ? "button primary" : "button"} disabled={busy} onClick={() => act(() => post("jobs/switch-site", { host: s.host, on: !s.enabled }))}>
                    {s.enabled ? "Stop checks" : "Turn checks on"}
                  </button>
                  <button type="button" className="button quiet" disabled={busy} aria-label={"Remove " + s.host} onClick={() => act(() => post("jobs/drop-site", { host: s.host }))}>
                    Remove
                  </button>
                </div>
              </details>
            );
          })}
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              void act(async () => {
                await post("jobs/add-site", { host: String(new FormData(form).get("host")) });
                form.reset();
              });
            }}
          >
            <label>
              Host name of the site
              <input name="host" maxLength={253} placeholder="shop.example.com" autoCapitalize="none" required />
            </label>
            <button type="submit" className="button" disabled={busy}>Add and allow checks</button>
          </form>
        </>
      )}
      {info.fixes.length > 0 && (
        <>
          <h3>Fixes</h3>
          <p>
            Each state needs its own evidence. Deployed means the site itself
            names a commit with the fix. No ticket closes by itself.
          </p>
          {info.fixes.map((f) => (
            <details key={f.id} open={!!f.reasons && !f.verdict}>
              <summary>
                {f.finding} · {f.states.length ? reached[f.states.at(-1)!.state] : f.reasons ? "Proposed as false positive" + (f.verdict ? ", " + f.verdict : "") : "Stopped"}
              </summary>
              <p className="hint">Written by {f.model}. Treat it as a claim, not as proof.</p>
              {f.reasons && <p>{f.reasons}</p>}
              {f.cause && <p>Cause: {f.cause}</p>}
              {f.summary && <p>Change: {f.summary}</p>}
              {f.probe && (() => {
                const suggested = JSON.parse(f.probe) as { path: string; status?: number; present?: string; absent?: string };
                const where = info.sites?.find((x) => x.enabled && x.runner);
                return (
                  <div className="hint">
                    <p>
                      The agent suggests a probe, not yet kept: GET <code>{suggested.path}</code>
                      {suggested.status ? ", status " + suggested.status : ""}
                      {suggested.present ? ", shows " + JSON.stringify(suggested.present) : ""}
                      {suggested.absent ? ", no longer shows " + JSON.stringify(suggested.absent) : ""}. Read it:
                      a path that changes data does harm even with GET.
                    </p>
                    {where && (
                      <button type="button" className="button quiet" disabled={busy} onClick={() => act(() => post("jobs/set-probe", { host: where.host, finding: f.finding, probe: suggested }))}>
                        Ask to keep it for {where.host}
                      </button>
                    )}
                  </div>
                );
              })()}
              {f.risk && <p>Remaining risk: {f.risk}</p>}
              {f.stopped && <p>{f.stopped}</p>}
              {f.states.length > 0 && (
                <ul>
                  {f.states.map((s) => (
                    <li key={s.state}>
                      {reached[s.state]} at <code>{s.target.slice(0, 10)}</code>{" "}
                      {checks(s.evidence) ??
                        (link(s.evidence)
                          ? <a href={link(s.evidence)} rel="noreferrer">{s.evidence}</a>
                          : s.evidence)}
                    </li>
                  ))}
                </ul>
              )}
              {f.reasons && !f.verdict && (
                <div className="actions">
                  <button type="button" className="button primary" disabled={busy} onClick={() => act(() => post("jobs/judge", { fix: f.id, accept: true }))}>
                    Accept as false positive
                  </button>
                  <button type="button" className="button quiet" disabled={busy} onClick={() => act(() => post("jobs/judge", { fix: f.id, accept: false }))}>
                    Decline
                  </button>
                </div>
              )}
            </details>
          ))}
        </>
      )}
      {past.length > 0 && (
        <details>
          <summary>Recent work</summary>
          <ul>
            {past.map((j) => (
              <li key={j.id}>{words[j.status]} · {j.steps.map((s) => s.output ?? s.action).join(" · ")}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
