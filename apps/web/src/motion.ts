// Small motions through element.animate(), which the content security policy
// allows and which leaves no style behind. Everything here does nothing under
// reduced motion, or where the browser (or a test DOM) lacks the API.
import { useLayoutEffect, useRef, type RefObject } from "react";

const easing = "cubic-bezier(0.16, 1, 0.3, 1)"; // --out in style.css

const still = () =>
  typeof matchMedia !== "function" ||
  matchMedia("(prefers-reduced-motion: reduce)").matches;

function play(el: Element | null, frames: Keyframe[], options: KeyframeAnimationOptions) {
  if (el && typeof el.animate === "function" && !still())
    el.animate(frames, { easing, ...options });
}

/** Elements with data-flip-id glide to their new place when `order` changes, and new ones fade in. */
export function useFlipList(list: RefObject<HTMLElement | null>, order: string) {
  const places = useRef(new Map<string, [number, number]>());
  const last = useRef<string>(undefined);
  // Every render, so the remembered places are never stale after a resize.
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    const moved = last.current !== undefined && last.current !== order;
    const next = new Map<string, [number, number]>();
    for (const el of box.querySelectorAll<HTMLElement>("[data-flip-id]")) {
      const id = el.dataset.flipId!;
      // Offsets within the list: scrolling and running animations do not count.
      const at: [number, number] = [el.offsetLeft - box.offsetLeft, el.offsetTop - box.offsetTop];
      next.set(id, at);
      if (!moved) continue;
      const was = places.current.get(id);
      if (!was)
        play(el, [{ opacity: 0, translate: "0 8px" }, { opacity: 1, translate: "0 0" }], { duration: 240 });
      else if (was[0] !== at[0] || was[1] !== at[1])
        play(el, [{ translate: was[0] - at[0] + "px " + (was[1] - at[1]) + "px" }, { translate: "0 0" }], { duration: 320 });
    }
    places.current = next;
    last.current = order;
  });
}

/** The parts of a page arrive one after another, once per page. */
export function useEntrance(box: RefObject<HTMLElement | null>, page?: string) {
  useLayoutEffect(() => {
    if (!page) return;
    Array.from(box.current?.children ?? []).forEach((el, i) =>
      play(el, [{ opacity: 0, translate: "0 12px" }, { opacity: 1, translate: "0 0" }], {
        duration: 320,
        delay: Math.min(i * 45, 270),
        fill: "backwards",
      }),
    );
  }, [box, page]);
}

/** A control confirms that it did something. */
export const pulse = (el: Element | null) =>
  play(el, [{ scale: 0.94 }, { scale: 1.04 }, { scale: 1 }], { duration: 260 });

/** A seal that just broke. */
export const recoil = (el: Element | null) =>
  play(el, [0, -6, 4, -2, 0].map((x) => ({ translate: x + "px 0" })), { duration: 360 });
