import { useEffect, type RefObject } from "react";
import Lenis from "lenis";
import { prefersReducedMotion } from "./motion.ts";

export interface OpticalFrame {
  scrollY: number;
  limit: number;
  progress: number;
  velocity: number;
  focusX: number;
  processAmt: number;
  processScrub: number;
  privacyAmt: number;
  capabilitiesAmt: number;
  verifyAmt: number;
  footerAmt: number;
  tamperAmt: number;
}

const DEFAULT_FRAME: OpticalFrame = {
  scrollY: 0,
  limit: 1,
  progress: 0,
  velocity: 0,
  focusX: 0,
  processAmt: 0,
  processScrub: 0,
  privacyAmt: 0,
  capabilitiesAmt: 0,
  verifyAmt: 0,
  footerAmt: 0,
  tamperAmt: 0,
};

type OpticalSubscriber = (frame: OpticalFrame) => void;

const currentFrame: OpticalFrame = { ...DEFAULT_FRAME };
const subscribers = new Set<OpticalSubscriber>();
let activeLenis: Lenis | null = null;
let tamperTarget = 0;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(edge1 - edge0, 0.0001), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Returns the latest synchronized Lenis + section-progress optical state.
 */
export function getOpticalFrame(): OpticalFrame {
  return currentFrame;
}

/**
 * Subscribes a zero-rerender callback to the unified Lenis RAF bus.
 */
export function subscribeOptical(fn: OpticalSubscriber): () => void {
  subscribers.add(fn);
  fn(currentFrame);
  return () => {
    subscribers.delete(fn);
  };
}

/**
 * Drives subtle chromatic fault energy in the WebGL background when a seal breaks.
 */
export function setOpticalTamper(broken: boolean): void {
  tamperTarget = broken ? 1 : 0;
}

/**
 * Smoothly scrolls via the active Lenis inertia engine, with native fallback.
 */
export function scrollToOpticalTarget(
  target: HTMLElement | number,
  offset = -56,
): void {
  if (activeLenis && !prefersReducedMotion()) {
    activeLenis.scrollTo(target, { offset, duration: 1.15 });
    return;
  }
  const top =
    typeof target === "number"
      ? target
      : target.getBoundingClientRect().top + window.scrollY + offset;
  window.scrollTo({ top: Math.max(0, top), behavior: "instant" });
}

export interface ScrubHandle {
  set: (progress: number) => void;
  cancel: () => void;
}

/**
 * Creates a paused GPU-composited WAAPI timeline scrubbed via anim.currentTime.
 * Writes ZERO inline styles (100% CSP default-src 'self' safe).
 */
export function createScrubTimeline(
  el: HTMLElement | null,
  keyframes: Keyframe[],
): ScrubHandle {
  if (!el || typeof el.animate !== "function" || prefersReducedMotion()) {
    return { set: () => {}, cancel: () => {} };
  }
  const anim = el.animate(keyframes, {
    duration: 1000,
    easing: "linear",
    fill: "both",
  });
  anim.pause();
  let last = -1;

  return {
    set(progress: number) {
      const clamped = clamp(progress, 0, 1);
      if (Math.abs(clamped - last) < 0.00025) return;
      last = clamped;
      anim.currentTime = clamped * 1000;
    },
    cancel() {
      anim.cancel();
    },
  };
}

interface SectionBounds {
  top: number;
  height: number;
}

function measureSection(id: string): SectionBounds | null {
  const el = document.getElementById(id);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  return {
    top: rect.top + window.scrollY,
    height: el.offsetHeight,
  };
}

function presenceWeight(
  bounds: SectionBounds | null,
  scrollY: number,
  vh: number,
): number {
  if (!bounds || bounds.height <= 0) return 0;
  const viewCenter = scrollY + vh * 0.5;
  const secCenter = bounds.top + bounds.height * 0.5;
  const halfSpan = bounds.height * 0.5 + vh * 0.45;
  const dist = Math.abs(viewCenter - secCenter);
  return 1 - smoothstep(halfSpan * 0.38, halfSpan, dist);
}

