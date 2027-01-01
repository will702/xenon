import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle,
  EyeSlash,
  LockKey,
  Pause,
  Play,
  ShieldCheck,
  Sparkle,
  UploadSimple,
} from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import { cleanCopy } from "./lib.ts";
import { Seal } from "./seal.tsx";
import { prefersReducedMotion } from "./motion.ts";

const STEPS = [
  {
    id: "dedupe",
    title: "Drop your scan",
    summary: "One click merges 24 noisy alerts into 6 clean issues.",
    verb: "Click Import",
  },
  {
    id: "mask",
    title: "AI ranks blindly",
    summary: "Real file names stay hidden behind aliases while AI ranks risk.",
    verb: "Click Analyze",
  },
  {
    id: "gate",
    title: "You click Approve",
    summary: "Bots hit a red lock; only your click opens ticket TK-1.",
    verb: "Click Approve",
  },
  {
    id: "seal",
    title: "Confirm & seal",
    summary: "A follow-up scan checks the fix, then locks a tamper-proof seal.",
    verb: "Click Confirm",
  },
] as const;

const SEAL_HASHES = [
  "e2e3333ae6f49dd5fde57e0338ce5645aad4260f89d9aeea1201f9d2795d27df",
  "5abef4b882c1d903a4f7e12098ab3456cd7890ef1234567890abcdef5c7124",
  "bbfc085f1029384756abcdef1234567890fedcba0987654321abcdefbd89ec",
];

/**
 * Interactive miniature Xenon workspace walkthrough driven by scroll position,
 * clicks, or auto-play, featuring an animated virtual mouse cursor that glides
 * between mini controls and visibly clicks each action without inline styles.
 * Preserves `tests/live.ts` geometry & reduced-motion contracts on `#process` / `.story` / `.story-seal`.
 */
