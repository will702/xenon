import { useEffect, useRef, useState } from "react";
import { X } from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import type { Finding } from "../../../packages/reports/index.ts";
import { place, plural, type Sync } from "./lib.ts";
import { ZodError } from "zod";
import { normalize } from "../../../packages/reports/normalize.ts";
import { Code, Level } from "./parts.tsx";
import { ProbeForm } from "./probe.tsx";

export type Open = { finding: Finding } | { upload: "import" | "compare" };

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
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  const upload = open && "upload" in open ? open.upload : undefined;
  const f = open && "finding" in open ? open.finding : undefined;
  const deferred = state.run?.deferred?.find((d) => d.id === f?.id);

  const send = async (input: object) => {
    if (await sync(upload, input, upload === "compare" ? "compare" : "review"))
      onClose();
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
    // Here, not on the server: a real report is often larger than the 1 MB it accepts.
    let normal: ReturnType<typeof normalize>;
    try {
      normal = normalize(raw);
    } catch (e) {
      return onError(e instanceof ZodError ? e.issues[0].message : (e as Error).message);
    }
    const body = { report: normal.report, dropped: normal.dropped };
    if (new Blob([JSON.stringify(body)]).size > 1000000)
      return onError("Even with at most 200 results this report is larger than 1 MB. Split it by tool first.");
    await send(body);
  };
  return (
    <dialog
      ref={dialog}
      aria-labelledby="sheet-title"
      onClose={() => open && onClose()}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="sheet">
        <button
          type="button"
          className="icon-button sheet-close"
          aria-label="Close"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
        {f && (
          <>
            <Level level={f.level} />
            <h2 id="sheet-title">{f.title}</h2>
            {f.conflict && (
              <p className="alert">
                The report disagrees with itself about this finding. Check the
                source before you decide.
              </p>
            )}
            <dl>
              <div>
                <dt>Finding</dt>
                <dd>
                  <code>{f.id}</code>
                </dd>
              </div>
              <div>
                <dt>Rule</dt>
                <dd>
                  <code>{f.rule}</code> from {f.tool}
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
                  <dd>{deferred.reason}</dd>
                </div>
              )}
            </dl>
            <Code
              title={plural(f.refs.length, "place", "places") + " in the report"}
            >
              {f.refs.join("\n")}
            </Code>
            {state.accounts && <ProbeForm finding={f.id} />}
          </>
        )}
        {upload && (
          <>
            <h2 id="sheet-title">
              {upload === "import" ? "Import a report" : "Upload a follow-up"}
            </h2>
            <p>
              {upload === "import"
                ? "This replaces the active report and its proposals. Tickets and the log are kept."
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
              <strong>{busy ? "Importing" : "Choose or drop a SARIF file"}</strong>
              <span>SARIF 2.1.0. Past 8 runs or 200 results, the most severe are kept and the rest listed</span>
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
