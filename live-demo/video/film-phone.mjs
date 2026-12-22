// Films the phone's half of the video. Usage: node film-phone.mjs add | pay | declined | prepare
// `add` needs the real issuer (`make public`). The others need `node stage.mjs` instead. See README.md.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHROME, WALLET, adb, find, fingerprint, front, open, press, record, shell, sleep, tap, tidyStatusBar } from "./phone.mjs";

const out = join(import.meta.dirname, "out", "clips");
mkdirSync(out, { recursive: true });
const domain = process.env.PUBLIC_DOMAIN ?? "zkp.au";
const SHOP = `https://pay-shop.${domain}/`;
const ISSUER = `https://pay-issuer.${domain}/`;

async function film(name, action) {
  tidyStatusBar();
  const clip = await record(join(out, `${name}.mp4`));
  try { await action(clip.mark); } finally {
    const marks = await clip.stop();
    writeFileSync(join(out, `${name}.json`), JSON.stringify(marks, null, 2));
    console.log(name, marks.map((m) => `${m.name}@${m.at.toFixed(1)}`).join(" "));
  }
}

/** Runs JavaScript inside the wallet. Only a debug build allows it. */
async function inWallet(js) {
  adb("forward", "tcp:9333", `localabstract:webview_devtools_remote_${shell(`pidof ${WALLET}`).trim()}`);
  const page = (await (await fetch("http://localhost:9333/json")).json()).find((p) => p.type === "page");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  const answer = await new Promise((done) => {
    socket.onmessage = ({ data }) => done(JSON.parse(data).result);
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `(async()=>{${js}})()`, awaitPromise: true, returnByValue: true } }));
  });
  socket.close();
  if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
  return answer.result.value;
}

async function openWallet() {
  shell(`am force-stop ${WALLET}`);
  shell(`am start -n ${WALLET}/.MainActivity`);
  await find(/touch the fingerprint sensor/i);
  await sleep(700);
  fingerprint();
  await find(/held credentials/i);
  await sleep(1500);
}

/** The order is a real one, and so are the approval and the answer. */
async function pay(name, outcome) {
  shell(`am force-stop ${CHROME}`);
  open(SHOP);
  await find(/pay with your bank/i);
  await sleep(1500);
  await film(name, async (mark) => {
    mark("shop");
    await sleep(2500);
    await tap(/pay with your bank/i);
    mark("pressed");
    for (let sheets = 0; sheets < 4 && !/Payment/.test(front()); sheets++) {
      const go = await find(/^(agree and continue|continue)$/i, { last: true, timeout: 15_000 }).catch(() => undefined);
      if (!go) break;
      mark(`sheet${sheets}`);
      await sleep(1800);
      press(go);
      await sleep(1200);
    }
    const approve = await find(/^pay [a-z]{3} [\d.]+$/i);
    mark("review");
    await sleep(3500);
    press(approve);
    await find(/touch the fingerprint sensor/i);
    mark("asked");
    await sleep(2000);
    fingerprint();
    await find(outcome);
    mark("outcome");
    await sleep(1000);
    shell("input swipe 540 1700 540 900 500");
    await sleep(3500);
    mark("end");
  });
}

const steps = {
  async add() {
    await openWallet();
    shell(`am force-stop ${CHROME}`);
    open(ISSUER);
    await find(/create payment account offer/i).catch(() => undefined);
    for (let i = 0; i < 3; i++) { shell("input swipe 540 1900 540 400 300"); await sleep(600); }
    let code;
    await film("add", async (mark) => {
      mark("page");
      await sleep(1500);
      await tap(/create payment account offer/i);
      await sleep(1000);
      shell("input swipe 540 1800 540 700 400");
      code = (await find(/^\d{6}$/)).label;
      mark("offer");
      await sleep(2000);
      await tap(/open in the wallet/i, { last: true });
      await tap(/^continue$/i, { timeout: 10_000 }).catch(() => undefined);
      const box = await find(/code from the issuer/i);
      mark("review");
      await sleep(1000);
      press(box);
      await sleep(700);
      for (const digit of code) shell(`input text ${digit}`);
      shell("input keyevent 111");
      await sleep(900);
      mark("typed");
      await tap(/accept & obtain/i);
      await find(/secure hardware/i);
      mark("refused");
      await sleep(4000);
      mark("end");
    });
  },

  /** Puts a test account in the wallet, for a key that the emulator keeps in software. */
  async prepare() {
    await openWallet();
    const jwk = JSON.parse(await inWallet(`const B = Capacitor.Plugins.NativeBiometric; try { await B.deleteSigningKey({ alias: "payment.test" }); } catch {}
      return JSON.stringify((await B.generateSigningKey({ alias: "payment.test", challenge: "AAAA" })).publicKey);`));
    const { sdjwt, metadata } = await (await fetch("http://localhost:18092/account", { method: "POST", body: JSON.stringify({ jwk }) })).json();
    const [issuerJwt, ...rest] = sdjwt.split("~");
    const disclosures = rest.filter(Boolean).map((raw) => {
      const [salt, claimName, claimValue] = JSON.parse(Buffer.from(raw, "base64url"));
      return { raw, salt, claimName, claimValue };
    });
    const credential = { id: "video-test", format: "dc+sd-jwt", vct: metadata.vct, rawSdJwt: sdjwt, issuerJwt, disclosures, holderKeyId: "payment.test", obtainedAt: new Date().toISOString() };
    const accounts = JSON.stringify([{ credential, publicJwk: jwk, securityLevel: "software", metadata }]);
    await inWallet(`await Capacitor.Plugins.SecureStorage.internalSetKey({ key: "capacitor-storage_wallet.payment-accounts", data: ${JSON.stringify(accounts)}, sync: false, access: 0 });`);
    await sleep(3000); // Android writes it a moment later, and stopping the wallet sooner would lose it
    await openWallet(); // tells Android about the account
    await find(new RegExp(`pay-issuer.${domain}, ending`.replaceAll(".", "\\.")));
    // A picture: nothing moves here, and Android records only what does.
    tidyStatusBar();
    await sleep(1000);
    shell("screencap -p /sdcard/still.png");
    adb("pull", "/sdcard/still.png", join(out, "account.png"));
  },

  pay: () => pay("pay", /^paid$/i),
  declined: () => pay("declined", /^declined$/i),
};

const step = steps[process.argv[2]];
if (!step) { console.error(`Usage: node film-phone.mjs ${Object.keys(steps).join(" | ")}`); process.exit(2); }
await step();
