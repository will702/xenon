import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, UploadSimple } from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import type { Finding } from "../../../packages/reports/index.ts";
import { session } from "../../../packages/agent/tools.ts";
import { seal, type Entry } from "../../../packages/shared/seal.ts";
import { cleanCopy, place, plural, short, type Ledger } from "./lib.ts";
import { Level, Wordmark } from "./parts.tsx";
import { Seal } from "./seal.tsx";
import { XenonHeroOrb } from "./orb.tsx";
import { useOpticalReveals } from "./scroll.ts";
import { pulseControl, recoilElement, runViewTransition } from "./motion.ts";

const CollimatorStage = lazy(() =>
  import("./collimator.tsx").catch(() => ({
    default: () => <div className="xe-collimator-fallback" aria-hidden="true" />,
  })),
);

const DEMO_SEALS = [
  "e2e3333ae6f49dd5fde57e0338ce5645aad4260f89d9aeea1201f9d2795d27df",
  "5abef4b882c1d903a4f7e12098ab3456cd7890ef1234567890abcdef5c7124",
  "bbfc085f1029384756abcdef1234567890fedcba0987654321abcdefbd89ec",
];

export function Landing({
  state,
  ledger,
  busy = false,
  onOpenImport,
}: {
  state: View;
  ledger?: Ledger;
  busy?: boolean;
  onOpenImport: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [surfaceTab, setSurfaceTab] = useState<"cli" | "mcp">("cli");

  useOpticalReveals(rootRef);

  const head = ledger?.entries.findLast((e) => e.hash);
  const finding = state.findings[0];
  const totalRefs = state.findings.reduce((n, f) => n + f.refs.length, 0);

  return (
    <div ref={rootRef} className="landing">
      <Suspense
        fallback={<div className="xe-collimator-fallback" aria-hidden="true" />}
      >
        <CollimatorStage busy={busy} />
      </Suspense>

      <div className="xe-header-wrap">
        <header className="bar xe-landing-bar">
          <div className="bar-brand">
            <a href="#product" aria-label="Xenon home">
              <Wordmark />
            </a>
          </div>

          <nav aria-label="Page">
            <a href="#workflow">Workflow</a>
            <a href="#capabilities">Capabilities</a>
            <a href="#privacy">Privacy</a>
            <a href="#verify">Verify</a>
            <a href="#limits">Limits</a>
          </nav>

          <div className="bar-actions">
            <a className="xe-nav-utility" href="#console/connect">
              CLI &amp; MCP
            </a>
            <a className="button primary xe-bar-btn" href="#console/review">
              <span>Open workspace</span>
              <ArrowRight weight="bold" aria-hidden="true" />
            </a>
          </div>
        </header>
      </div>

      <main className="xe-landing-main">
        {/* Section 1: Pure Centered Plasma Hero */}
        <section id="product" className="hero">
          <div className="xe-hero-backdrop" aria-hidden="true">
            <XenonHeroOrb />
          </div>

          <div className="xe-hero-center">
            <h1 className="xe-display-h1">
              Every security decision,{" "}
              <span className="xe-hero-italic xe-ice-gradient">sealed.</span>
            </h1>

            <p className="xe-hero-lead">
              Xenon condenses noisy SARIF scans without exposing your file paths
              to AI, leaves every ticket to a human engineer, and seals every
              step in a verifiable cryptographic log.
            </p>

            <div className="xe-hero-ctas">
              <a className="button primary xe-pill-cta" href="#console/review">
                <span>Open workspace</span>
                <ArrowRight weight="bold" aria-hidden="true" />
              </a>
              <button
                type="button"
                className="button xe-glass-cta"
                onClick={onOpenImport}
              >
                <UploadSimple weight="bold" aria-hidden="true" />
                <span>Import SARIF</span>
              </button>
            </div>

            <a className="xe-hero-seal-line" href="#verify">
              {head?.hash ? (
                <>
                  <Seal hash={head.hash} />
                  <span>Workspace seal, entry {head.version}</span>
                  <code title={head.hash}>{short(head.hash)}</code>
                </>
              ) : (
                <code>sealing workspace...</code>
              )}
            </a>
          </div>
        </section>

        {/* Section 2: 3-Line Staggered Scroll-Blooming Editorial Statement */}
        <section className="xe-manifesto" data-reveal="pending">
          <p className="xe-manifesto-text">
            <span className="xe-m-line m-1">Scattered scanner noise enters.</span>
            <span className="xe-m-line m-2 xe-ice-gradient">
              Verified release proof comes out.
            </span>
            <span className="xe-m-line m-3">Humans keep the release key.</span>
          </p>
        </section>

        {/* Section 3: Sticky 3D Smoked-Glass Card Stack (Zero Eyebrows, 4 Distinct Interiors) */}
        <section id="workflow" className="xe-stack-section">
          <div className="xe-section-head xe-scroll-reveal" data-reveal="pending">
            <h2>The agent proposes. A person decides.</h2>
            <p>
              Four stages of release security review that lock verifiable proof
              before any ticket opens.
            </p>
          </div>

          <div className="xe-stack-theater">
            {/* Sticky Card 1: Funnel + Live Hotspots */}
            <article className="xe-stack-card xe-stack-1">
              <div className="xe-stack-copy">
                <h3>
                  Collapse {totalRefs} noisy alerts into {state.findings.length}{" "}
                  exact hotspots.
                </h3>
                <p>
                  Validates up to 200 SARIF 2.1.0 results across eight scanner
                  runs, strips secret patterns, and fingerprints duplicates by
                  tool, rule, path, and line hash.
                </p>
                <a className="text-button" href="#console/review">
                  <span>Inspect PasarKita findings</span>
                  <ArrowUpRight weight="bold" aria-hidden="true" />
                </a>
              </div>
              <div className="xe-stack-visual">
                <div className="xe-funnel-visual">
                  <div className="xe-funnel-row">
                    <span>Raw SARIF</span>
                    <div className="xe-funnel-track">
                      <div className="xe-funnel-fill full" />
                    </div>
                    <strong>{totalRefs}</strong>
                  </div>
                  <div className="xe-funnel-row">
                    <span>Grouped</span>
                    <div className="xe-funnel-track">
                      <div className="xe-funnel-fill mid" />
                    </div>
                    <strong>{state.findings.length}</strong>
                  </div>
                  <div className="xe-funnel-row">
                    <span>Review cap</span>
                    <div className="xe-funnel-track">
                      <div className="xe-funnel-fill sharp" />
                    </div>
                    <strong>3 max</strong>
                  </div>
                </div>
                <ul className="xe-preview-list">
                  {state.findings.slice(0, 3).map((f) => (
                    <li key={f.key} className="xe-preview-item">
                      <Level level={f.level} />
                      <span className="xe-preview-title">
                        {cleanCopy(f.title)}
                      </span>
                      <span className="xe-preview-count">{f.refs.length}x</span>
                    </li>
                  ))}
                </ul>
              </div>
            </article>

            {/* Sticky Card 2: Reversed Composition (Timeline Left / Copy Right) */}
            <article className="xe-stack-card xe-stack-2 xe-stack-reverse">
              <div className="xe-stack-visual">
                <ol className="xe-mini-trace">
                  <li data-active="true">
                    <span className="xe-trace-fn">
                      <span className="xe-step-num">1</span>
                      <code>project_context()</code>
                    </span>
                    <span>Loads scope and human-only release policy</span>
                  </li>
                  <li data-active="true">
                    <span className="xe-trace-fn">
                      <span className="xe-step-num">2</span>
                      <code>inventory()</code>
                    </span>
                    <span>
                      Indexes {state.findings.length} unique findings
                    </span>
                  </li>
                  <li data-active="true">
                    <span className="xe-trace-fn">
                      <span className="xe-step-num">3</span>
                      <code>evidence(ids)</code>
                    </span>
                    <span>Verifies aliased metadata with zero source paths</span>
                  </li>
                  <li data-active="true">
                    <span className="xe-trace-fn">
                      <span className="xe-step-num">4</span>
                      <code>propose(ids)</code>
                    </span>
                    <span>Queues top verified candidates for human sign-off</span>
                  </li>
                </ol>
              </div>
              <div className="xe-stack-copy">
                <h3>Rank release risks without exposing file paths.</h3>
                <p>
                  Real file paths are aliased before leaving your server and
                  restored only in your browser. Any proposal citing an
                  unverified ID is rejected server-side.
                </p>
                <a className="text-button" href="#privacy">
                  <span>See live redaction payload</span>
                  <ArrowUpRight weight="bold" aria-hidden="true" />
                </a>
              </div>
            </article>

            {/* Sticky Card 3: Sculpted Remediation Ticket Artifact */}
            <article className="xe-stack-card xe-stack-3">
              <div className="xe-stack-copy">
                <h3>Tickets open only from a verified browser session.</h3>
                <p>
                  Reviewers edit owner, remediation steps, and verification
                  criteria before approving or declining. Headless CLI and MCP
                  bearer keys receive HTTP 403 on every approval route.
                </p>
                <a className="text-button" href="#console/tickets">
                  <span>Open ticket board</span>
                  <ArrowUpRight weight="bold" aria-hidden="true" />
                </a>
              </div>
              <div className="xe-stack-visual">
                <div className="xe-metal-pass xe-ticket-artifact">
                  <div className="xe-ticket-artifact-head">
                    <code>TK-1</code>
                    <span>Signed in web session</span>
                  </div>
                  <p className="xe-metal-title">
                    {finding
                      ? cleanCopy(finding.title)
                      : "Verified Remediation Ticket"}
                  </p>
                  <dl className="xe-ticket-artifact-dl">
                    <div>
                      <dt>Owner</dt>
                      <dd>Backend</dd>
                    </div>
                    <div>
                      <dt>Action</dt>
                      <dd>
                        Strip raw customer fields before checkout logger writes.
                      </dd>
                    </div>
                    <div>
                      <dt>Headless API</dt>
                      <dd>HTTP 403 on decide and close endpoints</dd>
                    </div>
                  </dl>
                </div>
              </div>
            </article>

            {/* Sticky Card 4: Full-Width Top Header + Interactive Terminal/MCP Switcher */}
            <article className="xe-stack-card xe-stack-4 xe-stack-wide">
              <div className="xe-card4-head">
                <div>
                  <h3>One workspace across Web, CLI, and MCP.</h3>
                  <p>
                    Trigger scans from CI or query findings from a coding agent
                    against the exact same workspace state.
                  </p>
                </div>
                <div className="xe-seg-group" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={surfaceTab === "cli"}
                    className={
                      "xe-seg-btn" + (surfaceTab === "cli" ? " active" : "")
                    }
                    onClick={() => runViewTransition(() => setSurfaceTab("cli"))}
                  >
                    Command line
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={surfaceTab === "mcp"}
                    className={
                      "xe-seg-btn" + (surfaceTab === "mcp" ? " active" : "")
                    }
                    onClick={() => runViewTransition(() => setSurfaceTab("mcp"))}
                  >
                    MCP client
                  </button>
                </div>
              </div>
              <div className="xe-mini-terminal">
                <pre>
                  {surfaceTab === "cli"
                    ? "node apps/cli/main.ts login\nnode apps/cli/main.ts scan --import\nnode apps/cli/main.ts analyze\nnode apps/cli/main.ts compare fixtures/before.json fixtures/after.json"
                    : '{\n  "mcpServers": {\n    "xenon": {\n      "command": "node",\n      "args": ["/absolute/path/apps/mcp/main.ts"]\n    }\n  }\n}'}
                </pre>
              </div>
            </article>
          </div>
        </section>

        {/* Section 4: Asymmetric Smoked-Glass Bento Grid (Visual-First Interiors, Zero Pill Soup) */}
        <section
          id="capabilities"
          className="xe-bento-section xe-scroll-reveal"
          data-reveal="pending"
        >
          <div className="xe-section-head">
            <h2>Built for release-day signal, not dashboard theater.</h2>
            <p>
              Strict validation, verifiable SARIF pointers, and hard boundaries
              between machine analysis and human ownership.
            </p>
          </div>

          <div className="xe-bento-grid">
            <article className="xe-bento-card xe-bento-wide xe-bento-cobalt">
              <div className="xe-bento-artifact">
                <span className="xe-bento-metric">8 runs / 200 results</span>
                <code className="xe-bento-formula">
                  key = sha256(tool, rule, uri, line)
                </code>
              </div>
              <div>
                <h3>Deterministic SARIF 2.1.0 fingerprinting</h3>
                <p>
                  Groups repeated scanner alerts across runs and raises an
                  explicit conflict flag whenever two scanners disagree on
                  severity or line numbers.
                </p>
              </div>
            </article>

            <article className="xe-bento-card xe-bento-compact xe-bento-deep">
              <div className="xe-redact-demo" aria-hidden="true">
                <s>checkout/payment.ts</s>
                <span>-&gt;</span>
                <code>path-1/file-1.ts</code>
              </div>
              <div>
                <h3>Metadata-only privacy vault</h3>
                <p>
                  File paths are aliased before any model call. Raw logs and
                  secret patterns stay inside your runtime boundary.
                </p>
              </div>
            </article>

            <article className="xe-bento-card xe-bento-compact xe-bento-emerald">
              <div className="xe-float-ticket">
                <div className="xe-float-top">
                  <code>TK-1</code>
                  <span>Awaiting source check</span>
                </div>
                <strong>Confirm fixed after verifying follow-up scan</strong>
              </div>
              <div>
                <h3>Disappearing alerts never auto-close</h3>
                <p>
                  A scan can cover less code than the last one. Tickets stay
                  open until an engineer verifies the fix.
                </p>
              </div>
            </article>

            <article className="xe-bento-card xe-bento-wide xe-bento-accent">
              <div className="xe-seal-trio" aria-hidden="true">
                {DEMO_SEALS.map((h, i) => (
                  <div key={h} className="xe-seal-node">
                    <Seal hash={h} />
                    <code>
                      e{i} {h.slice(0, 6)}..{h.slice(-4)}
                    </code>
                  </div>
                ))}
              </div>
              <div>
                <h3>Browser-verifiable SHA-256 receipts</h3>
                <p>
                  Every import, triage run, approval, decline, and confirmation
                  is chained with the entry before it and verified locally via
                  WebCrypto.
                </p>
              </div>
            </article>
          </div>
        </section>

        {/* Section 5: Dual-Lens Smoked-Glass Path-Masking Enclave (#privacy) */}
        {finding && <Privacy state={state} finding={finding} />}

        {/* Section 6: Interactive Cryptographic Hash-Chain Bench (#verify) */}
        <Tamper />

        {/* Section 7: Smoked-Glass Limits & Closing Launch Banner */}
        <section
          id="limits"
          className="limits xe-scroll-reveal"
          data-reveal="pending"
        >
          <div className="xe-section-head">
            <h2>What Xenon cannot promise</h2>
            <p>
              Real engineering boundaries stated clearly next to every guarantee.
            </p>
          </div>
          <dl>
            <div>
              <dt>The log is not a blockchain.</dt>
              <dd>
                It is a hash chain on one server.{" "}
                {ledger?.publishes
                  ? "For workspaces in an account, signed checkpoints are published outside it, so rebuilding anything up to the last one would show. Entries after that, and guest workspaces, rely on a receipt you save."
                  : "Edits show, but whoever runs the server could rebuild the entire log. A receipt you save exposes a rewrite of anything up to that point."}
              </dd>
            </div>
            <div>
              <dt>Cleaning can miss things.</dt>
              <dd>
                Secrets, emails and paths are found by pattern, in reports and
                in what you type, and an unusual one can slip through. Titles
                and rule names do reach the model provider when one is
                connected, so import cleaned reports.
              </dd>
            </div>
            <div>
              <dt>A missing finding is not a fixed one.</dt>
              <dd>
                A scan can cover less than the last one did. Xenon calls a
                finding likely fixed only when the new scan says it ran that
                rule on that file, and many scanners do not say. It never closes
                a ticket because a result disappeared.
              </dd>
            </div>
            <div>
              <dt>
                {state.accounts
                  ? "Guest workspaces are temporary."
                  : "Workspaces are temporary."}
              </dt>
              <dd>
                {state.accounts
                  ? "Without a passkey, a cookie in this browser is the only way in, and it expires after 30 days. A passkey keeps the workspace and its log. Xenon stores no email, so if you lose every passkey, nobody can let you back in."
                  : "There are no accounts. A cookie in this browser is the only way into your workspace, and it expires after 30 days."}
              </dd>
            </div>
            {state.accounts && (
              <div>
                <dt>A container is not a virtual machine.</dt>
                <dd>
                  A runner keeps untrusted code in a container without network
                  or credentials. It still shares a kernel with the system that
                  runs Docker, so a kernel flaw could let code out. Use a
                  separate machine for code you do not trust at all.
                </dd>
              </div>
            )}
            {state.accounts && (
              <div>
                <dt>A test-verified fix can still be wrong.</dt>
                <dd>
                  Xenon runs the tests and the scanner itself, but the same
                  model writes the fix and its new test. Read the pull request
                  before you merge it. Merged does not mean deployed, and a
                  site's own word is the only sign of which version it runs.
                </dd>
              </div>
            )}
            {state.accounts && (
              <div>
                <dt>Some infrastructure changes cannot be undone.</dt>
                <dd>
                  Xenon marks what a plan deletes or replaces before you approve
                  it, and going back is another plan that you approve. It cannot
                  bring back the data something held. A plan shows what
                  Terraform reports; a provider can do more than it says.
                </dd>
              </div>
            )}
          </dl>
        </section>

        <section className="closing xe-portal-reveal" data-reveal="pending">
          <div className="xe-cta-banner">
            <div>
              <h2>A sample report is already open.</h2>
              <p>
                PasarKita is a synthetic online shop with{" "}
                {plural(state.findings.length, "finding")} distilled from{" "}
                {totalRefs} raw SARIF entries. No account needed.
              </p>
            </div>
            <a className="button primary xe-pill-cta" href="#console/review">
              <span>Open workspace</span>
              <ArrowRight weight="bold" aria-hidden="true" />
            </a>
          </div>
        </section>
      </main>

      <footer className="xe-footer">
        <div className="xe-sitemap-grid">
          <div className="xe-sitemap-col">
            <Wordmark />
            <p className="xe-sitemap-desc">
              Release security triage with masked file paths, human ticket
              authority, and a cryptographic audit chain.
            </p>
          </div>
          <div className="xe-sitemap-col">
            <span className="xe-sitemap-head">Product</span>
            <a href="#workflow">Workflow</a>
            <a href="#capabilities">Capabilities</a>
            <a href="#privacy">Privacy proof</a>
            <a href="#verify">Tamper bench</a>
          </div>
          <div className="xe-sitemap-col">
            <span className="xe-sitemap-head">Workspace</span>
            <a href="#console/review">Review &amp; findings</a>
            <a href="#console/tickets">Tickets board</a>
            <a href="#console/compare">Compare releases</a>
            <a href="#console/ledger">Sealed ledger</a>
          </div>
          <div className="xe-sitemap-col">
            <span className="xe-sitemap-head">Integrations</span>
            <a href="#console/connect">Command line and MCP</a>
            <a href="#console/ledger">Verify receipt</a>
            <button type="button" onClick={onOpenImport}>
              Import SARIF 2.1.0
            </button>
          </div>
        </div>

        <div className="xe-monument xe-scroll-reveal" aria-hidden="true">
          <span className="xe-monument-char">X</span>
          <span className="xe-monument-char">E</span>
          <span className="xe-monument-char xe-char-lift">N</span>
          <span className="xe-monument-char">O</span>
          <span className="xe-monument-char">N</span>
        </div>

        <div className="xe-footer-bar">
          <span>Xenon Release Security Review</span>
          <a href="#console/connect">Command line and MCP</a>
        </div>
      </footer>
    </div>
  );
}

function Privacy({ state, finding }: { state: View; finding: Finding }) {
  const payload = useMemo(() => {
    const s = session({ findings: state.findings, demo: state.demo });
    s.call("inventory", {});
    const out = s.call("evidence", { ids: [finding.id] }) as {
      sources?: object[];
    };
    return out.sources?.[0];
  }, [state, finding]);

  return (
    <section
      id="privacy"
      className="privacy xe-scroll-reveal"
      data-reveal="pending"
    >
      <div className="you">
        <h2>What you see</h2>
        <Level level={finding.level} />
        <p className="privacy-title">{cleanCopy(finding.title)}</p>
        <dl>
          <div>
            <dt>File</dt>
            <dd>
              <code>{place(finding)}</code>
            </dd>
          </div>
          <div>
            <dt>Rule</dt>
            <dd>
              <code>{finding.rule}</code>
            </dd>
          </div>
          <div>
            <dt>In the report</dt>
            <dd>
              <code>{finding.refs.join(" ")}</code>
            </dd>
          </div>
        </dl>
      </div>
      <div className="model">
        <h2>What the model sees</h2>
        <dl className="payload">
          {Object.entries(payload ?? {}).map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd className={key === "path" ? "masked" : undefined}>
                {key === "path" ? (
                  <>
                    <s aria-hidden="true">
                      {"\u00a0".repeat(finding.path.length)}
                    </s>
                    {String(value)}
                  </>
                ) : (
                  JSON.stringify(value)
                )}
              </dd>
            </div>
          ))}
        </dl>
        <p>
          This is the exact record the agent gets when it opens this finding.
          Paths you type into a goal or a question are masked too, and real ones
          are put back only when the answer reaches you.{" "}
          {state.engine.source === "rules"
            ? "No model is connected, so nothing is sent at all."
            : state.engine.blocked
              ? "The chosen model cannot run now, so nothing is sent."
              : "It goes to " + state.engine.name + "."}
        </p>
        {state.accounts && (
          <p>
            Work on code is separate. A runner does it on your own machine, and
            a coding agent sees a repository only if you allow that repository
            there. To fix a finding, the model provider you choose on that
            machine sees the code too. This server gets file names and the
            model's written summary, not the files or the test output. Longer
            quotes of code are cut out of that summary; a short one can remain.
            For a change of infrastructure, this server gets the plan you
            approve: names, and values that Terraform does not mark as
            sensitive. It never gets a cloud token or what Terraform printed.
          </p>
        )}
      </div>
    </section>
  );
}

