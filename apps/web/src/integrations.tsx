import { useCallback, useEffect, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import { request, type Sync } from "./lib.ts";

type Integration = {
  id: string; kind: Kind; name: string; target: string; used: number | null; failed: string | null;
  config: { project?: string; issueType?: string; ref?: string; job?: string; artifact?: string; sharePath?: boolean; allowPublic?: boolean };
};
type Kind = "issues" | "jira" | "linear" | "github-findings" | "gitlab-findings";
const kinds: Record<Kind, { label: string; target: string; placeholder: string; token: string; source?: boolean }> = {
  issues: { label: "GitHub Issues", target: "Repository", placeholder: "org/repo", token: "Token that can create issues" },
  jira: { label: "Jira Cloud", target: "Jira site", placeholder: "https://name.atlassian.net", token: "email:api-token" },
  linear: { label: "Linear", target: "Team ID", placeholder: "the team's ID", token: "Personal API key" },
  "github-findings": { label: "GitHub findings", target: "Repository", placeholder: "org/repo", token: "Token that can read security alerts", source: true },
  "gitlab-findings": { label: "GitLab findings", target: "Project", placeholder: "https://gitlab.example.com/group/project", token: "Token that can read job artifacts", source: true },
};
/** Trackers that receive approved tickets, and services findings come from, connected here. */
export function Integrations({ state, sync }: { state: View; sync: Sync }) {
  const [list, setList] = useState<Integration[]>();
  const [kind, setKind] = useState<Kind>("issues");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const load = useCallback(() => request("integrations").then((v) => setList((v as unknown as { integrations: Integration[] }).integrations), () => setList(undefined)), []);
  // Asked again whenever the workspace changes, signing in included.
  useEffect(() => void load(), [load, state]);
  if (!list) return null;
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setNote("");
    try {
      await work();
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      // Adding, removing and sending write to the log, so the rest of the page catches up.
      await Promise.all([load(), sync()]);
      setBusy(false);
    }
  };
  const pull = (i: Integration, mode: "import" | "compare") =>
    act(async () => {
      const got = (await request("integrations/pull", { id: i.id })) as unknown as { report: object; dropped: unknown[]; unavailable: string[] };
      await sync(mode, { report: got.report, dropped: got.dropped }, mode === "compare" ? "compare" : "review");
      setNote("Pulled from " + i.name + "." + (got.unavailable.length ? " Not available there: " + got.unavailable.join(", ") + "." : ""));
    });
  const k = kinds[kind];
  return (
    <section className="xe-connect-card" aria-labelledby="integrations-title">
      <h2 id="integrations-title">Integrations</h2>
      <p>
        Send approved tickets to your tracker and pull findings from GitHub or
        GitLab. Tokens are sealed on this server, used only for what you start
        here, and never shown again. Give each one as little access as it
        needs: creating issues, or reading alerts and artifacts.
      </p>
      {list.map((i) => (
        <details key={i.id}>
          <summary>
            {i.name} · {kinds[i.kind].label} · {i.failed ? "Failing" : i.used ? "Working" : "Not used yet"}
          </summary>
          <p className="hint">
            {i.target}
            {i.config.project ? " · project " + i.config.project : ""}
            {i.config.ref ? " · branch " + i.config.ref : ""}
            {i.config.job ? " · job " + i.config.job + ", " + i.config.artifact : ""}
            {i.config.sharePath ? " · file paths included" : ""}
          </p>
          {i.failed && <p className="alert">{i.failed}</p>}
          <div className="actions">
            <button type="button" className="button" disabled={busy} onClick={() => act(async () => {
              const r = (await request("integrations/test", { id: i.id })) as { ok: boolean; error?: string };
              setNote(r.ok ? i.name + " answered." : "The test failed: " + r.error);
            })}>
              Test
            </button>
            {kinds[i.kind].source && (
              <>
                <button type="button" className="button" disabled={busy} onClick={() => pull(i, "compare")}>Pull as follow-up</button>
                <button type="button" className="button quiet" disabled={busy} onClick={() => pull(i, "import")}>Pull as new report</button>
              </>
            )}
            <button type="button" className="button quiet" disabled={busy} aria-label={"Remove " + i.name} onClick={() => act(() => request("integrations/drop", { id: i.id }))}>
              Remove
            </button>
          </div>
        </details>
      ))}
      {note && <p className="hint" role="status">{note}</p>}
      <form
        className="engine-form"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const form = e.currentTarget;
          const text = (n: string) => String(f.get(n) ?? "").trim() || undefined;
          void act(async () => {
            await request("integrations/add", {
              kind, name: text("name"), target: text("target"), token: text("token"),
              config: {
                project: text("project"), issueType: text("issueType"), ref: text("ref"), job: text("job"), artifact: text("artifact"),
                sharePath: f.get("sharePath") === "on", allowPublic: f.get("allowPublic") === "on",
              },
            });
            form.reset();
            setNote("Connected. Use Test to check it.");
          });
        }}
      >
        <label>
          Service
          <span className="xe-select-wrap">
            <select name="kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              {Object.entries(kinds).map(([v, x]) => <option key={v} value={v}>{x.label}</option>)}
            </select>
            <CaretDown weight="bold" className="xe-select-caret" aria-hidden="true" />
          </span>
        </label>
        <label>
          Name
          <input name="name" required maxLength={40} placeholder="team" />
        </label>
        <label className="wide-field">
          {k.target}
          <input name="target" required placeholder={k.placeholder} autoComplete="off" />
        </label>
        <label className="wide-field">
          {k.token}
          <input name="token" type="password" required autoComplete="off" />
        </label>
        {kind === "jira" && (
          <>
            <label>Project key<input name="project" required placeholder="SEC" /></label>
            <label>Issue type<input name="issueType" placeholder="Task" /></label>
          </>
        )}
        {k.source && <label>Branch<input name="ref" placeholder="main" /></label>}
        {kind === "gitlab-findings" && (
          <>
            <label>Job<input name="job" required placeholder="semgrep-sast" /></label>
            <label>Report in its artifacts<input name="artifact" required placeholder="gl-sast-report.json" /></label>
          </>
        )}
        {!k.source && (
          <label className="check wide-field">
            <input type="checkbox" name="sharePath" /> Include file paths in tickets. A tracker can be read by more people than the code.
          </label>
        )}
        {kind === "issues" && (
          <label className="check wide-field">
            <input type="checkbox" name="allowPublic" /> Allow a public repository, where anyone can read open problems.
          </label>
        )}
        <button type="submit" className="button primary" disabled={busy}>Connect {k.label}</button>
      </form>
    </section>
  );
}
