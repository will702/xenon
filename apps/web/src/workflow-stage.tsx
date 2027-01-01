import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle,
  EyeSlash,
  LockKey,
  ShieldCheck,
  Sparkle,
  UploadSimple,
} from "@phosphor-icons/react";
import type { View } from "../../../packages/shared/state.ts";
import { cleanCopy } from "./lib.ts";
import { Seal } from "./seal.tsx";
import { prefersReducedMotion } from "./motion.ts";
import {
  createScrubTimeline,
  scrollToOpticalTarget,
  subscribeOptical,
} from "./optical-motion.ts";

const XenonPrismStage3D = lazy(() =>
  import("./xenon-3d-accents.tsx")
    .then((m) => ({ default: m.XenonPrismStage3D }))
    .catch(() => ({ default: () => <></> })),
);

const STEPS = [
  {
    id: "dedupe",
    title: "24 alerts become 1.",
    summary: "Duplicate scanner hits collapse into one real hotspot.",
    verb: "Import SARIF",
  },
  {
    id: "mask",
    title: "Your code stays dark.",
    summary: "Paths turn into blind aliases before AI ranks risk.",
    verb: "Run analysis",
  },
  {
    id: "gate",
    title: "Humans hold the key.",
    summary: "Bots hit HTTP 403. Only your click opens ticket TK-1.",
    verb: "Approve TK-1",
  },
  {
    id: "seal",
    title: "Sealed in math.",
    summary: "Re-scan verifies rule coverage and locks a SHA-256 chain.",
    verb: "Confirm fixed",
  },
] as const;

