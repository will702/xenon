import "./src/zod.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/rethink-sans";
import "@fontsource-variable/rethink-sans/wght-italic.css";
import "@fontsource-variable/manrope";
import {
  ArrowsLeftRight,
  CaretDown,
  ChatCircle,
  FolderSimple,
  PlugsConnected,
  ShieldCheck,
  SquaresFour,
  Ticket,
  UploadSimple,
} from "@phosphor-icons/react";
import type { View } from "../../packages/shared/state.ts";
import type { Finding } from "../../packages/reports/index.ts";
import {
  api,
  loadLedger,
  pages,
  resolveRoute,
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
import "./style.css";

const NAV_LABELS: Record<Page, string> = {
  review: "Review",
  tickets: "Tickets",
  compare: "Compare",
  ledger: "Ledger",
  connect: "Connect",
};

function NavIcon({ page }: { page: Page }) {
  if (page === "review") return <SquaresFour weight="bold" aria-hidden="true" />;
  if (page === "tickets") return <Ticket weight="bold" aria-hidden="true" />;
  if (page === "compare") return <ArrowsLeftRight weight="bold" aria-hidden="true" />;
  if (page === "ledger") return <ShieldCheck weight="bold" aria-hidden="true" />;
  return <PlugsConnected weight="bold" aria-hidden="true" />;
}

function App() {
  const [state, setState] = useState<View>();
  const [ledger, setLedger] = useState<Ledger>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [page, setPage] = useState<Page | undefined>(() => resolveRoute());
  const [open, setOpen] = useState<Open>();
  const [chat, setChat] = useState(false);
  const [secret, setSecret] = useState("");
  const version = useRef<number>(undefined);

  useEffect(() => {
    const change = () => {
      const next = resolveRoute();
      setPage(next);
      setSecret("");
      setError("");
      if (next) scrollTo(0, 0);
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

  if (!state) {
    return (
      <>
        <div className="xe-film-grain" aria-hidden="true" />
        <main className="boot">
          <div className="xe-boot-card">
            <Wordmark />
            <p role="status">{error || "Opening your workspace"}</p>
            {error && (
              <button
                type="button"
                className="button primary"
                onClick={() => sync()}
              >
                Try again
              </button>
            )}
          </div>
        </main>
      </>
    );
  }

  const sheetNode = (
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
  );

  if (!page) {
    return (
      <>
        <div className="xe-scroll-beam" aria-hidden="true" />
        <div className="xe-film-grain" aria-hidden="true" />
        <Landing
          state={state}
          ledger={ledger}
          busy={Boolean(busy)}
          onOpenImport={() => setOpen({ upload: "import" })}
        />
        {sheetNode}
      </>
    );
  }

  const inspect = (finding: Finding) => setOpen({ finding });
  const pending = (state.run?.drafts.length ?? 0) - state.decisions.length;
  const openTickets = state.tickets.filter((t) => !t.done).length;
  const errorCount = state.findings.filter((f) => f.level === "error").length;
  const counts: Partial<Record<Page, number>> = {
    review: pending,
    tickets: openTickets,
  };

  return (
    <>
      <div className="xe-film-grain" aria-hidden="true" />
      <div
        className={"console" + (chat ? " with-chat" : "")}
        data-busy={busy ? "true" : undefined}
      >
        <a
          className="skip"
          href="#main"
          onClick={(e) => {
            e.preventDefault();
            document.getElementById("main")?.focus();
          }}
        >
          Skip to content
        </a>

        {/* Left App Sidebar Rail (Single <nav aria-label="Workspace"> for Playwright parity) */}
        <div className="xe-sidebar">
          <div className="xe-sidebar-top">
            <a href="#product" className="xe-sidebar-brand" aria-label="Xenon home">
              <Wordmark />
            </a>
          </div>

          <nav aria-label="Workspace" className="xe-sidebar-nav">
            {pages.map((p) => {
              const active = p === page;
              return (
                <a
                  key={p}
                  href={"#console/" + p}
                  aria-current={active ? "page" : undefined}
                >
                  <NavIcon page={p} />
                  <span>{NAV_LABELS[p]}</span>
                  {!!counts[p] && <span className="count">{counts[p]}</span>}
                </a>
              );
            })}
          </nav>

          <div className="xe-sidebar-foot">
            <div className="xe-side-card">
              <span className="xe-side-label">Analysis engine</span>
              <strong className="xe-side-val">
                {state.ai
                  ? (state.engine.name ?? "Model connected")
                  : "Local rules"}
              </strong>
              <span className="xe-side-meta">
                {state.history.length} sealed events
              </span>
            </div>
            <a href="#product" className="xe-side-home">
              Product tour
            </a>
          </div>
        </div>

        {/* Right Workspace Shell: Top Utility Bar + Bento Canvas */}
        <div className="xe-workspace-body">
          <header className="bar xe-topbar">
            <div className="xe-topbar-left">
              <button
                type="button"
                className="xe-project-crumb"
                aria-label={
                  state.demo ? `Sample: ${state.project}` : state.project
                }
                title="Switch SARIF report or reload PasarKita sample"
                onClick={() => setOpen({ upload: "import" })}
              >
                <FolderSimple weight="bold" aria-hidden="true" />
                <span className="xe-crumb-name">{state.project}</span>
                {state.demo && <span className="xe-crumb-tag">sample</span>}
                <CaretDown weight="bold" aria-hidden="true" />
              </button>

              <span
                className={
                  "xe-posture-pill " + (errorCount > 0 ? "hold" : "clear")
                }
              >
                {errorCount > 0
                  ? `${errorCount} critical blocker`
                  : "Release clear"}
              </span>
            </div>

            <div className="bar-actions">
              <button
                type="button"
                className="xe-nav-ghost"
                aria-expanded={chat}
                onClick={() => setChat(!chat)}
              >
                <ChatCircle weight="bold" aria-hidden="true" />
                <span>
                  Ask<span className="wide"> the agent</span>
                </span>
              </button>
              <button
                type="button"
                className="button primary xe-bar-btn"
                onClick={() => setOpen({ upload: "import" })}
              >
                <UploadSimple weight="bold" aria-hidden="true" />
                <span>
                  Import<span className="wide"> report</span>
                </span>
              </button>
            </div>
          </header>

          <main id="main" tabIndex={-1} key={page}>
            {error && !open && (
              <div className="alert" role="alert">
                <p>{error}</p>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => sync()}
                >
                  Reload workspace
                </button>
              </div>
            )}
            {page === "review" && (
              <Review
                state={state}
                busy={busy}
                sync={sync}
                onOpen={inspect}
              />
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
        </div>

        {chat && (
          <Chat
            state={state}
            busy={busy}
            sync={sync}
            onOpen={inspect}
            onClose={closeChat}
          />
        )}
        {sheetNode}
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
