import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { flushSync } from "react-dom";

const EASE_OPTICAL = "cubic-bezier(0.22, 1, 0.36, 1)";

/**
 * Safe reduced-motion check that degrades cleanly in JSDOM and non-browser environments.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type ViewTransitionDoc = Document & {
  startViewTransition?: (cb: () => void) => unknown;
};

/**
 * Wraps discrete interactive UI toggles in the Same-Document View Transitions API
 * with flushSync, degrading synchronously when unsupported or reduced-motion is set.
 * Never used for programmatic hashchange navigation so E2E/DOM suites stay synchronous.
 */
export function runViewTransition(update: () => void): void {
  if (typeof document === "undefined" || prefersReducedMotion()) {
    update();
    return;
  }
  const doc = document as ViewTransitionDoc;
  if (typeof doc.startViewTransition !== "function") {
    update();
    return;
  }
  try {
    doc.startViewTransition(() => {
      flushSync(update);
    });
  } catch {
    update();
  }
}

/**
 * WAAPI FLIP layout morphing for reorderable/filterable lists (zero inline style mutations).
 * Children must carry a stable `data-flip-id` attribute.
 */
export function useFlipList(
  containerRef: RefObject<HTMLElement | null>,
  depsKey: string,
): void {
  const prevRects = useRef<Map<string, DOMRect>>(new Map());
  const mounted = useRef(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const nodes = Array.from(
      container.querySelectorAll<HTMLElement>("[data-flip-id]"),
    );
    const nextRects = new Map<string, DOMRect>();
    for (const el of nodes) {
      const id = el.getAttribute("data-flip-id");
      if (id) nextRects.set(id, el.getBoundingClientRect());
    }

    if (mounted.current && !prefersReducedMotion()) {
      for (const el of nodes) {
        if (typeof el.animate !== "function") continue;
        const id = el.getAttribute("data-flip-id");
        if (!id) continue;
        const next = nextRects.get(id);
        const prev = prevRects.current.get(id);
        if (!next) continue;

        if (prev) {
          const dx = prev.left - next.left;
          const dy = prev.top - next.top;
          if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
            el.animate(
              [
                { transform: `translate(${dx}px, ${dy}px)` },
                { transform: "translate(0, 0)" },
              ],
              { duration: 280, easing: EASE_OPTICAL },
            );
          }
        } else {
          el.animate(
            [
              { opacity: 0, transform: "translateY(8px) scale(0.985)" },
              { opacity: 1, transform: "translateY(0) scale(1)" },
            ],
            { duration: 240, easing: EASE_OPTICAL },
          );
        }
      }
    }

    prevRects.current = nextRects;
    mounted.current = true;
  }, [containerRef, depsKey]);
}

/**
 * WAAPI cascading staggered entrance for console sections, cards, and audit entries.
 * Never sets fill: "forwards" or inline styles so resting DOM stays clean.
 */
export function useStaggerEntrance(
  containerRef: RefObject<HTMLElement | null>,
  selector: string,
  triggerKey: string | number,
): void {
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const container = containerRef.current;
    if (!container) return;

    const items = Array.from(
      container.querySelectorAll<HTMLElement>(selector),
    ).slice(0, 16);

    items.forEach((el, index) => {
      if (typeof el.animate !== "function") return;
      el.animate(
        [
          { opacity: 0, transform: "translateY(12px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        {
          duration: 300,
          delay: Math.min(index * 32, 220),
          easing: EASE_OPTICAL,
        },
      );
    });
  }, [containerRef, selector, triggerKey]);
}

/**
 * WAAPI tactile confirmation pulse for copy controls and verification actions.
 */
export function pulseControl(el: HTMLElement | null): void {
  if (!el || prefersReducedMotion() || typeof el.animate !== "function") return;
  el.animate(
    [
      { transform: "scale(0.94)" },
      { transform: "scale(1.03)" },
      { transform: "scale(1)" },
    ],
    { duration: 220, easing: EASE_OPTICAL },
  );
}

/**
 * WAAPI damped mechanical horizontal recoil for tamper / integrity break feedback.
 */
export function recoilElement(el: HTMLElement | null): void {
  if (!el || prefersReducedMotion() || typeof el.animate !== "function") return;
  el.animate(
    [
      { transform: "translateX(0)" },
      { transform: "translateX(-5px)" },
      { transform: "translateX(4px)" },
      { transform: "translateX(-2px)" },
      { transform: "translateX(0)" },
    ],
    { duration: 300, easing: EASE_OPTICAL },
  );
}
