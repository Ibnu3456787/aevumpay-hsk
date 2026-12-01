// run-local-server.mjs — start the built web app locally with the relayer key
// loaded from the key file (never printed). Usage: node scripts/run-local-server.mjs [port]
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const port = process.argv[2] || "3210";
const relayer = JSON.parse(readFileSync(join(homedir(), "workspace/hsk-hackathon/keys/x402-relayer.json"), "utf8"));
const env = { ...process.env, RELAYER_PRIVATE_KEY: relayer.private_key, PORT: port };
const child = spawn("npx", ["next", "start", "-p", port], { env, stdio: "inherit", cwd: join(homedir(), "workspace/hsk-hackathon/aevumpay-hsk/web") });
child.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));
