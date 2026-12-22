// The shop: signs the payment request, opens its part of the answer, and passes the rest on, for the bank, unread.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as P from "../wallet-demo/protocol.js";
import { call, here, importKey, serve } from "./lib.mjs";

const ORDER_LIFETIME_S = 300;
const MAX_ORDERS = 1000; // open at once, since anyone on the internet may start one

/**
 * @param origin  the address the payer's browser shows, which the wallet checks
 * @param psp  where payments are sent
 * @param bank  where the bank's public keys are. Never through the PSP, which could otherwise swap them and approve its own payments
 * @param merchant  its name, signing key and certificate, as the wallet's scripts/payment-test-merchant.mjs writes them
 */
export async function startShop({ port, origin = `http://localhost:${port}`, psp, bank, issuer, merchant }) {
  const clientId = `x509_san_dns:${merchant.name}`;
  if (clientId !== P.IDS.merchantClientId) throw new Error(`The bank knows only ${P.IDS.merchantClientId}, not ${clientId}`);
  const merchantSig = await importKey(merchant.privateJwk, "sig");
  const orders = new Map();

  async function order() {
    for (const [id, { expires }] of orders) if (expires < P.now()) orders.delete(id);
    if (orders.size >= MAX_ORDERS) throw new Error("the shop is busy; try again in a few minutes");
    const id = P.uuid();
    // A response key for each order, so an answer to one can't be read or used as the answer to another.
    const merchantEnc = await P.newEncKey(`${merchant.name}#${id}`);
    const details = { ...P.sampleOrder(), transaction_id: id };
    const ctx = await P.merchantCreateRequest({ merchantSig, merchantEnc }, details);
    const expires = P.now() + ORDER_LIFETIME_S;
    const request = {
      ...ctx.request,
      exp: expires,
      expected_origins: [origin],
      dcql_query: { credentials: [{ ...ctx.request.dcql_query.credentials[0], meta: { vct_values: [`${issuer}/vct/PaymentAccount`] } }] },
    };
    const jar = await P.signJws(merchantSig, { typ: "oauth-authz-req+jwt", x5c: merchant.x5c }, request);
    orders.set(id, { ctx: { ...ctx, request, jar }, merchantEnc, expires });
    return { id, digital: { requests: [{ protocol: "openid4vp-v1-signed", data: { request: jar } }] } };
  }

  async function pay({ id, response }) {
    const pending = orders.get(id);
    orders.delete(id); // one answer per order, right or wrong
    if (!pending || pending.expires < P.now()) throw new Error("this order has expired; start again");
    if (response?.protocol !== "openid4vp-v1-signed") throw new Error("the wallet answered with another protocol");
    const received = await P.merchantReceive(pending, pending.ctx, response.data);
    const answer = await call(`${psp}/authorize`, received.forward, "the PSP");
    const { keys: [jwk] } = await call(`${bank}/jwks`, undefined, "the bank");
    const result = await P.merchantVerifyResult({ bankAuthz: { jwk } }, pending.ctx, received, answer.result);
    if (result.status !== "approved") return { status: result.status };
    return { status: result.status, authentication_code: result.authentication_code, details: received.segM.data };
  }

  const html = readFileSync(join(here, "shop.html"), "utf8");
  return serve(port, { "GET /": () => html, "POST /order": order, "POST /pay": pay });
}
