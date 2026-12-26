import { useEffect, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import { request } from "./lib.ts";
type Site = { host: string; enabled: number; runner: string | null };
/**
 * A probe for one finding: a page on one of this workspace's sites and what it answers once
 * the problem is gone. It is only kept after a passkey approves it, on the runner that knows the site.
 */
export function ProbeForm({ finding }: { finding: string }) {
  const [sites, setSites] = useState<Site[]>();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    request("jobs").then(
      (v) => setSites(((v as unknown as { sites?: Site[] }).sites ?? []).filter((s) => s.enabled && s.runner)),
      () => setSites(undefined),
    );
  }, []);
  if (!sites?.length) return null;
  const send = (body: object) => {
    setBusy(true);
    request("jobs/set-probe", body)
      .then(() => setNote("Waiting for your passkey under Connect, then the runner keeps it."), (e) => setNote((e as Error).message))
      .finally(() => setBusy(false));
  };
  return (
    <details className="xe-probe-details">
      <summary>Write a probe for {finding}</summary>
      <p className="hint">
        The runner will ask for this page with GET, at most once a second.
        Never point it at a page that changes data: GET /logout or
        GET /delete?id=1 still do harm. Write it before the fix is deployed,
        or production-verified cannot be reached.
      </p>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const text = (k: string) => String(f.get(k) ?? "").trim() || undefined;
          const status = text("status");
          send({
            host: f.get("host"),
            finding,
            probe: { path: text("path"), ...(status ? { status: Number(status) } : {}), ...(text("present") ? { present: text("present") } : {}), ...(text("absent") ? { absent: text("absent") } : {}) },
          });
        }}
      >
        <label>
          Site
          <span className="xe-select-wrap">
            <select name="host">{sites.map((s) => <option key={s.host}>{s.host}</option>)}</select>
            <CaretDown weight="bold" className="xe-select-caret" aria-hidden="true" />
          </span>
        </label>
        <label>
          Path
          <input name="path" required pattern="/.*" placeholder="/download?file=report.pdf" />
        </label>
        <label>
          Status once fixed (optional)
          <input name="status" type="number" min={100} max={599} />
        </label>
        <label>
          Text that must be there (optional)
          <input name="present" maxLength={200} />
        </label>
        <label>
          Text that must be gone (optional)
          <input name="absent" maxLength={200} />
        </label>
        <div className="actions">
          <button type="submit" className="button primary" disabled={busy}>Ask to keep this probe</button>
          <button type="button" className="button quiet" disabled={busy} onClick={(e) => send({ host: new FormData(e.currentTarget.form!).get("host"), finding, probe: null })}>
            Remove the probe
          </button>
        </div>
      </form>
      {note && <p className="hint" role="status">{note}</p>}
    </details>
  );
}