const SEAL_HASHES = [
  "e2e3333ae6f49dd5fde57e0338ce5645aad4260f89d9aeea1201f9d2795d27df",
  "5abef4b882c1d903a4f7e12098ab3456cd7890ef1234567890abcdef5c7124",
  "bbfc085f1029384756abcdef1234567890fedcba0987654321abcdefbd89ec",
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function plateProgress(scrub: number, index: number): number {
  // Smooth bell envelope across 4 stages (0..1) so plates cross-focus continuously
  const start = index * 0.25 - 0.06;
  const peakStart = index * 0.25 + 0.02;
  const peakEnd = (index + 1) * 0.25 - 0.04;
  const end = (index + 1) * 0.25 + 0.05;

  if (index === 0) {
    if (scrub <= peakEnd) return 0.5;
    if (scrub >= end) return 1;
    return 0.5 + ((scrub - peakEnd) / Math.max(0.001, end - peakEnd)) * 0.5;
  }
  if (index === 3) {
    if (scrub <= start) return 0;
    if (scrub >= peakStart) return 0.5;
    return ((scrub - start) / Math.max(0.001, peakStart - start)) * 0.5;
  }
  if (scrub <= start) return 0;
  if (scrub < peakStart) {
    return ((scrub - start) / Math.max(0.001, peakStart - start)) * 0.5;
  }
  if (scrub <= peakEnd) return 0.5;
  if (scrub < end) {
    return 0.5 + ((scrub - peakEnd) / Math.max(0.001, end - peakEnd)) * 0.5;
  }
  return 1;
}

/**
 * Flagship pinned & continuously scrubbed Xenon optical storytelling stage (#process).
 * Synchronizes a sculptural Three.js 3D prism assembly, 4 continuous WAAPI parallax plates,
 * and a scrubbed virtual optical cursor directly to Lenis scroll momentum.
 * Preserves tests/live.ts sticky 1024x672 and reduced-motion contracts strictly.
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
  const railFillRef = useRef<HTMLSpanElement>(null);
  const winBarFillRef = useRef<HTMLSpanElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const plate0Ref = useRef<HTMLDivElement>(null);
  const plate1Ref = useRef<HTMLDivElement>(null);
  const plate2Ref = useRef<HTMLDivElement>(null);
  const plate3Ref = useRef<HTMLDivElement>(null);
  const chipTopRef = useRef<HTMLDivElement>(null);
  const chipBotRef = useRef<HTMLDivElement>(null);
  const shutterRef = useRef<HTMLDivElement>(null);

  const [activeStep, setActiveStep] = useState(0);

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

  useEffect(() => {
    if (prefersReducedMotion()) return;

    const railScrub = createScrubTimeline(railFillRef.current, [
      { transform: "scaleY(0.08)" },
      { transform: "scaleY(1)" },
    ]);
    const barScrub = createScrubTimeline(winBarFillRef.current, [
      { transform: "scaleX(0.08)" },
      { transform: "scaleX(1)" },
    ]);

    // Continuous 4-waypoint virtual cursor glide with tactile click depression at each target
    const cursorScrub = createScrubTimeline(cursorRef.current, [
      { transform: "translate3d(460px, 16px, 0) scale(1)", offset: 0 },
      { transform: "translate3d(460px, 16px, 0) scale(0.86)", offset: 0.12 },
      { transform: "translate3d(460px, 16px, 0) scale(1)", offset: 0.2 },
      { transform: "translate3d(448px, 78px, 0) scale(1)", offset: 0.34 },
      { transform: "translate3d(448px, 78px, 0) scale(0.86)", offset: 0.4 },
      { transform: "translate3d(448px, 78px, 0) scale(1)", offset: 0.48 },
      { transform: "translate3d(68px, 160px, 0) scale(1)", offset: 0.6 },
      { transform: "translate3d(68px, 160px, 0) scale(0.86)", offset: 0.66 },
      { transform: "translate3d(68px, 160px, 0) scale(1)", offset: 0.74 },
      { transform: "translate3d(444px, 102px, 0) scale(1)", offset: 0.86 },
      { transform: "translate3d(444px, 102px, 0) scale(0.86)", offset: 0.93 },
      { transform: "translate3d(444px, 102px, 0) scale(1)", offset: 1 },
    ]);

    const plateKeyframes: Keyframe[] = [
      {
        opacity: 0,
        transform: "perspective(1100px) translate3d(0, 32px, -40px) scale(0.95)",
      },
      {
        opacity: 1,
        transform: "perspective(1100px) translate3d(0, 0px, 0px) scale(1)",
      },
      {
        opacity: 0,
        transform: "perspective(1100px) translate3d(0, -28px, 24px) scale(1.03)",
      },
    ];

    const plates = [
      createScrubTimeline(plate0Ref.current, plateKeyframes),
      createScrubTimeline(plate1Ref.current, plateKeyframes),
      createScrubTimeline(plate2Ref.current, plateKeyframes),
      createScrubTimeline(plate3Ref.current, plateKeyframes),
    ];

    // Stage 0 internal convergence physics (duplicate chips physically compress inward on scroll)
    const chipTopScrub = createScrubTimeline(chipTopRef.current, [
      { transform: "translate3d(-18px, -10px, 0) scale(0.97)", opacity: 0.5 },
      { transform: "translate3d(0px, 0px, 0) scale(1)", opacity: 1 },
    ]);
    const chipBotScrub = createScrubTimeline(chipBotRef.current, [
      { transform: "translate3d(18px, 10px, 0) scale(0.97)", opacity: 0.5 },
      { transform: "translate3d(0px, 0px, 0) scale(1)", opacity: 1 },
    ]);

    // Stage 1 internal optical redaction wipe shutter (clip-path sweep revealing blind alias)
    const shutterScrub = createScrubTimeline(shutterRef.current, [
      { clipPath: "inset(0 100% 0 0)" },
      { clipPath: "inset(0 0% 0 0)" },
    ]);

    let lastIdx = 0;

    const unsub = subscribeOptical((frame) => {
      const desktop = window.innerWidth >= 1024;
      if (!desktop) return;

      const s = frame.processScrub;
      railScrub.set(s);
      barScrub.set(s);
      cursorScrub.set(s);

      plates.forEach((p, idx) => {
        p.set(plateProgress(s, idx));
      });

      chipTopScrub.set(clamp(s / 0.2, 0, 1));
      chipBotScrub.set(clamp(s / 0.2, 0, 1));
      shutterScrub.set(clamp((s - 0.24) / 0.18, 0, 1));

      const idx = Math.min(3, Math.floor(s * 3.999));
      if (idx !== lastIdx) {
        lastIdx = idx;
        setActiveStep(idx);
      }
    });

    return () => {
      unsub();
      railScrub.cancel();
      barScrub.cancel();
      cursorScrub.cancel();
      for (const p of plates) p.cancel();
      chipTopScrub.cancel();
      chipBotScrub.cancel();
      shutterScrub.cancel();
    };
  }, []);

  const pickStep = (idx: number) => {
    setActiveStep(idx);
    const el = sectionRef.current;
    if (el && window.innerWidth >= 1024 && !prefersReducedMotion()) {
      const top = el.getBoundingClientRect().top + window.scrollY;
      const span = Math.max(1, el.offsetHeight - window.innerHeight);
      const target = top + ((idx + 0.16) / 4) * span;
      scrollToOpticalTarget(target, 0);
    }
  };

  const activeNav =
    activeStep <= 1 ? "review" : activeStep === 2 ? "tickets" : "ledger";

  return (
    <section id="process" ref={sectionRef} className="process">
      <div className="story">
        <div className="story-head">
          <div className="story-head-copy">
            <h2>Four stages. Zero blind trust.</h2>
            <p className="story-sub">
              Scroll to scrub one vulnerability from raw scanner noise to a
              sealed hash.
            </p>
          </div>
          <div className="story-head-tools">
            <span className="xe-stage-readout" aria-live="polite">
              {STEPS[activeStep].verb}
            </span>
            <div className="story-seal" aria-hidden="true">
              <Seal large hash={sealedHash} />
            </div>
          </div>
        </div>

        <div className="xe-story-grid">
          <ol className="xe-timeline-steps" data-step={String(activeStep)}>
            <span
              ref={railFillRef}
              className="xe-rail-progress"
              aria-hidden="true"
            />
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

          {/* Anchored Central Stage: 3D Optical Prism + Continuously Scrubbed UI Plates */}
          <div
            ref={stageRef}
            className="xe-demo-window"
            data-active-step={String(activeStep)}
          >
            <Suspense fallback={null}>
              <XenonPrismStage3D />
            </Suspense>

            {/* Scrubbed Virtual Optical Cursor */}
            <div ref={cursorRef} className="xe-ghost-cursor" aria-hidden="true">
              <div className="xe-cursor-pointer">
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

            {/* Continuous Scrubbed Progress Beam */}
            <div className="xe-win-scrub-track" aria-hidden="true">
              <span ref={winBarFillRef} className="xe-win-scrub-fill" />
            </div>

            {/* Continuously Scrubbed 4-Plate Optical Viewport */}
            <div className="xe-scrub-viewport">
              {/* Plate 0: Deduplication & Noise Convergence */}
              <div
                ref={plate0Ref}
                className="xe-stage-plate"
                data-plate="0"
                data-active={activeStep === 0 ? "true" : "false"}
              >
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
                  <div ref={chipTopRef} className="xe-mini-row hot">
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
                  <div ref={chipBotRef} className="xe-mini-row">
                    <span className="xe-dot-bar warn" />
                    <span className="xe-mrow-title">
                      Order data lacks retention
                    </span>
                    <code>4x -&gt; 1</code>
                  </div>
                </div>
              </div>

              {/* Plate 1: Optical Path Redaction Wipe */}
              <div
                ref={plate1Ref}
                className="xe-stage-plate"
                data-plate="1"
                data-active={activeStep === 1 ? "true" : "false"}
              >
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
                  <div ref={shutterRef} className="xe-mask-box ai">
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

              {/* Plate 2: Human Approval Authority vs Headless 403 */}
              <div
                ref={plate2Ref}
                className="xe-stage-plate"
                data-plate="2"
                data-active={activeStep === 2 ? "true" : "false"}
              >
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

              {/* Plate 3: Verified Rule Coverage & Cryptographic Seal Chain */}
              <div
                ref={plate3Ref}
                className="xe-stage-plate"
                data-plate="3"
                data-active={activeStep === 3 ? "true" : "false"}
              >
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
            </div>
          </div>
        </div>

        <div className="xe-story-footer">
          <span className="xe-story-foot-note">
            Live optical trace synced to PasarKita sample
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
