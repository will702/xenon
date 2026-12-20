// Ambil gambar antarmuka asli untuk film pembuka. Jalankan server lokal dulu, lalu:
// XENON_URL=http://127.0.0.1:8799 node docs/competition/src/intro/capture.mjs [--story]
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
const out = fileURLToPath(new URL(process.argv.includes("--story") ? "./cap-story/" : "./cap/", import.meta.url));
mkdirSync(out, { recursive: true });
const story = process.argv.includes("--story"); // tata letak ponsel untuk video 9:16
const url = process.env.XENON_URL ?? "http://127.0.0.1:8787";
const browser = await chromium.launch();
const open = (deviceScaleFactor) =>
  browser.newPage({ viewport: story ? { width: 432, height: 1500 } : { width: 1440, height: 810 }, deviceScaleFactor, reducedMotion: "reduce" });
let page = await open(story ? 4 : 3);
const info = { rects: {}, tamper: [] };
const shot = (name) => page.screenshot({ path: out + name + ".png", caret: "hide", ...(story && name.startsWith("tamper") && { clip: { x: 0, y: 0, width: 432, height: 1050 } }) });
const rect = async (name, locator) => { info.rects[name] = await locator.boundingBox(); };
const top = (locator, gap) =>
  locator.evaluate((el, g) => scrollTo(0, el.getBoundingClientRect().top + scrollY - g), gap);
const button = (name) => page.getByRole("button", { name, exact: true }).first();

await page.goto(url);
await page.locator(".hero code").waitFor();
await page.evaluate(() => document.fonts.ready);
info.hash = await page.locator(".hero code").innerText();
info.seal = await page.locator(".hero .seal-large").evaluate((e) => e.outerHTML);

const privacy = page.locator("#privacy");
await privacy.evaluate((el) => { const r = el.getBoundingClientRect(); scrollTo(0, r.top + scrollY - (innerWidth < 600 ? 70 : (innerHeight - r.height) / 2)); });
await rect("privacy", privacy);
await rect("file", page.locator(".you dd code").first());
await rect("masked", page.locator(".payload .masked"));
info.payload = await page.locator(".payload").innerText();
await shot("privacy");

// Skala 2 cukup di sini; 26 gambar skala 3 terlalu berat untuk dimuat sekaligus.
page = await open(story ? 3 : 2);
await page.goto(url);
await page.locator(".hero code").waitFor();
await page.evaluate(() => document.fonts.ready);
// Ubah entri 2 huruf demi huruf; segel dihitung oleh aplikasi sendiri.
const tamper = page.locator("#verify");
await tamper.evaluate((el) => { const r = el.getBoundingClientRect(); scrollTo(0, r.top + scrollY - (innerWidth < 600 ? 70 : (innerHeight - r.height) / 2)); });
const input = page.getByLabel("Entry 2");
const start = await input.inputValue();
const cut = "approved as TK-1";
const head = start.slice(0, start.indexOf(cut)), tail = start.slice(head.length + cut.length);
const words = [start];
for (let i = cut.length - 1; i >= 0; i--) words.push(head + cut.slice(0, i) + tail);
for (let i = 1; i <= "declined".length; i++) words.push(head + "declined".slice(0, i) + tail);
await page.locator(".links code").nth(3).filter({ hasText: "…" }).waitFor();
await rect("entry2", input);
await rect("links", page.locator(".links"));
for (const [i, text] of words.entries()) {
  const before = await page.locator(".links code").nth(1).innerText();
  if (i) {
    await input.fill(text);
    await page.waitForFunction((b) => document.querySelectorAll(".links code")[1].innerText !== b, before);
  }
  await shot("tamper-" + String(i).padStart(2, "0"));
  info.tamper.push({ text, y: (await input.boundingBox()).y, hashes: await page.locator(".links code").allInnerTexts() });
}
await rect("undo", button("Undo the edit"));
await button("Undo the edit").click();
await page.getByText("All four seals match").waitFor();
await page.mouse.move(0, 0);
await page.evaluate(() => document.activeElement.blur());
await shot("tamper-undone");

page = await open(story ? 4 : 3);
await page.goto(url + "#console/review");
await page.getByText("24 report entries grouped").waitFor();
await button("Run analysis").click();
await page.getByText("3 proposals waiting").waitFor();
await page.mouse.move(0, 0);
await top(page.getByText("3 proposals waiting"), 110);
await rect("approve", button("Approve and open ticket"));
await shot("review");
await button("Approve and open ticket").hover();
await shot("review-hover");
await button("Approve and open ticket").click();
await page.getByText("2 proposals waiting").waitFor();
await page.mouse.move(0, 0);
await page.getByRole("navigation").getByRole("link", { name: /^Tickets/ }).click();
await page.getByText("1 open ticket").waitFor();
await page.evaluate(() => scrollTo(0, 0));
await shot("tickets");

writeFileSync(out + "info.json", JSON.stringify(info, null, 1));
await browser.close();
console.log(info.hash, info.rects, info.payload, info.tamper.length);
