import { useEffect, useMemo, useRef, useState } from "react";
import { Cpu, Sparkle, X } from "@phosphor-icons/react";
import { ZodError } from "zod";
import type { View } from "../../../packages/shared/state.ts";
import type { Finding } from "../../../packages/reports/index.ts";
import { normalize } from "../../../packages/reports/normalize.ts";
import { session } from "../../../packages/agent/tools.ts";
import { cleanCopy, place, plural, type Sync } from "./lib.ts";
import { Code, Level } from "./parts.tsx";
import { ProbeForm } from "./probe.tsx";

export type Open =
  | { finding: Finding }
  | { upload: "import" | "compare" }
  | { engine: true };

export function Sheet({
  open,
  state,
  busy,
  error,
  sync,
  onError,
  onClose,
}: {
  open?: Open;
  state: View;
  busy: string;
  error: string;
  sync: Sync;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [over, setOver] = useState(false);

  useEffect(() => {
    if (open) {
      if (!dialog.current?.open) dialog.current?.showModal();
    } else if (dialog.current?.open) {
      dialog.current.close();
    }
  }, [open]);

  const upload = open && "upload" in open ? open.upload : undefined;
  const f = open && "finding" in open ? open.finding : undefined;
  const isEngine = Boolean(open && "engine" in open);
  const deferred = state.run?.deferred?.find((d) => d.id === f?.id);

  const maskedPayload = useMemo(() => {
    if (!f) return undefined;
    try {
      const s = session({ findings: state.findings, demo: state.demo });
      s.call("inventory", {});
      const out = s.call("evidence", { ids: [f.id] }) as {
        sources?: object[];
      };
      return out.sources?.[0];
    } catch {
      return undefined;
    }
  }, [f, state.findings, state.demo]);

  const traceSteps = useMemo(() => {
    if (!state.run?.trace.length) return [];
    return state.run.trace.map((raw) => {
      const [tool, ...rest] = raw.split(" \u00b7 ");
      return {
        tool: cleanCopy(tool),
        detail: cleanCopy(rest.join(" / ")),
        touchesFinding: f ? raw.includes(f.id) : false,
      };
    });
  }, [state.run, f]);

  const closeDialog = () => {
    onClose();
  };

  const send = async (input: object) => {
    if (await sync(upload, input, upload === "compare" ? "compare" : "review"))
      closeDialog();
  };

  const read = async (file?: File) => {
    if (!file || busy) return;
    if (file.size > 100_000_000)
      return onError("This file is larger than 100 MB. Split the report first.");
    let raw: unknown;
    try {
      raw = JSON.parse(await file.text());
    } catch {
      return onError("This file is not valid JSON. Choose a SARIF 2.1.0 file.");
    }
    let normal: ReturnType<typeof normalize>;
    try {
      normal = normalize(raw);
    } catch (e) {
      return onError(
        e instanceof ZodError ? e.issues[0].message : (e as Error).message,
      );
    }
    const body = { report: normal.report, dropped: normal.dropped };
    if (new Blob([JSON.stringify(body)]).size > 1000000)
      return onError(
        "Even with at most 200 results this report is larger than 1 MB. Split it by tool first.",
      );
    await send(body);
  };

  return (
    <dialog
      ref={dialog}
      className={f ? "xe-drawer" : "xe-modal"}
      aria-labelledby="sheet-title"
      onClose={() => {
        if (!dialog.current?.open && open) onClose();
      }}
      onClick={(e) => e.target === e.currentTarget && closeDialog()}
    >
      <div className="sheet">
        <button
          type="button"
          className="icon-button sheet-close"
          aria-label="Close"
          onClick={closeDialog}
        >
          <X aria-hidden="true" />
        </button>

        {f && (
          <>
            <div className="xe-drawer-head">
              <div className="xe-drawer-meta">
                <Level level={f.level} />
                <code>{f.id}</code>
                <code>{f.rule}</code>
              </div>
              <h2 id="sheet-title">{cleanCopy(f.title)}</h2>
            </div>

            {f.conflict && (
              <p className="alert">
                The report disagrees with itself about this finding. Check the
                source before you decide.
              </p>
            )}

            <dl className="xe-kv-list">
              <div>
                <dt>Finding</dt>
                <dd>
                  <code>{f.id}</code>
                </dd>
              </div>
              <div>
                <dt>Rule</dt>
                <dd>
                  <code>{f.rule}</code> from {cleanCopy(f.tool)}
                </dd>
              </div>
              <div>
                <dt>Location</dt>
                <dd>
                  <code>{place(f)}</code>
                </dd>
              </div>
              {deferred && (
                <div>
                  <dt>Why the agent deferred it</dt>
                  <dd>{cleanCopy(deferred.reason)}</dd>
                </div>
              )}
            </dl>

            <Code
              title={
                plural(f.refs.length, "place", "places") +
                " in the report (runs[i].results[j])"
              }
            >
              {f.refs.join("\n")}
            </Code>

            {state.accounts && <ProbeForm finding={f.id} />}

            {maskedPayload && (
              <section className="xe-drawer-section">
                <h3>Redacted privacy boundary proof</h3>
                <p className="hint">
                  Real file paths stay inside your server.{" "}
                  {state.engine.name ?? "The connected model"} only receives the
                  aliased metadata record below.
                </p>
                <div className="xe-boundary-split">
                  <div className="xe-boundary-pane">
                    <span className="xe-pane-label">Server local vault</span>
                    <code>{place(f)}</code>
                  </div>
                  <div className="xe-boundary-pane">
                    <span className="xe-pane-label">Outbound model record</span>
                    <pre>{JSON.stringify(maskedPayload, null, 2)}</pre>
                  </div>
                </div>
              </section>
            )}

            <section className="xe-drawer-section">
              <h3>Bounded agent tool trace</h3>
              {traceSteps.length ? (
                <ol className="xe-mini-trace">
                  {traceSteps.map((step, i) => (
                    <li
                      key={i}
                      data-active={step.touchesFinding ? "true" : undefined}
                    >
                      <code>{step.tool}</code>
                      <span>{step.detail}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="hint">
                  No agent run recorded yet. Run analysis in Review to verify
                  evidence via bounded tool calls.
                </p>
              )}
            </section>
          </>
        )}

        {isEngine && (
          <>
            <div className="xe-drawer-head">
              <span className="xe-ui-chip">
                {state.ai ? (
                  <Sparkle weight="fill" aria-hidden="true" />
                ) : (
                  <Cpu aria-hidden="true" />
                )}
                <span>
                  {state.ai
                    ? (state.engine.name ?? "Model ready")
                    : "Local rules"}
                </span>
              </span>
              <h2 id="sheet-title">Triage Engine &amp; Privacy Boundary</h2>
            </div>

            <p className="xe-sheet-lead">
              {state.ai
                ? (state.engine.name ?? "The connected model") +
                  " is active for this workspace. Bounded tool loops inspect aliased metadata and cannot open or close remediation tickets."
                : "No model is connected for this workspace, so Xenon ranks findings using deterministic local rules. Zero payloads leave your machine."}
            </p>

            <div className="xe-boundary-split">
              <div className="xe-boundary-pane">
                <span className="xe-pane-label">Kept local on server</span>
                <p>
                  Raw file paths, line secrets, email strings, and archived
                  SARIF uploads stay inside your runtime storage.
                </p>
              </div>
              <div className="xe-boundary-pane">
                <span className="xe-pane-label">Shared with model tools</span>
                <p>
                  Internal IDs (XE-101), severity level, aliased paths, ref
                  counts, and conflict flags only.
                </p>
              </div>
            </div>

            {!state.ai && (
              <Code title="Enable Gemini locally (.dev.vars or .env)">
                {"GEMINI_API_KEY=your-key\nGEMINI_MODEL=gemini-2.5-flash"}
              </Code>
            )}

            <div className="actions">
              <a
                className="button primary"
                href="#console/review"
                onClick={closeDialog}
              >
                Open Review console
              </a>
              <a
                className="button quiet"
                href="#console/connect"
                onClick={closeDialog}
              >
                CLI &amp; MCP settings
              </a>
            </div>
          </>
        )}

        {upload && (
          <>
            <div className="xe-drawer-head">
              <span className="xe-ui-chip">SARIF 2.1.0</span>
              <h2 id="sheet-title">
                {upload === "import"
                  ? "Import a report"
                  : "Upload a follow-up"}
              </h2>
            </div>
            <p className="xe-sheet-lead">
              {upload === "import"
                ? "This replaces the active report and its proposals. Tickets and the sealed log are kept. PasarKita is Xenon's synthetic sample repository."
                : "Use the same scanners and scope as the first report, or differences will be misleading."}
            </p>
            <label
              className={"drop" + (over ? " over" : "")}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                void read(e.dataTransfer.files[0]);
              }}
            >
              <strong>
                {busy ? "Importing" : "Choose or drop a SARIF file"}
              </strong>
              <span>
                SARIF 2.1.0. Past 8 runs or 200 results, the most severe are kept
                and the rest listed
              </span>
              <input
                type="file"
                accept=".json,.sarif"
                disabled={!!busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  void read(file);
                }}
              />
            </label>
            {error && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}
            <p className="hint">
              Patterns that look like secrets and emails are removed on import,
              but not every secret has a pattern. Use cleaned data.
            </p>
            {upload === "import" && (
              <button
                type="button"
                className="text-button"
                disabled={!!busy}
                onClick={() => send({ demo: true })}
              >
                Load the PasarKita sample instead
              </button>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
