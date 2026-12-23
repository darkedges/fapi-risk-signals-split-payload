// Takes the pictures for the second video. Usage: node film-protect.mjs payments | swap
// `payments` only looks at the bank's page. `swap` moves the demo customer's SIM, which AuthStack then remembers until somebody clears it.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const out = join(import.meta.dirname, "out", "protect", "desk");
mkdirSync(out, { recursive: true });
const { BANK = "http://localhost:8771/", PHONE = "http://localhost:8772/", ISSUER = "http://localhost:18092/", SIGN_IN_URL, CONSOLE_URL } = process.env;
const MINUTES = 60_000;
const PUSH = "Check your authenticator app"; // what AUTHR's sign-in page says while it waits

/** Highlights the lines of the page that the narration is about. */
const point = (scope, ...lines) => scope.evaluate((root, lines) => {
  for (const pre of root.querySelectorAll("pre")) {
    pre.innerHTML = pre.innerHTML.split("\n").map((line) => (lines.some((l) => line.includes(l)) ? `<mark style="background:#fbdc98">${line}</mark>` : line)).join("\n");
  }
}, lines);

async function quiet(action) {
  const browser = await chromium.launch();
  // The window is drawn 1.5 times this size in the video.
  const page = await (await browser.newContext({ viewport: { width: 800, height: 590 }, deviceScaleFactor: 2 })).newPage();
  try { await action(page, async (name) => { await page.waitForTimeout(150); await page.screenshot({ path: join(out, `${name}.png`) }); console.log(`  ${name}`); }); } finally { await browser.close(); }
}
const newest = (page, title) => page.locator("section", { has: page.locator("h2", { hasText: title }) }).first();
async function bankSays(page, shoot, name, title) {
  await page.goto(BANK);
  const section = newest(page, title);
  await section.waitFor({ timeout: 5000 });
  await point(section, '"from the phone company"', '"from PingOne Protect"');
  await page.addStyleTag({ content: "body{zoom:.9}pre{white-space:pre-wrap}" });
  await section.locator("h2").evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 16));
  await shoot(name);
}

/**
 * A window for the person filming to sign in with. Nothing they type is read or kept: pictures are taken only when the page says one of
 * the things below, with anything like an email address, and every box, blurred.
 */
async function person(url, what, moments) {
  if (!url) throw new Error("Set SIGN_IN_URL and CONSOLE_URL. See README.md.");
  console.log(`\n${what}`);
  const browser = await chromium.launch({ headless: false });
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 885 } });
    const page = await context.newPage();
    await page.goto(url);
    for (const { name, words, within } of moments) {
      await page.getByText(words).first().waitFor({ timeout: 10 * MINUTES });
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        for (const e of document.querySelectorAll("*")) {
          const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.data.includes("@"));
          if (own || e.matches("input:not([type=checkbox],[type=submit],[type=button])")) e.style.filter = "blur(9px)";
        }
      });
      const part = within && page.locator(within);
      if (part) await part.evaluate((e) => e.scrollIntoView({ block: "start" }));
      const box = part && await part.boundingBox();
      const clip = box && { x: Math.max(0, box.x - 16), y: Math.max(0, box.y), width: Math.min(1200 - Math.max(0, box.x - 16), box.width + 32), height: Math.min(885 - Math.max(0, box.y), box.height + 16) };
      await page.screenshot({ path: join(out, `${name}.png`), ...(clip ? { clip } : {}) });
      await page.evaluate(() => { for (const e of document.querySelectorAll("*")) if (e.style?.filter === "blur(9px)") e.style.filter = ""; });
      console.log(`  ${name}`);
    }
    return await moments.at(-1).then?.(page);
  } finally { await browser.close(); }
}

const steps = {
  payments: () => quiet(async (page, shoot) => {
    await bankSays(page, shoot, "reason", ": declined");
    await bankSays(page, shoot, "approved", ": approved");
  }),
  async swap() {
    for (const [name, value] of Object.entries({ SIGN_IN_URL, CONSOLE_URL })) if (!value) throw new Error(`Set ${name}. See README.md.`);
    await quiet(async (page, shoot) => {
      await page.goto(PHONE);
      const undo = page.getByRole("button", { name: "Undo" });
      if (await undo.count()) { await undo.first().click(); await page.getByText("same SIM for years").first().waitFor(); }
      await shoot("sim-before");
      await page.getByRole("button", { name: "Move to a new SIM now" }).first().click();
      await page.getByText("new SIM since").waitFor(); await shoot("sim-after");
      console.log("The SIM has moved. It must be cleared in AuthStack, which the last step does.");
      await page.goto(ISSUER);
      const panel = page.locator("#paymentPanel");
      await panel.waitFor();
      await panel.evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 120));
      await shoot("account-before");
      await page.getByRole("button", { name: "Create payment account offer" }).click();
      await page.getByText("the bank can't add an account right now").waitFor(); await shoot("account-refused");
      await bankSays(page, shoot, "account-reason", "A new payment account: refused");
    });
    await person(SIGN_IN_URL, "Sign in with the password in the window that opened. Then approve it in the authenticator app.", [
      { name: "signin", words: /password/i },
      { name: "waiting", words: PUSH, then: (page) => page.getByText(PUSH).first().waitFor({ state: "hidden", timeout: 10 * MINUTES }) },
    ]);
    const within = "[data-testid=protect-user-events]";
    await person(CONSOLE_URL, "Sign in to the console, open the environment's Protect page, and clear the SIM swap.", [
      { name: "clear-before", words: "Raising risk", within },
      { name: "clear-ask", words: "Have you checked who this is", within },
      { name: "clear-after", words: /^Cleared$/, within },
    ]);
    await quiet(async (page) => { await page.goto(PHONE); await page.getByRole("button", { name: "Undo" }).first().click(); await page.getByText("same SIM for years").first().waitFor(); });
    console.log("\nAll pictures taken. The phone company is back to the old SIM.");
  },
};
const step = steps[process.argv[2]];
if (!step) { console.error(`Usage: node film-protect.mjs ${Object.keys(steps).join(" | ")}`); process.exit(2); }
await step();
