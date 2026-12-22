# Wallet payment with split risk signals: browser demo

A browser demo of a wallet approving a payment, built on the split-payload design at the
root of this repository, and kept inside existing standards wherever they reach. Four parties on one
page: the merchant (an OpenID4VP verifier), the wallet on the payer's phone, the PSP and
scheme, and the issuing bank. Each shows only what it can decrypt and verify.

- `standalone.html`: the whole demo in one file. Open it from disk, or on GitHub Pages.
- `index.html`: sends the Pages site's front page to `standalone.html`.
- `protocol.js`: the protocol code that `standalone.html` inlines, as an ES module. It is the
  reference for a port to another language, such as the Android wallet's Kotlin.
- `test/run.mjs`: the whole flow and all tamper cases in Node 20+. `node test/run.mjs out.json`
  also exports the request, response, bank JWE, result and the test keys to open them.
- `test/interop.py`: checks that export with jwcrypto, an independent JOSE library
  (`pip install jwcrypto`, then `python3 -I test/interop.py out.json`).

The workflow in `.github/workflows/pages.yml` publishes this folder to GitHub Pages on each
push to `main` that changes it.

To pay with a real wallet on an Android phone instead, see [`../live-demo`](../live-demo/README.md).

No libraries: JWS, JWE and the Concat KDF are written on WebCrypto, so the page needs
nothing but a current browser.

## The flow

1. **Bank issues an SCA credential** to the wallet: an SD-JWT VC (`dc+sd-jwt`) with the
   holder's key in `cnf`, and TS12 type metadata (`category: urn:eu:europa:ec:eudi:sua:sca`,
   `transaction_data_types: urn:eudi:sca:payment:1`).
2. **Merchant asks.** A signed OpenID4VP request object (`typ: oauth-authz-req+jwt`) for
   `navigator.credentials.get()` with protocol `openid4vp-v1-signed`, `response_mode:
   dc_api.jwt`, `expected_origins`, a DCQL query for the SCA credential, its response
   encryption key in `client_metadata`, and one `transaction_data` entry of TS12 type
   `urn:eudi:sca:payment:1` (transaction id, payee name and id, currency, amount).
3. **Wallet shows and signs.** It checks the merchant's signature, the origin and the TS12
   schema, shows the payment, and on approval signs one KB-JWT with the TS12 claims (`jti`
   as the authentication code, `amr` with two factor categories, `response_mode`) and
   `transaction_data_hashes`.
4. **Merchant opens the response** (one JWE to its key, as OpenID4VP response encryption has it). It
   gets the delivery address and email it asked for, and a manifest of digests. The
   `vp_token` entry for the credential is a second JWE, to the bank, which it can't open.
5. **PSP routes** on the clear transaction data and the key id in that JWE's header. The
   key is one the bank shares across all its customers, so the key id links nobody.
6. **Bank authorises.** It checks its own signature on the credential, the holder's KB-JWT,
   the transaction data hash, `aud` and `nonce` against the merchant that forwarded it,
   the payee id against its merchant register, freshness, `jti` replay and two SCA factors.
   It reads the risk signals and returns a signed result.
7. **Merchant confirms** by checking the bank's result against the transaction data it sent
   and the manifest that holds its segment. It never sees the payer's key or signature.

Tamper tests (all caught): PSP raises the amount, another merchant relays the presentation,
replay, a merchant segment from another payment, a forged merchant segment and manifest, a
bank result from another payment, and opening the escrow with one trustee.

## Standard parts

| Piece | Source |
|---|---|
| Signed request, DCQL, `dc_api.jwt`, `expected_origins`, response encryption (ECDH-ES, A256GCM) | OpenID4VP 1.0, including its Digital Credentials API annex |
| `transaction_data` and its hashes in the KB-JWT | OpenID4VP 1.0 |
| Payment payload `urn:eudi:sca:payment:1`; KB-JWT `jti`, `amr`, `response_mode`; SCA type metadata | EUDI TS12, sections 3.6, 4.1, 4.2, 4.3.1 |
| Credential and key binding | SD-JWT VC and KB-JWT |
| JWS ES256, JWE ECDH-ES / dir + A256GCM | RFC 7515, 7516, 7518 |

## Extensions

Each is marked `[EXT-n]` in the page's code and on the page.

- **EXT-1, presentation encrypted to the bank.** The `vp_token` entry is a JWE to the bank's
  shared encryption key rather than the bare SD-JWT, because the issuer signature and `cnf`
  key are fixed per credential and would track the payer at every merchant (Anders's point in
  OpenID4VP issue 814). The key is published in the credential's type metadata as
  `presentation_encryption`, which extends TS12 section 4.1. The format stays `dc+sd-jwt`
  inside. Standard alternative: batch-issued single-use credentials, which fix linkability
  by the issuer signature but still hand the merchant the credential's contents.
- **EXT-2, split segments.** The request asks for merchant fields in `split_payload`; the
  response carries `split_merchant` and `split_manifest`. The KB-JWT carries
  `split_manifest_hash`, so the one holder signature covers both segments. SD-JWT allows
  extra KB-JWT claims, and TS12 already adds some. Standard alternative for the merchant
  data: a second credential in the DCQL query (an address or email attestation).
- **EXT-3, bank's signed result.** `payment-authz-result+jwt` with the transaction data hash,
  manifest hash and authentication code. In practice this is a field set in a Berlin Group
  status response or a card authorisation response, which is where the merchant already
  learns the outcome.
- **EXT-4, dispute escrow.** The bank's body again, under a random key split 2-of-3 between
  bank, scheme and regulator. A scheme rule; in practice the trustees would publish a
  threshold public key so the wallet encrypts once and never handles shares.

## What is simulated

- The wallet runs in the page. A real wallet wouldn't answer this request through the
  Digital Credentials API: it needs a trusted certificate behind `x509_san_dns:shop.example`
  and would not know the extensions. The page reports whether your browser has the API.
- No x5c chain on the request; the wallet knows the merchant's key directly.
- Issuance (OpenID4VCI) is not shown; the bank hands the credential to the wallet in memory.
- Risk signals are sample values. ARF topic AA RR notes that wallets have no legal basis to
  send such signals today; that question sits outside the crypto.
- Keys are made in the browser per run and the merchant, PSP and bank all run in one page.

## Mapping to the Python demo

Same design as the Python demo at the root of this repository, with the standard pieces substituted: the TS12
`transaction_data` is the routing segment, the KB-JWT is the signed manifest (it holds
`transaction_data_hashes` and `split_manifest_hash`), and the OpenID4VP response JWE is the
merchant's envelope.
