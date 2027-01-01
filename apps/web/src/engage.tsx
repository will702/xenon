import { useCallback, useEffect, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import { startAuthentication } from "@simplewebauthn/browser";
import { z } from "zod";
import type { View } from "../../../packages/shared/state.ts";
import { charter, describe, intensities, meaning, readCharter } from "../../../packages/runner/charter.ts";
import { request, type Sync } from "./lib.ts";

type One = {
  id: string;
  status: string;
  created: number;
  runner: string | null;
  /** Of the charter. What the passkey signs. */
  hash: string;
  plan: string;
  step: string;
  output: string | null;
  /** How it ended: its state, findings by level, what was reached outside the charter. */
  result: string | null;
  /** A report that waits for someone to import it. */
  report: object | null;
};
type Progress = { at: number; phase: string; done: number; note?: string };
type Ended = { state: string; levels: Record<string, number>; outside: string[]; stopped: string | null };
type Info = {
  version: number;
  engagements: One[];
  runners: { id: string; name: string; created: number; seen: number | null; tools: number }[];
};
const post = (step: string, body: object) => request(step, body);
const open = ["queued", "running", "unknown"];
const words: Record<string, string> = {
  queued: "Waiting for a passkey",
  running: "Running",
  unknown: "Result unknown",
  done: "Done",
  failed: "Failed",
  cancelled: "Stopped",
};
/** Same as the server: a runner asks for work every few seconds while it runs. */
const quiet = 2 * 60000;
const online = (seen: number | null) => !!seen && Date.now() - seen < quiet;
const ended = (text: string | null): Ended | null => {
  try {
    return JSON.parse(text ?? "null") as Ended | null;
  } catch {
    return null;
  }
};
/** A charter this browser can read, in lines. One line when it cannot. */
const lines = (plan: string) => {
  try {
    return describe(readCharter(plan));
  } catch {
    return ["This charter was written by another version of Xenon. Update to read and sign it."];
  }
};
const list = (s: string) =>
  s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Active testing of what a person signs. Only on a server that runs it, for an account with a passkey. */
export function Engage({ state, busy: working, sync }: { state: View; busy: boolean; sync: Sync }) {
  const [info, setInfo] = useState<Info>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [basis, setBasis] = useState("owned");
  const load = useCallback(
    () => request("jobs/engagements").then((v) => setInfo(v as unknown as Info), () => setInfo(undefined)),
    [],
  );
  // Once, to learn whether this server runs engagements at all; then only while it does.
  useEffect(() => void load(), [load]);
  const on = info !== undefined;
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [load, on]);
  const running = !!info?.engagements.some((e) => open.includes(e.status));
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  // While one runs, the runner's words so far come from a lighter request.
  useEffect(() => {
    if (!running) return setProgress({});
    const look = () =>
      request("jobs/engagement-progress").then((v) => {
        const all = (v as unknown as { engagements: { id: string; progress: Progress | null }[] }).engagements;
        setProgress(Object.fromEntries(all.flatMap((e) => (e.progress ? [[e.id, e.progress]] : []))));
      }, () => {});
    void look();
    const timer = setInterval(look, 2000);
    return () => clearInterval(timer);
  }, [running]);
  // Signing one writes to the log, which makes the page behind out of date.
  const behind = !!info && info.version > state.version;
  useEffect(() => {
    if (behind && !working) void sync();
  }, [behind, working, sync]);
  if (!info) return null;
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    setNote("");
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
  const approve = async (e: One, typed: string) => {
    const { id, options } = (await post("jobs/approve-options", { job: e.id, n: 0, hash: e.hash, confirm: typed })) as unknown as { id: string; options: unknown };
    await post("jobs/approve", { id, response: await sign(options) });
  };
  /** The charter from the form, checked here with the server's own rules. */
  const start = async (form: HTMLFormElement) => {
    const f = new FormData(form);
    const own = String(f.get("basis")) === "owned";
    const made = charter.safeParse({
      version: 1,
      name: f.get("name"),
      targets: list(String(f.get("targets"))).map((t) =>
        t.includes("/") ? { kind: "cidr", cidr: t } : t.startsWith("*.") ? { kind: "wildcard", domain: t.slice(2) } : { kind: "host", host: t },
      ),
      intensity: f.get("intensity"),
      rps: Number(f.get("rps")),
      minutes: Number(f.get("minutes")),
      excludedPaths: list(String(f.get("paths"))),
      authorization: own ? { basis: "owned" } : { basis: "authorized", holder: f.get("holder"), reference: f.get("reference"), until: f.get("until") },
      engine: f.get("engine"),
      report: f.get("report"),
    });
    if (!made.success) throw Error(z.prettifyError(made.error));
    const back = (await post("jobs/engage", { charter: made.data, runner: String(f.get("runner")) })) as unknown as { again: boolean };
    setNote(back.again ? "That charter was waiting already. Sign it below." : "Nothing is sent yet. Read it below, then sign it with your passkey.");
  };
  const able = info.runners.filter((r) => r.tools > 0);
  const total = (e: Ended) => Object.values(e.levels).reduce((n, x) => n + (x ?? 0), 0);
  return (
    <section className="xe-connect-card" aria-labelledby="engage-title">
      <h2 id="engage-title">Engagements</h2>
      <p>
        An engagement sends real requests to what you list, from a runner, on its
        own. You write down what may be tested and how hard, then sign it with
        your passkey. The runner enforces that charter at the network: nothing
        reaches an address outside it, whatever a tool or a page tries. What it
        finds comes back as a report, like any scanner's.
      </p>
      {error && <p className="alert" role="alert">{error}</p>}
      {note && <p className="hint" role="status">{note}</p>}
      {info.engagements.map((e) => {
        const c = lines(e.plan);
        const runner = info.runners.find((r) => r.id === e.runner);
        const done = ended(e.result);
        const soFar = progress[e.id];
        return (
          <div key={e.id} className="job">
            <h3>{nameOf(e.plan)} · {words[e.status]}</h3>
            <ul>
              {c.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p className="hint">
              On {runner ? runner.name : "a runner that was since revoked"}
              {runner && !online(runner.seen) && e.status === "queued" ? ", which looks offline. Start xenon runner start on it." : ""}.{" "}
              Made {new Date(e.created).toLocaleString()}.
            </p>
            {e.status === "queued" && e.step === "pending" && (
              <form
                className="inline-form"
                onSubmit={(submit) => {
                  submit.preventDefault();
                  const typed = String(new FormData(submit.currentTarget).get("confirm"));
                  void act(() => approve(e, typed));
                }}
              >
                <label>
                  Type {nameOf(e.plan)} exactly to confirm
                  <input name="confirm" autoComplete="off" required />
                </label>
                <button type="submit" className="button primary" disabled={busy}>Sign with passkey</button>
              </form>
            )}
            {e.status === "unknown" && <p className="alert">The runner stopped during this engagement. It is not started again.</p>}
            {soFar && (
              <p className="hint" role="status">
                {soFar.phase} · {soFar.done} {soFar.done === 1 ? "step" : "steps"} done{soFar.note ? " · " + soFar.note : ""}
              </p>
            )}
            {done?.outside.length ? (
              <p className="alert">
                It reached {done.outside.length} {done.outside.length === 1 ? "address" : "addresses"} outside its charter: {done.outside.join(", ")}
              </p>
            ) : null}
            {done && (
              <p>
                {total(done)} {total(done) === 1 ? "finding" : "findings"}.
                {done.stopped ? " " + done.stopped : ""}
              </p>
            )}
            {e.step === "failed" && e.output && <p>{e.output}</p>}
            <div className="actions">
              {e.report && (
                <button type="button" className="button primary" disabled={busy} onClick={() => act(() => sync("import", { report: e.report }, "review"))}>
                  Import its report
                </button>
              )}
              {open.includes(e.status) && e.status !== "unknown" && (
                <button type="button" className="button quiet" disabled={busy} onClick={() => act(() => post("jobs/cancel", { job: e.id }))}>
                  {e.status === "running" ? "Stop it now" : "Cancel"}
                </button>
              )}
            </div>
          </div>
        );
      })}
      <h3>New engagement</h3>
      <p>
        Test only what you own or are allowed to test. The day's logs of the
        target will show every request.
      </p>
      <form
        className="engine-form"
        onSubmit={(submit) => {
          submit.preventDefault();
          void act(() => start(submit.currentTarget));
        }}
      >
        <label className="wide-field">
          Name, typed again to sign
          <input name="name" maxLength={60} placeholder="Shop, spring release" required />
        </label>
        <label className="wide-field">
          Targets, one a line: a host, *.example.com for a domain with everything under it, or a range like 8.8.8.0/24
          <textarea name="targets" rows={3} placeholder={"shop.example.com\n*.staging.example.com"} required />
        </label>
        <div className="wide-field">
          How hard
          {intensities.map((i) => (
            <label key={i} className="check">
              <input type="radio" name="intensity" value={i} defaultChecked={i === "passive"} />
              <span>
                <strong>{i}</strong>. {meaning[i]}
              </span>
            </label>
          ))}
        </div>
        <label>
          New connections a second, at most
          <input name="rps" type="number" min={1} max={50} defaultValue={10} required />
        </label>
        <label>
          Minutes it may run, at most
          <input name="minutes" type="number" min={5} max={240} step={5} defaultValue={60} required />
        </label>
        <label className="wide-field">
          Paths never to ask for, optional
          <input name="paths" placeholder="/logout /admin/delete" />
        </label>
        <div className="wide-field">
          Who allows it
          <label className="check">
            <input type="radio" name="basis" value="owned" defaultChecked onChange={() => setBasis("owned")} />
            <span>These are ours. The runner proves it again before anything is sent, so each one must be a site already added under Runner and listed on the runner.</span>
          </label>
          <label className="check">
            <input type="radio" name="basis" value="authorized" onChange={() => setBasis("authorized")} />
            <span>Someone else allowed it. Write down who and where that is written.</span>
          </label>
        </div>
        {basis !== "owned" && (
          <>
            <label>
              Who allowed it
              <input name="holder" maxLength={120} required={basis !== "owned"} />
            </label>
            <label>
              Until when
              <input name="until" type="date" required={basis !== "owned"} />
            </label>
            <label className="wide-field">
              Where it is written down
              <input name="reference" maxLength={200} placeholder="Contract 42, mail of 3 March" required={basis !== "owned"} />
            </label>
          </>
        )}
        <label>
          Runner
          <span className="xe-select-wrap">
            <select name="runner" required>
              {able.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {online(r.seen) ? "" : " (offline)"}
                </option>
              ))}
            </select>
            <CaretDown weight="bold" className="xe-select-caret" aria-hidden="true" />
          </span>
        </label>
        <label>
          Tools
          <span className="xe-select-wrap">
            <select name="engine">
              <option value="xenon">Xenon's own, on this runner</option>
              <option value="artex">ARTEX, a separate service</option>
            </select>
            <CaretDown weight="bold" className="xe-select-caret" aria-hidden="true" />
          </span>
        </label>
        <label>
          When it ends
          <span className="xe-select-wrap">
            <select name="report">
              <option value="import">Its findings replace this workspace's report</option>
              <option value="manual">Its report waits for me to import it</option>
            </select>
            <CaretDown weight="bold" className="xe-select-caret" aria-hidden="true" />
          </span>
        </label>
        {able.length ? (
          <button type="submit" className="button primary wide-field" disabled={busy}>Make the charter</button>
        ) : (
          <p className="hint wide-field">
            No runner here can test yet. Run <code>xenon runner belt</code> on a paired machine to see what it lacks.
          </p>
        )}
      </form>
    </section>
  );
}
/** The charter's name, or a word for a charter this browser cannot read. */
function nameOf(plan: string): string {
  try {
    return readCharter(plan).name;
  } catch {
    return "Engagement";
  }
}
