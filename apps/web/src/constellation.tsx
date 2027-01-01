import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight } from "@phosphor-icons/react";
import type { Finding } from "../../../packages/reports/index.ts";
import { prefersReducedMotion, useFlipList } from "./motion.ts";

function colorForLevel(level: string): [string, string] {
  if (level === "error") return ["#fb7185", "rgba(251, 113, 133, 0.14)"];
  if (level === "warning") return ["#fbbf24", "rgba(251, 191, 36, 0.14)"];
  return ["#38bdf8", "rgba(56, 189, 248, 0.14)"];
}

function shortLevel(level: string): string {
  if (level === "error") return "Crit";
  if (level === "warning") return "Warn";
  return "Note";
}

function shortFile(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

const LEVEL_RANK: Record<string, number> = {
  error: 0,
  warning: 1,
  note: 2,
  none: 3,
  unknown: 4,
};

/**
 * DPR-scaled 2D Canvas vertical optical bar + spline curve chart
 * inspired by Auro / OripioFin dark analytics (100% CSP 'self' safe, zero inline styles).
 */
function HotspotChartCanvas({
  ordered,
  maxRefs,
  activeId,
}: {
  ordered: Finding[];
  maxRefs: number;
  activeId: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext?.("2d");
    if (!ctx || typeof ctx.roundRect !== "function") return;

    const w = canvas.clientWidth || 420;
    const h = canvas.clientHeight || 168;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const draw = (progress: number) => {
      ctx.clearRect(0, 0, w, h);
      const count = ordered.length;
      if (!count) return;

      const padTop = 18;
      const padBottom = 26;
      const padX = 12;
      const usableH = h - padTop - padBottom;
      const slotW = (w - padX * 2) / count;
      const barW = Math.min(44, Math.max(18, slotW * 0.56));

      // Subtle horizontal guide lines
      ctx.strokeStyle = "rgba(244, 247, 252, 0.05)";
      ctx.lineWidth = 1;
      for (let g = 0; g < 3; g++) {
        const y = padTop + (usableH * g) / 2;
        ctx.beginPath();
        ctx.moveTo(padX, y);
        ctx.lineTo(w - padX, y);
        ctx.stroke();
      }

      const centers: { x: number; y: number }[] = [];

      ordered.forEach((f, idx) => {
        const ratio = Math.max(0.14, f.refs.length / maxRefs);
        const bh = Math.max(14, usableH * ratio * progress);
        const cx = padX + slotW * idx + slotW / 2;
        const bx = cx - barW / 2;
        const by = padTop + usableH - bh;
        const isHot = f.id === activeId;
        const [topColor, baseColor] = colorForLevel(f.level);

        const grad = ctx.createLinearGradient(0, by, 0, padTop + usableH);
        if (isHot) {
          grad.addColorStop(0, topColor);
          grad.addColorStop(1, "rgba(37, 99, 235, 0.28)");
        } else {
          grad.addColorStop(0, "rgba(56, 189, 248, 0.34)");
          grad.addColorStop(1, baseColor);
        }

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(bx, by, barW, bh, [8, 8, 4, 4]);
        ctx.fill();

        if (isHot) {
          ctx.fillStyle = "#f4f7fc";
          ctx.beginPath();
          ctx.arc(cx, by, 4, 0, Math.PI * 2);
          ctx.fill();
        }

        centers.push({ x: cx, y: by });

        // X-axis short file label
        ctx.fillStyle = isHot ? "#f4f7fc" : "rgba(148, 163, 184, 0.72)";
        ctx.font = "500 10.5px 'Manrope Variable', system-ui, sans-serif";
        ctx.textAlign = "center";
        const label = shortFile(f.path);
        const clipped = label.length > 11 ? label.slice(0, 10) + ".." : label;
        ctx.fillText(clipped, cx, h - 8);
      });

      // Smooth connecting optical spline curve across bar peaks
      if (centers.length > 1) {
        ctx.save();
        ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.moveTo(centers[0].x, centers[0].y);
        for (let i = 0; i < centers.length - 1; i++) {
          const midX = (centers[i].x + centers[i + 1].x) / 2;
          ctx.bezierCurveTo(
            midX,
            centers[i].y,
            midX,
            centers[i + 1].y,
            centers[i + 1].x,
            centers[i + 1].y,
          );
        }
        ctx.stroke();
        ctx.restore();
      }
    };

    if (
      prefersReducedMotion() ||
      typeof requestAnimationFrame !== "function"
    ) {
      draw(1);
      return;
    }

    const start = performance.now();
    const duration = 520;
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      draw(eased);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ordered, maxRefs, activeId]);

  return <canvas ref={ref} className="xe-chart-canvas" aria-hidden="true" />;
}

/**
 * Interactive File Hotspots Bento Card combining a vertical optical column chart
 * (Auro / OripioFin style) with a WAAPI FLIP synced hotspot list.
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
    <div className="xe-hotspot-bento" aria-label="Interactive SARIF hotspot matrix">
      <div className="xe-matrix-head">
        <div>
          <h2 className="xe-matrix-title">File Hotspots &amp; Alert Density</h2>
          <p className="xe-matrix-sub">
            {totalRefs} raw scanner alerts mapped across {findings.length} files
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

      <div className="xe-hotspot-split">
        <div className="xe-chart-panel">
          {activeFinding && (
            <div className="xe-chart-callout">
              <div className="xe-callout-left">
                <span className={"xe-mini-sev " + activeFinding.level}>
                  {shortLevel(activeFinding.level)}
                </span>
                <strong>
                  {activeFinding.path}
                  {activeFinding.line ? ":" + activeFinding.line : ""}
                </strong>
                <code>
                  {activeFinding.rule} / {activeFinding.refs.length}x
                </code>
              </div>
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

          <div className="xe-chart-stage">
            <HotspotChartCanvas
              ordered={ordered}
              maxRefs={maxRefs}
              activeId={activeFinding?.id ?? ""}
            />
            <div className="xe-chart-hits">
              {ordered.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  aria-label={`Inspect ${f.path} (${f.refs.length} alerts)`}
                  className={
                    "xe-chart-hit" +
                    (activeFinding?.id === f.id ? " active" : "")
                  }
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
                />
              ))}
            </div>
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
                <span className="xe-matrix-count">{f.refs.length}x</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
