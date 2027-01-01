import { useEffect, useRef } from "react";
import {
  AdditiveBlending,
  CylinderGeometry,
  DoubleSide,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  WebGLRenderer,
} from "three";
import { getOpticalFrame } from "./optical-motion.ts";
import { prefersReducedMotion } from "./motion.ts";

const FRESNEL_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vPos;

void main() {
  vPos = position;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

const FRESNEL_FRAG = /* glsl */ `
precision highp float;

varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vPos;

uniform float uTime;
uniform float uPhase;
uniform vec2 uPointer;

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewDir);
  float ndv = clamp(abs(dot(N, V)), 0.0, 1.0);
  float fresnel = pow(1.0 - ndv, 2.6);

  vec3 lightDir = normalize(vec3(uPointer.x * 0.9 + 0.35, uPointer.y * 0.8 + 0.55, 1.1));
  vec3 H = normalize(lightDir + V);
  float spec = pow(max(dot(N, H), 0.0), 42.0);

  vec3 coreCol = vec3(0.028, 0.055, 0.125);
  vec3 cobalt = vec3(0.145, 0.388, 0.922);
  vec3 cyan = vec3(0.22, 0.741, 0.973);
  vec3 ice = vec3(0.729, 0.902, 0.992);

  float band = 0.5 + 0.5 * sin(vPos.y * 7.5 + uTime * 1.1 + uPhase * 6.283);
  vec3 color = mix(coreCol, cobalt, fresnel * 0.72 + band * 0.16);
  color += cyan * fresnel * 0.85;
  color += ice * spec * 0.95;

  float alpha = clamp(0.18 + fresnel * 0.76 + spec * 0.55, 0.0, 0.94);
  gl_FragColor = vec4(color, alpha);
}
`;

/**
 * Sculptural 3D Refractive Xenon Doublet Lens & Atomic Orbital Gimbal for the Hero.
 * Strict CSP default-src 'self' (setSize(w, h, false)), pauses when scrolled offscreen.
 */
export function XenonHeroLens3D() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch {
      return;
    }
    renderer.setClearColor(0x000000, 0);

    const scene = new Scene();
    const camera = new PerspectiveCamera(36, 1, 0.1, 40);
    camera.position.set(0, 0, 5.2);

    const root = new Group();
    scene.add(root);

    const uniforms = {
      uTime: { value: 0 },
      uPhase: { value: 0 },
      uPointer: { value: new Vector2(0, 0) },
    };

    const lensGeo = new SphereGeometry(1.12, 48, 32);
    const lensMat = new ShaderMaterial({
      vertexShader: FRESNEL_VERT,
      fragmentShader: FRESNEL_FRAG,
      uniforms,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });
    const lensMesh = new Mesh(lensGeo, lensMat);
    lensMesh.scale.set(1, 1, 0.36);
    root.add(lensMesh);

    const ringGeo = new TorusGeometry(1.52, 0.011, 16, 96);
    const innerGeo = new TorusGeometry(0.86, 0.008, 12, 72);
    const ringMatCyan = new MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.52,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    const ringMatIce = new MeshBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.38,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    const ringMatCobalt = new MeshBasicMaterial({
      color: 0x2563eb,
      transparent: true,
      opacity: 0.44,
      blending: AdditiveBlending,
      depthWrite: false,
    });

    const r1 = new Mesh(ringGeo, ringMatCyan);
    r1.rotation.set(1.08, 0.25, 0);
    const r2 = new Mesh(ringGeo, ringMatIce);
    r2.rotation.set(1.08, 0.25, Math.PI / 3);
    const r3 = new Mesh(ringGeo, ringMatCobalt);
    r3.rotation.set(1.08, 0.25, (Math.PI * 2) / 3);
    const rInner = new Mesh(innerGeo, ringMatIce);

    root.add(r1, r2, r3, rInner);

    const reduced = prefersReducedMotion();
    let visible = true;
    let raf = 0;
    const targetPointer = new Vector2(0, 0);
    const smoothPointer = new Vector2(0, 0);
    const start = performance.now();

    const resize = () => {
      const w = Math.max(180, wrap.clientWidth || 420);
      const h = Math.max(180, wrap.clientHeight || 420);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      if (reduced) renderer.render(scene, camera);
    };

    const renderFrame = (now: number) => {
      if (!visible || document.hidden) {
        raf = 0;
        return;
      }
      const t = (now - start) * 0.001;
      const frame = getOpticalFrame();
      smoothPointer.lerp(targetPointer, 0.06);

      uniforms.uTime.value = t;
      uniforms.uPhase.value = frame.progress;
      uniforms.uPointer.value.copy(smoothPointer);

      root.rotation.y = smoothPointer.x * 0.32 + t * 0.12 + frame.progress * 0.9;
      root.rotation.x = -smoothPointer.y * 0.24 + frame.velocity * 0.25;
      r1.rotation.z = t * 0.14;
      r2.rotation.z = Math.PI / 3 - t * 0.11;
      r3.rotation.z = (Math.PI * 2) / 3 + t * 0.09;
      rInner.rotation.z = -t * 0.18 - frame.progress * 1.4;

      renderer.render(scene, camera);
      raf = window.requestAnimationFrame(renderFrame);
    };

    const kick = () => {
      if (!reduced && visible && !document.hidden && !raf) {
        raf = window.requestAnimationFrame(renderFrame);
      }
    };

    const onPointer = (e: PointerEvent) => {
      targetPointer.set(
        (e.clientX / Math.max(window.innerWidth, 1)) * 2 - 1,
        -((e.clientY / Math.max(window.innerHeight, 1)) * 2 - 1),
      );
    };

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              visible = Boolean(entries[0]?.isIntersecting);
              if (visible) kick();
            },
            { threshold: 0.01 },
          )
        : undefined;
    io?.observe(wrap);

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(resize)
        : undefined;
    ro?.observe(wrap);
    resize();

    const onVis = () => {
      if (!document.hidden) kick();
    };
    window.addEventListener("pointermove", onPointer, { passive: true });
    document.addEventListener("visibilitychange", onVis);

    if (reduced) {
      renderer.render(scene, camera);
    } else {
      kick();
    }

    return () => {
      window.cancelAnimationFrame(raf);
      io?.disconnect();
      ro?.disconnect();
      window.removeEventListener("pointermove", onPointer);
      document.removeEventListener("visibilitychange", onVis);
      lensGeo.dispose();
      lensMat.dispose();
      ringGeo.dispose();
      innerGeo.dispose();
      ringMatCyan.dispose();
      ringMatIce.dispose();
      ringMatCobalt.dispose();
      renderer.dispose();
    };
  }, []);

  return (
    <div ref={wrapRef} className="xe-lens3d-wrap" aria-hidden="true">
      <canvas ref={canvasRef} className="xe-lens3d-canvas" />
    </div>
  );
}

