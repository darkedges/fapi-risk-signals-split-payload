// The PSP and scheme: passes a payment from the shop to the payer's bank. It works only from what is in clear.
import { randomUUID } from "node:crypto";
import * as P from "../wallet-demo/protocol.js";
import { call, escapeHtml, serve } from "./lib.mjs";

/** @param banks  where each bank is, by the name in its key id */
export async function startPsp({ port, banks }) {
  const seen = [];
  const sealed = [];

  async function authorize(forward) {
    const route = P.pspRoute(forward);
    if (!Object.hasOwn(banks, route.route_to)) throw new Error("the PSP does not know that bank");
    seen.unshift({
      bank: route.route_to, amount: `${route.currency} ${route.amount}`, payee: route.payee, shop: forward.client_id,
      "sealed copy for disputes": forward.escrow ? "kept, unreadable here" : "none",
      "for the bank, unreadable here": `${forward.presentation_jwe.slice(0, 40)}… (${forward.presentation_jwe.length} characters)`,
    });
    seen.length = Math.min(seen.length, 20);
    const { escrow, ...rest } = forward;
    const answer = await call(`${banks[route.route_to]}/authorize`, rest, "the bank");
    // Kept once the bank has answered, so nobody can fill this with copies of payments that never were.
    if (escrow) {
      const { payee } = P.jsonB64u(forward.transaction_data).payload;
      sealed.unshift({
        id: randomUUID(), at: new Date().toISOString(), amount: `${route.currency} ${route.amount}`, payee: payee.name,
        shop: forward.client_id, transaction_data: forward.transaction_data, escrow,
      });
      sealed.length = Math.min(sealed.length, 20);
    }
    return answer;
  }

  return serve(port, { "POST /authorize": authorize, "GET /sealed": () => sealed, "GET /": () => page(seen) });
}

function page(seen) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Example PSP</title><style>body{font:16px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f4f4;padding:1rem}</style>
<h1>Example PSP</h1><p>Everything the PSP can read about each payment.</p>
${seen.map((payment) => `<pre>${escapeHtml(JSON.stringify(payment, null, 2))}</pre>`).join("") || "<p>No payments yet.</p>"}</html>`;
}