export function WorkflowStage({
  state,
  headHash,
}: {
  state: View;
  headHash?: string;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const cursorArrowRef = useRef<HTMLDivElement>(null);
  const cursorRippleRef = useRef<HTMLSpanElement>(null);
  const [activeStep, setActiveStep] = useState(0);
  const [autoPlay, setAutoPlay] = useState(() => !prefersReducedMotion());
  const pinnedScrollY = useRef<number | null>(null);

  const sampleFinding = state.findings[0];
  const sampleTitle = cleanCopy(
    sampleFinding?.title ?? "Customer data appears in payment logs",
  );
  const samplePath =
    (sampleFinding?.path ?? "checkout/payment.ts") +
    ":" +
    (sampleFinding?.line ?? 81);
  const sampleId = sampleFinding?.id ?? "XE-101";
  const sampleRule = sampleFinding?.rule ?? "LOG-01";
  const groupedCount = Math.max(1, state.findings.length);
  const sealedHash = headHash ?? SEAL_HASHES[0];

  // Scroll-scrubbed virtual mouse progression along #process sticky runway
  useEffect(() => {
    const el = sectionRef.current;
    if (!el || prefersReducedMotion()) return;
    let raf = 0;

    const update = () => {
      raf = 0;
      if (pinnedScrollY.current !== null) {
        if (Math.abs(window.scrollY - pinnedScrollY.current) < 90) return;
        pinnedScrollY.current = null;
      }
      const rect = el.getBoundingClientRect();
      const span = Math.max(1, el.offsetHeight - window.innerHeight);
      if (rect.top > 120 || rect.bottom < window.innerHeight - 80) return;
      const progress = Math.min(0.999, Math.max(0, -rect.top / span));
      const idx = Math.min(3, Math.floor(progress * 4));
      setActiveStep((prev) => (prev === idx ? prev : idx));
    };

    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // Optional gentle auto-advance loop
  useEffect(() => {
    if (!autoPlay || prefersReducedMotion()) return;
    const id = window.setInterval(() => {
      setActiveStep((prev) => (prev + 1) % STEPS.length);
    }, 4600);
    return () => window.clearInterval(id);
  }, [autoPlay]);

  // Glide -> click pulse & ripple WAAPI choreography whenever activeStep changes
  useEffect(() => {
    if (prefersReducedMotion()) return;

    const body = bodyRef.current;
    if (body && typeof body.animate === "function") {
      body.animate(
        [
          { opacity: 0.45, transform: "translateY(8px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }

    const arrow = cursorArrowRef.current;
    if (arrow && typeof arrow.animate === "function") {
      arrow.animate(
        [
          { transform: "scale(1)" },
          { transform: "scale(1)", offset: 0.62 },
          { transform: "scale(0.82)", offset: 0.78 },
          { transform: "scale(1)" },
        ],
        { duration: 760, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }

    const ripple = cursorRippleRef.current;
    if (ripple && typeof ripple.animate === "function") {
      ripple.animate(
        [
          { transform: "translate(-50%, -50%) scale(0.2)", opacity: 0 },
          {
            transform: "translate(-50%, -50%) scale(0.2)",
            opacity: 0,
            offset: 0.64,
          },
          {
            transform: "translate(-50%, -50%) scale(0.45)",
            opacity: 0.9,
            offset: 0.68,
          },
          { transform: "translate(-50%, -50%) scale(2.4)", opacity: 0 },
        ],
        { duration: 920, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
  }, [activeStep]);

  const pickStep = (idx: number) => {
    pinnedScrollY.current = window.scrollY;
    setAutoPlay(false);
    setActiveStep(idx);
  };

  const activeNav =
    activeStep <= 1 ? "review" : activeStep === 2 ? "tickets" : "ledger";

  return (
    <section id="process" ref={sectionRef} className="process">
      <div className="story">
        <div className="story-head">
          <div className="story-head-copy">
            <h2>Watch one bug go from noisy scan to sealed fix.</h2>
            <p className="story-sub">
              Scroll slowly to guide the cursor through Xenon, or click any
              step.
            </p>
          </div>
          <div className="story-head-tools">
            <button
              type="button"
              className="xe-play-btn"
              aria-pressed={autoPlay}
              onClick={() => {
                pinnedScrollY.current = autoPlay ? window.scrollY : null;
                setAutoPlay((prev) => !prev);
              }}
            >
              {autoPlay ? (
                <Pause weight="bold" aria-hidden="true" />
              ) : (
                <Play weight="bold" aria-hidden="true" />
              )}
              <span>{autoPlay ? "Pause" : "Auto-play"}</span>
            </button>
            <div className="story-seal" aria-hidden="true">
              <Seal large hash={sealedHash} />
            </div>
          </div>
        </div>

        <div className="xe-story-grid">
          <ol className="xe-timeline-steps" data-step={String(activeStep)}>
            {STEPS.map((step, idx) => {
              const isActive = activeStep === idx;
              const isDone = idx < activeStep;
              return (
                <li
                  key={step.id}
                  data-state={isActive ? "active" : isDone ? "done" : "idle"}
                >
                  <button
                    type="button"
                    aria-current={isActive ? "step" : undefined}
                    onClick={() => pickStep(idx)}
                  >
                    <span className="xe-step-dot" aria-hidden="true" />
                    <span className="xe-step-body">
                      <h3>{step.title}</h3>
                      <p>{step.summary}</p>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>

          {/* Miniature Interactive Xenon App Window + Scroll-Driven Virtual Mouse Cursor */}
          <div
            className="xe-demo-window"
            aria-live="polite"
            data-scene={String(activeStep)}
          >
            {/* Virtual Mouse Cursor gliding between targets */}
            <div
              className="xe-ghost-cursor"
              data-step={String(activeStep)}
              aria-hidden="true"
            >
              <span ref={cursorRippleRef} className="xe-cursor-ripple" />
              <div ref={cursorArrowRef} className="xe-cursor-pointer">
                <svg
                  className="xe-cursor-svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M4.5 3.5L19.5 11.2L12.6 13.4L10.2 20.5L4.5 3.5Z"
                    fill="#F8FAFC"
                    stroke="#060A14"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="xe-cursor-tag">{STEPS[activeStep].verb}</span>
              </div>
            </div>

            {/* Mini App Header Bar */}
            <div className="xe-win-bar">
              <div className="xe-win-brand">
                <span className="xe-win-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <strong>PasarKita</strong>
              </div>

              <div className="xe-win-tabs" aria-hidden="true">
                <span data-active={activeNav === "review" ? "true" : undefined}>
                  Review
                </span>
                <span
                  data-active={activeNav === "tickets" ? "true" : undefined}
                >
                  Tickets
                </span>
                <span data-active={activeNav === "ledger" ? "true" : undefined}>
                  Ledger
                </span>
              </div>

              <button
                type="button"
                className={
                  "xe-win-btn" + (activeStep === 0 ? " xe-btn-hot" : "")
                }
                onClick={() => pickStep(0)}
              >
                <UploadSimple weight="bold" aria-hidden="true" />
                <span>Import SARIF</span>
              </button>
            </div>

            {/* Visual 4-Segment Scroll Progress Rail */}
            <div
              className="xe-win-progress"
              data-step={String(activeStep)}
              aria-hidden="true"
            >
              <span />
              <span />
              <span />
              <span />
            </div>

            {/* Visual-First Interactive Mini App Viewport */}
            <div ref={bodyRef} className="xe-win-body">
              {activeStep === 0 && (
                <div className="xe-mini-screen">
                  <div className="xe-visual-funnel">
                    <div className="xe-mini-donut" aria-hidden="true">
                      <span>{groupedCount}</span>
                    </div>
                    <div className="xe-funnel-bars">
                      <div className="xe-fbar-row">
                        <span>Semgrep + CodeQL alerts</span>
                        <div className="xe-fbar-track">
                          <i className="bar-raw" />
                        </div>
                        <b>24</b>
                      </div>
                      <div className="xe-fbar-row">
                        <span>Clean unique hotspots</span>
                        <div className="xe-fbar-track">
                          <i className="bar-clean" />
                        </div>
                        <b>6</b>
                      </div>
                    </div>
                  </div>

                  <div className="xe-mini-rows">
                    <div className="xe-mini-row hot">
                      <span className="xe-dot-bar crit" />
                      <span className="xe-mrow-title">{sampleTitle}</span>
                      <code>8x -&gt; 1</code>
                    </div>
                    <div className="xe-mini-row">
                      <span className="xe-dot-bar warn" />
                      <span className="xe-mrow-title">
                        Dependency update overdue
                      </span>
                      <code>6x -&gt; 1</code>
                    </div>
                    <div className="xe-mini-row">
                      <span className="xe-dot-bar warn" />
                      <span className="xe-mrow-title">
                        Order data lacks retention
                      </span>
                      <code>4x -&gt; 1</code>
                    </div>
                  </div>
                </div>
              )}

              {activeStep === 1 && (
                <div className="xe-mini-screen">
                  <div className="xe-win-toolbar">
                    <span className="xe-tool-pill">
                      <EyeSlash weight="bold" aria-hidden="true" />
                      <span>Paths aliased locally</span>
                    </span>
                    <button
                      type="button"
                      className="xe-win-cta xe-btn-hot"
                      onClick={() => pickStep(1)}
                    >
                      <Sparkle weight="fill" aria-hidden="true" />
                      <span>Run analysis</span>
                    </button>
                  </div>

                  <div className="xe-mask-visual">
                    <div className="xe-mask-box local">
                      <span className="xe-box-cap">Stays on your server</span>
                      <code className="xe-blur-path">{samplePath}</code>
                    </div>
                    <div className="xe-mask-arrow" aria-hidden="true">
                      <span />
                    </div>
                    <div className="xe-mask-box ai">
                      <span className="xe-box-cap">AI only sees alias</span>
                      <code>file-01.ts ({sampleId})</code>
                    </div>
                  </div>

                  <div className="xe-rank-chips">
                    <span className="xe-rchip top">
                      <b>#1</b> {sampleTitle}
                    </span>
                    <span className="xe-rchip">
                      <b>#2</b> Overdue package
                    </span>
                    <span className="xe-rchip">
                      <b>#3</b> Retention
                    </span>
                  </div>
                </div>
              )}

              {activeStep === 2 && (
                <div className="xe-mini-screen">
                  <div className="xe-gate-split">
                    <div className="xe-mini-proposal">
                      <div className="xe-prop-head">
                        <span className="level level-error">Critical</span>
                        <code>{sampleId}</code>
                      </div>
                      <strong>{sampleTitle}</strong>
                      <div className="xe-prop-actions">
                        <button
                          type="button"
                          className="xe-win-cta xe-btn-hot"
                          onClick={() => pickStep(2)}
                        >
                          <CheckCircle weight="bold" aria-hidden="true" />
                          <span>Approve</span>
                        </button>
                        <span className="xe-btn-muted">Decline</span>
                      </div>
                    </div>

                    <div className="xe-gate-outcomes">
                      <div className="xe-outcome-card pass">
                        <span className="xe-badge-mint">TK-1 Created</span>
                        <span>Assigned to Backend team</span>
                      </div>
                      <div className="xe-outcome-card block">
                        <LockKey weight="fill" aria-hidden="true" />
                        <div>
                          <b>CLI &amp; MCP blocked</b>
                          <span>Returns HTTP 403</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeStep === 3 && (
                <div className="xe-mini-screen">
                  <div className="xe-verify-mini">
                    <div className="xe-verify-info">
                      <div className="xe-prop-head">
                        <span className="xe-badge-mint">TK-1</span>
                        <span className="xe-cov-badge">
                          <ShieldCheck weight="fill" aria-hidden="true" />
                          <span>Rule {sampleRule} verified</span>
                        </span>
                      </div>
                      <strong>Disappeared in follow-up scan</strong>
                    </div>

                    <button
                      type="button"
                      className="xe-win-cta xe-btn-hot"
                      onClick={() => pickStep(3)}
                    >
                      <span>Confirm fixed</span>
                    </button>
                  </div>

                  <div className="xe-mini-seals">
                    {SEAL_HASHES.map((hash, i) => (
                      <div key={hash} className="xe-seal-chip">
                        <Seal hash={hash} />
                        <div>
                          <strong>
                            {i === 0
                              ? "Imported"
                              : i === 1
                                ? "TK-1 Open"
                                : "Sealed"}
                          </strong>
                          <code>{hash.slice(0, 8)}..</code>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="xe-story-footer">
          <span className="xe-story-foot-note">
            Interactive preview synced to PasarKita sample
          </span>
          <a className="text-button" href="#console/review">
            <span>Open live workspace</span>
            <ArrowRight weight="bold" aria-hidden="true" />
          </a>
        </div>
      </div>
    </section>
  );
}
