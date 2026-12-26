import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  LockKey,
  Pause,
  Play,
  ShieldCheck,
  ShieldWarning,
} from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import { cleanCopy } from "./lib.ts";
import { Seal } from "./seal.tsx";
import { prefersReducedMotion } from "./motion.ts";

const STEPS = [
  {
    id: "dedupe",
    title: "Clean scanner noise",
    summary:
      "Merge 24 repeated alerts into 6 unique hotspots and strip secrets on import.",
  },
  {
    id: "mask",
    title: "Mask paths before AI",
    summary:
      "Replace real file paths with aliases so any model ranks risk blind to your repo.",
  },
  {
    id: "gate",
    title: "Human approves the ticket",
    summary:
      "CLI and MCP tools hit HTTP 403; only an engineer in the web console mints a ticket.",
  },
  {
    id: "seal",
    title: "Verify fix and seal log",
    summary:
      "Confirm the next scan actually checked the rule, then chain every act in SHA-256.",
  },
] as const;

const SEAL_HASHES = [
  "e2e3333ae6f49dd5fde57e0338ce5645aad4260f89d9aeea1201f9d2795d27df",
  "5abef4b882c1d903a4f7e12098ab3456cd7890ef1234567890abcdef5c7124",
  "bbfc085f1029384756abcdef1234567890fedcba0987654321abcdefbd89ec",
];

