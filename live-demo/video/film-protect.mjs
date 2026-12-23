// Takes the pictures for the second video. Usage: node film-protect.mjs payments | swap | console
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
/** The video names no products, so the pages are shown without them. */
const unnamed = (page) => page.evaluate(() => {
  const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (words.nextNode()) words.currentNode.data = words.currentNode.data.replace(/PingOne Protect|\bProtect\b/g, "the risk service");
});
const newest = (page, title) => page.locator("section", { has: page.locator("h2", { hasText: title }) }).first();
async function bankSays(page, shoot, name, title) {
  await page.goto(BANK);
  const section = newest(page, title);
  await section.waitFor({ timeout: 5000 });
  await point(section, '"from the phone company"', '"from PingOne Protect"');
  await unnamed(page);
  await page.addStyleTag({ content: "body{zoom:.9}pre{white-space:pre-wrap}" });
  await section.locator("h2").evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 16));
  await shoot(name);
}

/**
 * A window for the person filming to sign in with. Nothing they type is read or kept: pictures are taken only when the page says one of
 * the things below, with anything like an email address, and every box with something in it, blurred.
 */
async function person(url, what, moments) {
  console.log(`\n${what}`);
  const browser = await chromium.launch({ headless: false });
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 885 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await page.goto(url);
    for (const { name, words } of moments) {
      await page.getByText(words).first().waitFor({ timeout: 10 * MINUTES });
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        for (const e of document.querySelectorAll("*")) {
          const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.data.includes("@"));
          if (own || (e.matches("input:not([type=checkbox],[type=submit],[type=button])") && e.value)) e.style.filter = "blur(9px)";
        }
      });
      await page.screenshot({ path: join(out, `${name}.png`) });
      await page.evaluate(() => { for (const e of document.querySelectorAll("*")) if (e.style?.filter === "blur(9px)") e.style.filter = ""; });
      console.log(`  ${name}`);
    }
    return await moments.at(-1).then?.(page);
  } finally { await browser.close(); }
}

const steps = {
  /** The bank's page again, for payments and accounts it has already decided. */
  payments: () => quiet(async (page, shoot) => {
    await page.goto(BANK);
    if (await newest(page, "A new payment account: refused").count()) await bankSays(page, shoot, "account-reason", "A new payment account: refused");
    await bankSays(page, shoot, "reason", ": declined");
    await bankSays(page, shoot, "approved", ": approved");
  }),
  async swap() {
    if (!SIGN_IN_URL) throw new Error("Set SIGN_IN_URL. See README.md.");
    await quiet(async (page, shoot) => {
      await page.goto(PHONE);
      const undo = page.getByRole("button", { name: "Undo" });
      if (await undo.count()) { await undo.first().click(); await page.getByText("same SIM for years").first().waitFor(); }
      await shoot("sim-before");
      await page.getByRole("button", { name: "Move to a new SIM now" }).first().click();
      await page.getByText("new SIM since").waitFor(); await shoot("sim-after");
      console.log("The SIM has moved. Clear it in the AuthStack console when this has finished.");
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
    await quiet(async (page) => { await page.goto(PHONE); await page.getByRole("button", { name: "Undo" }).first().click(); await page.getByText("same SIM for years").first().waitFor(); });
    console.log("\nAll pictures taken. Now clear the SIM swap in the AuthStack console. Undoing it at the phone company doesn't.");
  },
  /** The console's own page, with a made-up customer. Every call it makes to an API is answered here, so nobody signs in and nothing changes. */
  async console() {
    if (!CONSOLE_URL) throw new Error("Set CONSOLE_URL. See README.md.");
    const environment = new URL(CONSOLE_URL).pathname.split("/")[2];
    const swap = { id: "swap", userId: "alex", type: "SIM_SWAP", occurredAt: new Date(Date.now() - 20 * MINUTES).toISOString(), reportedAt: new Date(Date.now() - 20 * MINUTES).toISOString() };
    swap.expiresAt = new Date(Date.parse(swap.occurredAt) + 7 * 24 * 60 * MINUTES).toISOString();
    const browser = await chromium.launch();
    try {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 })).newPage();
      await page.addInitScript(() => localStorage.setItem("token", "example"));
      await page.route("**/*", (route) => {
        const request = route.request(), { pathname } = new URL(request.url());
        if (request.method() === "GET" && !pathname.startsWith("/api/") && ["document", "script", "stylesheet", "font", "image"].includes(request.resourceType())) return route.continue();
        if (request.method() === "DELETE") { swap.clearedAt = new Date().toISOString(); swap.clearedBy = "staff"; }
        const answer = pathname.endsWith("/user-events") ? { userEvents: [swap] } : pathname.endsWith("/overrides") ? { rules: [], history: [] }
          : pathname.endsWith("/me") ? { user: { id: "staff", name: "Staff" }, organizations: [{ id: "bank", name: "Example Bank" }] }
          : pathname.endsWith("/environments") ? [{ id: environment, name: "Example Bank" }] : [];
        return route.fulfill({ status: 200, headers: { "access-control-allow-origin": new URL(CONSOLE_URL).origin, "access-control-allow-headers": "*", "access-control-allow-credentials": "true" }, json: answer });
      });
      await page.goto(CONSOLE_URL);
      const section = page.locator("[data-testid=protect-user-events]");
      const shoot = async (name) => { await page.waitForTimeout(300); await section.screenshot({ path: join(out, `${name}.png`) }); console.log(`  ${name}`); };
      await section.getByText("Raising risk").waitFor({ timeout: 20_000 });
      await page.addStyleTag({ content: "[data-testid=protect-user-events]{width:800px;min-height:590px;padding:16px 32px}[data-testid=protect-user-events] form{display:none!important}" }); // the form reports a swap by hand
      await unnamed(page);
      await shoot("clear-before");
      await section.getByRole("button", { name: "Clear", exact: true }).click(); await shoot("clear-ask");
      await section.getByRole("button", { name: "Yes, clear it" }).click();
      await section.getByText("Cleared", { exact: true }).waitFor(); await shoot("clear-after");
    } catch (error) {
      await browser.contexts()[0]?.pages()[0]?.screenshot({ path: join(out, "..", "console-problem.png") });
      throw error;
    } finally { await browser.close(); }
  },
};
const step = steps[process.argv[2]];
if (!step) { console.error(`Usage: node film-protect.mjs ${Object.keys(steps).join(" | ")}`); process.exit(2); }
await step();
