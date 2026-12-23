// The bank: opens what the wallet encrypted to it, checks it, and signs the result.
import * as P from "../wallet-demo/protocol.js";
import { HttpError, Reply, bankKeys, escapeHtml, serve } from "./lib.mjs";
import { protectClient } from "./protect.mjs";

/** How recent a SIM swap makes the bank decline. Long enough for a customer to notice that their phone stopped working. */
const SIM_SWAP_HOURS = 7 * 24;
const SWAPPED = "org.camaraproject.sim-swap-subscriptions.v0.swapped";

/** The bank's record of its customers. The phone number is the bank's own, never one a wallet or shop sent. Reserved for fiction. */
export const CUSTOMERS = { acct_tok_9f2c1e: { phoneNumber: "+61491570156" } };

/**
 * @param carrier  the phone company's SIM Swap API: `{ url, token }`
 * @param issuer  where the bank's payment accounts are issued: the only `iss` accepted, as wallets see it
 * @param issuerKeys  where this machine reaches the issuer for its public keys, if that is another address
 * @param protect  PingOne Protect, see protect.mjs: `{ url, environmentId, key, userId }`. Without it the bank has only its own rule: no
 *   recent SIM swap. `userId` is who the demo's customer is there, if they also sign in with AuthStack.
 */
export async function startBank({ port, issuer, issuerKeys = issuer, carrier, keys, protect }) {
  const { bankEnc, bankAuthz } = keys ?? (await bankKeys());
  const vct = `${issuer}/vct/PaymentAccount`;
  const merchantRegistry = { [P.IDS.payeeId]: P.IDS.merchantClientId };
  const seenJti = new Set();
  const payments = [];
  const accounts = [];
  const risk = protect && protectClient(protect);
  const userIdOf = (accountRef) => protect.userId ?? accountRef;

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
        return { swapped, found: swapped ? "new SIM in the last 7 days" : "no new SIM in the last 7 days" };
      }
    } catch { /* unknown */ }
    return { found: "unknown: the phone company could not be asked" };
  }

  /**
   * May this customer do this now? Only a clear yes counts. With Protect the decision is Protect's: a swap found here is reported, in case
   * the phone company's own message was missed, and bank staff can clear it there once they have checked who the customer is.
   */
  async function assess(accountRef, operation, seen) {
    const sim = await simCheck(CUSTOMERS[accountRef]);
    const found = { "from the phone company": sim.found };
    if (!risk) return { ok: sim.swapped === false, found };
    try {
      if (sim.swapped) await risk.reportSimSwap(userIdOf(accountRef));
      const { level, reasons } = await risk.score(userIdOf(accountRef), operation, seen);
      return { ok: sim.swapped !== undefined && level === "LOW", found: { ...found, "from PingOne Protect": [level, ...reasons].join(": ") } };
    } catch (e) {
      console.log("bank:", e.message);
      return { ok: false, found: { ...found, "from PingOne Protect": "unknown: it could not be asked" } };
    }
  }

  // The phone company tells the bank as soon as a SIM changes (CAMARA SIM Swap Subscriptions), so it counts before the next payment.
  const eventToken = crypto.randomUUID();
  async function simSwapped(event, req) {
    if (req.headers.authorization !== `Bearer ${eventToken}`) throw new HttpError(401, { error: "unknown sender" });
    if (event?.type !== SWAPPED) throw new HttpError(400, { error: "unknown event" });
    const customer = Object.entries(CUSTOMERS).find(([, { phoneNumber }]) => phoneNumber === event.data?.phoneNumber);
    if (customer) {
      try { await risk.reportSimSwap(userIdOf(customer[0]), event.time); } catch (e) {
        throw new HttpError(503, { error: e.message }); // not taken, so that the phone company sends it again
      }
    }
    return new Reply(204);
  }

  async function subscribe(phoneNumber, sink) {
    const response = await fetch(`${carrier.url}/sim-swap-subscriptions/v0.4/subscriptions`, {
      method: "POST", signal: AbortSignal.timeout(3000), headers: { "content-type": "application/json", authorization: `Bearer ${carrier.token}` },
      body: JSON.stringify({
        protocol: "HTTP", sink, types: [SWAPPED], config: { subscriptionDetail: { phoneNumber } },
        sinkCredential: { credentialType: "ACCESSTOKEN", accessToken: eventToken, accessTokenType: "bearer", accessTokenExpiresUtc: new Date(Date.now() + 365 * 86_400_000).toISOString() },
      }),
    });
    if (!response.ok) throw new Error(`the phone company answered ${response.status}`);
  }

  /** The issuer asks before it offers an account. A thief with the customer's new SIM would get the code, and a key of their own. */
  async function checkAccount({ account_ref: accountRef }, req) {
    if (!Object.hasOwn(CUSTOMERS, accountRef ?? "")) throw new Error("the account belongs to no customer of this bank");
    const { ok, found } = await assess(accountRef, "REGISTRATION", { ip: req.socket.remoteAddress });
    accounts.unshift({ at: new Date().toISOString(), account_ref: accountRef, status: ok ? "offered" : "refused", risk: found });
    accounts.length = Math.min(accounts.length, 20);
    console.log(`bank: a new payment account ${accounts[0].status} (${Object.values(found).join(", ")})`);
    return { allowed: ok };
  }

  async function authorize(forward, req) {
    // protocol.js knows one issuer key and no expiry, because there each run makes its own. Here the account is a real one.
    const { presentation } = await P.decryptWith(bankEnc, forward.presentation_jwe);
    const account = P.peekJws(presentation.split("~")[0]);
    if (account.payload.iss !== issuer || account.payload.vct !== vct) throw new Error("the account is not one this bank issued");
    if (!(account.payload.exp > P.now())) throw new Error("the account has expired");
    const bankIssuer = { jwk: await issuerKey(account.header.kid) };
    const out = await P.bankAuthorize({ bankIssuer, bankEnc, bankAuthz, merchantRegistry, seenJti }, forward);
    if (!Object.hasOwn(CUSTOMERS, out.claims.account_ref)) throw new Error("the account belongs to no customer of this bank");

    // Only now: nobody's phone company is asked about a payment that isn't really theirs. Not knowing counts as a risk.
    // The bank never learns the payer's own IP address, so Protect gets the PSP's.
    const { ok, found } = await assess(out.claims.account_ref, "TRANSACTION", { ip: req.socket.remoteAddress, userAgent: out.body.risk.data.device?.os });
    const result = ok ? out.resultJws : await P.signJws(
      bankAuthz, { typ: "payment-authz-result+jwt", kid: bankAuthz.kid }, { ...out.result, status: "declined" });
    const { payee, amount, currency } = P.jsonB64u(forward.transaction_data).payload;
    payments.unshift({
      at: new Date().toISOString(), amount: `${currency} ${amount}`, payee: payee.name,
      status: ok ? "approved" : "declined",
      account: out.claims, factors: out.kb.amr, risk: { "from the wallet": out.body.risk.data, ...found }, checks: ["account issued by this bank and in date", ...out.checks],
    });
    payments.length = Math.min(payments.length, 20);
    console.log(`bank: ${payments[0].status} ${currency} ${amount} to ${payee.name} (${Object.values(found).join(", ")})`);
    return { result }; // signed, and says only approved or declined: the reason is between the bank and its customer
  }

  const server = await serve(port, {
    "POST /authorize": authorize,
    "POST /accounts/check": checkAccount,
    ...(risk ? { "POST /sim-swap-events": simSwapped } : {}),
    "GET /jwks": () => ({ keys: [{ ...bankAuthz.jwk, use: "sig", alg: "ES256" }] }),
    "GET /payments": () => payments,
    "GET /": () => page(payments, accounts),
  });
  if (risk) {
    for (const { phoneNumber } of Object.values(CUSTOMERS)) {
      // Not fatal: the bank still asks at every payment.
      await subscribe(phoneNumber, `http://localhost:${server.address().port}/sim-swap-events`).catch((e) => console.log("bank: no word of SIM swaps:", e.message));
    }
  }
  return server;
}

function page(payments, accounts) {
  const added = accounts.map((a) => `<section><h2>A new payment account: ${escapeHtml(a.status)}</h2><p>${escapeHtml(a.at)}</p><pre>${escapeHtml(JSON.stringify({ risk: a.risk }, null, 2))}</pre></section>`).join("");
  const rows = payments.map((p) => `<section><h2>${escapeHtml(p.amount)} to ${escapeHtml(p.payee)}: ${escapeHtml(p.status)}</h2><p>${escapeHtml(p.at)}</p>
<pre>${escapeHtml(JSON.stringify({ account: p.account, factors: p.factors, risk: p.risk }, null, 2))}</pre>
<ul>${p.checks.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul></section>`).join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Example Bank</title><style>body{font:16px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;background:#f4f4f4;padding:1rem}</style>
<h1>Example Bank</h1><p>What only the bank sees. The shop gets none of this.</p>${rows || "<p>No payments yet.</p>"}${added}</html>`;
}