/**
 * Focused 3D Xenon Optical Prism & Collimator Assembly anchored inside #process.
 * Continuously morphs across opticalBus.processScrub (0.0 -> 1.0) through 4 mechanical detents.
 */
export function XenonPrismStage3D() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch {
      return;
    }
    renderer.setClearColor(0x000000, 0);

    const scene = new Scene();
    const camera = new PerspectiveCamera(34, 1.8, 0.1, 40);
    camera.position.set(0, 0, 5.4);

    const assembly = new Group();
    scene.add(assembly);

    const uniforms = {
      uTime: { value: 0 },
      uPhase: { value: 0 },
      uPointer: { value: new Vector2(0, 0) },
    };

    const crystalGeo = new CylinderGeometry(0.76, 0.76, 1.32, 6, 1);
    const crystalMat = new ShaderMaterial({
      vertexShader: FRESNEL_VERT,
      fragmentShader: FRESNEL_FRAG,
      uniforms,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });
    const crystal = new Mesh(crystalGeo, crystalMat);
    const edgeGeo = new EdgesGeometry(crystalGeo);
    const edgeMat = new LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.36,
    });
    const crystalEdges = new LineSegments(edgeGeo, edgeMat);
    crystal.add(crystalEdges);
    assembly.add(crystal);

    const ringGeoA = new TorusGeometry(1.08, 0.013, 14, 72);
    const ringGeoB = new TorusGeometry(1.36, 0.009, 12, 72);
    const ringMatA = new MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.44,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    const ringMatB = new MeshBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.28,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    const ringA = new Mesh(ringGeoA, ringMatA);
    const ringB = new Mesh(ringGeoB, ringMatB);
    assembly.add(ringA, ringB);

    // Input converging optical rays + single collimated exit beam
    const rayGeo = new CylinderGeometry(0.008, 0.008, 2.2, 8);
    const rayMatIn = new MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.26,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    const rayMatOut = new MeshBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.54,
      blending: AdditiveBlending,
      depthWrite: false,
    });

    const inputRays = new Group();
    for (let i = 0; i < 4; i++) {
      const m = new Mesh(rayGeo, rayMatIn);
      const offset = (i - 1.5) * 0.26;
      m.position.set(-1.75, offset, 0);
      m.rotation.z = Math.PI / 2 - offset * 0.22;
      inputRays.add(m);
    }
    const exitBeam = new Mesh(rayGeo, rayMatOut);
    exitBeam.position.set(1.85, 0, 0);
    exitBeam.rotation.z = Math.PI / 2;
    assembly.add(inputRays, exitBeam);

    const reduced = prefersReducedMotion();
    let visible = true;
    let raf = 0;
    let smoothScrub = 0;
    const targetPointer = new Vector2(0, 0);
    const smoothPointer = new Vector2(0, 0);
    const start = performance.now();

    const resize = () => {
      const w = Math.max(240, wrap.clientWidth || 560);
      const h = Math.max(180, wrap.clientHeight || 280);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      if (reduced) renderer.render(scene, camera);
    };

    const renderFrame = (now: number) => {
      if (!visible || document.hidden) {
        raf = 0;
        return;
      }
      const t = (now - start) * 0.001;
      const frame = getOpticalFrame();
      smoothScrub += (frame.processScrub - smoothScrub) * 0.1;
      smoothPointer.lerp(targetPointer, 0.07);

      uniforms.uTime.value = t;
      uniforms.uPhase.value = smoothScrub;
      uniforms.uPointer.value.copy(smoothPointer);

      // 4-phase mechanical alignment driven continuously by processScrub (0 -> 1)
      const faceSeal = Math.max(0, (smoothScrub - 0.68) / 0.32);
      crystal.rotation.x = 0.45 + smoothScrub * 1.12 + smoothPointer.y * 0.18;
      crystal.rotation.y = t * 0.22 + smoothScrub * Math.PI * 1.5 + smoothPointer.x * 0.24;
      crystal.rotation.z = (1 - faceSeal) * 0.36;

      ringA.rotation.x = 0.55 + smoothScrub * 1.57;
      ringA.rotation.y = -t * 0.18 + smoothScrub * 2.1;
      const gateScale = 1.0 - Math.sin(smoothScrub * Math.PI) * 0.16;
      ringA.scale.setScalar(gateScale);

      ringB.rotation.x = -0.42 + smoothScrub * 1.24;
      ringB.rotation.y = t * 0.14 - smoothScrub * 1.8;

      // Scattered input rays compress toward 0 as scrub progresses
      inputRays.scale.y = Math.max(0.18, 1 - smoothScrub * 0.82);
      rayMatIn.opacity = Math.max(0.06, 0.28 * (1 - faceSeal));
      rayMatOut.opacity = 0.36 + smoothScrub * 0.34;
      assembly.position.x = 0.28 + smoothPointer.x * 0.14;
      assembly.position.y = smoothPointer.y * 0.1;

      renderer.render(scene, camera);
      raf = window.requestAnimationFrame(renderFrame);
    };

    const kick = () => {
      if (!reduced && visible && !document.hidden && !raf) {
        raf = window.requestAnimationFrame(renderFrame);
      }
    };

    const onPointer = (e: PointerEvent) => {
      targetPointer.set(
        (e.clientX / Math.max(window.innerWidth, 1)) * 2 - 1,
        -((e.clientY / Math.max(window.innerHeight, 1)) * 2 - 1),
      );
    };

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              visible = Boolean(entries[0]?.isIntersecting);
              if (visible) kick();
            },
            { threshold: 0.01 },
          )
        : undefined;
    io?.observe(wrap);

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(resize)
        : undefined;
    ro?.observe(wrap);
    resize();

    const onVis = () => {
      if (!document.hidden) kick();
    };
    window.addEventListener("pointermove", onPointer, { passive: true });
    document.addEventListener("visibilitychange", onVis);

    if (reduced) {
      crystal.rotation.set(0.55, 0.4, 0.25);
      renderer.render(scene, camera);
    } else {
      kick();
    }

    return () => {
      window.cancelAnimationFrame(raf);
      io?.disconnect();
      ro?.disconnect();
      window.removeEventListener("pointermove", onPointer);
      document.removeEventListener("visibilitychange", onVis);
      crystalGeo.dispose();
      crystalMat.dispose();
      edgeGeo.dispose();
      edgeMat.dispose();
      ringGeoA.dispose();
      ringGeoB.dispose();
      ringMatA.dispose();
      ringMatB.dispose();
      rayGeo.dispose();
      rayMatIn.dispose();
      rayMatOut.dispose();
      renderer.dispose();
    };
  }, []);

  return (
    <div ref={wrapRef} className="xe-prism-layer" aria-hidden="true">
      <canvas ref={canvasRef} className="xe-prism-canvas" />
    </div>
  );
}
