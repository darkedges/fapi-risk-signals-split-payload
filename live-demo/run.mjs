// Runs the parts of the live demo. See README.md. Usage: node live-demo/run.mjs shop | issuer | phone | public
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { bankKeys, here, keep, trusteeKeys } from "./lib.mjs";
import { CUSTOMERS, startBank } from "./bank.mjs";
import { startCarrier } from "./carrier.mjs";
import { TRUSTEES, startDisputes } from "./disputes.mjs";
import { protectSettings } from "./protect.mjs";
import { startPsp } from "./psp.mjs";
import { PUBLIC_ROUTES, startPublic } from "./public.mjs";
import { startShop } from "./shop.mjs";

const env = process.env;
const SHOP_PORT = Number(env.SHOP_PORT ?? 8770);
const BANK_PORT = Number(env.BANK_PORT ?? 8771);
const CARRIER_PORT = Number(env.CARRIER_PORT ?? 8772);
const PSP_PORT = Number(env.PSP_PORT ?? 8773);
const ISSUER_PORT = Number(env.ISSUER_PORT ?? 18092);
const DISPUTES_PORT = Number(env.DISPUTES_PORT ?? 8775);
const PUBLIC_PORT = Number(env.PUBLIC_PORT ?? 8774);
const beside = (name) => resolve(here, "..", "..", name);
const exe = (name) => (process.platform === "win32" ? `${name}.exe` : name);

function need(file, hint) {
  if (!existsSync(file)) throw new Error(`${file} is missing. ${hint}`);
  return file;
}

/** Where payers and wallets find each part: this machine, or its public name when `domain` is set. */
const hostname = (name, domain) => `pay-${name}.${domain}`;
const address = (name, port, domain) => (domain ? `https://${hostname(name, domain)}` : `http://localhost:${port}`);

async function startShopAndBank(domain) {
  const file = need(resolve(env.MERCHANT_FILE ?? join(beside("oid4vci-wallet"), "payment-test", "merchant.json")),
    "Run `make payment-test-merchant` in oid4vci-wallet, or set MERCHANT_FILE.");
  const issuer = address("issuer", ISSUER_PORT, domain);
  const issuerHere = `http://localhost:${ISSUER_PORT}`;
  const bank = `http://localhost:${BANK_PORT}`;
  const psp = `http://localhost:${PSP_PORT}`;
  const carrier = { url: `http://localhost:${CARRIER_PORT}`, token: crypto.randomUUID() };
  await startCarrier({ port: CARRIER_PORT, token: carrier.token, numbers: Object.values(CUSTOMERS).map((c) => c.phoneNumber) });
  const protect = protectSettings(env);
  await startBank({ port: BANK_PORT, issuer, issuerKeys: issuerHere, carrier, protect });
  console.log(protect ? `PingOne Protect scores payments and new accounts, in environment ${protect.environmentId}` : "PingOne Protect is not set up, so the bank uses its own SIM swap rule");
  await startPsp({ port: PSP_PORT, banks: { "bank.example": bank } });
  await startDisputes({ port: DISPUTES_PORT, psp, issuer: issuerHere, keys: await trusteeKeys(TRUSTEES) });
  await startShop({ port: SHOP_PORT, origin: address("shop", SHOP_PORT, domain), psp, bank, issuer, merchant: JSON.parse(readFileSync(file, "utf8")) });
  for (const [name, port, what] of [
    ["shop", SHOP_PORT, domain ? "open this in Chrome on the phone" : "open this in Chrome on the phone, after `make phone`"],
    ["psp", PSP_PORT, "everything the PSP can read"], ["bank", BANK_PORT, "what only the bank sees"],
    ["disputes", DISPUTES_PORT, "two trustees open a sealed copy"], ["phone", CARRIER_PORT, "pretend the customer's number moved to a new SIM"],
  ]) console.log(`${`${name}:`.padEnd(10)}${address(name, port, domain)}   (${what})`);
}

