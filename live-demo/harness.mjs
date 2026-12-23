// Runs the live demo's servers for the tests, with a stand-in issuer, the wallet half of protocol.js, and a wire that can be tampered with.
import * as P from "../wallet-demo/protocol.js";
import { CUSTOMERS, startBank } from "./bank.mjs";
import { startCarrier } from "./carrier.mjs";
import { startDisputes } from "./disputes.mjs";
import { serve } from "./lib.mjs";
import { startPsp } from "./psp.mjs";
import { startShop } from "./shop.mjs";

const AMR = [{ possession: "key_in_local_native_wscd" }, { inherence: "other" }];
export const PHONE = CUSTOMERS.acct_tok_9f2c1e.phoneNumber;

export const post = async (url, body) => {
  const response = await fetch(url, { method: "POST", body: JSON.stringify(body ?? {}) });
  return { ok: response.ok, body: await response.json() };
};

/** @param protect  a stand-in for AuthStack's PingOne Protect API, given to the bank */
export async function startDemo({ protect } = {}) {
  const servers = [];
  const started = async (server) => { servers.push(await server); return `http://localhost:${servers.at(-1).address().port}`; };
  const keys = await P.setupParties();
  const issuer = await started(serve(0, { "GET /jwks": () => ({ keys: [keys.bankIssuer.jwk] }) }));
  const carrier = { token: "carrier-token" };
  carrier.url = await started(startCarrier({ port: 0, token: carrier.token, numbers: [PHONE] }));
  const bank = await started(startBank({ port: 0, issuer, carrier, keys, protect }));
  const psp = await started(startPsp({ port: 0, banks: { "bank.example": bank } }));

  const disputes = await started(startDisputes({ port: 0, psp, issuer, keys: keys.escrow }));

  // Between shop and PSP: records what passes, and changes it when a test says so.
  const wire = { forwards: [], out: (forward) => forward, back: (answer) => answer };
  const between = await started(serve(0, {
    "POST /authorize": async (forward) => {
      wire.forwards.push(forward);
      const { ok, body } = await post(`${psp}/authorize`, await wire.out(forward));
      if (!ok) throw new Error(body.error);
      return wire.back(body);
    },
  }));

  // The shop must know its own port, because the request names its origin.
  const free = await serve(0, {});
  const port = free.address().port;
  await new Promise((done) => free.close(done));
  const merchant = { name: "shop.example", privateJwk: await P.exportPrivate(keys.merchantSig), x5c: ["certificate"] };
  const shop = await started(startShop({ port, psp: between, bank, issuer, merchant }));

  /** An account from the issuer, or one that differs from it. */
  async function account(over = {}, signer = keys.bankIssuer, holder = keys.holder) {
    const { jwt, disclosures } = await P.issueScaAttestation({ ...keys, holder });
    const { header, payload } = P.peekJws(jwt);
    return { disclosures, jwt: await P.signJws(signer, header, { ...payload, iss: issuer, vct: `${issuer}/vct/PaymentAccount`, ...over }) };
  }

  const newOrder = async () => (await post(`${shop}/order`)).body;

  /** What a wallet sends for an order, and in `debug` what is inside it. */
  async function answer(order, held, holder = keys.holder, opts = {}) {
    const metadata = P.scaTypeMetadata(keys);
    const parsed = await P.walletParseRequest(keys, order.digital.requests[0].data.request, shop, metadata);
    const { dcApiResponse, debug } = await P.walletApprove({ ...keys, holder }, held ?? (await account()), metadata, parsed, AMR, opts);
    return { id: order.id, response: { protocol: "openid4vp-v1-signed", data: dcApiResponse }, debug, merchantKey: parsed.req.client_metadata.jwks.keys[0] };
  }

  const pay = async ({ id, response }) => (await post(`${shop}/pay`, { id, response })).body;
  const lastPayment = async () => (await (await fetch(`${bank}/payments`)).json())[0];
  const pretendSwap = (swapped) => post(`${carrier.url}/demo/swap`, { phoneNumber: PHONE, swapped });
  const stop = () => servers.forEach((server) => server.close());
  return { keys, issuer, carrier, bank, psp, disputes, shop, wire, account, newOrder, answer, pay, lastPayment, pretendSwap, stop };
}
