// node docs/competition/src/intro/render.mjs [--story|--post] [--preview]
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { SHOTS, FPS, TOTAL } from "./shots.mjs";
const here = fileURLToPath(new URL(".", import.meta.url)), root = resolve(here, "../../../..");
const target = resolve(here, "../../intro");
const mode = process.argv.includes("--post") ? "post" : process.argv.includes("--story") ? "story" : "";
const suffix = mode ? "-" + mode : "", name = "xenon-intro" + suffix;
const types = { ".html": "text/html", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer((q, r) => {
  const file = resolve(join(root, decodeURIComponent(new URL(q.url, "http://x").pathname)));
  try { if (!file.startsWith(root + sep)) throw 0; const body = readFileSync(file); r.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(body); }
  catch { r.writeHead(404).end(); }
}).listen(0, "127.0.0.1");
await once(server, "listening");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: mode ? { width: 1080, height: mode === "post" ? 1350 : 1920 } : { width: 1920, height: 1080 } });
page.on("pageerror", (e) => { console.error(e); process.exit(1); });
await page.goto(`http://127.0.0.1:${server.address().port}/docs/competition/src/intro/film.html${mode ? "?" + mode : ""}`);
await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
const frame = async (f) => Buffer.from((await page.evaluate((n) => { draw(n); return document.getElementById("c").toDataURL("image/jpeg", .96); }, f)).split(",")[1], "base64");
const preview = process.argv.includes("--preview");
// --stills 10,420: simpan frame tertentu untuk diperiksa.
const at = process.argv.indexOf("--stills");
if (at > 0) {
  mkdirSync(target, { recursive: true });
  for (const f of process.argv[at + 1].split(",")) writeFileSync(join(process.argv[at + 2] ?? target, "f" + f + ".jpg"), await frame(+f));
  await browser.close(); process.exit();
}
mkdirSync(target, { recursive: true });
const picks = SHOTS.flatMap((s) => [s.start + Math.floor(s.length * .3), s.start + s.length - 2]);
const list = preview ? picks : Array.from({ length: TOTAL }, (_, i) => i);
const args = preview
  ? ["-vf", `scale=${mode ? "320:-1,tile=8x" + Math.ceil(list.length / 8) : "640:-1,tile=4x" + Math.ceil(list.length / 4)}`, "-frames:v", "1", "-update", "1", join(target, "preview" + suffix + ".png")]
  : ["-i", join(here, "sound.wav"), "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-vf", "scale=in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int+full_chroma_inp,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", join(target, name + ".mp4")];
const ff = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-", ...args], { stdio: ["pipe", "inherit", "inherit"] });
for (const f of list) if (!ff.stdin.write(await frame(f))) await once(ff.stdin, "drain");
ff.stdin.end();
const [code] = await once(ff, "close");
await browser.close(); server.close();
console.log(code ? "ffmpeg gagal" : preview ? "preview" : name + ".mp4"); process.exitCode = code;