/** The issuer of the payment account: spring-boot-oid4vci's demo issuer, given this bank's public keys and the wallet app it may trust. */
async function startIssuer(domain) {
  const jar = need(join(resolve(env.ISSUER_DIR ?? beside("oid4vci")), "oid4vci-demo-issuer", "target", "oid4vci-demo-issuer.jar"),
    "Build it with `mvn package -DskipTests` in spring-boot-oid4vci, or set ISSUER_DIR.");
  const bin = env.JAVA_HOME ? join(env.JAVA_HOME, "bin") : "";
  const keytool = (args, more) => execFileSync(join(bin, exe("keytool")), ["-J-Duser.language=en", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...env, ...more } });
  // The debug build of the wallet, which Android Studio signs with this machine's own debug key.
  const keystore = need(env.WALLET_KEYSTORE ?? join(homedir(), ".android", "debug.keystore"), "Build the wallet once, or set WALLET_KEYSTORE.");
  const digest = /SHA256: ([0-9A-F:]+)/.exec(keytool(["-list", "-v", "-keystore", keystore, "-storepass", env.WALLET_KEYSTORE_PASSWORD ?? "android"]))?.[1];
  if (!digest) throw new Error(`No certificate found in ${keystore}`);
  const { bankEnc } = await bankKeys();
  const trustees = Object.entries(await trusteeKeys(TRUSTEES)).map(([name, key]) => [name, { ...key.jwk, use: "enc", alg: "ECDH-ES" }]);
  const child = spawn(join(bin, exe("java")), ["-jar", jar, `--spring.profiles.active=payment${domain ? ",cloudflare" : ""}`, `--server.port=${ISSUER_PORT}`, "--server.address=127.0.0.1"], {
    stdio: "inherit",
    env: {
      ...env,
      PROTECT_KEY: undefined, // the bank's alone
      PAYMENT_ACCOUNT_CHECK_URL: `http://localhost:${BANK_PORT}/accounts/check`,
      PAYMENT_ANDROID_APPS: `com.darkedges.oid4vci.wallet=${digest}`,
      PAYMENT_BANK_ENCRYPTION_JWK: JSON.stringify({ ...bankEnc.jwk, use: "enc", alg: "ECDH-ES" }),
      PAYMENT_ESCROW_TRUSTEES: JSON.stringify(Object.fromEntries(trustees)),
      ...(domain ? await issuerSigningKeys(keytool) : {}),
    },
  });
  child.on("exit", (code) => process.exit(code ?? 1));
  process.on("exit", () => child.kill());
  console.log(`${"issuer:".padEnd(10)}${address("issuer", ISSUER_PORT, domain)}   (open this in Chrome on the phone to add a payment account)`);
}

/**
 * Signing keys of this issuer's own, made once. The ones in its source are public, so on the internet anybody could forge an account
 * signed with them, and with the `cloudflare` profile the issuer refuses to start.
 */
async function issuerSigningKeys(keytool) {
  const folder = join(here, ".keys");
  const { password } = await keep(join(folder, "issuer.json"), async () => ({ password: randomBytes(24).toString("base64url") }));
  const settings = {};
  for (const [alias, setting] of [["demo-issuer", "KEYSTORE"], ["demo-issuer-mdoc", "MDOC_KEYSTORE"]]) {
    const file = join(folder, `${alias}.p12`);
    if (!existsSync(file)) {
      keytool(["-genkeypair", "-alias", alias, "-keyalg", "EC", "-groupname", "secp256r1", "-sigalg", "SHA256withECDSA", "-validity", "365", "-dname", "CN=Demo payment issuer",
        "-storetype", "PKCS12", "-keystore", file, "-storepass:env", "ISSUER_KEY_PASSWORD"], { ISSUER_KEY_PASSWORD: password });
    }
    Object.assign(settings, { [`DEMO_SIGNING_${setting}`]: file, [`DEMO_SIGNING_${setting}_PASSWORD`]: password });
  }
  return settings;
}

const commands = {
  async shop() {
    await startShopAndBank();
    console.log("Ctrl+C stops them all.");
  },

  issuer: () => startIssuer(),

  /** Everything, under public names that a Cloudflare Tunnel sends to one port. */
  async public() {
    const domain = env.PUBLIC_DOMAIN;
    if (!domain) throw new Error("Set PUBLIC_DOMAIN to the domain the tunnel serves, such as example.com");
    await startIssuer(domain);
    await startShopAndBank(domain);
    const ports = { shop: SHOP_PORT, issuer: ISSUER_PORT, bank: BANK_PORT, psp: PSP_PORT, disputes: DISPUTES_PORT, phone: CARRIER_PORT };
    const sites = Object.fromEntries(Object.entries(PUBLIC_ROUTES).map(([name, routes]) => [hostname(name, domain), { routes, port: ports[name] }]));
    await startPublic({ port: PUBLIC_PORT, address: env.PUBLIC_ADDRESS ?? "0.0.0.0", sites });
    console.log(`The tunnel must send all six names to port ${PUBLIC_PORT} on this machine. Ctrl+C stops everything.`);
  },

  /** Lets the connected phone open the shop and the issuer as localhost. */
  async phone() {
    const sdk = env.ANDROID_HOME ?? (env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Android", "Sdk") : join(homedir(), "Android", "Sdk"));
    const installed = join(sdk, "platform-tools", exe("adb"));
    const adb = env.ADB ?? (existsSync(installed) ? installed : "adb");
    for (const port of [SHOP_PORT, ISSUER_PORT]) execFileSync(adb, ["reverse", `tcp:${port}`, `tcp:${port}`], { stdio: "inherit" });
    console.log("The phone can now open the shop and the issuer.");
  },
};

const command = commands[process.argv[2]];
if (!command) {
  console.error(`Usage: node live-demo/run.mjs ${Object.keys(commands).join(" | ")}`);
  process.exit(2);
}
command().catch((e) => { console.error(e.message); process.exit(1); });
