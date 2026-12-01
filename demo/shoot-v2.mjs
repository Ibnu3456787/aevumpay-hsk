// Screenshot the AevumPay HSK demo for video v2 (primary instance + gap features).
// Serves from the local production build (127.0.0.1:3210, same build as Vercel);
// the headless browser cannot use the VM's authenticated egress proxy, so RPC
// and explorer requests are intercepted and fulfilled from node (proxy env).
// Usage: node shoot-v2.mjs   Output: shots-v2/*.png (1280x720)
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const BASE = "http://127.0.0.1:3210";
const OUT = "./shots-v2";
mkdirSync(OUT, { recursive: true });

const JUDGES = "0xb9e214f34a74766fcbe2c0d132d3c572b3d4cc825392de46d85c45197257d71d"; // primary, Open, 0.50 USDC
const RELEASED = "0x72e9ae82e46d975061c8c6c44a524582a623a5f4d2900ce9ba727c2508c2037c"; // §D.5 x402 → Released
const DISPUTED = "0x0701a28de590bcb229004b03b0833b6d24edcf81c5fc7704685bb63ee4eae276"; // §E.2 staging → Refunded via appeal
const TRANSFER_TX = "0xc99d2da064df109d5d97ca898cf3b3409f97dfc5502bdb727d92d674fe798d34"; // HashKey 100 USDC
const SETTLE_TX = "0x85fae06defb08bf29d9cadf54792ec15d5bdac8061173c9005748ec2ba9624f3"; // §D.5 x402 settlement

const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`,
  args: ["--no-sandbox"],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("  pageerror:", String(e.message).slice(0, 140)));

// Fulfill external requests from node (which reaches them via the proxy env).
await page.route("**/*", async (route) => {
  const req = route.request();
  const url = req.url();
  if (url.startsWith("http://127.0.0.1:3210") || url.startsWith("data:") || url.startsWith("blob:")) {
    return route.continue();
  }
  try {
    const r = await fetch(url, {
      method: req.method(),
      headers: req.headers(),
      body: ["GET", "HEAD"].includes(req.method()) ? undefined : req.postDataBuffer() ?? undefined,
      redirect: "manual",
    });
    const body = Buffer.from(await r.arrayBuffer());
    const headers = {};
    r.headers.forEach((v, k) => { if (!["content-encoding", "content-length", "transfer-encoding"].includes(k)) headers[k] = v; });
    await route.fulfill({ status: r.status, headers, body });
  } catch {
    await route.abort();
  }
});

async function shot(name, url, actions) {
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 90000 });
    await page.waitForTimeout(3500);
    if (actions) await actions();
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/${name}.png` });
    console.log(`${name} <- ${url} ok`);
  } catch (e) {
    console.log(`${name} <- ${url} FAILED: ${e.message}`);
  }
}

async function scrollToText(re) {
  await page.evaluate((src) => {
    const rx = new RegExp(src, "i");
    const els = [...document.querySelectorAll("h1,h2,h3,h4")];
    const t = els.find((e) => rx.test(e.textContent || ""));
    if (t) t.scrollIntoView({ block: "start" });
    else window.scrollTo(0, document.body.scrollHeight / 2);
  }, re.source);
  await page.waitForTimeout(900);
}

await shot("01-landing", `${BASE}/`);
await shot("06-create", `${BASE}/invoices/new`);
await shot("07-pay-judges", `${BASE}/pay/${JUDGES}`);
await shot("08-receipt-released", `${BASE}/receipts/${RELEASED}`);
await shot("09-receipt-dispute", `${BASE}/receipts/${DISPUTED}`);
await shot("13-agents", `${BASE}/agents`);
await shot("10-verify", `${BASE}/verify`);

await shot("02-console-top", `${BASE}/console`);
await shot("03-console-loop", `${BASE}/console`, async () => { await scrollToText(/pay-per-call|settlement/i); });
await shot("04-console-risk", `${BASE}/console`, async () => {
  await scrollToText(/risk/i);
  await page.evaluate(() => {
    const els = [...document.querySelectorAll("button")];
    const t = els.find((e) => /bad merchant|blocklist/i.test(e.textContent || ""));
    if (t) t.click();
  });
  await page.waitForTimeout(3000);
  await scrollToText(/risk/i);
});
await shot("05-console-reputation", `${BASE}/console`, async () => { await scrollToText(/reputation|leaderboard/i); });

await shot("11-explorer-transfer", `https://testnet-explorer.hskchain.net/tx/${TRANSFER_TX}`);
await shot("12-explorer-settlement", `https://testnet-explorer.hskchain.net/tx/${SETTLE_TX}`);

await browser.close();
console.log("done");
