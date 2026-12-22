// What the design promises, one test each, against running servers. `make prove` runs only these.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import * as P from "../wallet-demo/protocol.js";
import { post, startDemo } from "./harness.mjs";

let demo;
before(async () => { demo = await startDemo(); });
after(() => demo.stop());
beforeEach(() => Object.assign(demo.wire, { forwards: [], out: (forward) => forward, back: (answer) => answer }));

/** Every value in `a` that is also in `b`, wherever it is. */
function shared(a, b) {
  const values = (v) => (v && typeof v === "object" ? Object.values(v).flatMap(values) : [v]);
  const inB = new Set(values(b));
  return [...new Set(values(a).filter((v) => inB.has(v)))].sort();
}
const pspView = (forward) => ({ ...forward, transaction_data: P.jsonB64u(forward.transaction_data), presentation_jwe: P.jweHeader(forward.presentation_jwe) });
const secrets = ({ debug }) => [
  "acct_tok_9f2c1e", demo.keys.holder.jwk.x, debug.presentation, debug.presentation.split("~").at(-1), debug.kb.jti, debug.segR.salt,
  debug.segR.data.device.attestation, debug.segR.data.network.ip,
];
const refusedAfter = async (tamper) => {
  Object.assign(demo.wire, tamper);
  const result = await demo.pay(await demo.answer(await demo.newOrder()));
  assert.equal(result.status, undefined);
  return result.error;
};

test("1. A shopper pays, and the bank approves exactly the amount and payee they saw", async () => {
  assert.equal((await demo.pay(await demo.answer(await demo.newOrder()))).status, "approved");
  const { amount, payee } = await demo.lastPayment();
  assert.deepEqual({ amount, payee }, { amount: "AUD 149.95", payee: "Example Outdoor Co" });
});

test("2. The shop gets the delivery details, and nothing about the account, the signature or the risk", async () => {
  const sent = await demo.answer(await demo.newOrder());
  const paid = await demo.pay(sent);
  assert.equal(paid.details.email, "jordan@example.com");
  // Everything the shop can open, as well as what it answered.
  const opened = JSON.stringify([paid, sent.debug.manifest, sent.debug.segM, P.jweHeader(sent.debug.bankJwe)]);
  for (const secret of secrets(sent)) if (secret !== sent.debug.kb.jti) assert.ok(!opened.includes(secret), secret);
});

test("3. The bank gets the account and the risk signals, and none of the delivery details", async () => {
  const sent = await demo.answer(await demo.newOrder());
  await demo.pay(sent);
  const seen = await demo.lastPayment();
  assert.equal(seen.account.account_ref, "acct_tok_9f2c1e");
  assert.deepEqual(seen.risk["from the wallet"], sent.debug.segR.data);
  const [forward] = demo.wire.forwards;
  const opened = JSON.stringify([seen, await P.decryptWith(demo.keys.bankEnc, forward.presentation_jwe), pspView(forward)]);
  for (const detail of ["jordan@example.com", "1 Example Street"]) assert.ok(!opened.includes(detail), detail);
});

test("4. The PSP can route the payment, and read nothing about the payer", async () => {
  const sent = await demo.answer(await demo.newOrder());
  await demo.pay(sent);
  const [forward] = demo.wire.forwards;
  assert.equal(P.pspRoute(forward).route_to, "bank.example");
  await assert.rejects(P.decryptWith(demo.keys.psp, forward.presentation_jwe), /wrong key/);
  const readable = JSON.stringify([forward, pspView(forward)]);
  for (const secret of [...secrets(sent), "jordan@example.com"]) assert.ok(!readable.includes(secret), secret);
});

test("5. Neither the shop nor the PSP can tell that two payments came from the same person", async () => {
  const pay = async (holder) => {
    const sent = await demo.answer(await demo.newOrder(), await demo.account({}, undefined, holder), holder);
    assert.equal((await demo.pay(sent)).status, "approved");
    const { data, ...segment } = sent.debug.segM; // data is what the person chose to give the shop
    return { psp: pspView(demo.wire.forwards.at(-1)), shop: { manifest: sent.debug.manifest, segment, bank: P.jweHeader(sent.debug.bankJwe) } };
  };
  const somebodyElse = await P.newSigningKey(null);
  const [first, again, other] = [await pay(), await pay(), await pay(somebodyElse)];
  // Two payments by one person have no more in common than payments by two people.
  for (const who of ["psp", "shop"]) assert.deepEqual(shared(first[who], again[who]), shared(first[who], other[who]), who);
});

test("6. A PSP that raises the amount or changes the payee is refused", async () => {
  const change = (edit) => ({ out: (forward) => {
    const data = P.jsonB64u(forward.transaction_data);
    edit(data.payload);
    return { ...forward, transaction_data: P.b64uJson(data) };
  } });
  assert.match(await refusedAfter(change((payment) => { payment.amount = 1499.95; })), /does not match what the payer approved/);
  assert.match(await refusedAfter(change((payment) => { payment.payee.name = "Mallory"; })), /does not match what the payer approved/);
});

