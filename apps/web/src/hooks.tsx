import { useCallback, useEffect, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import { request, type Sync } from "./lib.ts";
import { Code } from "./parts.tsx";

type Hook = {
  id: string; kind: "slack" | "discord" | "webhook"; host: string; events: string[]; enabled: number;
  failed: string | null; sent: number | null; pending: number; given: number;
};
const names: Record<string, string> = {
  "report.imported": "A report is imported",
  "approval.waiting": "A step waits for a passkey",
  "site.problem": "A site shows a new problem",
  "fix.state": "A fix reaches a new state",
  "ticket.approved": "A ticket is approved",
  "engagement.started": "An engagement starts on a runner",
  "engagement.finished": "An engagement ends",
};
const kinds = { slack: "Slack", discord: "Discord", webhook: "Webhook" } as const;
/** Only shown on servers that send webhooks, to accounts with a passkey. */
export function Hooks({ state, sync }: { state: View; sync: Sync }) {
  const [list, setList] = useState<{ events: string[]; hooks: Hook[] }>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [signing, setSigning] = useState("");
  const load = useCallback(() => request("hooks").then((v) => setList(v as never), () => setList(undefined)), []);
  // Asked again whenever the workspace changes: signing in with a passkey is one such change.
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
      // Adding, switching and removing write to the log, so the rest of the page catches up.
      await Promise.all([load(), sync()]);
      setBusy(false);
    }
  };
  return (
    <section className="xe-connect-card" aria-labelledby="hooks-title">
      <h2 id="hooks-title">Messages: Slack, Discord, webhooks</h2>
      <p>
        Xenon tells Slack, Discord or your own address when something
        happens. Messages only invite people to open Xenon: deciding still
        needs a passkey here. Finding titles, file paths and code are never
        sent. An address is never shown again once it is saved.
      </p>
      {list.hooks.map((h) => (
        <details key={h.id}>
          <summary>
            {kinds[h.kind]} · {h.host} · {!h.enabled ? "Off" : h.failed ? "Failing" : h.sent ? "Working" : "Nothing sent yet"}
          </summary>
          <p className="hint">{h.events.map((e) => names[e] ?? e).join(", ")}.</p>
          {h.failed && <p className="alert">Gave up after several tries: {h.failed}</p>}
          {h.pending > 0 && <p className="hint">{h.pending} waiting to be sent again.</p>}
          <div className="actions">
            <button type="button" className="button" disabled={busy || !h.enabled} onClick={() => act(async () => {
              const r = (await request("hooks/test", { id: h.id })) as { ok: boolean; error?: string };
              setNote(r.ok ? "The test message was sent." : "The test failed: " + (r.error ?? "no answer."));
            })}>
              Send test
            </button>
            <button type="button" className="button quiet" disabled={busy} onClick={() => act(() => request("hooks/switch", { id: h.id, on: !h.enabled }))}>
              {h.enabled ? "Turn off" : "Turn on"}
            </button>
            <button type="button" className="button quiet" disabled={busy} aria-label={"Remove " + h.host} onClick={() => act(() => request("hooks/drop", { id: h.id }))}>
              Remove
            </button>
          </div>
        </details>
      ))}
      {signing && (
        <>
          <Code title="Signing secret, shown once">{signing}</Code>
          <p className="hint">
            Each request carries X-Xenon-Signature: t=time,v1=HMAC-SHA-256 of
            "time.body" with this secret, and X-Xenon-Event-Id. Refuse old
            times and IDs you have seen.
          </p>
        </>
      )}
      {note && <p className="hint" role="status">{note}</p>}
      <form
        className="engine-form"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const target = e.currentTarget;
          void act(async () => {
            const made = (await request("hooks/add", {
              kind: form.get("kind"),
              url: form.get("url"),
              events: form.getAll("events"),
            })) as { signing?: string };
            setSigning(made.signing ?? "");
            target.reset();
          });
        }}
      >
        <label>
          Where
          <span className="xe-select-wrap">
            <select name="kind" defaultValue="slack">
              {Object.entries(kinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <CaretDown weight="bold" className="xe-select-caret" aria-hidden="true" />
          </span>
        </label>
        <label className="wide-field">
          Webhook address
          <input name="url" type="url" required autoComplete="off" placeholder="https://hooks.slack.com/services/…" />
        </label>
        <fieldset className="wide-field">
          <legend>Send when</legend>
          {list.events.map((e) => (
            <label key={e} className="check">
              <input type="checkbox" name="events" value={e} defaultChecked={e !== "report.imported"} /> {names[e] ?? e}
            </label>
          ))}
        </fieldset>
        <button type="submit" className="button primary" disabled={busy}>Add webhook</button>
      </form>
    </section>
  );
}
