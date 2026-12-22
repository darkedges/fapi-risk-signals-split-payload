// Runs the parts of the live demo. See README.md. Usage: node live-demo/run.mjs shop | issuer | phone
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { bankKeys, here } from "./lib.mjs";
import { CUSTOMERS, startBank } from "./bank.mjs";
import { startCarrier } from "./carrier.mjs";
import { startPsp } from "./psp.mjs";
import { startShop } from "./shop.mjs";

const env = process.env;
const SHOP_PORT = Number(env.SHOP_PORT ?? 8770);
const BANK_PORT = Number(env.BANK_PORT ?? 8771);
const CARRIER_PORT = Number(env.CARRIER_PORT ?? 8772);
const PSP_PORT = Number(env.PSP_PORT ?? 8773);
const ISSUER_PORT = Number(env.ISSUER_PORT ?? 18092);
const issuer = `http://localhost:${ISSUER_PORT}`;
const beside = (name) => resolve(here, "..", "..", name);
const exe = (name) => (process.platform === "win32" ? `${name}.exe` : name);

function need(file, hint) {
  if (!existsSync(file)) throw new Error(`${file} is missing. ${hint}`);
  return file;
}

const commands = {
  async shop() {
    const file = need(resolve(env.MERCHANT_FILE ?? join(beside("oid4vci-wallet"), "payment-test", "merchant.json")),
      "Run `make payment-test-merchant` in oid4vci-wallet, or set MERCHANT_FILE.");
    const carrier = { url: `http://localhost:${CARRIER_PORT}`, token: crypto.randomUUID() };
    await startCarrier({ port: CARRIER_PORT, token: carrier.token, numbers: Object.values(CUSTOMERS).map((c) => c.phoneNumber) });
    await startBank({ port: BANK_PORT, issuer, carrier });
    await startPsp({ port: PSP_PORT, banks: { "bank.example": `http://localhost:${BANK_PORT}` } });
    await startShop({ port: SHOP_PORT, psp: `http://localhost:${PSP_PORT}`, bank: `http://localhost:${BANK_PORT}`, issuer, merchant: JSON.parse(readFileSync(file, "utf8")) });
    console.log(`Shop:  http://localhost:${SHOP_PORT}   (open this in Chrome on the phone, after \`make phone\`)`);
    console.log(`PSP:   http://localhost:${PSP_PORT}   (everything the PSP can read)`);
    console.log(`Bank:  http://localhost:${BANK_PORT}   (what only the bank sees)`);
    console.log(`Phone company: ${carrier.url}   (pretend the customer's number moved to a new SIM)`);
    console.log("Ctrl+C stops them all.");
  },

  /** The issuer of the payment account: spring-boot-oid4vci's demo issuer, given this bank's public key and the wallet app it may trust. */
  async issuer() {
    const jar = need(join(resolve(env.ISSUER_DIR ?? beside("oid4vci")), "oid4vci-demo-issuer", "target", "oid4vci-demo-issuer.jar"),
      "Build it with `mvn package -DskipTests` in spring-boot-oid4vci, or set ISSUER_DIR.");
    const bin = env.JAVA_HOME ? join(env.JAVA_HOME, "bin") : "";
    // The debug build of the wallet, which Android Studio signs with this machine's own debug key.
    const keystore = need(env.WALLET_KEYSTORE ?? join(homedir(), ".android", "debug.keystore"), "Build the wallet once, or set WALLET_KEYSTORE.");
    const listing = execFileSync(join(bin, exe("keytool")), ["-J-Duser.language=en", "-list", "-v", "-keystore", keystore, "-storepass", env.WALLET_KEYSTORE_PASSWORD ?? "android"], { encoding: "utf8" });
    const digest = /SHA256: ([0-9A-F:]+)/.exec(listing)?.[1];
    if (!digest) throw new Error(`No certificate found in ${keystore}`);
    const { bankEnc } = await bankKeys();
    const child = spawn(join(bin, exe("java")), ["-jar", jar, "--spring.profiles.active=payment", `--server.port=${ISSUER_PORT}`, "--server.address=127.0.0.1"], {
      stdio: "inherit",
      env: {
        ...env,
        PAYMENT_ANDROID_APPS: `com.darkedges.oid4vci.wallet=${digest}`,
        PAYMENT_BANK_ENCRYPTION_JWK: JSON.stringify({ ...bankEnc.jwk, use: "enc", alg: "ECDH-ES" }),
      },
    });
    console.log(`Issuer: ${issuer}   (open this in Chrome on the phone to add a payment account)`);
    child.on("exit", (code) => process.exit(code ?? 0));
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
