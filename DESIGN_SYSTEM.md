# XENON // OPTICAL COLLIMATOR (Design System v2.1)

> **Product Identity:** Xenon | Release Security Review
> **Unified Metaphor:** An Optical Collimator powered by Xenon (Xe-54) arc light. Scattered, noisy SARIF light enters an anodized dark chassis, passes through a precision slit aperture, and locks into calibrated, parallel, human-verified focus.
> **Dual-Surface Architecture:** Public Product Stage (`#product` / `#`) and Live Workspace Console (`#console/review`, `#console/tickets`, `#console/compare`, `#console/ledger`, `#console/connect`) sharing one borderless tonal hardware language.

---

## 1. Locked Self-Hosted Typography Trio (`@fontsource`, Zero CDN)

Source of truth: `apps/web/src/styles/tokens.css`.

| Role | Package | Font Family | Rules |
|---|---|---|---|
| **Display & Monumental Headlines** | `@fontsource-variable/rethink-sans` | `Rethink Sans Variable` | Weights `400` to `800` (upright + true variable italic `wght-italic.css`). Centered two-line editorial hero contrast (`Every security decision,` upright paired with italic ice-cyan `sealed.`), tight tracking (`-0.042em`). |
| **UI, Body, Tables, Counts, Paths & Hashes** | `@fontsource-variable/manrope` | `Manrope Variable` | Weights `200` to `800`. `font-variant-numeric: tabular-nums` enforced across all counts, metrics, file paths, rule IDs, hashes, and code blocks so every `0` renders as a clean open oval (zero dotted or slashed zeros). |

---

## 2. Borderless Tonal Surface Hierarchy (Zero Wireframe Boxes)

Hierarchy is built strictly through tonal elevation, top specular edge catch (`--xe-sheen`), and negative space. Four-sided `1px solid` outline boxes around cards, pills, and buttons are forbidden.

| Token | Hex / Value | Purpose |
|---|---|---|
| `--xe-canvas` | `#090B10` | Primary anodized optical chassis |
| `--xe-well` | `#0F131B` | Recessed code chambers, form inputs, secondary wells |
| `--xe-panel` | `#141A24` | Elevated tonal instrument panels |
| `--xe-elevated` | `#1B2331` | Active focus surfaces and hover pills |
| `--xe-dock-bg` | `rgba(16, 21, 30, 0.84)` | Floating pill navigation dock |
| `--xe-divider` | `rgba(243, 245, 248, 0.065)` | Sparse single-edge `border-top` row dividers only |
| `--xe-ink` | `#F3F5F8` | Primary Alabaster ink and high-contrast CTA fill (`#090B10` ink) |
| `--xe-ink-secondary` | `#9CA7B8` | Secondary copy ink |
| `--xe-accent` | `#4CC3FF` | Single brand optical accent (Xenon Xe-54 Arc) |
| `--xe-critical` / `--xe-warning` / `--xe-advisory` / `--xe-verified` | `#F43F5E` / `#F59E0B` / `#60A5FA` / `#10B981` | Semantic triage inks rendered as `2px` vertical optical bars |

---

## 3. Floating Capsule Navbar & Monumental Typography

- **Floating Pill Dock & Centered Plasma Hero:** Centered `1200px` max-width sticky floating pill bar (`height: 58px`, `border-radius: 999px`, `backdrop-filter: blur(20px)`, zero wireframe `border`) opening onto a full-viewport centered hero (`#product`) with ambient `XenonHeroOrb` Fresnel rings, dual `999px` pill CTAs (`Open workspace` + smoked dark-glass `Import SARIF`), and a panoramic floating SHA-256 seal & telemetry dock underneath.
- **Elevated Workspace Command Deck (`#console/*`):** Sculpted recessed Agent Command Pod (`xe-command-pod`), 2D Canvas stacked `SeveritySpectrum` bar + proportional density bars inside `InteractiveConstellation`, icon-led 4-metric telemetry ribbon with soft vertical specular hairlines, and color-coded left optical severity edge bars on `Findings` and `Tickets`.
- **Luminous Monumental Footer (`XENON`):** Full-width `Rethink Sans Variable` display wordmark rendered with high-contrast Alabaster-to-Xenon metallic gradient (`#F4F7FC -> #CBD8EE -> #38BDF8`) and tilted middle `N`. Dark-on-dark invisible display typography is forbidden.

---

## 4. Three.js Collimator & True Scroll Choreography (100% CSP `'self'`)

