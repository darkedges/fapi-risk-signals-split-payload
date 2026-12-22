// The bank: opens what the wallet encrypted to it, checks it, and signs the result.
import * as P from "../wallet-demo/protocol.js";
import { bankKeys, escapeHtml, serve } from "./lib.mjs";

/**
 * @param issuer  where the bank's payment accounts are issued: the only `iss` accepted, and where its public keys are
 */
export async function startBank({ port, issuer, keys }) {
  const { bankEnc, bankAuthz } = keys ?? (await bankKeys());
  const vct = `${issuer}/vct/PaymentAccount`;
  const merchantRegistry = { [P.IDS.payeeId]: P.IDS.merchantClientId };
  const seenJti = new Set();
  const payments = [];

  // Fetched for each payment: the issuer may have restarted with another key.
  async function issuerKey(kid) {
    let jwks;
    try { jwks = await (await fetch(`${issuer}/jwks`, { signal: AbortSignal.timeout(5000) })).json(); } catch {
      throw new Error(`the bank cannot reach its issuer at ${issuer}`);
    }
    const jwk = jwks.keys.find((k) => k.kid === kid && k.kty === "EC" && k.crv === "P-256");
    if (!jwk) throw new Error("the account was not signed by this bank's issuer");
    return jwk;
  }

  async function authorize(forward) {
    // protocol.js knows one issuer key and no expiry, because there each run makes its own. Here the account is a real one.
    const { presentation } = await P.decryptWith(bankEnc, forward.presentation_jwe);
    const account = P.peekJws(presentation.split("~")[0]);
    if (account.payload.iss !== issuer || account.payload.vct !== vct) throw new Error("the account is not one this bank issued");
    if (!(account.payload.exp > P.now())) throw new Error("the account has expired");
    const bankIssuer = { jwk: await issuerKey(account.header.kid) };
    const out = await P.bankAuthorize({ bankIssuer, bankEnc, bankAuthz, merchantRegistry, seenJti }, forward);
    const { payee, amount, currency } = P.jsonB64u(forward.transaction_data).payload;
    payments.unshift({
      at: new Date().toISOString(), amount: `${currency} ${amount}`, payee: payee.name,
      account: out.claims, factors: out.kb.amr, risk: out.body.risk.data, checks: ["account issued by this bank and in date", ...out.checks],
    });
    payments.length = Math.min(payments.length, 20);
    console.log(`bank: approved ${currency} ${amount} to ${payee.name}`);
    return { result: out.resultJws };
  }

  return serve(port, {
    "POST /authorize": authorize,
    "GET /jwks": () => ({ keys: [{ ...bankAuthz.jwk, use: "sig", alg: "ES256" }] }),
    "GET /payments": () => payments,
    "GET /": () => page(payments),
  });
}

function page(payments) {
  const rows = payments.map((p) => `<section><h2>${escapeHtml(p.amount)} to ${escapeHtml(p.payee)}</h2><p>${escapeHtml(p.at)}</p>
<pre>${escapeHtml(JSON.stringify({ account: p.account, factors: p.factors, risk: p.risk }, null, 2))}</pre>
<ul>${p.checks.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul></section>`).join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Example Bank</title><style>body{font:16px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;background:#f4f4f4;padding:1rem}</style>
<h1>Example Bank</h1><p>What only the bank sees. The shop gets none of this.</p>${rows || "<p>No payments yet.</p>"}</html>`;
}
