// The bank: opens what the wallet encrypted to it, checks it, and signs the result.
import * as P from "../wallet-demo/protocol.js";
import { bankKeys, escapeHtml, serve } from "./lib.mjs";

/** How recent a SIM swap makes the bank decline. Long enough for a customer to notice that their phone stopped working. */
const SIM_SWAP_HOURS = 7 * 24;

/** The bank's record of its customers. The phone number is the bank's own, never one a wallet or shop sent. Reserved for fiction. */
export const CUSTOMERS = { acct_tok_9f2c1e: { phoneNumber: "+61491570156" } };

/**
 * @param carrier  the phone company's SIM Swap API: `{ url, token }`
 * @param issuer  where the bank's payment accounts are issued: the only `iss` accepted, as wallets see it
 * @param issuerKeys  where this machine reaches the issuer for its public keys, if that is another address
 */
export async function startBank({ port, issuer, issuerKeys = issuer, carrier, keys }) {
  const { bankEnc, bankAuthz } = keys ?? (await bankKeys());
  const vct = `${issuer}/vct/PaymentAccount`;
  const merchantRegistry = { [P.IDS.payeeId]: P.IDS.merchantClientId };
  const seenJti = new Set();
  const payments = [];

  // Fetched for each payment: the issuer may have restarted with another key.
  async function issuerKey(kid) {
    let jwks;
    try { jwks = await (await fetch(`${issuerKeys}/jwks`, { signal: AbortSignal.timeout(5000) })).json(); } catch {
      throw new Error(`the bank cannot reach its issuer at ${issuerKeys}`);
    }
    const jwk = jwks.keys.find((k) => k.kid === kid && k.kty === "EC" && k.crv === "P-256");
    if (!jwk) throw new Error("the account was not signed by this bank's issuer");
    return jwk;
  }

  /**
   * Asks the phone company, not the wallet: whoever controls a phone controls what it says about itself. Only yes or no is asked for,
   * not when the SIM changed.
   */
  async function simCheck({ phoneNumber }) {
    try {
      const response = await fetch(`${carrier.url}/sim-swap/v2/check`, {
        method: "POST", signal: AbortSignal.timeout(3000),
        headers: { "content-type": "application/json", authorization: `Bearer ${carrier.token}` },
        body: JSON.stringify({ phoneNumber, maxAge: SIM_SWAP_HOURS }),
      });
      const { swapped } = await response.json();
      if (response.ok && typeof swapped === "boolean") {
        return swapped ? { ok: false, found: "new SIM in the last 7 days" } : { ok: true, found: "no new SIM in the last 7 days" };
      }
    } catch { /* unknown */ }
    return { ok: false, found: "unknown: the phone company could not be asked" };
  }

  async function authorize(forward) {
    // protocol.js knows one issuer key and no expiry, because there each run makes its own. Here the account is a real one.
    const { presentation } = await P.decryptWith(bankEnc, forward.presentation_jwe);
    const account = P.peekJws(presentation.split("~")[0]);
    if (account.payload.iss !== issuer || account.payload.vct !== vct) throw new Error("the account is not one this bank issued");
    if (!(account.payload.exp > P.now())) throw new Error("the account has expired");
    const bankIssuer = { jwk: await issuerKey(account.header.kid) };
    const out = await P.bankAuthorize({ bankIssuer, bankEnc, bankAuthz, merchantRegistry, seenJti }, forward);
    const customer = CUSTOMERS[out.claims.account_ref];
    if (!customer) throw new Error("the account belongs to no customer of this bank");

    // Only now: nobody's phone company is asked about a payment that isn't really theirs. Not knowing counts as a risk.
    const sim = await simCheck(customer);
    const result = sim.ok ? out.resultJws : await P.signJws(
      bankAuthz, { typ: "payment-authz-result+jwt", kid: bankAuthz.kid }, { ...out.result, status: "declined" });
    const { payee, amount, currency } = P.jsonB64u(forward.transaction_data).payload;
    payments.unshift({
      at: new Date().toISOString(), amount: `${currency} ${amount}`, payee: payee.name,
      status: sim.ok ? "approved" : "declined",
      account: out.claims, factors: out.kb.amr, risk: { "from the wallet": out.body.risk.data, "from the phone company": sim.found }, checks: ["account issued by this bank and in date", ...out.checks],
    });
    payments.length = Math.min(payments.length, 20);
    console.log(`bank: ${payments[0].status} ${currency} ${amount} to ${payee.name} (${sim.found})`);
    return { result }; // signed, and says only approved or declined: the reason is between the bank and its customer
  }

  return serve(port, {
    "POST /authorize": authorize,
    "GET /jwks": () => ({ keys: [{ ...bankAuthz.jwk, use: "sig", alg: "ES256" }] }),
    "GET /payments": () => payments,
    "GET /": () => page(payments),
  });
}

function page(payments) {
  const rows = payments.map((p) => `<section><h2>${escapeHtml(p.amount)} to ${escapeHtml(p.payee)}: ${escapeHtml(p.status)}</h2><p>${escapeHtml(p.at)}</p>
<pre>${escapeHtml(JSON.stringify({ account: p.account, factors: p.factors, risk: p.risk }, null, 2))}</pre>
<ul>${p.checks.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul></section>`).join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Example Bank</title><style>body{font:16px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;background:#f4f4f4;padding:1rem}</style>
<h1>Example Bank</h1><p>What only the bank sees. The shop gets none of this.</p>${rows || "<p>No payments yet.</p>"}</html>`;
}