- **Visible Three.js GLSL Stage (`collimator.tsx` + `collimator.glsl.ts`):** Mounted only on `#product` (code-split lazy chunk `z-collimator-*.js`). Renders volumetric Xe-54 optical caustics, coated-lens pointer refraction (`uPointer`), and 3-phase scroll beam convergence (`uScroll`). Calls `renderer.setSize(w, h, false)` (zero inline styles), caps DPR at `2`, respects `prefers-reduced-motion: reduce`, and disposes all GPU resources immediately upon entering `#console/*`.
- **Native CSS Scroll-Driven Animations & `260vh` Pinned Stage:**
  - Top `2px` Xenon scroll-progress laser line driven by `animation-timeline: scroll(root)`.
  - Hero cryptographic interferogram `<Seal large>` rotates smoothly with scroll via `animation-timeline: view()`.
  - `#workflow` runs inside a true `260vh` sticky scroll track (`position: sticky`) that steps through `Deduplicate`, `Verify`, `Authorize`, and `Compare` as the user scrolls, paired with scroll-driven reveals across every section below the fold.
  - Self-hosted optical film grain (`apps/web/public/optical-grain.svg`, `opacity: 0.025`, zero `data:` URIs).

---

## 5. Forbidden AI-Slop Patterns (Hard Bans)

The following patterns are explicitly banned across all surfaces:
1. **Wireframe Outline Clutter:** Never wrap buttons, navbar chips, badges, cards, or panels in 4-sided `1px solid` outline boxes. Use tonal surface elevation and sparse single-edge `border-top` dividers between data rows only.
2. **Numbered AI Layouts:** Never render `01 / 02 / 03 / 04` numbered step cards, numbered chapter rails (`01 / INGEST`), or `STAGE 01` micro-stamps. Use plain functional engineering verbs and nouns.
3. **All-Caps Monospace Badge Spam:** Never plaster boxed uppercase monospace tags (`XE-54 // APERTURE SEAL`, `LOCAL SERVER VAULT`, `GEMINI 2.5 FLASH`) above headings or cards. Reserve monospace exclusively for real code paths, rule IDs, hashes, and terminals.
4. **Dark-on-Dark Display Type:** Never render monumental or display typography in low-contrast dark fills against the `#090B10` canvas.
5. **Boring Static / Fake Scrollytelling:** Marketing sections must exhibit real scroll-coupled optical motion (Three.js scroll uniforms, `animation-timeline: scroll/view`, and genuine multi-viewport sticky travel) while honoring `prefers-reduced-motion`.
6. **CSP & Copy Hygiene Violations:** Zero inline `style` attributes, zero `data:image/` URIs, zero circular glowing status dots, zero purple/violet gradients, zero em-dashes, zero en-dashes, and zero middle-dots in rendered UI.


## 6. CSP-Safe Motion System & Upstream Console Surfaces (v4)
- **Zero-Inline-Style Motion Engine (`apps/web/src/motion.ts`):**
  - **WAAPI FLIP Layout Morphing (`useFlipList`):** Smoothly animates `[data-flip-id]` position changes on `File Hotspots` (`Frequency` <-> `Severity`), `Findings` severity/search filtering, `Review` proposal queue advances, and `Tickets` kanban transitions (`Open Remediation` <-> `Confirmed fixed`) using `Element.prototype.animate()` with zero `element.style` writes.
  - **WAAPI Staggered Entrances (`useStaggerEntrance`):** Cascades console cards, compare delta cards, connect modules, and ledger entries (`32ms` step, capped at `220ms`) without leaving lingering fill states.
  - **Same-Document View Transitions (`runViewTransition`):** Wraps discrete interactive tab toggles (`#product` CLI/MCP switcher) in `document.startViewTransition` + `flushSync` with `180ms` compositor cross-fade (`::view-transition-old/new(root)`).
  - **CSS `@starting-style` & Busy Optical Beam (`apps/web/style.css`):** Native `<dialog>` modals/drawers, `::backdrop`, `Chat` drawer, and `<details>` disclosures glide in via `@starting-style`; active async operations trigger a `2px` Xenon optical scanning sweep along `.console[data-busy="true"] .bar::after`.
  - **Animated 2D Canvas Telemetry:** `SeverityRingChart` sweeps arcs via `requestAnimationFrame` cubic-out easing with hover-linked severity emphasis; `DensityBar` interpolates bar widths smoothly on sort/hover changes.
  - **Tactile Micro-Physics (`pulseControl`, `recoilElement`):** Copy-button confirmation pulse and Tamper Bench horizontal optical recoil when a hash link breaks.
  - **Reduced Motion:** All WAAPI, View Transition, Canvas, and CSS scroll/view timelines degrade cleanly under `prefers-reduced-motion: reduce`.