test("7. A PSP can't turn a declined payment into an approved one", async () => {
  await demo.pretendSwap(true);
  const forger = await P.newSigningKey(demo.keys.bankAuthz.kid);
  const back = async ({ result }) => {
    const { header, payload } = P.peekJws(result);
    assert.equal(payload.status, "declined");
    return { result: await P.signJws(forger, header, { ...payload, status: "approved" }) };
  };
  assert.match(await refusedAfter({ back }), /signature does not verify/);
  await demo.pretendSwap(false);
});

test("8. An approval can't be used twice, or for another payment", async () => {
  assert.equal((await demo.pay(await demo.answer(await demo.newOrder()))).status, "approved");
  const [approved] = demo.wire.forwards;
  assert.match(await refusedAfter({ out: () => approved }), /already used/);

  let earlier;
  Object.assign(demo.wire, { out: (forward) => forward, back: (answer) => (earlier = answer) });
  await demo.pay(await demo.answer(await demo.newOrder()));
  assert.match(await refusedAfter({ back: () => earlier }), /approved different transaction data/);
});

test("9. Another shop can't use a payment made to this one", async () => {
  const out = (forward) => ({ ...forward, client_id: "x509_san_dns:evil.example" });
  assert.match(await refusedAfter({ out }), /made for another merchant/);
});

test("10. Delivery details that the payer didn't approve are refused, even with a real approval", async () => {
  const order = await demo.newOrder();
  const sent = await demo.answer(order);
  // Anyone can encrypt to the shop, and the PSP has seen the bank's part.
  const segment = { ...sent.debug.segM, data: { delivery_address: { name: "Mallory", street: "9 Other Road" } } };
  const manifest = { ...sent.debug.manifest, digests: { ...sent.debug.manifest.digests, merchant: await P.digest(segment) } };
  const forged = await P.encryptTo(sent.merchantKey, { vp_token: { sca: [sent.debug.bankJwe] }, split_manifest: manifest, split_merchant: segment });
  const { error } = await demo.pay({ id: order.id, response: { ...sent.response, data: { response: forged } } });
  assert.match(error, /approved a different manifest/);
});

test("11. Risk signals changed after the payer approved are refused", async () => {
  const out = async (forward) => {
    const body = await P.decryptWith(demo.keys.bankEnc, forward.presentation_jwe); // as if somebody could
    body.risk.data.device.rooted = true;
    return { ...forward, presentation_jwe: await P.encryptTo(demo.keys.bankEnc.jwk, body) };
  };
  assert.match(await refusedAfter({ out }), /risk segment does not match/);
});

test("12. A copied account is useless without the phone's key", async () => {
  const thief = await P.newSigningKey(null);
  const { error } = await demo.pay(await demo.answer(await demo.newOrder(), await demo.account(), thief));
  assert.match(error, /signature does not verify \(kb\+jwt\)/);
});

test("13. After a SIM swap the bank declines, and the shop isn't told why", async () => {
  await demo.pretendSwap(true);
  assert.deepEqual(await demo.pay(await demo.answer(await demo.newOrder())), { status: "declined" });
  assert.match((await demo.lastPayment()).risk["from the phone company"], /^new SIM/);
  await demo.pretendSwap(false);
  assert.equal((await demo.pay(await demo.answer(await demo.newOrder()))).status, "approved");
});

/** The sealed copy the PSP keeps of the last payment. */
const lastSealed = async () => (await (await fetch(`${demo.psp}/sealed`)).json())[0];
const dispute = async (id, ...trustees) => (await post(`${demo.disputes}/open`, { id, trustees })).body;

test("14. In a dispute, any two trustees can show what the payer approved", async () => {
  const sent = await demo.answer(await demo.newOrder());
  await demo.pay(sent);
  const { id } = await lastSealed();
  for (const pair of [["bank", "scheme"], ["scheme", "regulator"], ["regulator", "bank"]]) {
    const evidence = await dispute(id, ...pair);
    assert.equal(evidence.approved.amount, "AUD 149.95");
    assert.equal(evidence.approved.payee, "Example Outdoor Co");
    assert.equal(evidence.authentication_code, sent.debug.kb.jti);
    assert.deepEqual(evidence.risk, sent.debug.segR.data);
  }
});

test("15. No trustee can open a sealed copy alone, and neither can the PSP that keeps it", async () => {
  const sent = await demo.answer(await demo.newOrder());
  await demo.pay(sent);
  const kept = await lastSealed();
  for (const one of ["bank", "scheme", "regulator"]) {
    assert.match((await dispute(kept.id, one)).error, /need 2 shares/);
    assert.match((await dispute(kept.id, one, one)).error, /need 2 shares/);
  }
  for (const share of Object.values(kept.escrow.shares)) await assert.rejects(P.decryptWith(demo.keys.psp, share), /wrong key/);
  const readable = JSON.stringify([kept, P.jweHeader(kept.escrow.ciphertext), Object.values(kept.escrow.shares).map(P.jweHeader)]);
  for (const secret of secrets(sent)) assert.ok(!readable.includes(secret), secret);
});

test("16. A sealed copy can't be passed off as evidence of another payment", async () => {
  let first;
  demo.wire.out = (forward) => { first ??= forward.escrow; return { ...forward, escrow: first }; };
  await demo.pay(await demo.answer(await demo.newOrder()));
  await demo.pay(await demo.answer(await demo.newOrder()));
  assert.match((await dispute((await lastSealed()).id, "bank", "scheme")).error, /of another payment/);
});
