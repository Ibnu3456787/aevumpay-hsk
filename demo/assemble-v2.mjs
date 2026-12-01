// Assemble AevumPay HSK demo video v2 (official-USDC primary + x402 + gap features).
// Each scene: zoompan (slow Ken Burns) over its shots with 0.5s crossfades,
// narration audio + a short silent tail so each shot is readable.
// Output: aevumpay-hsk-demo-v2.mp4 (1280x720, ~2m30s). v1 file untouched.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const SHOTS = new URL("./shots-v2/", import.meta.url).pathname;
const AUDIO = new URL("./audio-v2/", import.meta.url).pathname;
const OUT = new URL("./", import.meta.url).pathname;
const FPS = 25;

const SCENES = [
  { name: "title", shots: ["title-card-v2.png"], tail: 1.0 },
  { name: "problem", shots: ["01-landing.png"], tail: 1.0 },
  { name: "primary", shots: ["primary-card.png", "11-explorer-transfer.png"], tail: 1.0 },
  { name: "invoice", shots: ["06-create.png", "07-pay-judges.png", "08-receipt-released.png"], tail: 1.0 },
  { name: "x402", shots: ["x402-card.png", "12-explorer-settlement.png"], tail: 1.0 },
  { name: "risk", shots: ["risk-card.png", "04-console-risk.png"], tail: 1.0 },
  { name: "approval", shots: ["approval-card.png", "13-agents.png"], tail: 1.0 },
  { name: "dispute", shots: ["09-receipt-dispute.png", "dispute-card.png"], tail: 1.0 },
  { name: "reputation", shots: ["reputation-card.png", "05-console-reputation.png"], tail: 1.0 },
  { name: "console", shots: ["02-console-top.png", "03-console-loop.png", "10-verify.png"], tail: 1.0 },
  { name: "end", shots: ["end-card-v2.png"], tail: 1.0 },
];

function probeDur(file) {
  const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" });
  return parseFloat(out.trim());
}
function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: "pipe", encoding: "utf8" });
  if (r.status !== 0) {
    console.error(`FAILED: ${cmd} ${args.join(" ").slice(0, 200)}`);
    console.error((r.stderr || "").slice(-1500));
    process.exit(1);
  }
  return r.stdout;
}

mkdirSync(`${OUT}clips-v2`, { recursive: true });
const clipFiles = [];

for (const scene of SCENES) {
  const audioFile = `${AUDIO}${scene.name}.mp3`;
  const audioDur = probeDur(audioFile);
  const videoDur = audioDur + scene.tail;
  const n = scene.shots.length;
  const xfade = 0.5;
  const clipDur = (videoDur + xfade * (n - 1)) / n;
  const frames = Math.round(clipDur * FPS);

  const inputs = [];
  const filters = [];
  scene.shots.forEach((shot, i) => {
    inputs.push("-loop", "1", "-i", `${SHOTS}${shot}`);
    filters.push(
      `[${i}:v]scale=2560:1440,zoompan=z='1+0.07*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1280x720:fps=${FPS},format=yuv420p,settb=AVTB[v${i}]`
    );
  });
  let last = "v0";
  let cum = clipDur;
  for (let i = 1; i < n; i++) {
    const off = (cum - xfade).toFixed(3);
    filters.push(`[${last}][v${i}]xfade=transition=fade:duration=${xfade}:offset=${off}[vx${i}]`);
    last = `vx${i}`;
    cum += clipDur - xfade;
  }
  const aIdx = n;
  inputs.push("-i", audioFile);
  filters.push(`[${aIdx}:a]apad=whole_dur=${videoDur.toFixed(3)},atrim=0:${videoDur.toFixed(3)}[aout]`);

  const clip = `${OUT}clips-v2/${scene.name}.mp4`;
  run("ffmpeg", [
    "-y", ...inputs,
    "-filter_complex", filters.join(";"),
    "-map", `[${last}]`, "-map", "[aout]",
    "-t", videoDur.toFixed(3),
    "-c:v", "libx264", "-preset", "medium", "-crf", "20",
    "-c:a", "aac", "-b:a", "128k",
    "-video_track_timescale", "25",
    clip,
  ]);
  console.log(`scene ${scene.name}: audio ${audioDur.toFixed(2)}s + tail ${scene.tail}s = video ${videoDur.toFixed(2)}s (${n} shot${n > 1 ? "s" : ""})`);
  clipFiles.push(clip);
}

const listFile = `${OUT}clips-v2/concat.txt`;
writeFileSync(listFile, clipFiles.map((f) => `file '${f}'`).join("\n"));
const total = SCENES.reduce((s, sc) => s + probeDur(`${AUDIO}${sc.name}.mp3`) + sc.tail, 0);
run("ffmpeg", [
  "-y", "-f", "concat", "-safe", "0", "-i", listFile,
  "-vf", `fade=t=in:st=0:d=0.8,fade=t=out:st=${(total - 1).toFixed(2)}:d=1.0`,
  "-af", `afade=t=in:st=0:d=0.5,afade=t=out:st=${(total - 1).toFixed(2)}:d=1.0`,
  "-c:v", "libx264", "-preset", "medium", "-crf", "20",
  "-c:a", "aac", "-b:a", "128k",
  `${OUT}aevumpay-hsk-demo-v2.mp4`,
]);
console.log(`\nDONE: ${OUT}aevumpay-hsk-demo-v2.mp4 (target ~${total.toFixed(1)}s)`);
