// Buat sound.wav dari daftar waktu yang sama: node docs/competition/src/intro/sound.mjs
import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SHOTS, CUES, FPS, TOTAL } from "./shots.mjs";
const here = fileURLToPath(new URL(".", import.meta.url));
const SR = 48000, N = (TOTAL / FPS) * SR, TAU = Math.PI * 2;
const L = new Float64Array(N), Rr = new Float64Array(N), sendL = new Float64Array(N), sendR = new Float64Array(N);
let seed = 7;
const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
function add(at, length, fn, { gain = 1, pan = 0, wet = .25 } = {}) {
  const s = Math.round(at * SR), l = Math.cos((pan + 1) * Math.PI / 4) * gain, r = Math.sin((pan + 1) * Math.PI / 4) * gain;
  for (let i = 0; i < length * SR && s + i < N; i++) { const v = fn(i / SR); L[s + i] += v * l; Rr[s + i] += v * r; sendL[s + i] += v * l * wet; sendR[s + i] += v * r * wet; }
}
const shot = (name) => SHOTS.find((s) => s.name === name).start / FPS;
const fade = (t, length, a, b) => Math.min(1, t / a, Math.max(0, (length - t) / b));
const tone = (at, length, hz, o, a = .6, b = 1.2, bright = .25) => add(at, length, (t) => fade(t, length, a, b) * (Math.sin(TAU * hz * t) + bright * Math.sin(TAU * hz * 2.003 * t) + bright * .5 * Math.sin(TAU * hz * 2.997 * t + Math.sin(t * .7))), o);
const bell = (at, hz, gain, pan = 0) => add(at, 3, (t) => Math.min(1, t * 400) * (Math.exp(-t * 2.2) * Math.sin(TAU * hz * t) + .35 * Math.exp(-t * 4) * Math.sin(TAU * hz * 2.01 * t) + .12 * Math.exp(-t * 9) * Math.sin(TAU * hz * 4.2 * t)), { gain, pan, wet: .5 });
const thump = (at, gain, from = 120, to = 46, length = .5) => { let p = 0; add(at, length, (t) => { p += TAU * (to + (from - to) * Math.exp(-t * 28)) / SR; return Math.min(1, t * 500) * Math.exp(-t * 7 / (length * 2)) * Math.sin(p); }, { gain, wet: .12 }); };
const click = (at, gain, pan = 0, hz = 2400) => add(at, .06, (t) => Math.exp(-t * 130) * (noise() * .5 + Math.sin(TAU * hz * t)), { gain, pan, wet: .3 });
const air = (at, length, gain, up = true) => { let y = 0; add(at, length, (t) => { const x = t / length, k = up ? x : 1 - x; y += (noise() - y) * (.015 + .22 * k * k); return y * (up ? x ** 2.4 * Math.min(1, (length - t) / .02) : (1 - x) ** 2.4); }, { gain, wet: .4 }); };

const sealed = shot("pullback"), logo = shot("logo"), tamper = shot("tamper"), review = shot("review"), privacy = shot("privacy");
// Dasar: D rendah, terbuka di "sealed.", lalu selesai di D mayor pada logo.
tone(0, sealed + .3, 73.42, { gain: .13 }, 2.4, .3);
tone(1, sealed - .7, 110, { gain: .06, pan: -.4 }, 2.4, .3);
tone(7, sealed - 6.7, 146.83, { gain: .045, pan: .4 }, 3, .3);
air(.3, 2.7, .28);
for (const s of SHOTS.filter((s) => s.start >= 90 && s.start < sealed * FPS)) {
  const i = SHOTS.indexOf(s), at = s.start / FPS;
  thump(at, .3 + i * .016); click(at, .12, i % 2 ? .35 : -.35, 1800 + i * 90);
  bell(at, [293.66, 440, 349.23, 523.25, 587.33, 440, 698.46, 587.33, 880, 698.46, 587.33, 440, 349.23][i - 1], .05, i % 2 ? -.3 : .3);
}
air(sealed - 1.1, 1.1, .5);
thump(sealed, .85, 150, 36.7, 1.6);
for (const [hz, pan] of [[73.42, 0], [146.83, -.4], [220, .4], [293.66, 0]]) bell(sealed + .9, hz * 2, .08, pan);
// Bagian produk: denyut pelan dan akor lembut.
for (const [at, end, notes] of [[sealed, review - 1.5, [73.42, 146.83, 220, 261.63]], [review - 1.5, tamper - 1.7, [58.27, 116.54, 174.61, 293.66]], [tamper - 1.7, tamper + 1, [65.41, 130.81, 196, 293.66]]])
  notes.forEach((hz, k) => tone(at, end - at + .5, hz, { gain: k ? .04 : .11, pan: k ? (k - 2) * .5 : 0 }, .35, .6));