/**
 * Master Lenis inertia engine + single-RAF optical section & curtain bus.
 * Mounts strictly on #product (.landing) and disposes cleanly on route change.
 */
export function useLenisOpticalEngine(
  rootRef: RefObject<HTMLElement | null>,
  footerRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduced = prefersReducedMotion();

    let lenis: Lenis | null = null;
    if (!reduced) {
      lenis = new Lenis({
        lerp: 0.088,
        smoothWheel: true,
        wheelMultiplier: 0.95,
        syncTouch: false,
        autoResize: true,
      });
      activeLenis = lenis;
    }

    const beamEl = document.querySelector<HTMLElement>(".xe-scroll-beam");
    const beamScrub = createScrubTimeline(beamEl, [
      { transform: "scaleX(0)" },
      { transform: "scaleX(1)" },
    ]);

    let processBounds: SectionBounds | null = null;
    let privacyBounds: SectionBounds | null = null;
    let capabilitiesBounds: SectionBounds | null = null;
    let verifyBounds: SectionBounds | null = null;
    let footerHeight = 472;

    const measureAll = () => {
      processBounds = measureSection("process");
      privacyBounds = measureSection("privacy");
      capabilitiesBounds = measureSection("capabilities");
      verifyBounds = measureSection("verify");
      const footerEl = footerRef.current;
      footerHeight = footerEl ? footerEl.offsetHeight || 472 : 472;
      lenis?.resize();
    };

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measureAll)
        : undefined;
    ro?.observe(root);
    if (document.body) ro?.observe(document.body);
    window.addEventListener("resize", measureAll, { passive: true });
    measureAll();

    // Smooth anchor navigation inside #product via Lenis
    const onAnchorClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const link = target?.closest<HTMLAnchorElement>('a[href^="#"]');
      if (!link) return;
      const href = link.getAttribute("href") || "";
      if (!href.startsWith("#") || href.startsWith("#console")) return;
      const id = href.slice(1);
      if (!id) return;
      const dest = document.getElementById(id);
      if (!dest) return;
      e.preventDefault();
      scrollToOpticalTarget(dest, id === "product" ? 0 : -56);
    };
    root.addEventListener("click", onAnchorClick);

    let raf = 0;
    let pausedForModal = false;
    let smoothVelocity = 0;
    let smoothFocusX = 0;
    let smoothTamper = 0;

    const tick = (now: number) => {
      if (lenis) {
        const hasDialog = Boolean(document.querySelector("dialog[open]"));
        if (hasDialog && !pausedForModal) {
          lenis.stop();
          pausedForModal = true;
        } else if (!hasDialog && pausedForModal) {
          lenis.start();
          pausedForModal = false;
        }
        lenis.raf(now);
      }

      const vh = Math.max(1, window.innerHeight);
      const scrollY = lenis ? lenis.scroll : window.scrollY;
      const rawLimit =
        lenis && lenis.limit > 0
          ? lenis.limit
          : Math.max(1, document.documentElement.scrollHeight - vh);
      const progress = clamp(scrollY / rawLimit, 0, 1);

      const rawVel = lenis ? clamp(lenis.velocity / 34, -1, 1) : 0;
      smoothVelocity += (rawVel - smoothVelocity) * 0.14;

      const processAmt = presenceWeight(processBounds, scrollY, vh);
      const processScrub = processBounds
        ? clamp(
            (scrollY - processBounds.top) /
              Math.max(1, processBounds.height - vh),
            0,
            1,
          )
        : 0;
      const privacyAmt = presenceWeight(privacyBounds, scrollY, vh);
      const capabilitiesAmt = presenceWeight(capabilitiesBounds, scrollY, vh);
      const verifyAmt = presenceWeight(verifyBounds, scrollY, vh);

      const desktopCurtain = window.innerWidth >= 980 && !reduced;
      const revealStart = Math.max(0, rawLimit - footerHeight);
      const footerAmt =
        desktopCurtain && footerHeight > 0
          ? clamp((scrollY - revealStart) / footerHeight, 0, 1)
          : 1;

      const targetFocusX =
        processAmt * 0.18 +
        privacyAmt * 0.0 -
        capabilitiesAmt * 0.14 +
        verifyAmt * 0.12;
      smoothFocusX += (targetFocusX - smoothFocusX) * 0.08;
      smoothTamper += (tamperTarget - smoothTamper) * 0.08;

      currentFrame.scrollY = scrollY;
      currentFrame.limit = rawLimit;
      currentFrame.progress = progress;
      currentFrame.velocity = smoothVelocity;
      currentFrame.focusX = smoothFocusX;
      currentFrame.processAmt = processAmt;
      currentFrame.processScrub = processScrub;
      currentFrame.privacyAmt = privacyAmt;
      currentFrame.capabilitiesAmt = capabilitiesAmt;
      currentFrame.verifyAmt = verifyAmt;
      currentFrame.footerAmt = footerAmt;
      currentFrame.tamperAmt = smoothTamper;

      beamScrub.set(progress);

      for (const fn of subscribers) {
        fn(currentFrame);
      }

      if (!reduced) {
        raf = window.requestAnimationFrame(tick);
      }
    };

    if (reduced) {
      tick(performance.now());
    } else {
      raf = window.requestAnimationFrame(tick);
    }

    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", measureAll);
      root.removeEventListener("click", onAnchorClick);
      beamScrub.cancel();
      if (lenis) {
        lenis.destroy();
        if (activeLenis === lenis) activeLenis = null;
      }
      tamperTarget = 0;
      Object.assign(currentFrame, DEFAULT_FRAME);
    };
  }, [rootRef, footerRef]);
}