- **Upstream Multi-Provider, Passkey, Runner & Checkpoint Surfaces (`origin/main` `34503bb`):**
  - `#console/connect` integrates `Account` (passkeys & workspace switching), `Runners` (machine pairing, container jobs, Terraform plan approval, production site checks), and `Engine` (Anthropic, OpenAI, Gemini, or compatible BYOK provider configuration & capability probe) inside `.xe-connect-card` borderless matte `#0f1422` surfaces with `#0a0e18` recessed wells.
  - `#console/compare` surfaces per-finding follow-up scan coverage (`Scan looked for it`, `Scan did not look`, `Scan does not say`).
  - `#console/ledger` adds external checkpoint verification (`Check it outside this server`) and offline workspace log export (`xenon-log-*.json` for `node apps/verify/main.ts`).


## 7. Upstream `47f8da0` Sync, Official Atomic Logo & Interactive Workflow Timeline (v5)
- **Official Atomic Xenon Orbital Logo ([`icon.svg`](apps/web/public/icon.svg) & `Wordmark` in [`parts.tsx`](apps/web/src/parts.tsx)):** Adopted upstream's 3-ellipse orbital geometry (`rx=14 ry=5.5`, `rotate(60)` & `rotate(120)`) with non-scaling stroke accents aligned to the Xenon dark optical palette.
- **Interactive Step-by-Step Workflow Timeline ([`workflow-stage.tsx`](apps/web/src/workflow-stage.tsx)):** Replaced the static card stack with a sticky vertical optical timeline + live simulated right-hand stage tracing one concrete PasarKita finding (`XE-101` at `checkout/payment.ts:81`) across 4 interactive/animated stages (*Clean scanner noise*, *Mask paths before AI*, *Human approves the ticket*, *Verify fix and seal log*), preserving the `tests/live.ts` `1024x672` sticky geometry and `prefers-reduced-motion` static fallback contracts.
- **Upstream Connectors, Probes, Webhooks & Client Normalizer:** Integrated `Hooks` (`apps/web/src/hooks.tsx`), `ProbeForm` (`apps/web/src/probe.tsx`), live `Runners` site progress & `Probe now` polling (`apps/web/src/runners.tsx`), `Sheet` 100 MB client-side `normalize()` (`apps/web/src/sheet.tsx`), `Review`/`Compare` `dropped`/`afterDropped` alerts and `Tickets` GitHub/Jira/Linear export (`Send` in `apps/web/src/tickets.tsx`).

## 8. Hero Footnote Cleanup & Scroll-Driven Virtual Cursor Mini-App (v5.1)
- **Hero Seal Footnote (`.xe-hero-seal-line`):** Replaced the smoked-glass rounded pill capsule badge with a bare, borderless inline footnote link (`Verified seal, entry N hash`), eliminating badge clutter below the dual Hero CTAs while preserving `.hero code`.
- **Miniature Interactive App + Scroll-Driven Virtual Cursor (`apps/web/src/workflow-stage.tsx`):** Rebuilt `#process` into a visual-first 80% UI / 20% copy miniature Xenon window (`.xe-demo-window`) with a pure-CSS + WAAPI animated ghost mouse cursor (`.xe-ghost-cursor`) gliding smoothly via scroll progress, clicks, or auto-play directly onto **`Import SARIF`**, **`Run analysis`**, **`Approve`**, and **`Confirm fixed`** with click-depress and expanding cyan ripple feedback (zero inline styles, hidden under `prefers-reduced-motion: reduce`).

