// Takes the pictures of the pages a computer shows. Usage: node film-desk.mjs parties | swap | reason
// The pages come straight from this machine: their public names are behind a sign-in.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const out = join(import.meta.dirname, "out", "desk");
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
// The window is drawn 1.5 times this size in the video.
const page = await (await browser.newContext({ viewport: { width: 800, height: 590 }, deviceScaleFactor: 2 })).newPage();
const shoot = async (name) => { await page.waitForTimeout(150); await page.screenshot({ path: join(out, `${name}.png`) }); console.log(name); };
const top = (selector, gap = 16) => page.locator(selector).first().evaluate((e, gap) => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - gap), gap);
/** Points at the lines of the page that the narration is about. */
const point = (...lines) => page.evaluate((lines) => {
  for (const pre of document.querySelectorAll("pre")) {
    pre.innerHTML = pre.innerHTML.split("\n").map((line) => (lines.some((l) => line.includes(l)) ? `<mark style="background:#fbdc98">${line}</mark>` : line)).join("\n");
  }
}, lines);
const PORTS = { bank: 8771, phone: 8772, psp: 8773, disputes: 8775 };
const visit = (name) => page.goto(`http://localhost:${PORTS[name]}/`);

const steps = {
  async parties() {
    await visit("psp"); await point('"bank"', '"amount"', '"shop"'); await shoot("psp");
    await visit("bank"); await point('"account_ref"', '"possession"', '"inherence"', '"os"', '"key_security_level"'); await shoot("bank");
    await top("section ul", 330); await shoot("bank-phone");
    await visit("bank"); await top("section ul", 260); await shoot("checks");
    await visit("disputes"); await shoot("dispute");
    const form = page.locator("form").first();
    await form.getByLabel("bank").check();
    await form.getByRole("button").click();
    await form.getByText("Not opened").waitFor(); await shoot("dispute-one");
    await form.getByLabel("regulator").check(); await shoot("dispute-two");
    await form.getByRole("button").click();
    await form.getByText("the payer signed this amount").waitFor(); await point('"amount"', '"payee"'); await shoot("dispute-open");
  },
  async swap() {
    await visit("phone"); await shoot("sim-before");
    await page.getByRole("button", { name: "Move to a new SIM now" }).click();
    await page.getByText("new SIM since").waitFor(); await shoot("sim-after");
  },
  async reason() {
    await visit("bank"); await page.getByText("declined").first().waitFor(); await point('"from the phone company"');
    await page.addStyleTag({ content: "body{zoom:.9}" }); // so that the result and its reason both fit
    await top("section h2"); await shoot("reason");
  },
};
try { await steps[process.argv[2]](); } finally { await browser.close(); }
