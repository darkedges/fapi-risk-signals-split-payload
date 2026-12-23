// Puts the video together: each picture or clip lasts as long as the words spoken over it, so nothing waits. See README.md.
// Usage: node assemble.mjs [payment | protect]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = import.meta.dirname;
const out = join(here, "out");
const film = process.argv[2] ?? "payment";
const FILMS = { payment: { script: "script.json", folder: "" }, protect: { script: "script-protect.json", folder: "protect/" } };
if (!FILMS[film]) { console.error(`Usage: node assemble.mjs [${Object.keys(FILMS).join(" | ")}]`); process.exit(2); }
const { folder } = FILMS[film]; // everything made for the film, except the clips of the phone, which both use
const made = join(out, folder);
mkdirSync(join(made, "frames"), { recursive: true });
mkdirSync(join(made, "parts"), { recursive: true });
const FPS = 30;
const script = JSON.parse(readFileSync(join(here, FILMS[film].script), "utf8"));
const marks = Object.fromEntries(["add", "pay", "declined"].map((clip) =>
  [clip, Object.fromEntries(JSON.parse(readFileSync(join(out, "clips", `${clip}.json`), "utf8")).map((m) => [m.name, m.at]))]));

// What is on the screen during each cue. `clip` plays part of a film of the phone; `hold` freezes one moment of it; `still` is a picture of it; the rest are pictures.
const { add, pay, declined } = marks;
const SHOTS = { payment: {
  title: { cards: ["title"] },
  offer: { clip: "add", from: 0, to: add.offer + 1.8 },
  code: { clip: "add", from: add.review, to: add.typed + 1 },
  refused: { clip: "add", from: add.typed + 1, to: add.refused + 1 },
  account: { still: "account" },
  shop: { clip: "pay", from: 0.6, to: pay.pressed + 0.3 },
  sheet: { clip: "pay", from: pay.pressed + 0.3, to: pay.sheet1 + 1.6 },
  review: { clip: "pay", from: pay.review, to: pay.review + 3 },
  approve: { clip: "pay", hold: pay.review + 1, finger: true },
  paid: { clip: "pay", from: pay.outcome, to: pay.end },
  split: { cards: ["split-1", "split-2", "split-3"] },
  psp: { desk: ["psp"], window: "Payment processor" },
  bank: { desk: ["bank", "bank-phone"], window: "Example Bank", at: [0.38], note: "The key level says “software” because this is an emulator." },
  checks: { desk: ["checks"], window: "Example Bank" },
  swap: { desk: ["sim-before", "sim-after"], window: "Example Mobile, a stand-in phone company", at: [0.68] },
  again: { clip: "declined", from: declined.pressed, to: declined.review + 1.5 },
  declined: { clip: "declined", from: declined.outcome, to: declined.end },
  reason: { desk: ["reason"], window: "Example Bank" },
  one: { desk: ["dispute", "dispute-one"], window: "Payment disputes", at: [0.7] },
  two: { desk: ["dispute-two", "dispute-open"], window: "Payment disputes", at: [0.3] },
  close: { cards: ["close"] },
}, protect: {
  title: { cards: ["title"] },
  why: { cards: ["why"] },
  swap: { desk: ["sim-before", "sim-after"], window: "Example Mobile, a stand-in phone company", at: [0.4] },
  remember: { cards: ["remember-1", "remember-2", "remember-3"], at: [0.3, 0.55] },
  pay: { clip: "declined", from: declined.review, to: declined.review + 4.5 },
  declined: { clip: "declined", from: declined.outcome, to: declined.end },
  reason: { desk: ["reason"], window: "Example Bank" },
  account: { desk: ["account-before", "account-refused", "account-reason"], window: "Adding a payment account", at: [0.45, 0.8] },
  signin: { desk: ["signin"], window: "Another site", zoom: 1.7 },
  waiting: { desk: ["waiting"], window: "Another site", zoom: 1.7 },
  clear: { desk: ["clear-before", "clear-ask", "clear-after"], window: "AuthStack, for the bank’s staff", at: [0.3, 0.6], note: "The real screen, with a made-up customer." },
  approved: { desk: ["approved"], window: "Example Bank" },
  close: { cards: ["close"] },
} }[film];

