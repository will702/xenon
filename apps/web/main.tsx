import "./src/zod.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/source-serif-4/opsz.css";
import "@fontsource-variable/geist";
import "@fontsource-variable/jetbrains-mono";
import { ChatCircle, UploadSimple } from "@phosphor-icons/react";
import type { View } from "../../packages/shared/state.ts";
import type { Finding } from "../../packages/reports/index.ts";
import {
  api,
  loadLedger,
  pages,
  type Ledger,
  type Page,
  type Sync,
} from "./src/lib.ts";
import { Wordmark } from "./src/parts.tsx";
import { Landing } from "./src/landing.tsx";
import { Review } from "./src/review.tsx";
import { Tickets } from "./src/tickets.tsx";
import { Compare } from "./src/compare.tsx";
import { LedgerPage } from "./src/ledger.tsx";
import { Connect } from "./src/connect.tsx";
import { Chat } from "./src/chat.tsx";
import { Sheet, type Open } from "./src/sheet.tsx";
import { useEntrance } from "./src/motion.ts";
import "./style.css";

const names: Record<Page, string> = {
  review: "Review",
  tickets: "Tickets",
  compare: "Compare",
  ledger: "Ledger",
  connect: "Connect",
};
const route = (): Page | undefined => {
  const [root, page] = location.hash.slice(1).split("/");
  if (root !== "console") return;
  return pages.find((p) => p === page) ?? "review";
};

function App() {
  const [state, setState] = useState<View>();
  const [ledger, setLedger] = useState<Ledger>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [page, setPage] = useState(route);
  const [open, setOpen] = useState<Open>();
  const [chat, setChat] = useState(false);
  const [secret, setSecret] = useState("");
  const version = useRef<number>(undefined);
  const content = useRef<HTMLElement>(null);
  useEntrance(content, state && page);

  useEffect(() => {
    const change = () => {
      const next = route();
      setPage(next);
      setSecret("");
      setError("");
      if (next) scrollTo(0, 0);
      // Below this width the chat covers the page it would be navigating.
      if (innerWidth < 1200) setChat(false);
    };
    addEventListener("hashchange", change);
    return () => removeEventListener("hashchange", change);
  }, []);

  const closeChat = useCallback(() => setChat(false), []);
  const sync: Sync = useCallback(async (action, input = {}, target) => {
    setBusy(action ?? "state");
    setError("");
    try {
      if (action) {
        const { key } = await api(action, { ...input, version: version.current });
        if (key) setSecret(key);
      }
      const next = await api("state").catch(async (e: Error) => {
        if (e.message !== "expired" || version.current !== undefined) throw e;
        await api("session", {});
        return api("state");
      });
      version.current = next.version;
      setState(next);
      if (target) location.hash = "console/" + target;
      return true;
    } catch (e) {
      const { message } = e as Error;
      setError(
        message === "expired"
          ? "This session has expired. Reload the page to start a new workspace."
          : message,
      );
      return false;
    } finally {
      setBusy("");
    }
  }, []);

  useEffect(() => void sync(), [sync]);
  useEffect(() => {
    if (!state) return;
    let live = true;
    loadLedger().then(
      (next) => live && setLedger(next),
      () => live && setLedger(undefined),
    );
    return () => {
      live = false;
    };
  }, [state]);

  if (!state)
    return (
      <main className="boot">
        <Wordmark />
        <p role="status">{error || "Opening your workspace"}</p>
        {error && (
          <button type="button" className="button" onClick={() => sync()}>
            Try again
          </button>
        )}
      </main>
    );

  if (!page) return <Landing state={state} ledger={ledger} />;

  const inspect = (finding: Finding) => setOpen({ finding });
  const pending =
    (state.run?.drafts.length ?? 0) - state.decisions.length;
  const tickets = state.tickets.filter((t) => !t.done).length;
  const counts: Partial<Record<Page, number>> = { review: pending, tickets };
  return (
    <div
      className={"console" + (chat ? " with-chat" : "")}
      data-busy={busy ? true : undefined}
    >
      <a className="skip" href="#main" onClick={(e) => {
        e.preventDefault();
        document.getElementById("main")?.focus();
      }}>
        Skip to content
      </a>
      <header className="bar">
        <a href="#" aria-label="Xenon home">
          <Wordmark />
        </a>
        <nav aria-label="Workspace">
          {pages.map((p) => (
            <a
              key={p}
              href={"#console/" + p}
              aria-current={p === page ? "page" : undefined}
            >
              {names[p]}
              {!!counts[p] && <span className="count">{counts[p]}</span>}
            </a>
          ))}
        </nav>
        <div className="bar-actions">
          <button
            type="button"
            className="button quiet"
            aria-expanded={chat}
            onClick={() => setChat(!chat)}
          >
            <ChatCircle aria-hidden="true" />
            <span>
              Ask<span className="wide"> the agent</span>
            </span>
          </button>
          <button
            type="button"
            className="button quiet"
            onClick={() => setOpen({ upload: "import" })}
          >
            <UploadSimple aria-hidden="true" />
            <span>
              Import<span className="wide"> report</span>
            </span>
          </button>
        </div>
      </header>
      <main id="main" tabIndex={-1} key={page} ref={content}>
        {error && !open && (
          <div className="alert" role="alert">
            <p>{error}</p>
            <button type="button" className="text-button" onClick={() => sync()}>
              Reload workspace
            </button>
          </div>
        )}
        {page === "review" && (
          <Review state={state} busy={busy} sync={sync} onOpen={inspect} />
        )}
        {page === "tickets" && (
          <Tickets state={state} busy={busy} sync={sync} onOpen={inspect} />
        )}
        {page === "compare" && (
          <Compare
            state={state}
            busy={busy}
            sync={sync}
            onOpen={inspect}
            onUpload={() => setOpen({ upload: "compare" })}
          />
        )}
        {page === "ledger" && (
          <LedgerPage ledger={ledger} project={state.project} />
        )}
        {page === "connect" && (
          <Connect state={state} secret={secret} busy={busy} sync={sync} />
        )}
      </main>
      {chat && (
        <Chat
          state={state}
          busy={busy}
          sync={sync}
          onOpen={inspect}
          onClose={closeChat}
        />
      )}
      <Sheet
        open={open}
        state={state}
        busy={busy}
        error={error}
        sync={sync}
        onError={setError}
        onClose={() => {
          setOpen(undefined);
          setError("");
        }}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
