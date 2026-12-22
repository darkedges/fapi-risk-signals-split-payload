// The shop and the bank over HTTP, with the wallet half of protocol.js answering and a stand-in issuer.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as P from "../wallet-demo/protocol.js";
import { CUSTOMERS, startBank } from "./bank.mjs";
import { startCarrier } from "./carrier.mjs";
import { importKey, serve } from "./lib.mjs";
import { startShop } from "./shop.mjs";

const AMR = [{ possession: "key_in_local_native_wscd" }, { inherence: "other" }];
const servers = [];
const PHONE = CUSTOMERS.acct_tok_9f2c1e.phoneNumber;
let issuer, bank, shop, keys, carrier;

const post = async (url, body) => {
  const response = await fetch(url, { method: "POST", body: JSON.stringify(body ?? {}) });
  return { ok: response.ok, body: await response.json() };
};
const port = (server) => { servers.push(server); return `http://localhost:${server.address().port}`; };

before(async () => {
  keys = await P.setupParties();
  issuer = port(await serve(0, { "GET /jwks": () => ({ keys: [keys.bankIssuer.jwk] }) }));
  carrier = { token: "carrier-token" };
  carrier.url = port(await startCarrier({ port: 0, token: carrier.token, numbers: [PHONE] }));
  bank = port(await startBank({ port: 0, issuer, carrier, keys }));
  const merchant = { name: "shop.example", privateJwk: await P.exportPrivate(keys.merchantSig), x5c: ["certificate"] };
  // The shop must know its own port, because the request names its origin.
  const free = await serve(0, {});
  const shopPort = free.address().port;
  await new Promise((done) => free.close(done));
  shop = port(await startShop({ port: shopPort, bank, issuer, merchant }));
});
after(() => servers.forEach((server) => server.close()));

/** An account from the issuer, or one that differs from it. */
async function account(over = {}, signer = keys.bankIssuer) {
  const { jwt, disclosures } = await P.issueScaAttestation(keys);
  const { header, payload } = P.peekJws(jwt);
  return { disclosures, jwt: await P.signJws(signer, header, { ...payload, iss: issuer, vct: `${issuer}/vct/PaymentAccount`, ...over }) };
}

async function answer(order, held) {
  const metadata = P.scaTypeMetadata(keys);
  const parsed = await P.walletParseRequest(keys, order.digital.requests[0].data.request, shop, metadata);
  const { dcApiResponse } = await P.walletApprove(keys, held ?? (await account()), metadata, parsed, AMR, { escrow: false });
  return { id: order.id, response: { protocol: "openid4vp-v1-signed", data: dcApiResponse } };
}
const newOrder = async () => (await post(`${shop}/order`)).body;

test("the request is for this shop, carries its certificate and asks for no escrow", async () => {
  const { header, payload } = P.peekJws((await newOrder()).digital.requests[0].data.request);
  assert.deepEqual(header.x5c, ["certificate"]);
  assert.deepEqual(payload.expected_origins, [shop]);
  assert.deepEqual(payload.split_payload, { merchant_fields: ["delivery_address", "email"] });
  assert.ok(payload.exp > P.now());
});

test("a payment is approved, and each side sees only its part", async () => {
  const paid = await post(`${shop}/pay`, await answer(await newOrder()));
  assert.equal(paid.body.status, "approved");
  assert.equal(paid.body.details.email, "jordan@example.com");
  assert.ok(!JSON.stringify(paid.body).includes("acct_tok"));
  const [seen] = await (await fetch(`${bank}/payments`)).json();
  assert.deepEqual(seen.account, { account_ref: "acct_tok_9f2c1e" });
  assert.ok(!JSON.stringify(seen).includes("jordan@example.com"));
});

test("an order takes one answer, and only its own", async () => {
  const first = await answer(await newOrder());
  const second = await newOrder();
  assert.match((await post(`${shop}/pay`, { ...first, id: second.id })).body.error, /wrong key/);
  assert.equal((await post(`${shop}/pay`, first)).ok, true);
  assert.match((await post(`${shop}/pay`, first)).body.error, /expired/);
});

test("the bank refuses accounts it didn't issue", async () => {
  const pay = async (held) => (await post(`${shop}/pay`, await answer(await newOrder(), held))).body.error;
  const impostor = { ...(await P.newSigningKey(keys.bankIssuer.kid)) };
  assert.match(await pay(await account({}, impostor)), /signature does not verify/);
  assert.match(await pay(await account({ iss: "https://other.example" })), /not one this bank issued/);
  assert.match(await pay(await account({ vct: `${issuer}/vct/UniversityDegreeCredential` })), /not one this bank issued/);
  assert.match(await pay(await account({ exp: P.now() - 1 })), /expired/);
  assert.match(await pay(await account({ exp: undefined })), /expired/);
});

test("the shop's key must be the merchant the bank knows", async () => {
  const privateJwk = await P.exportPrivate(keys.merchantSig);
  await assert.rejects(startShop({ port: 0, bank, issuer, merchant: { name: "evil.example", privateJwk, x5c: [] } }), /knows only/);
  assert.equal((await importKey(privateJwk, "sig")).jwk.d, undefined);
});

const pretend = (swapped) => post(`${carrier.url}/demo/swap`, { phoneNumber: PHONE, swapped });
const lastPayment = async () => (await (await fetch(`${bank}/payments`)).json())[0];

test("a recent SIM swap is declined, and the shop isn't told why", async () => {
  await pretend(true);
  assert.deepEqual((await post(`${shop}/pay`, await answer(await newOrder()))).body, { status: "declined" });
  assert.equal((await lastPayment()).status, "declined");
  assert.match((await lastPayment()).risk["from the phone company"], /^new SIM/);
  await pretend(false);
  assert.equal((await post(`${shop}/pay`, await answer(await newOrder()))).body.status, "approved");
});

test("a payment is declined when the phone company can't be asked", async () => {
  const { url, token } = carrier;
  for (const broken of [{ url: "http://localhost:1" }, { token: "wrong" }]) {
    Object.assign(carrier, broken);
    assert.equal((await post(`${shop}/pay`, await answer(await newOrder()))).body.status, "declined");
    assert.match((await lastPayment()).risk["from the phone company"], /^unknown/);
    Object.assign(carrier, { url, token });
  }
});

test("the stand-in answers like the SIM Swap API", async () => {
  const check = async (body, token = carrier.token) => {
    const response = await fetch(`${carrier.url}/sim-swap/v2/check`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const answered = await response.json();
    return answered.code ? [response.status, answered.status, answered.code] : answered;
  };
  assert.deepEqual(await check({ phoneNumber: PHONE }), { swapped: false });
  assert.deepEqual(await check({ phoneNumber: PHONE }, "wrong"), [401, 401, "UNAUTHENTICATED"]);
  assert.deepEqual(await check({}), [422, 422, "MISSING_IDENTIFIER"]);
  assert.deepEqual(await check({ phoneNumber: "0491570156" }), [400, 400, "INVALID_ARGUMENT"]);
  assert.deepEqual(await check({ phoneNumber: PHONE, extra: 1 }), [400, 400, "INVALID_ARGUMENT"]);
  assert.deepEqual(await check({ phoneNumber: PHONE, maxAge: 2401 }), [400, 400, "OUT_OF_RANGE"]);
  assert.deepEqual(await check({ phoneNumber: "+61491570157" }), [404, 404, "IDENTIFIER_NOT_FOUND"]);
});
