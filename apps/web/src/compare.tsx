import { useRef } from "react";
import type { View } from "../../../packages/shared/state.ts";
import { describe } from "../../../packages/reports/normalize.ts";
import { compare, type Finding } from "../../../packages/reports/index.ts";
import { cleanCopy, verdictFor, verdicts, type Sync } from "./lib.ts";
import { Findings } from "./parts.tsx";
import { useStaggerEntrance } from "./motion.ts";

const coverages = {
  covered: "Scan looked for it",
  not_covered: "Scan did not look",
  unknown: "Scan does not say",
} as const;

const sections = [
  [
    "missing",
    "Not seen any more",
    "Every baseline finding is still there.",
    "Absent in follow-up; re-verify source before closing open tickets",
  ],
  [
    "persistent",
    "Still present",
    "No baseline finding appears in the follow-up.",
    "Continues to appear in the follow-up build",
  ],
  [
    "added",
    "New",
    "The follow-up adds nothing new.",
    "First observed in the follow-up SARIF build",
  ],
] as const;

export function Compare({
  state,
  busy,
  sync,
  onOpen,
  onUpload,
}: {
  state: View;
  busy: string;
  sync: Sync;
  onOpen: (f: Finding) => void;
  onUpload: () => void;
}) {
  const diff = state.after && compare(state.findings, state.after),
    v = state.verification;
  const rootRef = useRef<HTMLDivElement>(null);
  useStaggerEntrance(
    rootRef,
    ".xe-diff-card, .xe-verify-band",
    diff ? `${diff.missing.length}-${diff.persistent.length}-${diff.added.length}` : "empty",
  );

  return (
    <div ref={rootRef} className="xe-stack">
      <div className="page-head">
        <h1>Compare reports</h1>
        <p>
          Load a scan made after your fixes. A finding that disappears is not
          proof of a fix, so Xenon also shows whether the new scan looked for
          it. Tickets stay open until you confirm them.
        </p>
        {state.afterDropped && (
          <p className="alert">
            Not loaded from the follow-up: {describe(state.afterDropped)}.
            Findings among them count as not seen, never as fixed.
          </p>
        )}
      </div>

      <div className="xe-stack-md">
        <div className="actions">
          <button
            type="button"
            className={"button" + (diff ? " quiet" : " primary")}
            onClick={onUpload}
          >
            Upload follow-up
          </button>
          {state.demo && (
            <button
              type="button"
              className="button quiet"
              disabled={!!busy}
              onClick={() => sync("compare", { demo: true })}
            >
              Use sample follow-up
            </button>
          )}
          {diff && (
            <button
              type="button"
              className={"button" + (v ? " quiet" : " primary")}
              disabled={!!busy}
              onClick={() => sync("verify")}
            >
              {busy === "verify" ? "Checking fixes" : "Check fixes"}
            </button>
          )}
        </div>

        <p className="hint">
          Disappearing alerts still require human verification. Ticket status
          never closes automatically on scan diff alone.
        </p>
      </div>

      {v && (
        <div className="xe-verify-band">
          <p className="run-summary">
            {cleanCopy(v.summary ?? "The fix check finished.")}
          </p>
          <p className="hint">
            {cleanCopy(v.mode)}
            {v.model ? " " + v.model : ""}. Advice only; no ticket was changed.
            {v.truncated &&
              " " +
                cleanCopy(v.stopped ?? "") +
                " Some findings were not checked."}
          </p>
        </div>
      )}

      {!diff && (
        <div className="xe-empty-stage">
          <p>No follow-up report is loaded.</p>
        </div>
      )}

      {diff && (
        <>
          <div className="xe-diff-summary" aria-label="Comparison delta summary">
            {sections.map(([key, title, , caption]) => (
              <div key={key} className={"xe-diff-card xe-diff-" + key}>
                <span className="xe-diff-label">{title}</span>
                <span className="xe-diff-num">{diff[key].length}</span>
                <span className="xe-diff-cap">{caption}</span>
              </div>
            ))}
          </div>

          {sections.map(([key, title, empty]) => (
            <section key={key} className="xe-section" aria-label={title}>
              <h2>
                {title} <span className="tally">{diff[key].length}</span>
              </h2>
              <Findings
                rows={diff[key]}
                onOpen={onOpen}
                empty={empty}
                status={(f) => {
                  const item = verdictFor(v, f.id),
                    seen =
                      key === "missing" ? state.coverage?.[f.id] : undefined;
                  return (
                    <>
                      {item ? (
                        <b>{verdicts[item.verdict] ?? item.verdict}</b>
                      ) : (
                        seen && <b>{coverages[seen.status]}</b>
                      )}
                      {item && <span>{cleanCopy(item.note)}</span>}
                      {seen && !item?.note.includes(seen.reason) && (
                        <span>{cleanCopy(seen.reason)}</span>
                      )}
                    </>
                  );
                }}
              />
            </section>
          ))}
        </>
      )}
    </div>
  );
}
