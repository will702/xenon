import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CaretDown,
  MagnifyingGlass,
} from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import type { Finding } from "../../../packages/reports/index.ts";
import type { Draft } from "../../../packages/agent/index.ts";
import { category, cwes } from "../../../packages/agent/knowledge.ts";
import { describe } from "../../../packages/reports/normalize.ts";
import { cleanCopy, levels, place, plural, type Sync } from "./lib.ts";
import { Findings, Level } from "./parts.tsx";
import { InteractiveConstellation } from "./constellation.tsx";
import { ScanRepo } from "./scan.tsx";
import {
  prefersReducedMotion,
  useFlipList,
  useStaggerEntrance,
} from "./motion.ts";

const goals = ["Prioritize release risk", "Inspect conflicting evidence"];
const severityLabel = (f: Finding) => levels[f.level] ?? "Unrated";

/**
 * DPR-scaled 2D Canvas radial arc gauge visualizing live severity distribution
 * (Auro / Pryma dark analytics aesthetic, zero inline styles for CSP 'self').
 */
function SeverityRingChart({
  findings,
  activeLevel,
}: {
  findings: Finding[];
  activeLevel?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const errorCount = findings.filter((f) => f.level === "error").length;
  const warningCount = findings.filter((f) => f.level === "warning").length;
  const noteCount = Math.max(0, findings.length - errorCount - warningCount);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext?.("2d");
    if (!ctx) return;

    const size = canvas.clientWidth || 138;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(size * dpr);
    canvas.height = Math.floor(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = size / 2;
    const cy = size / 2;
    const radius = size * 0.4;
    const thickness = 11;

    const total = Math.max(1, errorCount + warningCount + noteCount);
    const segments = [
      { key: "error", count: errorCount, color: "#fb7185" },
      { key: "warning", count: warningCount, color: "#fbbf24" },
      { key: "note", count: noteCount, color: "#38bdf8" },
    ].filter((s) => s.count > 0);

    const gap = segments.length > 1 ? 0.14 : 0;
    const usable = Math.max(0.2, Math.PI * 2 - gap * segments.length);

    const draw = (progress: number) => {
      ctx.clearRect(0, 0, size, size);

      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
      ctx.lineWidth = thickness;
      ctx.stroke();

      let angle = -Math.PI / 2;
      for (const seg of segments) {
        const span = (seg.count / total) * usable * progress;
        if (span > 0.004) {
          const isHot = !activeLevel || activeLevel === seg.key;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, angle, angle + span);
          ctx.strokeStyle = seg.color;
          ctx.globalAlpha = isHot ? 1 : 0.32;
          ctx.lineWidth = activeLevel === seg.key ? thickness + 2 : thickness;
          ctx.lineCap = "round";
          ctx.stroke();
        }
        angle += (seg.count / total) * usable + gap;
      }
      ctx.globalAlpha = 1;
    };

    if (
      prefersReducedMotion() ||
      typeof requestAnimationFrame !== "function"
    ) {
      draw(1);
      return;
    }

    const start = performance.now();
    const duration = 620;
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      draw(eased);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [errorCount, warningCount, noteCount, activeLevel]);

  return (
    <div className="xe-ring-wrap">
      <canvas ref={ref} className="xe-ring-canvas" aria-hidden="true" />
      <div className="xe-ring-center">
        <strong>{findings.length}</strong>
        <span>findings</span>
      </div>
    </div>
  );
}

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
  const { findings, run, decisions, tickets } = state;
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");
  const [hoveredId, setHoveredId] = useState("");
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const searchRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const proposalsRef = useRef<HTMLDivElement>(null);

  const entries = findings.reduce((n, f) => n + f.refs.length, 0);
  const openTickets = tickets.filter((t) => !t.done).length;
  const errorCount = findings.filter((f) => f.level === "error").length;
  const warningCount = findings.filter((f) => f.level === "warning").length;
  const noteCount = findings.filter((f) => f.level === "note").length;
  const unratedCount = findings.filter(
    (f) => severityLabel(f) === "Unrated",
  ).length;
  const filterCounts = [
    ["", "All", findings.length],
    ["Critical", "Critical", errorCount],
    ["Warning", "Warning", warningCount],
    ["Note", "Note", noteCount],
    ...(unratedCount > 0 ? ([["Unrated", "Unrated", unratedCount]] as const) : []),
  ] as const;

  const decided = (id: string) => decisions.find((d) => d.id === id);
  const pending = run?.drafts.filter((d) => !decided(d.id)) ?? [];
  const q = query.trim().toLowerCase();
  const rows = findings.filter(
    (f) =>
      (!level || severityLabel(f) === level) &&
      (f.id + f.title + f.rule + f.path).toLowerCase().includes(q),
  );

  useEffect(() => {
    setFocusedIndex((prev) =>
      rows.length === 0 ? -1 : Math.min(prev, rows.length - 1),
    );
  }, [rows.length]);

  const keyState = useRef({ rows, onOpen });
  keyState.current = { rows, onOpen };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const target = e.target as HTMLElement | null;
      const inField =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (inField || e.metaKey || e.ctrlKey || e.altKey) return;

      const { rows: list, onOpen: openFinding } = keyState.current;
      const allRows = [
        ...(rootRef.current?.querySelectorAll<HTMLElement>(".rows .row") ?? []),
      ];
      const activeIdx = allRows.indexOf(document.activeElement as HTMLElement);

      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (
        (e.key === "j" || e.key === "ArrowDown") &&
        allRows.length > 0
      ) {
        e.preventDefault();
        const nextIdx =
          activeIdx < 0 ? 0 : Math.min(allRows.length - 1, activeIdx + 1);
        allRows[nextIdx]?.focus({ preventScroll: true });
        allRows[nextIdx]?.scrollIntoView?.({ block: "nearest" });
        setFocusedIndex(nextIdx);
      } else if ((e.key === "k" || e.key === "ArrowUp") && allRows.length > 0) {
        e.preventDefault();
        const nextIdx = activeIdx <= 0 ? 0 : activeIdx - 1;
        allRows[nextIdx]?.focus({ preventScroll: true });
        allRows[nextIdx]?.scrollIntoView?.({ block: "nearest" });
        setFocusedIndex(nextIdx);
      } else if (e.key === "Enter" && activeIdx >= 0 && list[activeIdx]) {
        if (target?.closest(".row")) return;
        e.preventDefault();
        openFinding(list[activeIdx]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const status = (f: Finding) => {
    const d = decided(f.id);
    if (d) return d.ticket ? "Approved, " + d.ticket : "Declined";
    if (run?.drafts.some((v) => v.id === f.id)) return "Awaiting you";
    if (run?.deferred?.some((v) => v.id === f.id)) return "Deferred";
    return plural(f.refs.length, "entry", "entries");
  };

  const nextTicketNum = tickets.length + 1;
  const hoveredFinding = hoveredId
    ? findings.find((f) => f.id === hoveredId)
    : undefined;
  const levelForRing =
    level === "Critical"
      ? "error"
      : level === "Warning"
        ? "warning"
        : level === "Note"
          ? "note"
          : undefined;
  const activeRingLevel = hoveredFinding?.level || levelForRing;

  useStaggerEntrance(
    rootRef,
    ".xe-bento-command, .xe-bento-gauge, .xe-bento-quad, .xe-hotspot-bento, .xe-trace-band",
    state.report,
  );
  useFlipList(proposalsRef, pending.map((d) => d.id).join(","));

  return (
    <div ref={rootRef} className="xe-stack">
      {/* Row 1: 3-Card Obsidian-Cobalt Hero Bento (Auro + OripioFin Layout) */}
      <section className="xe-bento-hero-row" aria-label="Release overview">
        {/* Card 1: Featured Atmospheric Cobalt Triage Command Card */}
        <div className="xe-bento-command">
          <div className="xe-command-head">
            <div>
              <h1>{state.project}</h1>
              <p className="xe-console-sub">
                {plural(entries, "report entry", "report entries")} grouped into{" "}
                {plural(findings.length, "finding")}.
                {state.demo && " This is synthetic sample data."}
              </p>
            </div>
          </div>

          {state.dropped && (
            <p className="alert">
              Not imported: {describe(state.dropped)}. They were not looked at,
              so they are not fixed either.
            </p>
          )}

          {decisions.length > 0 ? (
            <p className="hint">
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
                <span className="xe-select-wrap">
                  <select name="max" defaultValue="3">
                    {[1, 3, 5, 10].map((n) => (
                      <option key={n} value={n}>
                        Up to {n}
                      </option>
                    ))}
                  </select>
                  <CaretDown
                    weight="bold"
                    className="xe-select-caret"
                    aria-hidden="true"
                  />
                </span>
              </label>
              <button
                type="submit"
                className={"button" + (run ? " quiet" : " primary")}
                disabled={!!busy}
              >
                <span>
                  {busy === "analyze"
                    ? "Analyzing"
                    : run
                      ? "Run again"
                      : "Run analysis"}
                </span>
                <ArrowRight weight="bold" aria-hidden="true" />
              </button>
            </form>
          )}

          <p className="hint" role="status">
            {busy === "analyze"
              ? "The agent is reading evidence. This can take up to 90 seconds."
              : state.engine.blocked
                ? state.engine.blocked
                : state.ai
                  ? (state.engine.name ?? "The connected model") +
                    " receives aliased paths and cleaned titles. It cannot open or close tickets."
                  : "No model is connected, so fixed local rules rank by reported severity. Nothing leaves this server."}{" "}
            {state.engine.blocked && <a href="#console/connect">Open Connect</a>}
          </p>
        </div>

        {/* Card 2: Optical Radial Severity Gauge */}
        <div className="xe-bento-gauge">
          <div className="xe-bento-card-head">
            <h2>Release Posture</h2>
            <span className="xe-ratio-chip">
              {entries} -&gt; {findings.length}
            </span>
          </div>
          <div className="xe-gauge-center">
            <SeverityRingChart
              findings={findings}
              activeLevel={activeRingLevel}
            />
          </div>
          <div className="xe-gauge-legend">
            <button
              type="button"
              aria-label={`Filter Critical (${errorCount})`}
              className={"xe-leg-item" + (level === "Critical" ? " active" : "")}
              onClick={() =>
                setLevel((prev) => (prev === "Critical" ? "" : "Critical"))
              }
            >
              <i className="crit" aria-hidden="true" />
              <span>Critical</span>
              <b>{errorCount}</b>
            </button>
            <button
              type="button"
              aria-label={`Filter Warning (${warningCount})`}
              className={"xe-leg-item" + (level === "Warning" ? " active" : "")}
              onClick={() =>
                setLevel((prev) => (prev === "Warning" ? "" : "Warning"))
              }
            >
              <i className="warn" aria-hidden="true" />
              <span>Warning</span>
              <b>{warningCount}</b>
            </button>
            <button
              type="button"
              aria-label={`Filter Note (${noteCount})`}
              className={"xe-leg-item" + (level === "Note" ? " active" : "")}
              onClick={() =>
                setLevel((prev) => (prev === "Note" ? "" : "Note"))
              }
            >
              <i className="note" aria-hidden="true" />
              <span>Note</span>
              <b>{noteCount}</b>
            </button>
          </div>
        </div>

        {/* Card 3: Auro-Style 2x2 Inset Micro-Squares */}
        <div className="xe-bento-quad">
          <div className="xe-bento-card-head">
            <h2>Triage Metrics</h2>
            <a href="#console/ledger" className="text-button">
              Ledger
            </a>
          </div>
          <div className="xe-stat-grid">
            <a href="#findings-title" className="xe-stat-tile">
              <span className="xe-stat-label">Unique findings</span>
              <strong className="xe-stat-num">{findings.length}</strong>
              <span className="xe-stat-note">{entries} raw entries</span>
            </a>
            <a href="#findings-title" className="xe-stat-tile">
              <span className="xe-stat-label">Crit &amp; warn</span>
              <strong className="xe-stat-num">
                {errorCount + warningCount}
              </strong>
              <span className="xe-stat-note">
                {errorCount} crit, {warningCount} warn
              </span>
            </a>
            <a href="#decide-title" className="xe-stat-tile">
              <span className="xe-stat-label">Awaiting you</span>
              <strong className="xe-stat-num">{pending.length}</strong>
              <span className="xe-stat-note">
                {run ? "sign-off needed" : "run to draft"}
              </span>
            </a>
            <a href="#console/tickets" className="xe-stat-tile">
              <span className="xe-stat-label">Open tickets</span>
              <strong className="xe-stat-num">{openTickets}</strong>
              <span className="xe-stat-note">
                {tickets.length} tracked total
              </span>
            </a>
          </div>
        </div>
      </section>

      {/* Optional Upstream Repo-Link Scanner (shown when runner accounts enabled) */}
      {state.accounts && <ScanRepo state={state} sync={sync} />}

      {/* Row 2: Interactive Vertical Optical Column Chart & Synced Hotspots */}
      <section aria-label="Release telemetry">
        <InteractiveConstellation
          findings={findings}
          hoveredId={hoveredId}
          onHoverFinding={setHoveredId}
          onSelectFinding={onOpen}
        />
      </section>

      {/* Execution Trace Band */}
      {run && (
        <section className="xe-trace-band" aria-label="Execution trace">
          <div className="xe-band-head">
            <div>
              <h2>Execution Trace</h2>
              {run.summary && (
                <p className="run-summary">{cleanCopy(run.summary)}</p>
              )}
            </div>
            <div className="xe-meta-cluster">
              <span className="xe-meta-inline">
                {cleanCopy(run.mode)}
                {run.model ? " " + run.model : ""} /{" "}
                {plural(run.trace.length, "step")} /{" "}
                {run.duration < 100
                  ? "under 0.1 s"
                  : (run.duration / 1000).toFixed(1) + " s"}
                {run.usage
                  ? ` / ${(run.usage.input + run.usage.output).toLocaleString("en")} tokens` +
                    (run.usage.cost === undefined
                      ? ""
                      : ` / about $${run.usage.cost.toFixed(4)}`)
                  : ""}
              </span>
            </div>
          </div>

          {run.truncated && (
            <p className="alert">
              {cleanCopy(run.stopped ?? "The agent reached its step limit.")}{" "}
              This run is incomplete. Check the steps before you decide.
            </p>
          )}

          <div className="xe-trace-row">
            {run.trace.map((step, i) => {
              const [tool, ...detail] = step.split(" \u00b7 ");
              return (
                <div key={i} className="xe-trace-node">
                  <span className="xe-trace-fn">
                    <code>{cleanCopy(tool)}</code>
                  </span>
                  <span className="xe-trace-desc">
                    {cleanCopy(detail.join(", "))}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Human Approval Queue */}
      {run && (
        <section className="xe-section" aria-labelledby="decide-title">
          <div className="xe-gate-section-head">
            <h2 id="decide-title">
              {pending.length
                ? plural(pending.length, "proposal") + " waiting for you"
                : "Every proposal is decided"}
            </h2>
            <span className="xe-meta-inline">
              Web-only approval gate (CLI &amp; MCP HTTP 403)
            </span>
          </div>

          {pending.length ? (
            <div ref={proposalsRef} className="xe-review-stack">
              {pending.map((d, idx) => (
                <Proposal
                  key={(run.id ?? state.report) + d.id}
                  draft={d}
                  finding={findings.find((f) => f.id === d.id)!}
                  nextTicket={"TK-" + (nextTicketNum + idx)}
                  busy={busy}
                  sync={sync}
                  onOpen={onOpen}
                />
              ))}
            </div>
          ) : (
            <div className="xe-decided-next">
              <p>
                <a href="#console/tickets">Go to tickets</a> or{" "}
                <a href="#console/compare">compare a follow-up report</a>.
              </p>
            </div>
          )}
        </section>
      )}

      {/* Row 3: Full-Width Findings Ledger */}
      <section className="xe-section" aria-labelledby="findings-title">
        <div className="xe-toolbar">
          <div className="xe-findings-head">
            <h2 id="findings-title">Findings</h2>
            <span className="xe-kbd-hints" aria-hidden="true">
              <kbd className="xe-kbd">j</kbd>
              <kbd className="xe-kbd">k</kbd> step
              <kbd className="xe-kbd">Enter</kbd> inspect
              <kbd className="xe-kbd">/</kbd> search
            </span>
          </div>

          <div className="xe-toolbar-right">
            <div
              className="xe-seg-group"
              role="group"
              aria-label="Filter by severity"
            >
              {filterCounts.map(([key, label, count]) => (
                <button
                  key={label}
                  type="button"
                  className={"xe-seg-btn" + (level === key ? " active" : "")}
                  onClick={() => setLevel(key)}
                >
                  {label} <span className="xe-seg-count">{count}</span>
                </button>
              ))}
            </div>

            <label className="xe-search-wrap">
              <MagnifyingGlass weight="regular" aria-hidden="true" />
              <input
                ref={searchRef}
                className="xe-search-input"
                type="search"
                aria-label="Search findings"
                aria-keyshortcuts="/"
                placeholder="Search title, rule or path"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>
        </div>

        <Findings
          rows={rows}
          onOpen={onOpen}
          status={status}
          focusedIndex={focusedIndex}
          highlightedId={hoveredId}
          onFocusIndex={setFocusedIndex}
          onHoverId={setHoveredId}
          empty={
            findings.length
              ? "No finding matches this search."
              : "This report has no findings."
          }
        />
      </section>
    </div>
  );
}

function Proposal({
  draft,
  finding,
  nextTicket,
  busy,
  sync,
  onOpen,
}: {
  draft: Draft;
  finding: Finding;
  nextTicket: string;
  busy: string;
  sync: Sync;
  onOpen: (f: Finding) => void;
}) {
  const [owner, setOwner] = useState(draft.owner);
  const [action, setAction] = useState(draft.action);
  const [check, setCheck] = useState(draft.check);

  return (
    <article className="proposal" data-flip-id={draft.id}>
      <div className="proposal-why">
        <div className="xe-proposal-meta">
          <Level level={finding.level} />
          <code>{draft.id}</code>
          <code>{finding.rule}</code>
        </div>
        <h3>{cleanCopy(finding.title)}</h3>
        <code>{place(finding)}</code>
        <p>{cleanCopy(draft.why)}</p>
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

        <div className="xe-mint-preview" aria-label="Ticket preview">
          <div className="xe-mint-head">
            <span className="xe-pane-label">Ticket minted on approval</span>
            <code>{nextTicket}</code>
          </div>
          <p className="xe-mint-owner">Owner: {owner || "Unassigned"}</p>
          <p className="xe-mint-line">
            {action || "No remediation action set."}
          </p>
        </div>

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
          <input
            name="owner"
            maxLength={60}
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            required
          />
        </label>
        <label>
          What to do
          <textarea
            name="action"
            maxLength={450}
            value={action}
            onChange={(e) => setAction(e.target.value)}
            required
          />
        </label>
        <label>
          How to check it is fixed
          <textarea
            name="check"
            maxLength={450}
            value={check}
            onChange={(e) => setCheck(e.target.value)}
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
            className="button decline"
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
