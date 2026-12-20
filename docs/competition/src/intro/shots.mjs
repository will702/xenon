// Satu daftar waktu untuk gambar dan suara. Satuan: frame, 30 per detik.
export const FPS = 30;
export const TOTAL = 1200;
const list = [
  ["engrave", 90],
  ["sarif", 35], ["log", 31], ["hash", 29], ["bits", 27], ["redact", 24],
  ["contour", 22], ["paper", 21], ["stamp", 18], ["ledger", 17], ["seal", 16],
  ["dial", 38, { arc: "Every security" }],
  ["weave", 34, { arc: "decision," }],
  ["sealInk", 33, { arc: "decision," }],
  ["pullback", 60],
  ["card", 57, { text: "Paths are masked before\nthe model reads them.", story: "Paths are\nmasked before\nthe model\nreads them.", dark: true }],
  ["privacy", 138],
  ["card", 45, { text: "A person decides.", story: "A person\ndecides.", dark: false }],
  ["review", 63],
  ["tickets", 72],
  ["card", 51, { text: "Change the past,\nand it shows.", story: "Change the\npast, and\nit shows.", dark: true }],
  ["tamper", 159],
  ["logo", 120],
];
let at = 0;
export const SHOTS = list.map(([name, length, more]) => {
  const shot = { name, start: at, length, ...more };
  at += length;
  return shot;
});
if (at !== TOTAL) throw new Error("Jumlah frame " + at + ", bukan " + TOTAL);
// Kejadian di dalam adegan, dalam frame sejak adegan dimulai.
export const CUES = {
  approve: 50,
  typeFrom: 12, typeTo: 62,
  undo: 132,
};
