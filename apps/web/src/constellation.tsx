import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight } from "@phosphor-icons/react";
import type { Finding } from "../../../packages/reports/index.ts";
import { prefersReducedMotion, useFlipList } from "./motion.ts";

function colorForLevel(level: string): string {
  if (level === "error") return "#fb7185";
  if (level === "warning") return "#fbbf24";
  return "#60a5fa";
}

function shortLevel(level: string): string {
  if (level === "error") return "Crit";
  if (level === "warning") return "Warn";
  return "Note";
}

/**
 * DPR-scaled proportional density bar rendered on 2D Canvas (zero inline styles).
 */
function DensityBar({
  ratio,
  level,
  active,
}: {
  ratio: number;
  level: string;
  active: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const prevRatio = useRef(0);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext?.("2d");
    if (!ctx || typeof ctx.roundRect !== "function") return;

    const w = canvas.clientWidth || 104;
    const h = canvas.clientHeight || 6;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const target = Math.min(1, Math.max(0.08, ratio));
    const draw = (r: number) => {
      ctx.clearRect(0, 0, w, h);

      ctx.fillStyle = "rgba(255, 255, 255, 0.045)";
      ctx.beginPath();
      ctx.roundRect(0, 0, w, h, 3);
      ctx.fill();

      const fillW = Math.max(8, Math.round(w * r));
      ctx.fillStyle = colorForLevel(level);
      ctx.globalAlpha = active ? 0.96 : 0.72;
      ctx.beginPath();
      ctx.roundRect(0, 0, fillW, h, 3);
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    if (
      prefersReducedMotion() ||
      typeof requestAnimationFrame !== "function"
    ) {
      prevRatio.current = target;
      draw(target);
      return;
    }

    const from = prevRatio.current;
    const start = performance.now();
    const duration = 320;
    let raf = 0;

    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const current = from + (target - from) * eased;
      draw(current);
      if (t < 1) {
        raf = requestAnimationFrame(step);
      } else {
        prevRatio.current = target;
      }
    };

    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      prevRatio.current = target;
    };
  }, [ratio, level, active]);

  return <canvas ref={ref} className="xe-bar-canvas" aria-hidden="true" />;
}

const LEVEL_RANK: Record<string, number> = {
  error: 0,
  warning: 1,
  note: 2,
  none: 3,
  unknown: 4,
};

/**
 * Interactive File Hotspots Matrix (borderless tonal Fey / Linear aesthetic).
 */
export function InteractiveConstellation({
  findings,
  hoveredId,
  onHoverFinding,
  onSelectFinding,
}: {
  findings: Finding[];
  hoveredId: string;
  onHoverFinding: (id: string) => void;
  onSelectFinding: (finding: Finding) => void;
}) {
  const [sortBy, setSortBy] = useState<"frequency" | "severity">("frequency");
  const [selectedId, setSelectedId] = useState<string>(findings[0]?.id ?? "");
  const listRef = useRef<HTMLDivElement>(null);

  const ordered = useMemo(() => {
    const list = [...findings];
    if (sortBy === "frequency") {
      list.sort((a, b) => b.refs.length - a.refs.length);
    } else {
      list.sort(
        (a, b) =>
          (LEVEL_RANK[a.level] ?? 9) - (LEVEL_RANK[b.level] ?? 9) ||
          b.refs.length - a.refs.length,
      );
    }
    return list.slice(0, 6);
  }, [findings, sortBy]);

  const maxRefs = Math.max(1, ...ordered.map((f) => f.refs.length));
  const totalRefs = findings.reduce((sum, f) => sum + f.refs.length, 0);
  useFlipList(listRef, sortBy + ":" + ordered.map((f) => f.key).join(","));

  const activeId = hoveredId || selectedId || ordered[0]?.id || "";
  const activeFinding =
    findings.find((f) => f.id === activeId) ?? ordered[0];

  return (
    <div className="xe-matrix-card" aria-label="Interactive SARIF hotspot matrix">
      <div className="xe-matrix-head">
        <div>
          <h2 className="xe-matrix-title">File Hotspots</h2>
          <p className="xe-matrix-sub">
            {totalRefs} raw alerts across {findings.length} files
          </p>
        </div>

        <div className="xe-seg-group" role="group" aria-label="Sort hotspots">
          <button
            type="button"
            className={"xe-seg-btn" + (sortBy === "frequency" ? " active" : "")}
            onClick={() => setSortBy("frequency")}
          >
            Frequency
          </button>
          <button
            type="button"
            className={"xe-seg-btn" + (sortBy === "severity" ? " active" : "")}
            onClick={() => setSortBy("severity")}
          >
            Severity
          </button>
        </div>
      </div>

      <div ref={listRef} className="xe-matrix-list">
        {ordered.map((f) => {
          const isActive = activeFinding?.id === f.id;
          return (
            <button
              key={f.key}
              data-flip-id={f.key}
              type="button"
              className={"xe-matrix-row" + (isActive ? " active" : "")}
              onMouseEnter={() => {
                setSelectedId(f.id);
                onHoverFinding(f.id);
              }}
              onMouseLeave={() => onHoverFinding("")}
              onFocus={() => {
                setSelectedId(f.id);
                onHoverFinding(f.id);
              }}
              onClick={() => onSelectFinding(f)}
            >
              <span className={"xe-mini-sev " + f.level}>
                {shortLevel(f.level)}
              </span>
              <span className="xe-matrix-file">
                {f.path}
                {f.line ? ":" + f.line : ""}
              </span>
              <DensityBar
                ratio={f.refs.length / maxRefs}
                level={f.level}
                active={isActive}
              />
              <span className="xe-matrix-count">{f.refs.length}x</span>
            </button>
          );
        })}
      </div>

      {activeFinding && (
        <div className="xe-matrix-foot">
          <span className="xe-matrix-pointer">
            <span className="xe-code-inline">{activeFinding.rule}</span> /{" "}
            {activeFinding.refs[0]}
            {activeFinding.refs.length > 1
              ? ` (+${activeFinding.refs.length - 1} more)`
              : ""}
          </span>
          <button
            type="button"
            className="text-button"
            onClick={() => onSelectFinding(activeFinding)}
          >
            <span>Inspect</span>
            <ArrowUpRight weight="bold" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
