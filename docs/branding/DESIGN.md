# Xenon design

Source of truth: `apps/web/style.css`. This file explains the choices.

## Idea

Security printing. Banknotes use fine rosettes (guilloche) because they are hard to alter unnoticed. Xenon draws one for each log entry from that entry's SHA-256 hash, so an edited record looks different. `src/seal.tsx` reads every parameter from the hash. Never draw a decorative seal from made-up data.

## Color

| Token | Use |
|---|---|
| `--press` #111211 | Page |
| `--plate` #1b1d1b | Cards and panels |
| `--fill`, `--fill-strong` | Inputs, quiet buttons, chips and hover. Translucent paper, so they work on any surface |
| `--paper` #ece9e0 | Text, primary buttons, and full sections that show the human side |
| `--soft` #aeb0a7 | Secondary text |
| `--verdigris` #67c3ab | Verified hashes only (and the text caret) |
| `--rust` #f0886e | Critical findings, errors, broken seals |
| `--ochre` #dcb45c | Warnings |

## Type

Source Serif 4 for page titles, landing headings and summaries, Geist for everything inside the workspace, including card and section headings, JetBrains Mono for hashes, IDs, paths and code only.

## Rules

- Separate with space first, then a change of surface. No outlines on cards, inputs or buttons, and no lines between rows. A drawn line must mean something: a link between two seals, or the drop area.
- Corners: 20px for cards, 10px for controls, full round for chips and counts. Never put a card inside a card.
- Severity and status are tinted chips that always carry a word, never color alone.
- One primary button per task area.
- Show hidden data as a solid bar that contains blanks, never the hidden text.
- State limits in plain words next to the claim they limit. No invented customers, quotes or numbers.
- Two large motions only: the hero seal turning into place, and the process section, which stays put while each step engraves one band of the workspace seal. Both stop under reduced motion.

## Motion

- Motion shows what changed: rows glide when filtered or decided, things that open slide in, a seal that breaks recoils once. Nothing moves just to be seen.
- Curve `--out`, 200 to 360ms. Translate, rotate, scale and opacity; the busy line (its background position) and the dialog backdrop (its colour) are the exceptions.
- CSS first (`@starting-style`, `animation-timeline`), then `element.animate()` in `src/motion.ts`. No animation library, no inline style attributes.
- Without scroll timelines, on small screens or under reduced motion, everything is simply there.
- Everything is self-hosted. The content security policy allows `'self'` only, so no inline fonts or scripts.
