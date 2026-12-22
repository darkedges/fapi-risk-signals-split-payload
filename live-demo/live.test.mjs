// The shop, PSP, bank and stand-in phone company over HTTP. See harness.mjs, and use-cases.test.mjs for what the design promises.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as P from "../wallet-demo/protocol.js";
import { request } from "node:http";
import { PHONE, post, startDemo } from "./harness.mjs";
import { PUBLIC_ROUTES, startPublic } from "./public.mjs";
import { importKey, serve } from "./lib.mjs";
import { startShop } from "./shop.mjs";

let issuer, bank, shop, keys, carrier, account, answer, newOrder, lastPayment, stop;
before(async () => ({ issuer, bank, shop, keys, carrier, account, answer, newOrder, lastPayment, stop } = await startDemo()));
after(() => stop());

test("the request is for this shop, carries its certificate and asks for a sealed copy", async () => {
  const { header, payload } = P.peekJws((await newOrder()).digital.requests[0].data.request);
  assert.deepEqual(header.x5c, ["certificate"]);
  assert.deepEqual(payload.expected_origins, [shop]);
  assert.deepEqual(payload.split_payload, { merchant_fields: ["delivery_address", "email"], escrow: "shamir-2-of-3" });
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

test("a payment works without a sealed copy, from an account whose bank named no trustees", async () => {
  const { id, response } = await answer(await newOrder(), undefined, undefined, { escrow: false });
  assert.equal((await post(`${shop}/pay`, { id, response })).body.status, "approved");
});

test("the internet reaches only the pages it needs, under their own names", async () => {
  const seen = [];
  const inside = await serve(0, Object.fromEntries(["GET /", "GET /payments", "POST /authorize", "POST /order"].map((route) => [route, (body, req) => {
    seen.push(req.headers);
    return { route };
  }])));
  const { port } = inside.address();
  const door = await startPublic({ port: 0, address: "127.0.0.1", sites: {
    "shop.test": { routes: PUBLIC_ROUTES.shop, port }, "bank.test": { routes: PUBLIC_ROUTES.bank, port }, "down.test": { routes: ["GET /"], port: 1 },
  } });
  const ask = (host, method, path, headers = {}, body) => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: door.address().port, method, path, headers: { ...headers, host } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", reject);
    req.end(body);
  });
  assert.equal(await ask("shop.test", "GET", "/", { "x-forwarded-host": "evil.example", "x-forwarded-proto": "http", "cf-access-jwt-assertion": "x" }), 200);
  assert.equal(seen[0]["x-forwarded-host"], "shop.test");
  assert.equal(seen[0]["x-forwarded-proto"], "https");
  assert.equal(seen[0]["cf-access-jwt-assertion"], undefined);
  assert.equal(await ask("shop.test", "POST", "/order", {}, "{}"), 200);
  assert.equal(await ask("bank.test", "GET", "/"), 200);
  for (const [host, method, path] of [
    ["bank.test", "GET", "/payments"], ["bank.test", "POST", "/authorize"], ["bank.test", "GET", "/../payments"], ["bank.test", "GET", "//payments"],
    ["other.test", "GET", "/"], ["constructor", "GET", "/"], ["shop.test", "POST", "/"],
  ]) assert.equal(await ask(host, method, path), 404, `${method} ${host}${path}`);
  const big = "x".repeat(300_000);
  // Refused, or cut off while still sending. A length that isn't declared is counted instead.
  for (const headers of [{ "content-length": String(big.length) }, { "transfer-encoding": "chunked" }]) {
    assert.notEqual(await ask("shop.test", "POST", "/order", headers, big).catch(() => "cut off"), 200);
  }
  assert.equal(await ask("down.test", "GET", "/"), 502);
  assert.equal(seen.length, 3);
  for (const server of [inside, door]) { server.close(); server.closeAllConnections(); }
});