const ffmpeg = (args, options = {}) => execFileSync("docker", ["run", "--rm", "--network", "none", "-v", `${out}:/o`, "--entrypoint", options.tool ?? "ffmpeg",
  "jrottenberg/ffmpeg:7.1-ubuntu", ...(options.tool ? [] : ["-hide_banner", "-loglevel", "error", "-y"]), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const wavSeconds = (file) => { const b = readFileSync(file); return b.readUInt32LE(b.indexOf("data", 12, "latin1") + 4) / b.readUInt32LE(28); };

// ---------------------------------------------------------------- pictures
const HOLE = { x: 1220, y: 50, w: 441, h: 980 }; // where the phone's screen shows through
const STYLE = `*{box-sizing:border-box;margin:0}body{width:1920px;height:1080px;overflow:hidden;font-family:"Segoe UI",system-ui,sans-serif;color:#f3f6f7}
.ground{background:#0f2733}.text{position:absolute;left:120px;top:0;height:1080px;display:flex;flex-direction:column;justify-content:center;gap:34px}
h1{font-weight:600;font-size:60px;line-height:1.12;letter-spacing:-.01em;text-wrap:balance}li{font-size:36px;line-height:1.35;color:#c6d5dc;list-style:none;padding-left:34px;position:relative}
li+li{margin-top:20px}li::before{content:"";position:absolute;left:0;top:20px;width:14px;height:4px;background:#f2b84b}`;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const words = (cue, width) => `<div class="text" style="width:${width}px"><h1>${esc(cue.heading.replace(/^\d\. /, ""))}</h1>${cue.points ? `<ul>${cue.points.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}</div>`;

const phoneFrame = (cue, shot) => `<body>
<div style="position:absolute;left:${HOLE.x}px;top:${HOLE.y}px;width:${HOLE.w}px;height:${HOLE.h}px;border-radius:44px;box-shadow:0 0 0 12px #05141b,0 0 0 14px #46616e,0 0 0 3000px #0f2733"></div>
${shot.finger ? `<div style="position:absolute;left:${HOLE.x}px;top:${HOLE.y}px;width:${HOLE.w}px;height:${HOLE.h}px;border-radius:44px;background:#0009"></div>
<div style="position:absolute;left:${HOLE.x + 12}px;top:${HOLE.y + 560}px;width:${HOLE.w - 24}px;height:396px;border-radius:32px;background:#f7f8fc;color:#1b2430;text-align:center;padding:34px 28px">
<svg width="120" height="120" viewBox="0 0 24 24" fill="none" stroke="#0b57d0" stroke-width="1.3" stroke-linecap="round"><path d="M5 9a7.5 7.5 0 0 1 14 0M3.8 14c.6-1.4.7-2.6.7-3.500M12 11.500c0 3.500-.8 6.200-2.300 8.700M8.500 12a3.500 3.500 0 0 1 7 0c0 3-.4 5.700-1.500 8.300M5.700 18c1.300-2 1.700-4 1.700-6a4.600 4.600 0 0 1 9.200 0M19 12.500c0 2.300-.2 4.200-.8 6"/></svg>
<p style="font-size:27px;font-weight:600;margin-top:18px">One fingerprint</p><p style="font-size:20px;line-height:1.4;margin-top:12px;color:#51606d">Drawn here. Android hides its real fingerprint prompt from recordings.</p></div>` : ""}
${words(cue, 940)}</body>`;

const deskFrame = (cue, shot, picture) => `<body class="ground">${words(cue, 430)}
<div style="position:absolute;left:600px;top:70px;width:1200px;height:940px;border-radius:14px;overflow:hidden;background:#fff;box-shadow:0 0 0 2px #46616e">
<div style="height:55px;background:#dfe7ea;color:#33454f;font-size:23px;line-height:55px;padding-left:26px;position:relative;z-index:1">${esc(shot.window)}</div>
<img src="${pathToFileURL(join(made, "desk", `${picture}.png`))}" style="display:block;width:1200px${shot.zoom ? `;transform:scale(${shot.zoom})` : ""}"></div>
${shot.note ? `<p style="position:absolute;left:120px;bottom:80px;width:430px;font-size:24px;line-height:1.4;color:#c6d5dc">${esc(shot.note)}</p>` : ""}</body>`;

const envelope = (x, title, who, on, tone) => `<div style="position:absolute;left:${x}px;top:560px;width:480px;height:320px;border-radius:18px;padding:36px;background:${on ? tone : "#1a3948"};color:${on ? "#0f2733" : "#8aa3ae"}">
<p style="font-size:30px;font-weight:600">${who}</p><p style="font-size:27px;line-height:1.4;margin-top:16px">${title}</p></div>`;
const split = (step) => `<body class="ground"><h1 style="position:absolute;left:120px;top:110px;width:1500px">One approval, sealed in separate parts</h1>
<p style="position:absolute;left:120px;top:275px;font-size:34px;line-height:1.45;width:1500px;color:#c6d5dc">The wallet locks each part to the one who should read it. Everything passes through the payment processor on its way to the bank.</p>
<div style="position:absolute;left:360px;top:470px;width:1200px;height:4px;background:#46616e"></div>${[360, 960, 1560].map((x) => `<div style="position:absolute;left:${x - 2}px;top:470px;width:4px;height:90px;background:#46616e"></div>`).join("")}
${envelope(120, "Delivery name, address and email", "The shop can open", step >= 2, "#f2b84b")}
${envelope(720, "Nothing sealed. Only the amount, the shop and which bank to ask", "The processor can open", step >= 3, "#dfe7ea")}
${envelope(1320, "The account, the approval and facts about the phone", "The bank can open", step >= 2, "#7fc8b4")}</body>`;
const plain = (title, lines) => `<body class="ground"><div class="text" style="width:1560px;gap:44px"><h1 style="font-size:96px">${title}</h1>
<ul>${lines.map((l) => `<li>${l}</li>`).join("")}</ul></div></body>`;
const box = (x, y, title, who, on, tone) => `<div style="position:absolute;left:${x}px;top:${y}px;width:480px;height:200px;border-radius:18px;padding:32px;background:${on ? tone : "#1a3948"};color:${on ? "#0f2733" : "#8aa3ae"}">
<p style="font-size:32px;font-weight:600">${who}</p><p style="font-size:27px;line-height:1.35;margin-top:12px">${title}</p></div>`;
const line = (x, y, w, h) => `<div style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:#46616e"></div>`;
const remember = (step) => `<body class="ground"><h1 style="position:absolute;left:120px;top:110px;width:1600px">Reported once, counted everywhere</h1>
${line(600, 398, 120, 4)}${line(1200, 398, 120, 4)}${line(1558, 500, 4, 90)}${line(360, 590, 1202, 4)}${[360, 960, 1558].map((x) => line(x, 590, 4, 90)).join("")}
${box(120, 300, "A SIM has changed", "Phone company", true, "#f2b84b")}${box(720, 300, "Passes on who, what and when", "Bank", true, "#f2b84b")}${box(1320, 300, "Remembers it for 7 days", "AuthStack", step >= 2, "#7fc8b4")}
${box(120, 680, "HIGH risk", "A payment", step >= 3, "#dfe7ea")}${box(720, 680, "HIGH risk", "A new account", step >= 3, "#dfe7ea")}${box(1320, 680, "HIGH risk, with a password only", "A sign-in", step >= 3, "#dfe7ea")}</body>`;
const CARDS = film === "protect" ? {
  title: () => plain("One SIM swap, remembered everywhere", ["Our first video: a swap stops a payment", "This one: the same swap counts everywhere"]),
  why: () => plain("With your number, a thief could", ["Get your calls and texts", "Try to pay", "Add your bank account to their own phone", "Sign in as you somewhere else"]),
  "remember-1": () => remember(1), "remember-2": () => remember(2), "remember-3": () => remember(3),
  close: () => plain("One swap, reported once", ["A payment: declined", "A new account: refused", "A sign-in: a password isn’t enough", "A demonstration, with an emulator of PingOne Protect. No real money moves."]),
} : {
  title: () => plain("Pay with one fingerprint", ["The shop learns where to deliver", "The bank learns who is paying", "Neither sees the other’s part"]),
  close: () => plain("Each side sees only its own part", ["One fingerprint approves one payment", "A SIM swap stops the next payment", "No one can open the evidence alone", "A demonstration. No real money moves."]),
  "split-1": () => split(1), "split-2": () => split(2), "split-3": () => split(3),
};

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
async function draw(name, body) {
  const file = join(made, "frames", `${name}.html`);
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>${STYLE}</style>${body}`);
  await page.goto(pathToFileURL(file).href);
  await page.screenshot({ path: join(made, "frames", `${name}.png`), omitBackground: true });
}

// ---------------------------------------------------------------- one part per cue
const ENCODE = ["-an", "-r", String(FPS), "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p"];
const section = (cue) => cue.heading?.[0]; // the number its heading starts with
const times = [];
let clock = 0;
for (const [i, cue] of script.cues.entries()) {
  const shot = SHOTS[cue.id];
  const spoken = wavSeconds(join(made, "voice", `${cue.id}.wav`));
  const next = script.cues[i + 1];
  const pause = !next ? 1.2 : section(next) === section(cue) ? script.pause : script.section_pause;
  const frames = Math.ceil((spoken + pause) * FPS);
  const seconds = frames / FPS;
  times.push({ cue, start: clock, spoken, seconds });
  clock += seconds;
  const part = `/o/${folder}parts/${cue.id}.mp4`;
  if (shot.still) {
    await draw(cue.id, phoneFrame(cue, shot));
    ffmpeg(["-loop", "1", "-framerate", String(FPS), "-i", `/o/clips/${shot.still}.png`, "-loop", "1", "-framerate", String(FPS), "-i", `/o/${folder}frames/${cue.id}.png`, "-f", "lavfi", "-i", `color=0x0f2733:s=1920x1080:r=${FPS}`,
      "-filter_complex", `[0:v]scale=${HOLE.w}:${HOLE.h}:flags=lanczos,setsar=1[p];[2:v][p]overlay=${HOLE.x}:${HOLE.y}[b];[b][1:v]overlay=0:0`, "-frames:v", String(frames), ...ENCODE, part]);
  } else if (shot.clip) {
    await draw(cue.id, phoneFrame(cue, shot));
    const from = shot.hold ?? shot.from;
    const speed = shot.hold === undefined ? Math.max(1, (shot.to - shot.from) / seconds) : 1;
    if (speed > 3.2) console.warn(`${cue.id} plays ${speed.toFixed(1)} times as fast`);
    // Android records a frame only when something changes, so it is evened out before cutting, and the last frame lasts as long as needed.
    const cut = `[0:v]fps=${FPS},tpad=stop_mode=clone:stop_duration=60,trim=start=${from}:end=${shot.hold === undefined ? shot.to : from + 0.05},setpts=(PTS-STARTPTS)/${speed},fps=${FPS},tpad=stop_mode=clone:stop_duration=60,scale=${HOLE.w}:${HOLE.h}:flags=lanczos,setsar=1[p]`;
    ffmpeg(["-i", `/o/clips/${shot.clip}.mp4`, "-loop", "1", "-framerate", String(FPS), "-i", `/o/${folder}frames/${cue.id}.png`, "-f", "lavfi", "-i", `color=0x0f2733:s=1920x1080:r=${FPS}`,
      "-filter_complex", `${cut};[2:v][p]overlay=${HOLE.x}:${HOLE.y}[b];[b][1:v]overlay=0:0`, "-frames:v", String(frames), ...ENCODE, part]);
  } else {
    const pictures = shot.cards ?? shot.desk;
    for (const name of pictures) await draw(shot.cards ? `card-${name}` : `desk-${name}`, shot.cards ? CARDS[name]() : deskFrame(cue, shot, name));
    const files = pictures.map((name) => `/o/${folder}frames/${shot.cards ? "card" : "desk"}-${name}.png`);
    const FADE = 0.3;
    const at = shot.at ?? files.slice(1).map((_, n) => (n + 1) / files.length);
    let filter = "", last = "[0:v]";
    files.slice(1).forEach((_, n) => { filter += `${filter ? ";" : ""}${last}[${n + 1}:v]xfade=duration=${FADE}:offset=${(at[n] * seconds).toFixed(3)}[x${n}]`; last = `[x${n}]`; });
    ffmpeg([...files.flatMap((f) => ["-loop", "1", "-framerate", String(FPS), "-t", String(seconds + 1), "-i", f]), ...(filter ? ["-filter_complex", filter, "-map", last] : []), "-frames:v", String(frames), ...ENCODE, part]);
  }
  console.log(`${cue.id.padEnd(9)} ${seconds.toFixed(1)}s`);
}
await browser.close();

// ---------------------------------------------------------------- subtitles, sound, and all of it together
const stamp = (s) => { const ms = Math.round(s * 1000); return `${String(Math.floor(ms / 3_600_000)).padStart(2, "0")}:${String(Math.floor(ms / 60_000) % 60).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`; };
const subtitles = [];
for (const { cue, start, spoken } of times) {
  let done = 0;
  for (const sentence of cue.text.match(/[^.?]+[.?]+/g)) {
    const length = sentence.length / cue.text.length * spoken;
    subtitles.push(`${subtitles.length + 1}\n${stamp(start + done)} --> ${stamp(start + done + length)}\n${sentence.trim()}\n`);
    done += length;
  }
}
writeFileSync(join(out, `${film}-demo.srt`), subtitles.join("\n"));
writeFileSync(join(made, "parts", "list.txt"), times.map(({ cue }) => `file '${cue.id}.mp4'`).join("\n"));
const sound = times.map(({ seconds }, i) => `[${i + 2}:a]apad,atrim=0:${seconds.toFixed(5)},asetpts=PTS-STARTPTS[a${i}]`).join(";");
ffmpeg(["-f", "concat", "-safe", "0", "-i", `/o/${folder}parts/list.txt`, "-i", `/o/${film}-demo.srt`, ...times.flatMap(({ cue }) => ["-i", `/o/${folder}voice/${cue.id}.wav`]),
  "-filter_complex", `${sound};${times.map((_, i) => `[a${i}]`).join("")}concat=n=${times.length}:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[a]`,
  "-map", "0:v", "-map", "[a]", "-map", "1:s", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-c:s", "mov_text", "-metadata:s:s:0", "language=eng", "-metadata", `title=${script.title}`, "-movflags", "+faststart", `/o/${film}-demo.mp4`]);
console.log(`out/${film}-demo.mp4: ${Math.floor(clock / 60)} min ${Math.round(clock % 60)} s`);
