import { describe } from "../../../packages/reports/normalize.ts";
import { useState } from "react";
import type { View } from "../../../packages/shared/state.ts";
import type { Finding } from "../../../packages/reports/index.ts";
import type { Draft } from "../../../packages/agent/index.ts";
import { category, cwes } from "../../../packages/agent/knowledge.ts";
import { levels, place, plural, type Sync } from "./lib.ts";
import { Findings, Level } from "./parts.tsx";

const goals = ["Prioritize release risk", "Inspect conflicting evidence"];

export function Review({
  state,
  busy,
  sync,
  onOpen,
}: {
  state: View;
  busy: string;
  sync: Sync;
  onOpen: (f: Finding) => void;
}) {
  const { findings, run, decisions } = state;
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");
  const entries = findings.reduce((n, f) => n + f.refs.length, 0);
  const decided = (id: string) => decisions.find((d) => d.id === id);
  const pending = run?.drafts.filter((d) => !decided(d.id)) ?? [];
  const q = query.trim().toLowerCase();
  const rows = findings.filter(
    (f) =>
      (!level || f.level === level) &&
      (f.id + f.title + f.rule + f.path).toLowerCase().includes(q),
  );
  const status = (f: Finding) => {
    const d = decided(f.id);
    if (d)
      return (
        <span className="level">
          {d.ticket ? "Approved, " + d.ticket : "Declined"}
        </span>
      );
    if (run?.drafts.some((v) => v.id === f.id))
      return <span className="level level-wait">Awaiting you</span>;
    if (run?.deferred?.some((v) => v.id === f.id))
      return <span className="level">Deferred</span>;
    return plural(f.refs.length, "entry", "entries");
  };
  return (
    <>
      <div className="page-head">
        <h1>{state.project}</h1>
        <p>
          {plural(entries, "report entry", "report entries")} grouped into{" "}
          {plural(findings.length, "finding")}.
          {state.demo && " This is synthetic sample data."}
        </p>
        {state.dropped && (
          <p className="alert">
            Not imported: {describe(state.dropped)}. They were not looked at,
            so they are not fixed either.
          </p>
        )}
      </div>

      <section className="agent" aria-labelledby="agent-title">
        <h2 id="agent-title">Agent analysis</h2>
        {decisions.length > 0 ? (
          <p>
            Decisions have started on this report. Import a new report to run
            another analysis.
          </p>
        ) : (
          <form
            className="agent-form"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              void sync("analyze", {
                goal: String(data.get("goal")).trim() || undefined,
                maxProposals: Number(data.get("max")),
              });
            }}
          >
            <label className="grow">
              Goal
              <input
                name="goal"
                list="goals"
                maxLength={300}
                defaultValue={run?.goal ?? goals[0]}
              />
              <datalist id="goals">
                {goals.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </label>
            <label>
              Proposals
              <select name="max" defaultValue="3">
                {[1, 3, 5, 10].map((n) => (
                  <option key={n} value={n}>
                    Up to {n}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              className={"button" + (run ? " quiet" : " primary")}
              disabled={!!busy}
            >
              {busy === "analyze"
                ? "Analyzing"
                : run
                  ? "Run again"
                  : "Run analysis"}
            </button>
          </form>
        )}
        <p className="hint" role="status">
          {busy === "analyze"
            ? "The agent is reading evidence. This can take up to 90 seconds."
            : state.engine.blocked
              ? state.engine.blocked
              : state.ai
                ? state.engine.name +
                  " receives aliased paths and cleaned titles. It cannot open or close tickets."
                : "No model is connected, so fixed local rules rank by reported severity. Nothing leaves this server."}{" "}
          {state.engine.blocked && <a href="#console/connect">Open Connect</a>}
        </p>
        {run && (
          <div className="run">
            {run.summary && <p className="run-summary">{run.summary}</p>}
            {run.truncated && (
              <p className="alert">
                {run.stopped ?? "The agent reached its step limit."} This run is
                incomplete. Check the steps before you decide.
              </p>
            )}
            <details>
              <summary>
                {run.mode}
                {run.model && " " + run.model}, {plural(run.trace.length, "step")},{" "}
                {run.duration < 100
                  ? "under 0.1 s"
                  : (run.duration / 1000).toFixed(1) + " s"}
                {run.usage &&
                  ", " +
                    (run.usage.input + run.usage.output).toLocaleString("en") +
                    " tokens" +
                    (run.usage.cost === undefined
                      ? ""
                      : ", about $" + run.usage.cost.toFixed(4))}
              </summary>
              <ol className="trace">
                {run.trace.map((step, i) => {
                  const [tool, ...detail] = step.split(" · ");
                  return (
                    <li key={i}>
                      <code>{tool}</code> {detail.join(", ")}
                    </li>
                  );
                })}
              </ol>
            </details>
          </div>
        )}
      </section>

      {run && (
        <section aria-labelledby="decide-title">
          <h2 id="decide-title">
            {pending.length
              ? plural(pending.length, "proposal") + " waiting for you"
              : "Every proposal is decided"}
          </h2>
          {pending.length ? (
            pending.map((d) => (
              <Proposal
                key={(run.id ?? state.report) + d.id}
                draft={d}
                finding={findings.find((f) => f.id === d.id)!}
                busy={busy}
                sync={sync}
                onOpen={onOpen}
              />
            ))
          ) : (
            <p>
              <a href="#console/tickets">Go to tickets</a> or{" "}
              <a href="#console/compare">compare a follow-up report</a>.
            </p>
          )}
        </section>
      )}

      <section aria-labelledby="findings-title">
        <div className="section-head">
          <h2 id="findings-title">Findings</h2>
          <div className="filters">
            <input
              type="search"
              aria-label="Search findings"
              placeholder="Search title, rule or path"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select
              aria-label="Severity"
              value={level}
              onChange={(e) => setLevel(e.target.value)}
            >
              <option value="">All severities</option>
              {["error", "warning", "note"].map((l) => (
                <option key={l} value={l}>
                  {levels[l]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <Findings
          rows={rows}
          onOpen={onOpen}
          status={status}
          empty={
            findings.length
              ? "No finding matches this search."
              : "This report has no findings."
          }
        />
      </section>
    </>
  );
}

function Proposal({
  draft,
  finding,
  busy,
  sync,
  onOpen,
}: {
  draft: Draft;
  finding: Finding;
  busy: string;
  sync: Sync;
  onOpen: (f: Finding) => void;
}) {
  return (
    <article className="proposal">
      <div className="proposal-why">
        <Level level={finding.level} />
        <h3>{finding.title}</h3>
        <code>
          {draft.id} {place(finding)}
        </code>
        <p>{draft.why}</p>
        <dl>
          {draft.category && (
            <div>
              <dt>OWASP</dt>
              <dd>
                {draft.category} {category(draft.category)}
              </dd>
            </div>
          )}
          {draft.cwe && (
            <div>
              <dt>Weakness</dt>
              <dd>
                {draft.cwe} {cwes[draft.cwe]}
              </dd>
            </div>
          )}
          {draft.confidence && (
            <div>
              <dt>Agent confidence</dt>
              <dd>{draft.confidence}</dd>
            </div>
          )}
        </dl>
        <button
          type="button"
          className="text-button"
          onClick={() => onOpen(finding)}
        >
          See the evidence
        </button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const button = (e.nativeEvent as SubmitEvent)
            .submitter as HTMLButtonElement | null;
          if (!button?.value || busy) return;
          void sync("decide", {
            ...Object.fromEntries(new FormData(e.currentTarget)),
            id: draft.id,
            status: button.value,
          });
        }}
      >
        <label>
          Owner
          <input name="owner" maxLength={60} defaultValue={draft.owner} required />
        </label>
        <label>
          What to do
          <textarea
            name="action"
            maxLength={450}
            defaultValue={draft.action}
            required
          />
        </label>
        <label>
          How to check it is fixed
          <textarea
            name="check"
            maxLength={450}
            defaultValue={draft.check}
            required
          />
        </label>
        <div className="actions">
          <button
            type="submit"
            className="button primary"
            value="approved"
            disabled={!!busy}
          >
            Approve and open ticket
          </button>
          <button
            type="submit"
            className="button quiet"
            value="rejected"
            disabled={!!busy}
          >
            Decline
          </button>
        </div>
      </form>
    </article>
  );
}
