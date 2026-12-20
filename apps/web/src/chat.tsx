import { useEffect, useRef } from "react";
import { X } from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import type { Finding } from "../../../packages/reports/index.ts";
import { cleanCopy, type Sync } from "./lib.ts";

export function Chat({
  state,
  busy,
  sync,
  onOpen,
  onClose,
}: {
  state: View;
  busy: string;
  sync: Sync;
  onOpen: (f: Finding) => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null),
    end = useRef<HTMLDivElement>(null);
  const chat = state.chat ?? [];
  const all = [...state.findings, ...(state.after ?? [])];

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => before?.focus();
  }, []);

  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]"))
        onClose();
    };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [onClose]);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [chat.length, busy]);

  return (
    <aside
      ref={panel}
      className="chat"
      tabIndex={-1}
      aria-label="Ask the agent"
    >
      <header>
        <h2>Ask the agent</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close chat"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      </header>
      <div className="chat-log" role="log">
        {!state.ai ? (
          <p>
            {state.engine.blocked ?? "Chat needs a model, and none is connected."}{" "}
            <a href="#console/connect">Open Connect</a>
          </p>
        ) : (
          !chat.length && (
            <p>
              Ask about the active report, for example why one finding ranks
              above another. Answers link to the findings they rely on. The
              agent can read but not change anything.
            </p>
          )
        )}
        {chat.map((m) => (
          <article key={m.id}>
            <h3>{cleanCopy(m.question)}</h3>
            <p>{cleanCopy(m.answer)}</p>
            {m.cites.length ? (
              <div className="cites">
                {m.cites.map((id) => {
                  const f = all.find((v) => v.id === id);
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={!f}
                      onClick={() => f && onOpen(f)}
                    >
                      {id}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="hint">No finding was cited. Check this yourself.</p>
            )}
          </article>
        ))}
        {busy === "ask" && (
          <p role="status" data-busy="true">
            Reading the evidence
          </p>
        )}
        <div ref={end} />
      </div>
      {state.ai && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const question = String(new FormData(form).get("question")).trim();
            if (!question || busy) return;
            if (await sync("ask", { question })) form.reset();
            form.querySelector("textarea")?.focus();
          }}
        >
          <label>
            Question
            <textarea name="question" rows={3} maxLength={500} required />
          </label>
          <button type="submit" className="button primary" disabled={!!busy}>
            Ask
          </button>
        </form>
      )}
    </aside>
  );
}
