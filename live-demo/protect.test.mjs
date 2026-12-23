// The bank with PingOne Protect set up: a stand-in answers as AuthStack does, remembering a swap until staff clear it.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { PHONE, post, startDemo } from "./harness.mjs";
import { HttpError, Reply, serve } from "./lib.mjs";
import { protectSettings } from "./protect.mjs";

const ENV = "env-1";
const seen = { events: [], evaluations: [] };
let state, demo, authstack, protect;

const guarded = (handler) => (body, req) => {
  if (state.down) throw new HttpError(503, { message: "down" });
  if (req.headers.authorization !== "Bearer the-key") throw new HttpError(401, { message: "wrong key" });
  return handler(body);
};

before(async () => {
  state = {};
  authstack = await serve(0, {
    [`POST /v1/environments/${ENV}/riskUserEvents`]: guarded((body) => {
      seen.events.push(body);
      state.swapped ??= "counts"; // a swap that staff cleared stays cleared
      return new Reply(201, {});
    }),
    [`POST /v1/environments/${ENV}/riskEvaluations`]: guarded(({ event }) => {
      seen.evaluations.push(event);
      return new Reply(201, { result: { level: state.level ?? (state.swapped === "counts" ? "HIGH" : "LOW") }, details: { reasons: [] } });
    }),
  });
  protect = { url: `http://localhost:${authstack.address().port}`, environmentId: ENV, key: "the-key", userId: "jordan@example.test" };
  demo = await startDemo({ protect });
});
after(() => { demo.stop(); authstack.close(); });
beforeEach(async () => {
  await demo.pretendSwap(false);
  Object.assign(protect, { key: "the-key" });
  state = {};
  seen.events.length = seen.evaluations.length = 0;
});

const pay = async () => (await demo.pay(await demo.answer(await demo.newOrder()))).status;
const addAccount = async () => (await post(`${demo.bank}/accounts/check`, { account_ref: "acct_tok_9f2c1e" })).body.allowed;

test("payments and new accounts are scored as what they are, for the person the bank knows", async () => {
  assert.equal(await pay(), "approved");
  assert.equal(await addAccount(), true);
  assert.deepEqual(seen.evaluations.map((e) => [e.user.id, e.flow.type]), [["jordan@example.test", "TRANSACTION"], ["jordan@example.test", "REGISTRATION"]]);
  assert.equal(seen.evaluations[0].browser.userAgent, "Android 16");
  assert.deepEqual(seen.events, []);
});

test("a swap is reported when it happens, once, without the phone number, and stops both", async () => {
  const before = Date.now();
  await demo.pretendSwap(true);
  assert.equal(seen.events.length, 1);
  const [{ occurredAt, ...event }] = seen.events;
  assert.deepEqual(event, { user: { id: "jordan@example.test" }, type: "SIM_SWAP" });
  assert.ok(Date.parse(occurredAt) >= before);
  assert.equal(await addAccount(), false);
  assert.equal(await pay(), "declined");
  assert.ok(!JSON.stringify(seen).includes(PHONE.slice(3)));
});

test("a swap whose event was missed is found and reported at the next payment", async () => {
  state.down = true;
  await demo.pretendSwap(true);
  assert.deepEqual(seen.events, []);
  state.down = false;
  assert.equal(await pay(), "declined");
  assert.deepEqual(seen.events, [{ user: { id: "jordan@example.test" }, type: "SIM_SWAP" }]);
});

test("Undo at the phone company changes nothing, and clearing it in AuthStack does, though the SIM is still new", async () => {
  await demo.pretendSwap(true);
  await demo.pretendSwap(false);
  assert.equal(await pay(), "declined");
  await demo.pretendSwap(true);
  state.swapped = "cleared";
  assert.equal(await pay(), "approved");
});

test("anything but LOW is declined, and so is not knowing", async () => {
  for (const level of ["MEDIUM", "HIGH", "NONSENSE"]) {
    state.level = level;
    assert.equal(await pay(), "declined", level);
  }
  state = { down: true };
  assert.equal(await pay(), "declined");
  assert.equal(await addAccount(), false);
  assert.match((await demo.lastPayment()).risk["from PingOne Protect"], /^unknown/);
  state = {};
  const { token } = demo.carrier;
  demo.carrier.token = "wrong";
  assert.equal(await pay(), "declined"); // the phone company can't be asked
  demo.carrier.token = token;
});

test("only the phone company can report a swap to the bank", async () => {
  const event = { type: "org.camaraproject.sim-swap-subscriptions.v0.swapped", time: new Date().toISOString(), data: { phoneNumber: PHONE } };
  assert.equal((await post(`${demo.bank}/sim-swap-events`, event)).ok, false);
  assert.deepEqual(seen.events, []);
});

test("Protect is set up completely or not at all", () => {
  const all = { PROTECT_URL: "http://localhost:3001", PROTECT_ENVIRONMENT_ID: ENV, PROTECT_KEY: "k" };
  assert.equal(protectSettings({}), undefined);
  assert.equal(protectSettings(all).key, "k");
  for (const name of Object.keys(all)) assert.throws(() => protectSettings({ ...all, [name]: "" }), /or none of them/);
});