## 9. Upstream `12b2fd1` Sync, Obsidian-Cobalt Bento Console & Beginner Visual Story (v6)
- **Obsidian-Cobalt Bento App Shell (`#console/*`):** Upgraded the workspace into a 2-column app shell (`236px` sticky left rail `.xe-sidebar` with single `<nav aria-label="Workspace">` + full-bleed sticky topbar `.xe-topbar`) styled strictly in Xenon's obsidian `#060910` / `#0d1321`, cobalt `#2563EB`, ice-cyan `#38BDF8`, and alabaster `#F4F7FC` palette (zero purple, zero wireframe outlines, zero circular glowing dots).
- **Review 3-Row Bento Architecture:**
  - Row 1 (`.xe-bento-hero-row`): Featured atmospheric cobalt triage command card (`.xe-bento-command`), 2D Canvas radial severity gauge (`.xe-bento-gauge`) with interactive `9x3px` optical tick filters, and `Triage Metrics` 2x2 inset micro-squares (`.xe-bento-quad`).
  - Row 2 (`.xe-hotspot-bento`): DPR-scaled 2D Canvas vertical optical column & spline curve chart (`HotspotChartCanvas`) with floating dark callout card and WAAPI FLIP synced hotspot list.
  - Row 3: Full-width findings ledger with keyboard triage (`j`/`k`/`Enter`/`/`).
  - Elevated `Tickets` 3-tile summary strip (`.xe-summary-trio`), `Compare` 2D Canvas stacked `CompareProportionBar`, and `Ledger` 2-column receipt bento (`.xe-ledger-bento`).
- **Beginner-Friendly Visual Primer & Chill Scroll (`#product`):** Softened Three.js scroll interpolation (`lerp 0.055`, velocity damping `0.10`), expanded section spacing (`clamp(112px, 14vh, 176px)`) and `#process` sticky runway (`320vh`), replaced the cryptic 3-line text manifesto with 3 visual-first dark smoked-glass diagrams (`#primer`), clarified the `#process` heading to `"Watch one bug go from noisy scan to sealed fix."` with a 4-segment visual progress rail, and reordered sections progressively (`#product` -> `#primer` -> `#process` -> `#privacy` -> `#capabilities` -> `#verify` -> `#limits`).
- **Upstream `12b2fd1` Frontend Integration (Zero Backend Drift):** Wired `Engage`, `Integrations`, `Hooks` post-passkey reload, `ScanRepo`, `Live probing`, and unified Web + Runner `Tickets` dispatch strictly inside `apps/web/`.

## 10. Lenis Inertia, Scrubbed Optical Storytelling, 3D Accents & Curtain Footer (v7)
- **Lenis Inertia + Paused-WAAPI Scrub Engine (`apps/web/src/optical-motion.ts`):** Smooth wheel momentum (`lenis`, `lerp: 0.088`) synced into a single-RAF `opticalBus` driving GPU-composited paused WAAPI timelines (`transform`, `opacity`, `clipPath` via `anim.currentTime`) with zero inline `style` mutations (100% CSP `default-src 'self'` compliant). Powers masked line-by-line reveals (`useMaskedLines`), Hero multi-layer depth departure (`useHeroScrub`), parallax depth & velocity momentum tilt (`useParallaxDepth`), and orthogonal 3D pointer tilt on showcase cards (`usePointerTilt3D`).
- **Focused Sculptural Three.js Accents (`apps/web/src/xenon-3d-accents.tsx`):** Code-split into `assets/z-*.js` (`setSize(w, h, false)`, paused offscreen via `IntersectionObserver`, disposed on unmount). Includes `XenonHeroLens3D` (refractive Fresnel doublet lens + 3 atomic orbital gimbal rings) and `XenonPrismStage3D` (hexagonal optical crystal + coaxial aperture rings + converging input/output beams scrubbed 1:1 across `#process`).
- **Flagship Pinned Scrubbed Sequence (`#process` in `apps/web/src/workflow-stage.tsx`):** `380vh` desktop runway where 4 simultaneously mounted UI plates, duplicate-chip compression, `clip-path` path redaction wipe, virtual optical cursor, and the 3D prism continuously morph as the user scrolls (`Four stages. Zero blind trust.`).
- **Section-Coupled Optical Shader (`collimator.tsx` + `collimator.glsl.ts`):** Preserves the existing Xenon optical collimator shader while coupling `uFocusX`, `uSection`, and `uTamper` directly to live Lenis section positions and `#verify` seal integrity (triggering a subtle chromatic fault wave when a seal breaks).
- **Pixel-Locked Curtain Footer Reveal:** Translucent refractive foreground sections inside `.xe-curtain-stage` glide smoothly upward to reveal the fixed `.xe-footer` underneath via synchronized CSS token height (`--xe-footer-h: 472px`) and scrubbed `clip-path` + inner parallax lift, degrading cleanly to normal static flow on `< 980px` and `prefers-reduced-motion: reduce`.
