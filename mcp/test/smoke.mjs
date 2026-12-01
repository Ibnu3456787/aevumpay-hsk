/**
 * Smoke test for the AevumPayHSK MCP server — LIVE against HSK testnet.
 *
 * Spawns `node dist/index.js` over stdio, speaks MCP JSON-RPC, and calls:
 *   - tools/list            (expect the 7 tools)
 *   - list_invoices         (read-only, live)
 *   - get_invoice 0x00..00  (read-only, live — expect a clean "Invoice not found" error)
 *   - get_invoice "bad"     (input validation — expect a validation error, no RPC call)
 *
 * Write tools are deliberately NOT called here: the deployer wallet holds
 * 0 testnet USDC, so any USDC-moving write would fail, and create_invoice /
 * register_agent would spend real (testnet) gas for no benefit in a smoke run.
 * See README "Live test status" for the honest write-tool status.
 *
 * Usage: npm test   (builds first)
 * Exit 0 = all smoke checks passed.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(__dirname, "..", "dist", "index.js");

const EXPECTED_TOOLS = [
  "create_invoice",
  "pay_invoice",
  "pay_as_agent",
  "get_invoice",
  "list_invoices",
  "register_agent",
  "dispute_invoice",
  "get_reputation",
  "get_risk",
  "get_hsp_status",
];

let nextId = 1;
const pending = new Map();
let buffer = "";
let failures = 0;

function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const child = spawn(process.execPath, [SERVER], {
  env: { ...process.env },
  stdio: ["pipe", "pipe", "inherit"],
});

child.stdout.on("data", (chunk) => {
  buffer += chunk.toString();
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      console.log("  (non-JSON stdout, ignored):", line.slice(0, 200));
      continue;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  }
});

function request(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`timeout waiting for ${method}`));
    }, 60_000);
    pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

function notify(method, params = {}) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

function toolText(res) {
  const c = res?.result?.content?.[0];
  return c?.type === "text" ? c.text : "";
}

try {
  const init = await request("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "aevumpay-hsk-smoke", version: "1.0.0" },
  });
  check("initialize", !init.error, init.error ? JSON.stringify(init.error) : `server: ${init.result?.serverInfo?.name} ${init.result?.serverInfo?.version}`);
  notify("notifications/initialized");

  const list = await request("tools/list");
  const names = (list.result?.tools ?? []).map((t) => t.name);
  check("tools/list returns 10 tools", names.length === 10, `got ${names.length}: ${names.join(", ")}`);
  for (const t of EXPECTED_TOOLS) {
    check(`tool present: ${t}`, names.includes(t));
  }

  // Live read 1: list_invoices against HSK testnet.
  const li = await request("tools/call", {
    name: "list_invoices",
    arguments: { limit: 20 },
  });
  check("list_invoices: no MCP error", !li.error, li.error ? JSON.stringify(li.error) : "");
  const liData = JSON.parse(toolText(li));
  console.log("  list_invoices result:", JSON.stringify(liData, null, 2));
  check("list_invoices: contract is the deployed one", liData.contract === "0x5baa7c0495692c3b44b0376Bc788C27be029A698");
  check("list_invoices: fromBlock is the deploy block", liData.fromBlock === 36432493, `fromBlock=${liData.fromBlock}`);
  check("list_invoices: total is a number >= 0", typeof liData.total === "number" && liData.total >= 0, `total=${liData.total}`);
  check("list_invoices: toBlock is a recent live height", typeof liData.toBlock === "number" && liData.toBlock >= 36432493, `toBlock=${liData.toBlock}`);

  // Live read 2: get_invoice for the zero id — must fail cleanly, on-chain.
  const zeroId = "0x" + "00".repeat(32);
  const gi = await request("tools/call", { name: "get_invoice", arguments: { invoiceId: zeroId } });
  const giText = toolText(gi);
  check(
    "get_invoice(0x00..00): clean 'Invoice not found' error (live read path works)",
    (gi.error || giText.includes("Invoice not found")) && giText.includes("Invoice not found"),
    giText.slice(0, 160) || JSON.stringify(gi.error ?? gi.result ?? "").slice(0, 160),
  );

  // Validation: malformed invoiceId must be rejected before any RPC call.
  const bad = await request("tools/call", { name: "get_invoice", arguments: { invoiceId: "not-a-hash" } });
  const badText = toolText(bad);
  check(
    "get_invoice('not-a-hash'): validation error",
    badText.includes("must be a bytes32"),
    badText.slice(0, 160),
  );

  // Validation: create_invoice with a bad amount must fail before signing.
  const badAmt = await request("tools/call", {
    name: "create_invoice",
    arguments: { amount: "10.1234567", memo: "smoke", judge: "0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271" },
  });
  const badAmtText = toolText(badAmt);
  check(
    "create_invoice amount '10.1234567' (7 decimals): validation error, no tx sent",
    badAmtText.includes("at most 6 decimal places"),
    badAmtText.slice(0, 160),
  );

  // Live read 3: get_reputation for the demo bad merchant (lost 2 disputes in
  // the §E.2 staging) — score must reflect the two losses.
  const rep = await request("tools/call", {
    name: "get_reputation",
    arguments: { address: "0xDa10dA913D33e3523F8E23e1B259cA44012339Bf" },
  });
  check("get_reputation: no MCP error", !rep.error, rep.error ? JSON.stringify(rep.error) : "");
  const repData = JSON.parse(toolText(rep));
  check(
    "get_reputation: bad merchant disputesLost == 2 on primary",
    repData.stats?.merchant?.disputesLost === 2,
    `disputesLost=${repData.stats?.merchant?.disputesLost}`,
  );
  check(
    "get_reputation: bad merchant score below baseline (500 - 120 = 380)",
    repData.reputation?.merchant?.score === 380,
    `score=${repData.reputation?.merchant?.score}`,
  );

  // Live read 4: get_risk — blocklisted demo payer must block; bad merchant
  // must block on history; flow buyer vs deployer must warn.
  const riskBlock = await request("tools/call", {
    name: "get_risk",
    arguments: {
      payer: "0x22645C846Be438b60aBEa2e784aab1F58651f32c",
      merchant: "0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271",
      amount: "0.05",
    },
  });
  const riskBlockData = JSON.parse(toolText(riskBlock));
  check("get_risk: blocklisted payer → block", riskBlockData.decision === "block", `decision=${riskBlockData.decision}`);

  const riskHist = await request("tools/call", {
    name: "get_risk",
    arguments: {
      payer: "0x5473195D17341f52F7aC83d034E0eA430BFAd2ee",
      merchant: "0xDa10dA913D33e3523F8E23e1B259cA44012339Bf",
      amount: "0.25",
    },
  });
  const riskHistData = JSON.parse(toolText(riskHist));
  check("get_risk: bad merchant → block (history)", riskHistData.decision === "block", `decision=${riskHistData.decision}`);

  const riskWarn = await request("tools/call", {
    name: "get_risk",
    arguments: {
      payer: "0x59b684FfF7cd66073cC83685C91Fe2C767329901",
      merchant: "0x376ec49B6c4544a1Fa8BF6cf61947d26a9376271",
      amount: "0.25",
    },
  });
  const riskWarnData = JSON.parse(toolText(riskWarn));
  check("get_risk: buyer → deployer → warn", riskWarnData.decision === "warn", `decision=${riskWarnData.decision}`);

  // Read 5: get_hsp_status — readiness only; must never claim a live HSP payment.
  const hsp = await request("tools/call", { name: "get_hsp_status", arguments: {} });
  check("get_hsp_status: no MCP error", !hsp.error, hsp.error ? JSON.stringify(hsp.error) : "");
  const hspData = JSON.parse(toolText(hsp));
  check("get_hsp_status: liveHspPaymentClaimed is false", hspData.liveHspPaymentClaimed === false);
  check("get_hsp_status: settlement is hashkey-testnet official USDC", hspData.settlement?.chainId === 133 && hspData.settlement?.tokenContract === "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6");
  check(
    "get_hsp_status: configured flag matches missing list",
    hspData.configured === (Array.isArray(hspData.missing) && hspData.missing.length === 0),
    `configured=${hspData.configured} missing=${JSON.stringify(hspData.missing)}`,
  );
} catch (err) {
  console.log("FAIL  smoke harness error:", err.message);
  failures++;
} finally {
  child.kill();
}

console.log(failures === 0 ? "\nSMOKE: all checks passed." : `\nSMOKE: ${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