/**
 * Interactive, concrete step-by-step animated timeline walking through a single real finding
 * (`XE-101` in `checkout/payment.ts:81`) so both developers and non-specialists immediately
 * understand how Xenon dedupes, masks, enforces human gating, and seals the release trail.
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
  const stageRef = useRef<HTMLDivElement>(null);
  const [activeStep, setActiveStep] = useState(0);
  const [autoPlay, setAutoPlay] = useState(() => !prefersReducedMotion());
  const userPinned = useRef(false);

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
  const rawCount = Math.max(
    8,
    state.findings.reduce((n, f) => n + f.refs.length, 0),
  );
  const groupedCount = Math.max(1, state.findings.length);
  const sealedHash = headHash ?? SEAL_HASHES[0];

  // Scrub active step with scroll progress through the sticky runway unless pinned/paused
  useEffect(() => {
    const el = sectionRef.current;
    if (!el || prefersReducedMotion()) return;
    let raf = 0;

    const update = () => {
      raf = 0;
      if (userPinned.current) return;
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

  // Optional gentle auto-advance timer when Auto-play is active
  useEffect(() => {
    if (!autoPlay || prefersReducedMotion()) return;
    const id = window.setInterval(() => {
      setActiveStep((prev) => (prev + 1) % STEPS.length);
    }, 4800);
    return () => window.clearInterval(id);
  }, [autoPlay]);

  // Smooth WAAPI cross-lift on scene change (zero inline styles)
  useEffect(() => {
    const node = stageRef.current;
    if (!node || prefersReducedMotion() || typeof node.animate !== "function") {
      return;
    }
    node.animate(
      [
        { opacity: 0.35, transform: "translateY(10px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }, [activeStep]);

  const pickStep = (idx: number) => {
    userPinned.current = true;
    setAutoPlay(false);
    setActiveStep(idx);
  };

  return (
    <section id="process" ref={sectionRef} className="process">
      <div className="story">
        <div className="story-head">
          <div className="story-head-copy">
            <h2>The agent proposes. A person decides.</h2>
            <p className="story-sub">
              Follow one bug from raw alert to tamper-evident receipt.
            </p>
          </div>
          <div className="story-head-tools">
            <button
              type="button"
              className="xe-play-btn"
              aria-pressed={autoPlay}
              onClick={() => {
                userPinned.current = !autoPlay;
                setAutoPlay((prev) => !prev);
              }}
            >
              {autoPlay ? (
                <Pause weight="bold" aria-hidden="true" />
              ) : (
                <Play weight="bold" aria-hidden="true" />
              )}
              <span>{autoPlay ? "Pause loop" : "Auto-play"}</span>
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

          <div
            ref={stageRef}
            className="xe-story-stage"
            aria-live="polite"
            data-scene={String(activeStep)}
          >
            {activeStep === 0 && (
              <div className="xe-scene xe-scene-dedupe">
                <div className="xe-scene-caption">
                  <span className="xe-scene-tag">Live noise collapse</span>
                  <span>
                    {rawCount} raw alerts -&gt; {groupedCount} grouped -&gt; 3 max
                  </span>
                </div>

                <div className="xe-raw-stream">
                  <div className="xe-raw-card xe-flow-a">
                    <code>Semgrep / LOG-01</code>
                    <span>{samplePath}</span>
                  </div>
                  <div className="xe-raw-card xe-flow-b">
                    <code>CodeQL / js/log-secret</code>
                    <span>{samplePath}</span>
                  </div>
                  <div className="xe-raw-card xe-flow-c">
                    <code>Secret scrub</code>
                    <span className="xe-redact-pill">
                      token=sk_live_98xK..
                    </span>
                  </div>
                </div>

                <div className="xe-funnel-beam" aria-hidden="true">
                  <span />
                </div>

                <div className="xe-clean-hotspot">
                  <div className="xe-clean-top">
                    <span className="level level-error">Critical</span>
                    <code>
                      {sampleId} / {sampleRule}
                    </code>
                    <strong className="xe-clean-ratio">
                      {sampleFinding?.refs.length ?? 8} alerts -&gt; 1 hotspot
                    </strong>
                  </div>
                  <strong>{sampleTitle}</strong>
                  <code>{samplePath}</code>
                </div>
              </div>
            )}

            {activeStep === 1 && (
              <div className="xe-scene xe-scene-mask">
                <div className="xe-scene-caption">
                  <span className="xe-scene-tag">Metadata-only AI boundary</span>
                  <span>Read-only / zero repo source sent</span>
                </div>

                <div className="xe-mask-bridge">
                  <div className="xe-bridge-node">
                    <span className="xe-bridge-label">Your server</span>
                    <code className="xe-bridge-real">{samplePath}</code>
                  </div>

                  <div className="xe-bridge-prism" aria-hidden="true">
                    <span className="xe-bridge-pulse" />
                    <span>Mask</span>
                  </div>

                  <div className="xe-bridge-node xe-bridge-masked">
                    <span className="xe-bridge-label">Model receives</span>
                    <code className="xe-bridge-alias">
                      path-1/file-1.ts ({sampleId})
                    </code>
                  </div>
                </div>

                <div className="xe-scene-trace">
                  <div className="xe-scene-step xe-st-1">
                    <code>inventory()</code>
                    <span>6 masked groups / max 3 proposals</span>
                  </div>
                  <div className="xe-scene-step xe-st-2">
                    <code>evidence([&quot;{sampleId}&quot;])</code>
                    <span>Checks 8 conflicting refs</span>
                  </div>
                  <div className="xe-scene-step xe-st-3">
                    <code>propose(&quot;{sampleId}&quot;)</code>
                    <span>Draft ready for engineer review</span>
                  </div>
                </div>
              </div>
            )}

            {activeStep === 2 && (
              <div className="xe-scene xe-scene-gate">
                <div className="xe-scene-caption">
                  <span className="xe-scene-tag">Human authority boundary</span>
                  <span>Machine proposals never auto-open tickets</span>
                </div>

                <div className="xe-gate-lanes">
                  <div className="xe-gate-lane blocked">
                    <div className="xe-lane-actor">
                      <ShieldWarning weight="fill" aria-hidden="true" />
                      <span>CLI / MCP agent</span>
                    </div>
                    <div className="xe-lane-track" aria-hidden="true">
                      <span className="xe-lane-dot" />
                    </div>
                    <code className="xe-lane-result bad">HTTP 403 Blocked</code>
                  </div>

                  <div className="xe-gate-lane allowed">
                    <div className="xe-lane-actor">
                      <LockKey weight="fill" aria-hidden="true" />
                      <span>Human engineer</span>
                    </div>
                    <div className="xe-lane-track" aria-hidden="true">
                      <span className="xe-lane-dot" />
                    </div>
                    <code className="xe-lane-result ok">Mint TK-1</code>
                  </div>
                </div>

                <div className="xe-clean-hotspot">
                  <div className="xe-clean-top">
                    <span className="xe-ticket-chip">TK-1</span>
                    <span className="level level-error">Open</span>
                    <code>Owner: Backend</code>
                  </div>
                  <strong>{sampleTitle}</strong>
                  <span className="xe-gate-check">
                    Check: Strip payment tokens from logger and re-scan {sampleRule}
                  </span>
                </div>
              </div>
            )}

            {activeStep === 3 && (
              <div className="xe-scene xe-scene-seal">
                <div className="xe-scene-caption">
                  <span className="xe-scene-tag">Coverage + SHA-256 chain</span>
                  <span>External checkpoints + offline proof</span>
                </div>

                <div className="xe-coverage-card">
                  <div>
                    <span>Follow-up scan</span>
                    <strong>{sampleId} not seen</strong>
                  </div>
                  <div>
                    <span>Scanner coverage</span>
                    <strong className="ok">Ran {sampleRule} on file</strong>
                  </div>
                  <div>
                    <span>Ticket status</span>
                    <strong>Waits for human sign-off</strong>
                  </div>
                </div>

                <div className="xe-seal-strip">
                  {SEAL_HASHES.map((hash, i) => (
                    <div key={hash} className="xe-seal-node">
                      <Seal hash={hash} />
                      <div>
                        <strong>
                          {i === 0
                            ? "Imported"
                            : i === 1
                              ? "Approved TK-1"
                              : "Confirmed fixed"}
                        </strong>
                        <code>{hash.slice(0, 10)}..</code>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="xe-stage-foot">
              <span className="xe-stage-foot-note">
                <ShieldCheck weight="bold" aria-hidden="true" />
                <span>Every transition above runs live on PasarKita.</span>
              </span>
              <a className="text-button" href="#console/review">
                <span>Try it in workspace</span>
                <ArrowRight weight="bold" aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