/**
 * Scrubs multi-layer Hero depth departure as the user scrolls through the first viewport.
 */
export function useHeroScrub(heroRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const hero = heroRef.current;
    if (!hero || prefersReducedMotion()) return;

    const backdrop = hero.querySelector<HTMLElement>(".xe-hero-backdrop");
    const head = hero.querySelector<HTMLElement>(".xe-hero-headline-wrap");
    const sub = hero.querySelector<HTMLElement>(".xe-hero-sub-wrap");

    const animBackdrop = createScrubTimeline(backdrop, [
      { transform: "translate3d(-50%, 0px, 0) scale(1)", opacity: 0.92 },
      { transform: "translate3d(-50%, -46px, 0) scale(1.24)", opacity: 0.14 },
    ]);
    const animHead = createScrubTimeline(head, [
      { transform: "translate3d(0, 0px, 0) scale(1)", opacity: 1 },
      { transform: "translate3d(0, -62px, 0) scale(0.91)", opacity: 0.08 },
    ]);
    const animSub = createScrubTimeline(sub, [
      { transform: "translate3d(0, 0px, 0)", opacity: 1 },
      { transform: "translate3d(0, -38px, 0)", opacity: 0.04 },
    ]);

    const unsub = subscribeOptical((frame) => {
      const span = Math.max(460, window.innerHeight * 0.82);
      const p = clamp(frame.scrollY / span, 0, 1);
      animBackdrop.set(p);
      animHead.set(p);
      animSub.set(clamp(p * 1.15, 0, 1));
    });

    return () => {
      unsub();
      animBackdrop.cancel();
      animHead.cancel();
      animSub.cancel();
    };
  }, [heroRef]);
}

/**
 * Scrubbed Lusion-style masked line-by-line typography reveal synced to Lenis scroll.
 */
