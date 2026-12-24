import { useEffect, useRef, useState } from "react";
import type { View } from "../../../packages/shared/state.ts";
import type { Finding } from "../../../packages/reports/index.ts";
import { place, plural, request, verdictFor, verdicts, type Sync } from "./lib.ts";
import { Level } from "./parts.tsx";
import { useFlipList } from "./motion.ts";

export function Tickets({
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
  const trackers = useTrackers(state);
  const open = state.tickets.filter((t) => !t.done),
    done = state.tickets.filter((t) => t.done);
  const board = useRef<HTMLDivElement>(null);
  useFlipList(board, [...open, "|", ...done].map((t) => (typeof t === "string" ? t : t.ticket)).join());
  const list = (rows: View["tickets"]) =>
    rows.map((t) => {
      // Finding IDs restart with each import, so verdicts only fit this report.
      const verdict =
        t.report === state.report
          ? verdictFor(state.verification, t.finding.id)
          : undefined;
      return (
        <article key={t.ticket} data-flip-id={t.ticket} className="ticket">
          <div>
            <p className="ticket-id">{t.ticket}</p>
            <Level level={t.finding.level} />
          </div>
          <div>
            <h3>{t.finding.title}</h3>
            <code>{place(t.finding)}</code>
            <dl>
              <div>
                <dt>Owner</dt>
                <dd>{t.owner}</dd>
              </div>
              <div>
                <dt>What to do</dt>
                <dd>{t.action}</dd>
              </div>
              <div>
                <dt>How to check it is fixed</dt>
                <dd>{t.check}</dd>
              </div>
              {verdict && (
                <div>
                  <dt>Latest fix check</dt>
                  <dd>
                    {verdicts[verdict.verdict] ?? verdict.verdict}.{" "}
                    {verdict.note}
                  </dd>
                </div>
              )}
            </dl>
          </div>
          {trackers && t.ticket && <Send ticket={t.ticket} info={trackers} />}
          <div className="actions">
            <button
              type="button"
              className="button quiet"
              disabled={!!busy}
              onClick={() => sync("ticket", { ticket: t.ticket, done: !t.done })}
            >
              {t.done ? "Reopen" : "Confirm fixed"}
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => onOpen(t.finding)}
            >
              See the evidence
            </button>
          </div>
        </article>
      );
    });
  return (
    <>
      <div className="page-head">
        <h1>Tickets</h1>
        <p>
          {state.tickets.length
            ? plural(open.length, "open ticket") +
              ". Only a person can open or close one."
            : "A ticket opens when you approve a proposal."}
        </p>
      </div>
      {!state.tickets.length && (
        <p className="empty">
          No tickets yet. <a href="#console/review">Review proposals</a>
        </p>
      )}
      <div ref={board} className="board">
        {open.length > 0 && <section aria-label="Open tickets">{list(open)}</section>}
        {done.length > 0 && (
          <section aria-labelledby="fixed-title">
            <h2 id="fixed-title">Confirmed fixed</h2>
            {list(done)}
          </section>
        )}
      </div>
    </>
  );
}

type Tracker = { name: string; kind: string; host: string };
type Sent = { ticket: string; tracker: string; url: string };
type Info = { trackers: Tracker[]; exports: Sent[]; reload: () => void };
/** Trackers come from the runners' projects.json; sending happens there, not here. */
function useTrackers(state: View): Info | undefined {
  const [info, setInfo] = useState<Omit<Info, "reload">>();
  const load = () =>
    request("jobs").then(
      (v) => {
        const j = v as unknown as { exports?: Sent[]; runners: { trackers: string | null }[] };
        if (!j.exports) return setInfo(undefined);
        const trackers = j.runners.flatMap((r) => (r.trackers ? (JSON.parse(r.trackers) as Tracker[]) : []));
        setInfo({ trackers: trackers.filter((t, i) => trackers.findIndex((x) => x.name === t.name) === i), exports: j.exports });
      },
      () => setInfo(undefined),
    );
  useEffect(() => {
    if (state.accounts) void load();
  }, [state.accounts, state.version]);
  return info && { ...info, reload: () => void load() };
}
/** A link only on the host its kind of tracker lives on; anything else stays text. */
const safe = (kind: string | undefined, url: string) => {
  try {
    const host = new URL(url).host;
    return (kind === "issues" && host === "github.com") || (kind === "jira" && /^[\w-]+\.atlassian\.net$/.test(host)) || (kind === "linear" && host === "linear.app");
  } catch {
    return false;
  }
};
function Send({ ticket, info }: { ticket: string; info: Info }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const sent = info.exports.filter((e) => e.ticket === ticket);
  const left = info.trackers.filter((t) => !sent.some((e) => e.tracker === t.name));
  if (!info.trackers.length) return null;
  return (
    <div className="hint">
      {sent.map((e) => {
        const kind = info.trackers.find((t) => t.name === e.tracker)?.kind;
        return (
          <p key={e.tracker}>
            In {e.tracker}: {safe(kind, e.url) ? <a href={e.url} rel="noreferrer noopener" target="_blank">{e.url}</a> : <code>{e.url}</code>}
          </p>
        );
      })}
      {left.length > 0 && (
        <form
          className="inline-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            const tracker = String(new FormData(ev.currentTarget).get("tracker"));
            setBusy(true);
            request("jobs/send-ticket", { ticket, tracker })
              .then(() => setNote("Queued. The runner sends it within seconds."), (e) => setNote((e as Error).message))
              .finally(() => (setBusy(false), info.reload()));
          }}
        >
          <select name="tracker" aria-label={"Tracker for " + ticket}>
            {left.map((t) => <option key={t.name} value={t.name}>{t.name} ({t.host})</option>)}
          </select>
          <button type="submit" className="button quiet" disabled={busy}>Send to tracker</button>
        </form>
      )}
      {note && <p role="status">{note}</p>}
      <p>Closing it in the tracker does not close it here.</p>
    </div>
  );
}
