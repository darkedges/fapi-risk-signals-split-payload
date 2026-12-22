// Disputes [EXT-4]: two of the three trustees open the sealed copy of a payment, to show what the payer approved.
import * as P from "../wallet-demo/protocol.js";
import { call, escapeHtml, serve } from "./lib.mjs";

export const TRUSTEES = ["bank", "scheme", "regulator"];

/**
 * @param psp  keeps the sealed copies, which it can't read
 * @param issuer  where the bank's account issuer publishes its keys
 * @param keys  each trustee's own private key. Really these are three organizations; the demo plays all of them
 */
export async function startDisputes({ port, psp, issuer, keys }) {
  const sealed = () => call(`${psp}/sealed`, undefined, "the PSP");

  async function open({ id, trustees }) {
    if (!Array.isArray(trustees) || trustees.some((name) => !TRUSTEES.includes(name))) throw new Error("name the trustees who agree");
    const payment = (await sealed()).find((p) => p.id === id);
    if (!payment) throw new Error("there is no sealed copy of that payment");
    // A trustee holds one share, so naming one twice is still one.
    const evidence = await openWith([...new Set(trustees)], payment.escrow);
    // The copy proves this payment only if the payer signed exactly these terms, for this shop.
    if (!evidence.kb.transaction_data_hashes.includes(await P.sha256b64u(payment.transaction_data)) || evidence.kb.aud !== payment.shop) {
      throw new Error("the sealed copy is of another payment");
    }
    const { payload } = P.jsonB64u(payment.transaction_data);
    return {
      approved: { amount: `${payload.currency} ${payload.amount}`, payee: payload.payee.name, shop: payment.shop, at: new Date(evidence.kb.iat * 1000).toISOString() },
      authentication_code: evidence.kb.jti, factors: evidence.kb.amr, risk: evidence.risk,
      checks: [...evidence.checks, "the payer signed this amount, payee and shop"],
    };
  }

  /** The account names the key that signed it only inside the sealed copy, so each of the issuer's keys is tried. */
  async function openWith(trustees, escrow) {
    const { keys: jwks } = await call(`${issuer}/jwks`, undefined, "the bank's issuer");
    let failure = new Error("the bank's issuer publishes no key");
    for (const jwk of jwks.filter((k) => k.kty === "EC" && k.crv === "P-256")) {
      try { return await P.escrowOpen({ bankIssuer: { jwk }, escrow: keys }, escrow, trustees); } catch (e) { failure = e; }
    }
    throw failure;
  }

  return serve(port, { "POST /open": open, "GET /": async () => page(await sealed()) });
}

function page(payments) {
  const rows = payments.map(({ id, amount, payee, at }) => `<form data-id="${escapeHtml(id)}"><h2>${escapeHtml(amount)} to ${escapeHtml(payee)}</h2><p>${escapeHtml(at)}</p>
<p>${TRUSTEES.map((name) => `<label><input type="checkbox" value="${name}"> ${name}</label>`).join(" ")}</p>
<button>Open the sealed copy</button><pre role="status" hidden></pre></form>`).join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Payment disputes</title><style>body{font:16px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f4f4;padding:1rem}button{font:inherit;padding:.4rem .8rem}label{margin-right:1rem}</style>
<h1>Payment disputes</h1><p>Sealed copies of payments. Any two trustees together can open one. No trustee can alone.</p>${rows || "<p>No sealed copies yet.</p>"}
<script type="module">for (const form of document.forms) form.onsubmit = async (event) => {
  event.preventDefault();
  const out = form.querySelector("pre");
  const response = await fetch("/open", { method: "POST", body: JSON.stringify({ id: form.dataset.id, trustees: [...form.querySelectorAll(":checked")].map((box) => box.value) }) });
  const answer = await response.json();
  out.hidden = false;
  out.textContent = response.ok ? JSON.stringify(answer, null, 2) : "Not opened: " + answer.error;
};</script></html>`;
}