export function useMaskedLines(rootRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || prefersReducedMotion()) return;

    const nodes = Array.from(
      root.querySelectorAll<HTMLElement>("[data-mask-line]"),
    );
    if (!nodes.length) return;

    interface LineEntry {
      el: HTMLElement;
      wrap: HTMLElement;
      top: number;
      index: number;
      scrub: ScrubHandle;
    }

    const entries: LineEntry[] = nodes.map((el) => {
      const wrap = el.closest<HTMLElement>(".xe-mask-wrap") ?? el;
      const idx = Number(el.getAttribute("data-mask-index") ?? "0") || 0;
      const scrub = createScrubTimeline(el, [
        { transform: "translate3d(0, 114%, 0)", opacity: 0.04 },
        { transform: "translate3d(0, 0%, 0)", opacity: 1 },
      ]);
      return { el, wrap, top: 0, index: idx, scrub };
    });

    const measure = () => {
      for (const item of entries) {
        item.top = item.wrap.getBoundingClientRect().top + window.scrollY;
      }
    };

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : undefined;
    ro?.observe(root);
    window.addEventListener("resize", measure, { passive: true });
    measure();

    const unsub = subscribeOptical((frame) => {
      const vh = Math.max(1, window.innerHeight);
      for (const item of entries) {
        const startY = item.top - vh * 0.94 + item.index * 28;
        const endY = item.top - vh * 0.52 + item.index * 24;
        const p = smoothstep(startY, endY, frame.scrollY);
        item.scrub.set(p);
      }
    });

    return () => {
      unsub();
      ro?.disconnect();
      window.removeEventListener("resize", measure);
      for (const item of entries) item.scrub.cancel();
    };
  }, [rootRef]);
}

/**
 * Multi-layer scroll-scrubbed depth parallax & velocity-coupled momentum planes.
 */
export function useParallaxDepth(rootRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || prefersReducedMotion()) return;

    const parallaxNodes = Array.from(
      root.querySelectorAll<HTMLElement>("[data-parallax]"),
    );
    const velocityNodes = Array.from(
      root.querySelectorAll<HTMLElement>("[data-velocity-plane]"),
    );

    interface ParallaxEntry {
      el: HTMLElement;
      top: number;
      height: number;
      scrub: ScrubHandle;
    }

    const pEntries: ParallaxEntry[] = parallaxNodes.map((el) => {
      const range = Number(el.getAttribute("data-parallax") ?? "28") || 28;
      const scrub = createScrubTimeline(el, [
        { transform: `translate3d(0, ${range}px, 0)` },
        { transform: `translate3d(0, ${-range}px, 0)` },
      ]);
      return { el, top: 0, height: 1, scrub };
    });

    const vEntries = velocityNodes.map((el) =>
      createScrubTimeline(el, [
        {
          transform: "perspective(1200px) rotateX(2.4deg) translate3d(0, 7px, 0)",
        },
        {
          transform: "perspective(1200px) rotateX(0deg) translate3d(0, 0px, 0)",
        },
        {
          transform:
            "perspective(1200px) rotateX(-2.4deg) translate3d(0, -7px, 0)",
        },
      ]),
    );

    const measure = () => {
      for (const item of pEntries) {
        const rect = item.el.getBoundingClientRect();
        item.top = rect.top + window.scrollY;
        item.height = Math.max(1, item.el.offsetHeight);
      }
    };

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : undefined;
    ro?.observe(root);
    window.addEventListener("resize", measure, { passive: true });
    measure();

    const unsub = subscribeOptical((frame) => {
      const desktop = window.innerWidth >= 980;
      const vh = Math.max(1, window.innerHeight);

      for (const item of pEntries) {
        if (!desktop) {
          item.scrub.set(0.5);
          continue;
        }
        const start = item.top - vh;
        const end = item.top + item.height;
        const p = clamp((frame.scrollY - start) / Math.max(1, end - start), 0, 1);
        item.scrub.set(p);
      }

      const velP = desktop ? clamp(0.5 + frame.velocity * 0.5, 0, 1) : 0.5;
      for (const v of vEntries) {
        v.set(velP);
      }
    });

    return () => {
      unsub();
      ro?.disconnect();
      window.removeEventListener("resize", measure);
      for (const item of pEntries) item.scrub.cancel();
      for (const v of vEntries) v.cancel();
    };
  }, [rootRef]);
}

/**
 * Pixel-locked curtain footer reveal scrubbed via paused WAAPI clip-path + depth lift.
 * Degrades to normal static footer flow on < 980px or prefers-reduced-motion.
 */
