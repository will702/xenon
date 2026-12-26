import { useEffect, useRef, useState } from "react";
import {
  ArrowCounterClockwise,
  ArrowRight,
  ArrowUpRight,
  CaretDown,
  Check,
} from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import type { Finding } from "../../../packages/reports/index.ts";
import {
  cleanCopy,
  place,
  plural,
  request,
  verdictFor,
  verdicts,
  type Sync,
} from "./lib.ts";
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
  const boardRef = useRef<HTMLDivElement>(null);
  useFlipList(
    boardRef,
    state.tickets.map((t) => `${t.ticket}:${t.done ? 1 : 0}`).join(","),
  );

  const renderCards = (rows: View["tickets"]) =>
    rows.map((t) => {
      const verdict =
        t.report === state.report
          ? verdictFor(state.verification, t.finding.id)
          : undefined;
      return (
        <article
          key={t.ticket}
          data-flip-id={t.ticket}
          className={"ticket" + (t.done ? " ticket-done" : " ticket-open")}
        >
          <div className="xe-ticket-top">
            <div className="xe-ticket-id-group">
              <span className="ticket-id">{t.ticket}</span>
              <Level level={t.finding.level} />
            </div>
            <span className="xe-ticket-owner">{cleanCopy(t.owner)}</span>
          </div>

          <h3>{cleanCopy(t.finding.title)}</h3>
          <code className="xe-ticket-path">{place(t.finding)}</code>

          <div className="xe-ticket-prose">
            <div>
              <span className="xe-prose-label">What to do</span>
              <p>{cleanCopy(t.action)}</p>
            </div>
            <div>
              <span className="xe-prose-label">How to check it is fixed</span>
              <p>{cleanCopy(t.check)}</p>
            </div>
          </div>

          {verdict && (
            <div className="xe-ticket-verdict">
              <span className="xe-prose-label">Latest fix check</span>
              <p>
                <strong>{verdicts[verdict.verdict] ?? verdict.verdict}.</strong>{" "}
                {cleanCopy(verdict.note)}
              </p>
            </div>
          )}

          {trackers && t.ticket && <Send ticket={t.ticket} info={trackers} />}

          <div className="actions">
            <button
              type="button"
              className={t.done ? "button quiet" : "button primary"}
              disabled={!!busy}
              onClick={() =>
                sync("ticket", { ticket: t.ticket, done: !t.done })
              }
            >
              {t.done ? (
                <ArrowCounterClockwise weight="bold" aria-hidden="true" />
              ) : (
                <Check weight="bold" aria-hidden="true" />
              )}
              <span>{t.done ? "Reopen" : "Confirm fixed"}</span>
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => onOpen(t.finding)}
            >
              <span>See the evidence</span>
              <ArrowUpRight weight="bold" aria-hidden="true" />
            </button>
          </div>
        </article>
      );
    });

  return (
    <div className="xe-stack">
      <div className="page-head">
        <h1>Tickets</h1>
        <p>
          {state.tickets.length
            ? plural(open.length, "open ticket") +
              ". Only a person can open or close one."
            : "A ticket opens when you approve a proposal."}
        </p>
      </div>

      {!state.tickets.length ? (
        <div className="xe-empty-stage">
          <p>
            No tickets yet. <a href="#console/review">Review proposals</a>
          </p>
        </div>
      ) : (
        <>
          <div className="xe-tickets-bar">
            <span className="xe-meta-inline">
              {open.length} active / {done.length} verified
            </span>
            <a className="text-button" href="#console/compare">
              <span>Compare follow-up scan</span>
              <ArrowRight weight="bold" aria-hidden="true" />
            </a>
          </div>

          <div ref={boardRef} className="xe-kanban">
          <section className="xe-kanban-col" aria-label="Open tickets">
            <div className="xe-kanban-head">
              <h2>Open Remediation</h2>
              <span className="xe-meta-inline">{open.length}</span>
            </div>
            {open.length ? (
              <div className="xe-ticket-stack">{renderCards(open)}</div>
            ) : (
              <p className="empty">No open remediation tickets.</p>
            )}
          </section>

          <section className="xe-kanban-col" aria-labelledby="fixed-title">
            <div className="xe-kanban-head">
              <h2 id="fixed-title">Confirmed fixed</h2>
              <span className="xe-meta-inline">{done.length}</span>
            </div>
            {done.length ? (
              <div className="xe-ticket-stack">{renderCards(done)}</div>
            ) : (
              <p className="empty">No tickets have been confirmed fixed yet.</p>
            )}
          </section>
        </div>
        </>
      )}
    </div>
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
        const j = v as unknown as {
          exports?: Sent[];
          runners: { trackers: string | null }[];
        };
        if (!j.exports) return setInfo(undefined);
        const trackers = j.runners.flatMap((r) =>
          r.trackers ? (JSON.parse(r.trackers) as Tracker[]) : [],
        );
        setInfo({
          trackers: trackers.filter(
            (t, i) => trackers.findIndex((x) => x.name === t.name) === i,
          ),
          exports: j.exports,
        });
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
    return (
      (kind === "issues" && host === "github.com") ||
      (kind === "jira" && /^[\w-]+\.atlassian\.net$/.test(host)) ||
      (kind === "linear" && host === "linear.app")
    );
  } catch {
    return false;
  }
};

function Send({ ticket, info }: { ticket: string; info: Info }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const sent = info.exports.filter((e) => e.ticket === ticket);
  const left = info.trackers.filter(
    (t) => !sent.some((e) => e.tracker === t.name),
  );
  if (!info.trackers.length) return null;
  return (
    <div className="hint xe-tracker-send">
      {sent.map((e) => {
        const kind = info.trackers.find((t) => t.name === e.tracker)?.kind;
        return (
          <p key={e.tracker}>
            In {e.tracker}:{" "}
            {safe(kind, e.url) ? (
              <a href={e.url} rel="noreferrer noopener" target="_blank">
                {e.url}
              </a>
            ) : (
              <code>{e.url}</code>
            )}
          </p>
        );
      })}
      {left.length > 0 && (
        <form
          className="inline-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            const tracker = String(
              new FormData(ev.currentTarget).get("tracker"),
            );
            setBusy(true);
            request("jobs/send-ticket", { ticket, tracker })
              .then(
                () => setNote("Queued. The runner sends it within seconds."),
                (e) => setNote((e as Error).message),
              )
              .finally(() => {
                setBusy(false);
                info.reload();
              });
          }}
        >
          <span className="xe-select-wrap">
            <select name="tracker" aria-label={"Tracker for " + ticket}>
              {left.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} ({t.host})
                </option>
              ))}
            </select>
            <CaretDown
              weight="bold"
              className="xe-select-caret"
              aria-hidden="true"
            />
          </span>
          <button type="submit" className="button quiet" disabled={busy}>
            Send to tracker
          </button>
        </form>
      )}
      {note && <p role="status">{note}</p>}
      <p>Closing it in the tracker does not close it here.</p>
    </div>
  );
}
