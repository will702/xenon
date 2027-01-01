import { useCallback, useEffect, useRef, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import { request, type Sync } from "./lib.ts";

type Job = { id: string; kind: string; repository: string; status: string; steps: { status: string; output: string | null }[] };
const open = ["queued", "running", "unknown"];
const words: Record<string, string> = {
  queued: "Waiting for the runner", running: "Fetching and scanning", unknown: "Result unknown", done: "Done", failed: "Failed", cancelled: "Cancelled",
};
/**
 * Paste a repository's address; a runner fetches one commit, scans it in its sandbox and the
 * result arrives here as a report. The first one replaces the sample, later ones are follow-ups.
 */
export function ScanRepo({ state, sync }: { state: View; sync: Sync }) {
  const [last, setLast] = useState<Job>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [on, setOn] = useState(false);
  const was = useRef<string | undefined>(undefined);
  const load = useCallback(
    () =>
      request("jobs").then(
        (v) => {
          setOn(true);
          setLast((v as unknown as { jobs: Job[] }).jobs.find((j) => j.kind === "scan-repo"));
        },
        () => setOn(false),
      ),
    [],
  );
  // Asked again whenever the workspace changes, signing in included.
  useEffect(() => void load(), [load, state]);
  const running = !!last && open.includes(last.status);
  // Look often while a scan is under way; when it ends, the report has changed.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [running, load]);
  useEffect(() => {
    if (last && was.current && open.includes(was.current) && last.status === "done") void sync();
    was.current = last?.status;
  }, [last, sync]);
  if (!on) return null;
  return (
    <section className="xe-connect-card xe-scan-card" aria-labelledby="scan-title">
      <h2 id="scan-title">Scan a repository</h2>
      <p className="hint">
        Paste a repository&apos;s address. Your runner fetches the latest commit, scans it with
        Semgrep, Gitleaks, Trivy and Checkov in its sandbox, and the report comes in here. The
        first scan replaces the sample data; after that each scan is a follow-up that keeps your
        decisions. Private repositories need XENON_GIT_TOKEN on the runner.
      </p>
      <form
        className="engine-form"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const ref = String(f.get("ref") ?? "").trim();
          setBusy(true);
          setNote("");
          request("jobs/scan-repo", { url: f.get("url"), ...(ref ? { ref } : {}), mode: f.get("mode") })
            .then((r) => {
              const x = r as { again?: boolean; runner: { name: string; online: boolean } };
              setNote(
                (x.again ? "That scan is already under way on " : "Sent to ") + x.runner.name + "." +
                  (x.runner.online ? "" : " It looks offline: run xenon runner start on that machine."),
              );
            }, (x) => setNote((x as Error).message))
            .finally(() => (setBusy(false), void load()));
        }}
      >
        <label className="wide-field">
          Repository address
          <input name="url" type="url" required placeholder="https://github.com/org/repo" autoComplete="off" />
        </label>
        <label>
          Branch (optional)
          <input name="ref" placeholder="main" />
        </label>
        <label>
          Keep it as
          <span className="xe-select-wrap">
            <select name="mode" defaultValue="auto">
              <option value="auto">First scan: new report, then follow-ups</option>
              <option value="follow-up">A follow-up</option>
              <option value="import">A new report (drops analysis and decisions)</option>
            </select>
            <CaretDown weight="bold" className="xe-select-caret" aria-hidden="true" />
          </span>
        </label>
        <button type="submit" className="button primary" disabled={busy || running}>
          {running ? "Scanning…" : "Scan"}
        </button>
      </form>
      {note && <p className="hint" role="status">{note}</p>}
      {last && (
        <p className={last.status === "failed" ? "alert" : "hint"} role="status">
          Last scan, {last.repository}: {words[last.status] ?? last.status}
          {last.steps[0]?.output ? ". " + last.steps[0].output : "."}
        </p>
      )}
    </section>
  );
}