export function useCurtainFooter(
  footerRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const footer = footerRef.current;
    if (!footer || prefersReducedMotion()) return;

    const inner = footer.querySelector<HTMLElement>(".xe-footer-inner");
    const chars = Array.from(
      footer.querySelectorAll<HTMLElement>(".xe-monument-char"),
    );

    const clipScrub = createScrubTimeline(footer, [
      { clipPath: "inset(100% 0% 0% 0%)" },
      { clipPath: "inset(0% 0% 0% 0%)" },
    ]);
    const innerScrub = createScrubTimeline(inner, [
      { transform: "translate3d(0, 52px, 0) scale(0.968)", opacity: 0.28 },
      { transform: "translate3d(0, 0px, 0) scale(1)", opacity: 1 },
    ]);
    const charScrubs = chars.map((ch) =>
      createScrubTimeline(ch, [
        { transform: "translate3d(0, 54px, 0)", opacity: 0.14 },
        { transform: "translate3d(0, 0px, 0)", opacity: 1 },
      ]),
    );

    let lastOpen = "";
    const unsub = subscribeOptical((frame) => {
      const desktop = window.innerWidth >= 980;
      if (!desktop) {
        clipScrub.set(1);
        innerScrub.set(1);
        for (const cs of charScrubs) cs.set(1);
        if (lastOpen !== "true") {
          footer.setAttribute("data-footer-open", "true");
          lastOpen = "true";
        }
        return;
      }

      const p = frame.footerAmt;
      clipScrub.set(p);
      innerScrub.set(smoothstep(0.02, 0.96, p));
      charScrubs.forEach((cs, idx) => {
        const start = idx * 0.06;
        const end = Math.min(1, 0.68 + idx * 0.07);
        cs.set(smoothstep(start, end, p));
      });

      const nextOpen = p > 0.03 ? "true" : "false";
      if (nextOpen !== lastOpen) {
        footer.setAttribute("data-footer-open", nextOpen);
        lastOpen = nextOpen;
      }
    });

    return () => {
      unsub();
      clipScrub.cancel();
      innerScrub.cancel();
      for (const cs of charScrubs) cs.cancel();
    };
  }, [footerRef]);
}

/**
 * Tactile 3D pointer tilt on showcase cards using orthogonal paused WAAPI axes.
 * Zero inline styles (100% CSP 'self' compliant).
 */
export function usePointerTilt3D(
  outerRef: RefObject<HTMLElement | null>,
  innerRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner || prefersReducedMotion()) return;
    if (
      typeof window.matchMedia === "function" &&
      !window.matchMedia("(pointer: fine)").matches
    ) {
      return;
    }

    const tiltX = createScrubTimeline(outer, [
      { transform: "perspective(1100px) rotateX(3.5deg)" },
      { transform: "perspective(1100px) rotateX(-3.5deg)" },
    ]);
    const tiltY = createScrubTimeline(inner, [
      { transform: "rotateY(-3.5deg)" },
      { transform: "rotateY(3.5deg)" },
    ]);
    tiltX.set(0.5);
    tiltY.set(0.5);

    let targetX = 0.5;
    let targetY = 0.5;
    let curX = 0.5;
    let curY = 0.5;
    let raf = 0;

    const step = () => {
      curX += (targetX - curX) * 0.14;
      curY += (targetY - curY) * 0.14;
      tiltX.set(curY);
      tiltY.set(curX);
      if (Math.abs(targetX - curX) > 0.001 || Math.abs(targetY - curY) > 0.001) {
        raf = window.requestAnimationFrame(step);
      } else {
        raf = 0;
      }
    };

    const kick = () => {
      if (!raf) raf = window.requestAnimationFrame(step);
    };

    const onMove = (e: PointerEvent) => {
      const rect = outer.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      targetX = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      targetY = clamp((e.clientY - rect.top) / rect.height, 0, 1);
      kick();
    };

    const onLeave = () => {
      targetX = 0.5;
      targetY = 0.5;
      kick();
    };

    outer.addEventListener("pointermove", onMove, { passive: true });
    outer.addEventListener("pointerleave", onLeave, { passive: true });

    return () => {
      window.cancelAnimationFrame(raf);
      outer.removeEventListener("pointermove", onMove);
      outer.removeEventListener("pointerleave", onLeave);
      tiltX.cancel();
      tiltY.cancel();
    };
  }, [outerRef, innerRef]);
}