for (let at = shot("card"); at < tamper + 1.2; at += .5) thump(at, .16, 90, 49, .22);
for (const s of SHOTS.filter((s) => s.name === "card" || s.name === "tickets" || s.name === "privacy")) { thump(s.start / FPS, .3); click(s.start / FPS, .07); }
air(privacy + 2.3, 1, .16);
click(review + CUES.approve / FPS, .26, .1, 1500); bell(shot("tickets"), 587.33, .1); bell(shot("tickets") + .1, 880, .07);
for (let f = CUES.typeFrom; f < CUES.typeTo; f += 2) click(tamper + f / FPS, .045 + Math.abs(noise()) * .035, .15, 2900 + noise() * 500);
// Segel rusak: nada sumbang sampai suntingan dibatalkan.
const broken = tamper + (CUES.typeFrom + 2) / FPS, undo = tamper + CUES.undo / FPS;
for (const [hz, pan] of [[69.3, 0], [103.83, -.3], [146.83, .3], [155.56, -.5], [207.65, .5]]) tone(broken, undo - broken, hz, { gain: hz < 80 ? .13 : .045, pan }, .5, .06, .5);
[0, .14, .28].forEach((d, i) => bell(broken + d, [311.13, 293.66, 207.65][i], .1, i * .4 - .4));
click(undo, .26, -.2, 1500); [440, 587.33, 739.99].forEach((hz, i) => bell(undo + .1 + i * .09, hz, .09, i * .4 - .4));
air(logo - .5, .5, .25);
thump(logo, .5, 130, 36.7, 1.2); thump(logo + 1.3, .42, 110, 36.7, 1);
for (const [hz, pan] of [[73.42, 0], [146.83, -.3], [220, .3], [293.66, -.5], [369.99, .5]]) tone(logo, 4, hz, { gain: hz < 80 ? .14 : .05, pan }, .5, 1.9);
[587.33, 739.99, 880, 1174.66].forEach((hz, i) => bell(logo + 1.3 + i * .07, hz, .07, i * .3 - .45));

// Gema sederhana: empat sisir dan satu all-pass per kanal.
for (const [send, dry, spread] of [[sendL, L, 0], [sendR, Rr, 37]]) {
  const sum = new Float64Array(N);
  for (const d of [1687, 1931, 2053, 2251]) { const b = new Float64Array(d + spread); let k = 0, lp = 0; for (let i = 0; i < N; i++) { const o = b[k]; lp += (o - lp) * .45; b[k] = send[i] + lp * .84; sum[i] += o * .3; k = (k + 1) % b.length; } }
  const b = new Float64Array(556 + spread); let k = 0; for (let i = 0; i < N; i++) { const o = b[k], x = sum[i] + o * .5; b[k] = x; dry[i] += o - x * .5; k = (k + 1) % b.length; }
}
let peak = 0; for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(Rr[i]));
const pcm = Buffer.alloc(44 + N * 4);
pcm.write("RIFF", 0); pcm.writeUInt32LE(36 + N * 4, 4); pcm.write("WAVEfmt ", 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(2, 22); pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 4, 28); pcm.writeUInt16LE(4, 32); pcm.writeUInt16LE(16, 34); pcm.write("data", 36); pcm.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) { const e = Math.min(1, i / 480, (N - 1 - i) / 4800) * .89 / peak; pcm.writeInt16LE(Math.round(L[i] * e * 32767), 44 + i * 4); pcm.writeInt16LE(Math.round(Rr[i] * e * 32767), 46 + i * 4); }
const raw = here + ".raw.wav"; writeFileSync(raw, pcm);
// Samakan ke sekitar -16 LUFS dengan pembatas puncak.
const ff = (...a) => { const r = spawnSync("ffmpeg", ["-hide_banner", "-y", "-i", raw, ...a], { encoding: "utf8" }); if (r.status) throw new Error(r.stderr); return r.stderr; };
const loud = (af) => Number(ff("-af", af, "-f", "null", "-").match(/I:\s+(-?[\d.]+) LUFS(?![\s\S]*I:\s+-?[\d.]+ LUFS)/)[1]);
let gain = 0; const chain = () => `volume=${gain.toFixed(2)}dB,aresample=192000,alimiter=limit=0.8:level=0:attack=3:release=80,aresample=48000`;
for (let i = 0; i < 4; i++) gain += -16 - loud(chain() + ",ebur128");
ff("-af", chain(), "-c:a", "pcm_s16le", here + "sound.wav"); rmSync(raw);
console.log("gain", gain.toFixed(1), "dB");
