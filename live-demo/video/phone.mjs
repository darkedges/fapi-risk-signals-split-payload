// Drives an Android emulator over adb: finds things by what they say, taps them, and records the screen.
import { execFileSync, spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const env = process.env;
const serial = env.EMULATOR ?? "emulator-5554";
// This presses buttons and approves payments, so never on somebody's own phone.
if (!/^emulator-\d+$/.test(serial)) throw new Error("EMULATOR must name an emulator, such as emulator-5554");
const sdk = env.ANDROID_HOME ?? join(env.LOCALAPPDATA ?? homedir(), "Android", "Sdk");
const ADB = env.ADB ?? join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb");

export const WALLET = "com.darkedges.oid4vci.wallet";
export const CHROME = "com.android.chrome";
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export const adb = (...args) => execFileSync(ADB, ["-s", serial, ...args], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] });
export const shell = (command) => adb("shell", command);

const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, "&");

/** Everything on the screen that says something, with where it is. */
export function screen() {
  let xml;
  try { shell("uiautomator dump /sdcard/ui.xml"); xml = shell("cat /sdcard/ui.xml"); } catch { return []; }
  return [...xml.matchAll(/<node [^>]*>/g)].flatMap(([node]) => {
    const get = (name) => unescape(new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? "");
    const label = get("text") || get("content-desc") || get("hint");
    const [x1, y1, x2, y2] = get("bounds").match(/\d+/g).map(Number);
    return label || get("class").endsWith("EditText") ? [{ label, type: get("class"), x: (x1 + x2) >> 1, y: (y1 + y2) >> 1, shown: x2 > x1 && y2 > y1 }] : [];
  });
}

/** Waits for something whose words match, and returns it. */
export async function find(words, { timeout = 40_000, last = false } = {}) {
  const until = Date.now() + timeout;
  let seen = [];
  while (Date.now() < until) {
    seen = screen();
    const found = seen.filter((n) => n.shown && words.test(n.label));
    if (found.length) return found.at(last ? -1 : 0);
    await sleep(250);
  }
  throw new Error(`${words} never appeared. The screen says: ${seen.map((n) => n.label).join(" | ").slice(0, 600)}`);
}
export const press = ({ x, y }) => shell(`input tap ${x} ${y}`);
export async function tap(words, options) {
  const target = await find(words, options);
  press(target);
  return target;
}
export const fingerprint = () => adb("emu", "finger", "touch", "1");
export const open = (url) => shell(`am start -a android.intent.action.VIEW -d '${url}' -p ${CHROME}`);
export const front = () => /topResumedActivity.*?([\w.]+)\/([\w.]+)/.exec(shell("dumpsys activity activities"))?.[2] ?? "";

/** A full signal, a full battery and a fixed time, so that clips match. */
export function tidyStatusBar(on = true) {
  const demo = (command) => shell(`am broadcast -a com.android.systemui.demo -e command ${command}`);
  shell(`settings put global sysui_demo_allowed 1`);
  if (!on) return demo("exit");
  demo("enter"); demo("clock -e hhmm 1000"); demo("battery -e level 100 -e plugged false");
  demo("network -e wifi show -e level 4"); demo("notifications -e visible false");
}

/** Records the screen until `stop` is called. `mark` names a moment, in seconds from the start of the clip. */
export async function record(file) {
  shell("rm -f /sdcard/clip.mp4");
  const child = spawn(ADB, ["-s", serial, "shell", "screenrecord --bit-rate 12000000 /sdcard/clip.mp4"], { stdio: "ignore" });
  const ended = new Promise((done) => child.on("exit", done));
  for (let i = 0; i < 50; i++) { // the clip starts when the file does
    try { if (Number(shell("stat -c %s /sdcard/clip.mp4")) > 0) break; } catch { /* not yet */ }
    await sleep(50);
  }
  const start = Date.now();
  const marks = [];
  return {
    mark: (name) => marks.push({ name, at: (Date.now() - start) / 1000 }),
    async stop() {
      await sleep(400);
      try { shell("pkill -INT screenrecord"); } catch { /* it had stopped */ }
      await ended;
      await sleep(800);
      adb("pull", "/sdcard/clip.mp4", file);
      return marks;
    },
  };
}
