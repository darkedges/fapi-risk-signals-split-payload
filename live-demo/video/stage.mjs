// The demo under its public names, with a stand-in issuer. For filming only: an emulator has no secure hardware, so the real issuer
// rightly gives it no account. This one signs an account for whatever key it is handed, with a key that lasts as long as this process.
// Run it instead of `make public`, never beside it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as P from "../../wallet-demo/protocol.js";
import { CUSTOMERS, startBank } from "../bank.mjs";
import { startCarrier } from "../carrier.mjs";
import { TRUSTEES, startDisputes } from "../disputes.mjs";
import { bankKeys, here, serve, trusteeKeys } from "../lib.mjs";
import { startPsp } from "../psp.mjs";
import { PUBLIC_ROUTES, startPublic } from "../public.mjs";
import { startShop } from "../shop.mjs";

const domain = process.env.PUBLIC_DOMAIN ?? "zkp.au";
const PORTS = { shop: 8770, bank: 8771, phone: 8772, psp: 8773, disputes: 8775, issuer: 18092 };
const local = (name) => `http://localhost:${PORTS[name]}`;
const named = (name) => `pay-${name}.${domain}`;
const issuer = `https://${named("issuer")}`;

const keys = await P.setupParties();
const { bankEnc } = await bankKeys();
const trustees = await trusteeKeys(TRUSTEES);
const metadata = {
  ...P.scaTypeMetadata({ bankEnc }), vct: `${issuer}/vct/PaymentAccount`,
  dispute_escrow: { policy: "shamir-2-of-3", trustees: Object.fromEntries(Object.entries(trustees).map(([name, key]) => [name, { ...key.jwk, use: "enc", alg: "ECDH-ES" }])) },
};
await serve(PORTS.issuer, {
  "GET /jwks": () => ({ keys: [keys.bankIssuer.jwk] }),
  // Not among the public routes, so only this machine can ask for an account.
  "POST /account": async ({ jwk }) => {
    const { jwt, disclosures } = await P.issueScaAttestation({ ...keys, holder: { jwk } });
    const { header, payload } = P.peekJws(jwt);
    const account = await P.signJws(keys.bankIssuer, header, { ...payload, iss: issuer, vct: metadata.vct });
    return { sdjwt: `${[account, ...disclosures].join("~")}~`, metadata };
  },
});
const token = crypto.randomUUID();
await startCarrier({ port: PORTS.phone, token, numbers: Object.values(CUSTOMERS).map((c) => c.phoneNumber) });
await startBank({ port: PORTS.bank, issuer, issuerKeys: local("issuer"), carrier: { url: local("phone"), token } });
await startPsp({ port: PORTS.psp, banks: { "bank.example": local("bank") } });
await startDisputes({ port: PORTS.disputes, psp: local("psp"), issuer: local("issuer"), keys: trustees });
const merchant = JSON.parse(readFileSync(process.env.MERCHANT_FILE ?? resolve(here, "..", "..", "oid4vci-wallet", "payment-test", "merchant.json"), "utf8"));
await startShop({ port: PORTS.shop, origin: `https://${named("shop")}`, psp: local("psp"), bank: local("bank"), issuer, merchant });
await startPublic({
  port: Number(process.env.PUBLIC_PORT ?? 8774), address: process.env.PUBLIC_ADDRESS ?? "0.0.0.0",
  sites: Object.fromEntries(Object.entries(PUBLIC_ROUTES).map(([name, routes]) => [named(name), { routes, port: PORTS[name] }])),
});
console.log("Ready to film. Ctrl+C stops everything.");
