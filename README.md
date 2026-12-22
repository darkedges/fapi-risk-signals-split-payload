# Split-audience payment authorization with risk signals

A worked example of one wallet-signed payment authorization where the PSP, the merchant and
the issuing bank each read only their own part, with an optional 2-of-3 escrow so risk
signals can be opened in a dispute.

- `split_payload.py`: runnable demo (Python 3.10+, `pip install -r requirements.txt`)
- `demo-output.txt`: one run of the demo
- `sample-credential.json`: the credential from that run, as it travels

Run it: `python3 split_payload.py [output-dir]`

## The idea in one paragraph

Anders Rundgren's point on the FAPI list is that encrypting only risk signals is half the job:
all applicable PII should be encrypted, and the signature with it, because a holder signature
or key id in clear becomes a tracking identifier. Intermediaries still need some data in clear
to route the payment. So the credential is cut into segments by audience. Each segment is
salted and hashed, the wallet signs the list of hashes (the manifest), and each audience gets
only its own segment plus what it needs to check that segment against the signed manifest.

## Annotated structure (as it travels)

```jsonc
{
  "typ": "payment-authorization-split/v0",

  // 1. ROUTING, in clear. PSP and scheme route on this. Bound by digest, so a change breaks
  //    the bank's check. Holds no payer PII: amount, payee, issuer id, first 6 card digits.
  "routing": {
    "txn_id": "668b488f-...", "iat": 1797908686,
    "amount": { "value": "149.95", "currency": "AUD" },
    "payee":  { "merchant_id": "MID-4410-0093", "name": "Example Outdoor Co" },
    "psp": "psp.example", "scheme": "example-scheme",
    "issuer": { "id": "bank.example", "bin": "456789" },
    "merchant_nonce": "yXLGTHkY..."
  },

  // 2. MERCHANT, JWE (ECDH-ES+A256KW / A256GCM) to the merchant's key.
  //    Header: kid = merchant key, epk = fresh per payment. Nothing about the payer.
  "merchant": "eyJhbGciOiJFQ0RILUVTK0EyNTZLVyIs...",

  // 3. ISSUER, JWE to the bank's ONE shared encryption key (same kid for every customer,
  //    so it links nobody). Carries the issuer and risk segments, the holder-signed
  //    manifest and the holder's public key. The only place the signature lives, apart
  //    from the escrow.
  "issuer": "eyJhbGciOiJFQ0RILUVTK0EyNTZLVyIs...",

  // 4. ESCROW (optional). Risk segment + signed manifest + holder key, encrypted under a
  //    random key K ("dir"/A256GCM). K is split 2-of-3 with Shamir, one share per trustee,
  //    each share a JWE to that trustee.
  "escrow": {
    "policy": "shamir-2-of-3",
    "ciphertext": "eyJhbGciOiJkaXIi...",
    "shares": { "bank": "eyJ...", "scheme": "eyJ...", "regulator": "eyJ..." }
  }
}
```

### Inside the ciphertexts

Every segment has the same shape. The salt stops a party that holds only the digest from
guessing low-entropy content (say, a country code or a yes/no flag).

```jsonc
{ "seg": "risk", "salt": "<16 random bytes>", "data": { ... } }
```

The manifest the wallet signs (JWS ES256, `typ: payment-manifest+jws`, **no kid**):

```jsonc
{
  "v": 1, "txn_id": "668b488f-...",
  "digests": {                          // SHA-256 over canonical JSON of each segment
    "routing":  "...", "merchant": "...", "issuer": "...", "risk": "..."
  }
}
```

| Who | Decrypts | Gets | Checks |
|---|---|---|---|
| PSP / scheme | nothing | routing in clear | nothing cryptographic; routes on issuer id and BIN |
| Issuing bank | `issuer` | issuer + risk segments, manifest JWS, holder key | holder signature on manifest; digests of routing, issuer and risk segments. Returns a signed authorization result over the manifest hash |
| Merchant | `merchant` | merchant segment, bare manifest | digests of its segment and routing; bank's signed result commits to exactly this manifest |
| Escrow trustees | any 2 shares | risk segment, manifest JWS, holder key | holder signature; risk digest |

Sample segment contents in the demo: delivery address, email, order and loyalty id for the
merchant; account reference, payer name, SCA factors and the display text for the bank;
device attestation, IP and coarse location, behaviour scores and SIM-swap age as risk signals.

## What the demo shows

From `demo-output.txt`:

- PSP routes on clear data, and can open neither the merchant nor the bank segment.
- Bank verifies the holder signature and its two segments, then signs an approval.
- Merchant verifies its segment and the bank's approval, and sees only digests of the
  bank's parts. It can't open the bank's segment, and the bank can't open the merchant's.
- Tampering is caught: a changed amount in clear, a merchant segment swapped from another
  payment, a forged merchant segment encrypted to the merchant's public key with a made-up
  manifest, and a bank approval from another payment.
- Escrow: one trustee alone can't open it; scheme + regulator, or bank + regulator, recover
  the same risk signals and verify the holder signature.

## Two choices worth calling out

**The merchant doesn't get the holder signature.** The brief I started from had the
signature inside every segment. I took it out of the merchant's part, for two reasons. The
merchant would need the holder's public key to check it, and that key is the per-user
identifier Anders wants hidden. And even without the key, an ECDSA signature plus its message
lets you recover the signer's public key (two to four candidates), so handing the merchant the
signature leaks the identifier anyway. The merchant instead trusts the bank's signed result,
which commits to the manifest hash, and the manifest commits to the merchant's segment. That's
also how card payments work today: the merchant relies on the issuer's approval, not on the
cardholder's key.

**Per-recipient encryption, not m-of-n, for the split.** Each segment is encrypted to one
audience. m-of-n (threshold) encryption means no single party can open the data and any m of
n together can. That fits the dispute case, so the demo uses it only for the escrow.

## Mapping to Anders's CBOR approach

His proof of concept uses deterministic CBOR. The same structure maps directly:

| This demo (JOSE) | CBOR / COSE equivalent |
|---|---|
| Canonical JSON for digests | Deterministic CBOR encoding (RFC 8949 section 4.2) |
| Manifest JWS (ES256, no kid) | COSE_Sign1 over the manifest, no `kid` in protected or unprotected headers |
| Segment JWE, ECDH-ES+A256KW | COSE_Encrypt with ECDH-ES + AES Key Wrap recipient (RFC 9053) |
| Escrow `dir` JWE | COSE_Encrypt0 under the reconstructed key |
| Salted segment digests | Same idea as SD-JWT disclosures or ISO mdoc `IssuerSignedItem` digests |

CBOR is smaller on the wire and avoids base64 inside base64, which matters on a phone and in
scheme messages. The logic is unchanged.

## Not covered, and open questions

- **Holder key binding.** The bank should check the holder key against the one it enrolled
  for the account. The demo trusts the key in the payload.
- **Escrow trust.** The demo has the wallet split the key. In practice the trustees would
  more likely publish a threshold public key, so the wallet encrypts once and never handles
  shares. Who the trustees are, and what opens the escrow, is a scheme rule, not crypto.
- **What counts as routing data.** Amount, payee and BIN are in clear here. Whether the
  amount should be clear to every hop is a policy question for the scheme.
- **Replay.** `txn_id`, `iat` and the merchant nonce are signed; the demo doesn't enforce
  freshness.
- **Shamir code** is a textbook sketch for the demo, not production code.
