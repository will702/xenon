export const COLLIMATOR_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const COLLIMATOR_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec2 vUv;

uniform float uTime;
uniform vec2 uResolution;
uniform vec2 uPointer;
uniform float uScroll;
uniform float uVelocity;
uniform float uBusy;
uniform float uFocusX;
uniform vec4 uSection;
uniform float uTamper;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 uv = vUv;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

  // Smooth coated-lens tilt & scroll-velocity kinetic lens warp
  float vel = abs(uVelocity);
  vec2 lensOffset = uPointer * vec2(0.09, 0.06) + vec2(0.0, uVelocity * 0.08);
  vec2 q = p - lensOffset;
  q.y *= 1.0 - vel * 0.12;

  // 4 Scroll-coupled optical regimes:
  // 0.00 -> 0.22: Centered sapphire-cyan plasma iris & orbital lens rings
  // 0.22 -> 0.55: 3D Z-depth zooming tunnel rings & 3 parallel collimated beams
  // 0.55 -> 0.82: Crossed optical interferometer diffraction waves
  // 0.82 -> 1.00: Razor-sharp glowing Xenon monument horizon
  float collimate = smoothstep(0.14, 0.50, uScroll);
  float interf = smoothstep(0.46, 0.66, uScroll) * (1.0 - smoothstep(0.76, 0.94, uScroll));
  float lockDatum = smoothstep(0.70, 0.96, uScroll);

  // Obsidian-Sapphire & Xenon Plasma palette (zero purple)
  vec3 colVoid   = vec3(0.0235, 0.0314, 0.0549); // #06080E
  vec3 colDepth  = vec3(0.0431, 0.0784, 0.1569); // #0B1428
  vec3 colCobalt = vec3(0.1451, 0.3882, 0.9216); // #2563EB
  vec3 colCyan   = vec3(0.2196, 0.7412, 0.9725); // #38BDF8
  vec3 colIce    = vec3(0.7294, 0.9020, 0.9922); // #BAE6FD
  vec3 colCore   = vec3(0.9569, 0.9686, 0.9882); // #F4F7FC

  float t = uTime * 0.30;

  // Volumetric refractive plasma ribbons
  float w1 = sin(q.y * 12.0 + q.x * 5.2 - t * 1.4 - uScroll * 8.0 + sin(q.x * 3.1 + t) * 1.3);
  float w2 = sin(q.y * 21.0 - q.x * 7.8 + t * 0.95 + uScroll * 5.5 + cos(q.y * 4.2 - t * 0.7) * 1.1);
  float w3 = cos((q.x * 0.85 + q.y * 1.15) * 10.5 - t * 1.15 + uVelocity * 4.5);
  float caustic = pow(clamp(0.5 + 0.5 * (w1 * 0.48 + w2 * 0.34 + w3 * 0.18), 0.0, 1.0), 2.3);

  // Ambient sapphire-cobalt plasma field centered on section-coupled optical axis
  vec2 focal = vec2(uFocusX * 0.34, mix(0.06, 0.0, lockDatum));
  float distFocal = length((q - focal) * vec2(0.72, 1.05));
  float ambientGlow = exp(-distFocal * 1.55);

  // Cursor-reactive coated lens flare
  float cursorDist = length(p - uPointer * vec2(0.45 * aspect, 0.42));
  float cursorFlare = exp(-cursorDist * 2.5) * 0.26;

  // Vertical central collimator aperture slit (sharpens in #privacy X-Ray split)
  float privacyBoost = uSection.y;
  float distSlit = abs(q.x - focal.x);
  float slitWidth = mix(mix(0.024, 0.007, collimate), 0.0045, privacyBoost);
  float slitMask = exp(-pow(distSlit / max(slitWidth, 0.0028), 2.0));
  float slitHalo = exp(-distSlit * mix(2.3, 4.2, max(collimate, privacyBoost))) * (1.0 - lockDatum * 0.55);

  // Phase 1: Dispersed volumetric plasma caustics
  float scatterEnv = (1.0 - collimate * 0.65) * (1.0 - lockDatum * 0.80);
  float dispersed = caustic * ambientGlow * scatterEnv;

  // Phase 2: 3D Z-depth zooming concentric optical tunnel rings driven by uScroll
  float ringR = length(q - focal);
  float tunnelRings = 0.0;
  float tunnelChromaR = 0.0;
  float tunnelChromaB = 0.0;
  for (int i = 0; i < 4; i++) {
    float z = fract(float(i) * 0.25 - uScroll * 2.4 + t * 0.07);
    float rad = mix(0.08, 1.12, z);
    float fade = sin(z * 3.14159);
    float thick = mix(0.006, 0.018, z) + vel * 0.008;
    tunnelRings += exp(-pow((ringR - rad) / thick, 2.0)) * fade * 0.22;
    // Scroll-velocity prismatic chromatic dispersion across aperture edges
    tunnelChromaR += exp(-pow((ringR - (rad + vel * 0.024)) / thick, 2.0)) * fade * vel * 0.26;
    tunnelChromaB += exp(-pow((ringR - (rad - vel * 0.024)) / thick, 2.0)) * fade * vel * 0.30;
  }

  // Scroll-velocity radial optical shockwave ripple
  float ripple = pow(0.5 + 0.5 * sin(ringR * 26.0 - uScroll * 22.0 - t * 2.4), 4.0)
    * exp(-ringR * 1.4) * vel * 0.35;

  // Three parallel collimated Xenon plasma beams
  float beamSpread = mix(0.24, 0.0, lockDatum);
  float yRefract = q.y + (1.0 - collimate) * 0.055 * sin(q.x * 3.8 + t);
  float bTop = exp(-pow((yRefract - beamSpread) / mix(0.058, 0.015, collimate), 2.0));
  float bMid = exp(-pow(yRefract / mix(0.05, 0.013, collimate), 2.0));
  float bBot = exp(-pow((yRefract + beamSpread) / mix(0.058, 0.015, collimate), 2.0));

  float threeBeams = (bTop * 0.75 + bMid * 1.0 + bBot * 0.75) * collimate * (1.0 - lockDatum * 0.55);
  float beamCore = (
    exp(-pow((yRefract - beamSpread) / 0.0032, 2.0)) * 0.6 +
    exp(-pow(yRefract / 0.0028, 2.0)) * 0.95 +
    exp(-pow((yRefract + beamSpread) / 0.0032, 2.0)) * 0.6
  ) * collimate * (1.0 - lockDatum * 0.45);

  // Phase 3: Crossed interferometer diffraction grid in Privacy / Verify zone
  float gridX = exp(-pow(abs(fract(q.x * 3.0 + 0.5) - 0.5) / 0.018, 2.0));
  float gridY = exp(-pow(abs(fract(q.y * 3.0 + 0.5) - 0.5) / 0.018, 2.0));
  float interfWave = (gridX * 0.35 + gridY * 0.35) * ambientGlow * interf * 0.42;

  // Phase 4: Glowing horizontal optical calibration horizon
  float datumGlow = exp(-abs(q.y) * 9.0) * lockDatum;
  float datumCore = exp(-pow(q.y / 0.0032, 2.0)) * lockDatum;

  // Primary static coated-lens halo rings
  float ringOuter = exp(-pow((ringR - 0.48) / 0.014, 2.0)) * 0.14 * (1.0 - lockDatum * 0.5);
  float ringInner = exp(-pow((ringR - 0.28) / 0.01, 2.0)) * 0.11 * (1.0 - lockDatum * 0.6);

  float busyBoost = 1.0 + uBusy * 0.24 + vel * 0.22;
  float processBoost = 1.0 + uSection.x * 0.24;
  float verifyBoost = 1.0 + uSection.z * 0.35;
  float footerGlow = max(lockDatum, uSection.w * 0.92);
  vec3 colFault = vec3(0.9569, 0.2824, 0.4196); // #F4486B tamper fault stress
  vec3 ringTint = mix(colCyan, colFault, uTamper * 0.72);
  vec3 color = mix(colVoid, colDepth, ambientGlow * 0.80);

  color += colCobalt * dispersed * 0.42 * busyBoost;
  color += colCyan * dispersed * 0.28 * busyBoost;
  color += colCobalt * slitHalo * (0.24 + privacyBoost * 0.16) * busyBoost;
  color += colCyan * slitHalo * (0.22 + privacyBoost * 0.20) * busyBoost;
  color += mix(colCyan, colCore, 0.52) * slitMask * (0.34 + privacyBoost * 0.32 - lockDatum * 0.16) * busyBoost;
  color += mix(colCobalt, colCyan, 0.65) * threeBeams * 0.42 * processBoost * busyBoost;
  color += mix(colIce, colCore, 0.6) * beamCore * 0.56 * processBoost * busyBoost;
  color += ringTint * (tunnelRings + ringOuter + ringInner) * verifyBoost;
  color += colIce * tunnelChromaR;
  color += colCobalt * tunnelChromaB;
  color += ringTint * ripple;
  color += ringTint * interfWave * verifyBoost;
  color += colFault * uTamper * ambientGlow * 0.18;
  color += mix(colCobalt, colCyan, 0.7) * exp(-abs(q.y) * 9.0) * footerGlow * 0.38 * busyBoost;
  color += colCore * exp(-pow(q.y / 0.0032, 2.0)) * footerGlow * 0.80 * busyBoost;
  color += mix(colCobalt, colCyan, 0.5) * cursorFlare;

  // Subtle central legibility pocket behind centered hero headline at top of page
  float centerPocket = smoothstep(0.08, 0.62, length((p - vec2(0.0, 0.05)) * vec2(0.75, 1.15)));
  float heroCalm = mix(0.74, 1.0, mix(centerPocket, 1.0, collimate));
  color *= heroCalm;

  // Deep cinema vignette
  float vignette = 1.0 - smoothstep(0.62, 1.48, length(p * vec2(0.68, 1.0)));
  color = mix(colVoid, color, clamp(vignette, 0.36, 1.0));

  // Sub-LSB dither to prevent 8-bit dark gradient banding
  color += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;

  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;
