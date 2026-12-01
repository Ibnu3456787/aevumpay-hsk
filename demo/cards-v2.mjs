// Render the v2 cards to PNGs (1280x720) via headless Chromium into shots-v2/.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

mkdirSync(new URL("./shots-v2/", import.meta.url).pathname, { recursive: true });
const EXE = `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`;
const browser = await chromium.launch({ executablePath: EXE, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
for (const [html, png] of [
  ["title-card-v2.html", "shots-v2/title-card-v2.png"],
  ["primary-card.html", "shots-v2/primary-card.png"],
  ["x402-card.html", "shots-v2/x402-card.png"],
  ["risk-card.html", "shots-v2/risk-card.png"],
  ["approval-card.html", "shots-v2/approval-card.png"],
  ["dispute-card.html", "shots-v2/dispute-card.png"],
  ["reputation-card.html", "shots-v2/reputation-card.png"],
  ["end-card-v2.html", "shots-v2/end-card-v2.png"],
]) {
  await page.goto("file://" + process.cwd() + "/" + html);
  await page.waitForTimeout(500);
  await page.screenshot({ path: png });
  console.log(png);
}
await browser.close();
console.log("cards v2 done");