const sample = [
  "Report imported, 6 findings",
  "XE-101 approved as TK-1, owner Backend",
  "XE-103 declined, owner Data",
  "TK-1 confirmed fixed",
];

async function build(events: string[]) {
  const out: Entry[] = [];
  for (const [version, event] of events.entries()) {
    const entry = {
      version,
      event,
      created: "2026-01-0" + (version + 1) + "T09:00:00.000Z",
      prev: out.at(-1)?.hash ?? "0".repeat(64),
      digest: null,
    };
    out.push({ ...entry, hash: await seal(entry) });
  }
  return out;
}

function Tamper() {
  const [events, setEvents] = useState(sample);
  const [original, setOriginal] = useState<Entry[]>();
  const [now, setNow] = useState<Entry[]>();
  const statusRef = useRef<HTMLParagraphElement>(null);
  const prevBroken = useRef(-1);

  useEffect(() => {
    if (globalThis.crypto?.subtle) void build(sample).then(setOriginal);
  }, []);

  useEffect(() => {
    let live = true;
    if (globalThis.crypto?.subtle)
      void build(events).then((next) => live && setNow(next));
    return () => {
      live = false;
    };
  }, [events]);

  const broken =
    now && original ? now.findIndex((e, i) => e.hash !== original[i].hash) : -1;

  useEffect(() => {
    if (broken >= 0 && prevBroken.current < 0) {
      recoilElement(statusRef.current);
    } else if (broken < 0 && prevBroken.current >= 0) {
      pulseControl(statusRef.current);
    }
    prevBroken.current = broken;
  }, [broken]);

  return (
    <section
      id="verify"
      className="tamper xe-portal-reveal"
      data-reveal="pending"
    >
      <div className="tamper-head">
        <h2>Try to change the past.</h2>
        <p>
          Edit any line of this example. Each entry is hashed with the one
          before it, so a single changed letter breaks that seal and every seal
          after it.
        </p>
        <p ref={statusRef} className="tamper-status" role="status">
          {!globalThis.crypto?.subtle ? (
            "This browser only calculates hashes over HTTPS or on localhost, so the example cannot run here."
          ) : broken < 0 ? (
            <span className="ok">All four seals match.</span>
          ) : (
            <>
              <span className="bad">
                Broken from entry {broken + 1}.{" "}
                {plural(
                  4 - broken,
                  "seal no longer matches",
                  "seals no longer match",
                )}
                .
              </span>{" "}
              <button
                type="button"
                className="text-button"
                onClick={() => setEvents(sample)}
              >
                Undo the edit
              </button>
            </>
          )}
        </p>
      </div>
      <ol className="links">
        {events.map((event, i) => {
          const bad = broken >= 0 && i >= broken;
          const hash = now?.[i].hash;
          return (
            <li key={i} className={bad ? "bad" : undefined}>
              {hash ? <Seal hash={hash} /> : <span className="seal" />}
              <label>
                <span>Entry {i + 1}</span>
                <input
                  value={event}
                  maxLength={80}
                  spellCheck={false}
                  onChange={(e) =>
                    setEvents(events.with(i, e.target.value))
                  }
                />
              </label>
              <code>{hash ? short(hash) : ""}</code>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
