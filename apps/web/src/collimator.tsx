import { useEffect, useRef, useState } from "react";
import {
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector4,
  WebGLRenderer,
} from "three";
import {
  COLLIMATOR_FRAGMENT_SHADER,
  COLLIMATOR_VERTEX_SHADER,
} from "./collimator.glsl.ts";
import { getOpticalFrame } from "./optical-motion.ts";

/**
 * Three.js Xe-54 Optical Collimator Stage (mounted exclusively on #product).
 * 100% CSP default-src 'self' compliant: always calls renderer.setSize(w, h, false)
 * so Three.js never mutates inline CSS dimensions, caps DPR at 2, honors reduced motion,
 * falls back to pure CSS if WebGL is unavailable, and disposes all GPU resources on unmount.
 */
export default function CollimatorStage({ busy = false }: { busy?: boolean }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const reduceQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : { matches: false };

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({
        canvas,
        antialias: false,
        alpha: false,
        depth: false,
        stencil: false,
        powerPreference: "high-performance",
      });
    } catch {
      setFallback(true);
      return;
    }

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const geometry = new PlaneGeometry(2, 2);

    const uniforms = {
      uTime: { value: 0 },
      uResolution: { value: new Vector2(1, 1) },
      uPointer: { value: new Vector2(0, 0) },
      uScroll: { value: 0 },
      uVelocity: { value: 0 },
      uBusy: { value: 0 },
      uFocusX: { value: 0 },
      uSection: { value: new Vector4(0, 0, 0, 0) },
      uTamper: { value: 0 },
    };

    const material = new ShaderMaterial({
      vertexShader: COLLIMATOR_VERTEX_SHADER,
      fragmentShader: COLLIMATOR_FRAGMENT_SHADER,
      uniforms,
      depthWrite: false,
      depthTest: false,
    });

    const mesh = new Mesh(geometry, material);
    scene.add(mesh);

    let raf = 0;
    let contextLost = false;
    const startTime = performance.now();
    const targetPointer = new Vector2(0, 0);
    const currentPointer = new Vector2(0, 0);
    let currentScroll = reduceQuery.matches ? 0.45 : 0;
    let currentVelocity = 0;
    let currentBusy = 0;

    const readScroll = () => {
      const max =
        document.documentElement.scrollHeight - window.innerHeight;
      if (max <= 0) return 0;
      return Math.min(1, Math.max(0, window.scrollY / max));
    };

    const resize = () => {
      const width = Math.max(1, wrap.clientWidth || window.innerWidth);
      const height = Math.max(1, wrap.clientHeight || window.innerHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      // 3rd argument false is mandatory: prevents Three.js from writing inline CSS dimensions
      renderer.setSize(width, height, false);
      uniforms.uResolution.value.set(width * dpr, height * dpr);
      if (reduceQuery.matches && !contextLost) {
        uniforms.uScroll.value = 0.45;
        renderer.render(scene, camera);
      }
    };

    const renderFrame = (now: number) => {
      if (contextLost || document.hidden) return;
      const frame = getOpticalFrame();
      const targetScroll = frame.limit > 1 ? frame.progress : readScroll();
      const delta = targetScroll - currentScroll;
      currentScroll += delta * 0.14;
      const targetVel =
        Math.abs(frame.velocity) > 0.001
          ? frame.velocity
          : Math.max(-1, Math.min(1, delta * 6.5));
      currentVelocity += (targetVel - currentVelocity) * 0.16;
      currentPointer.lerp(targetPointer, 0.055);
      currentBusy += ((busyRef.current ? 1 : 0) - currentBusy) * 0.08;

      uniforms.uTime.value = (now - startTime) * 0.001;
      uniforms.uScroll.value = currentScroll;
      uniforms.uVelocity.value = currentVelocity;
      uniforms.uPointer.value.copy(currentPointer);
      uniforms.uBusy.value = currentBusy;
      uniforms.uFocusX.value = frame.focusX;
      uniforms.uSection.value.set(
        frame.processAmt,
        frame.privacyAmt,
        frame.verifyAmt,
        frame.footerAmt,
      );
      uniforms.uTamper.value = frame.tamperAmt;

      renderer.render(scene, camera);
      raf = window.requestAnimationFrame(renderFrame);
    };

    const onPointerMove = (e: PointerEvent) => {
      const nx = (e.clientX / Math.max(window.innerWidth, 1)) * 2 - 1;
      const ny = -((e.clientY / Math.max(window.innerHeight, 1)) * 2 - 1);
      targetPointer.set(nx, ny);
    };

    const onVisibility = () => {
      window.cancelAnimationFrame(raf);
      if (!document.hidden && !reduceQuery.matches && !contextLost) {
        raf = window.requestAnimationFrame(renderFrame);
      }
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
      window.cancelAnimationFrame(raf);
      setFallback(true);
    };

    const onContextRestored = () => {
      contextLost = false;
      setFallback(false);
      resize();
      if (!reduceQuery.matches && !document.hidden) {
        raf = window.requestAnimationFrame(renderFrame);
      }
    };

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(resize)
        : undefined;
    ro?.observe(wrap);
    resize();

    if (reduceQuery.matches) {
      uniforms.uScroll.value = 0.45;
      renderer.render(scene, camera);
    } else {
      raf = window.requestAnimationFrame(renderFrame);
    }

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);

    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      scene.remove(mesh);
      geometry.dispose();
      material.dispose();
      renderer.dispose();
    };
  }, []);

  return (
    <div
      ref={wrapRef}
      className="xe-collimator-wrap"
      data-webgl={fallback ? "fallback" : "active"}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="xe-collimator-canvas" />
    </div>
  );
}
