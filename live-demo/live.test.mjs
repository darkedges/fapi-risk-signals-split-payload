// The shop, PSP, bank and stand-in phone company over HTTP. See harness.mjs, and use-cases.test.mjs for what the design promises.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as P from "../wallet-demo/protocol.js";
import { PHONE, post, startDemo } from "./harness.mjs";
import { importKey } from "./lib.mjs";
import { startShop } from "./shop.mjs";

let issuer, bank, shop, keys, carrier, account, answer, newOrder, lastPayment, stop;
before(async () => ({ issuer, bank, shop, keys, carrier, account, answer, newOrder, lastPayment, stop } = await startDemo()));
after(() => stop());

test("the request is for this shop, carries its certificate and asks for no escrow", async () => {
  const { header, payload } = P.peekJws((await newOrder()).digital.requests[0].data.request);
  assert.deepEqual(header.x5c, ["certificate"]);
  assert.deepEqual(payload.expected_origins, [shop]);
  assert.deepEqual(payload.split_payload, { merchant_fields: ["delivery_address", "email"] });
  assert.ok(payload.exp > P.now());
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
