// Buat ulang berkas lomba: node docs/competition/src/build.mjs
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
const here = fileURLToPath(new URL(".", import.meta.url));
const read = (f) => readFileSync(here + f, "utf8");
const seals = { ...JSON.parse(read("seals.json")), qr: read("qr.svg") };
const browser = await chromium.launch();
for (const [source, target, width, height] of [
  ["poster", "Poster-draf.png", 1080, 1350],
  ["proposal", "Proposal-draf.pdf"],
  ["presentasi", "Presentasi-draf.pdf", 1280, 720],
]) {
  const page = await browser.newPage({
    viewport: { width: width ?? 794, height: height ?? 1123 },
    deviceScaleFactor: 2,
  });
  // {{nama}} diganti dengan segel atau kode QR.
  const temp = here + "." + source + ".html";
  writeFileSync(temp, read(source + ".html").replace(/\{\{(\w+)\}\}/g, (_, k) => seals[k]));
  await page.goto("file://" + temp);
  await page.evaluate(() => document.fonts.ready);
  const path = here + "../" + target;
  if (target.endsWith("png")) await page.screenshot({ path });
  else await page.pdf({ path, printBackground: true, preferCSSPageSize: true });
  rmSync(temp);
}
await browser.close();
