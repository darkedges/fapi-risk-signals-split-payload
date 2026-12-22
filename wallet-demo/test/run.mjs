// Full flow in Node, plus an export for the jwcrypto interop check (interop.py).
// Usage: node test/run.mjs [out.json]
import * as P from "../protocol.js";
import { writeFileSync } from "node:fs";

const ok = (m) => console.log("  OK      " + m);
const keys = await P.setupParties();
const metadata = P.scaTypeMetadata(keys);
const att = await P.issueScaAttestation(keys);

console.log("== Merchant builds the OpenID4VP request ==");
const ctx = await P.merchantCreateRequest(keys, P.sampleOrder());
ok("JAR typ " + P.peekJws(ctx.jar).header.typ + ", response_mode " + ctx.request.response_mode);

console.log("== Wallet ==");
const parsed = await P.walletParseRequest(keys, ctx.jar, P.IDS.merchantOrigin, metadata);
ok("request verified; shows: pay " + parsed.items[0].obj.payload.currency + " " + parsed.items[0].obj.payload.amount + " to " + parsed.items[0].obj.payload.payee.name);
try { await P.walletParseRequest(keys, ctx.jar, "https://evil.example", metadata); throw 0; }
catch (e) { if (e === 0) throw new Error("origin check failed"); ok("blocked on wrong origin: " + e.message); }
const amr = [{ possession: "key_in_local_native_wscd" }, { inherence: "fingerprint_device" }];
const w = await P.walletApprove(keys, att, metadata, parsed, amr);
const outer = P.jweHeader(w.dcApiResponse.response);
ok("response JWE alg " + outer.alg + " enc " + outer.enc + " kid " + outer.kid);
if (JSON.stringify(outer).includes(keys.holder.jwk.x)) throw new Error("holder key in clear");

console.log("== Merchant ==");
const rec = await P.merchantReceive(keys, ctx, w.dcApiResponse);
ok("merchant segment: " + JSON.stringify(rec.segM.data).slice(0, 70));
ok("vp_token.sca[0] is a JWE to " + P.jweHeader(rec.forward.presentation_jwe).kid);

console.log("== PSP ==");
ok(JSON.stringify(P.pspRoute(rec.forward)));

console.log("== Bank ==");
const bank = await P.bankAuthorize(keys, rec.forward);
bank.checks.forEach(ok);
ok("disclosed: " + JSON.stringify(bank.claims) + ", status " + bank.result.status);

console.log("== Merchant checks the bank's result ==");
const r = await P.merchantVerifyResult(keys, ctx, rec, bank.resultJws);
ok("approved, auth code " + r.authentication_code);

console.log("== Tampering ==");
const t = await P.runTamperTests(keys, att, metadata, ctx, rec, bank);
let bad = 0;
for (const x of t) { console.log((x.blocked ? "  BLOCKED " : "  !!! ACCEPTED ") + x.label + " -> " + x.why); if (!x.blocked) bad++; }

console.log("== Escrow ==");
const e1 = await P.escrowOpen(keys, rec.forward.escrow, ["scheme", "regulator"]);
const e2 = await P.escrowOpen(keys, rec.forward.escrow, ["bank", "regulator"]);
if (JSON.stringify(e1.risk) !== JSON.stringify(e2.risk)) throw new Error("escrow mismatch");
ok("scheme + regulator and bank + regulator recover the same risk signals");

if (process.argv[2]) {
  const priv = {};
  for (const n of ["bankEnc", "merchantEnc", "psp"]) priv[n] = await P.exportPrivate(keys[n]);
  writeFileSync(process.argv[2], JSON.stringify({
    priv,
    pub: { bankIssuer: keys.bankIssuer.jwk, bankAuthz: keys.bankAuthz.jwk, merchantSig: keys.merchantSig.jwk, holder: keys.holder.jwk },
    jar: ctx.jar, response_jwe: w.dcApiResponse.response, bank_jwe: rec.forward.presentation_jwe,
    result_jws: bank.resultJws, td: ctx.tdB64,
  }, null, 2));
  console.log("exported " + process.argv[2]);
}
if (bad) { console.log(bad + " tamper case(s) accepted"); process.exit(1); }
console.log("\nAll checks passed.");
