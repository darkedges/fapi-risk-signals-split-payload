# Live demo: a real wallet pays in Chrome

The browser demo in `../wallet-demo` plays every party on one page. Here the wallet is real: an app on an Android phone, asked by Chrome
through the Digital Credentials API. The shop and the bank are small servers, so their private keys are never in the browser. They reuse
`../wallet-demo/protocol.js` unchanged and need Node 24 and nothing else.

| Part | Address | Holds |
|---|---|---|
| Shop | http://localhost:8770 | Its signing key and certificate, and a new response key for each order |
| Bank | http://localhost:8771 | The key payments are encrypted to, and the key that signs its results |
| Issuer | http://localhost:18092 | Puts the payment account in the wallet |

All three listen on this machine only. The phone reaches the shop and the issuer over adb.

## You need

- An Android phone with Chrome, a fingerprint or face enrolled, and secure hardware. The emulator has none, so it can't hold an account.
- [spring-boot-oid4vci](https://github.com/darkedges/spring-boot-oid4vci) in `../oid4vci`, built with `mvn package -DskipTests`. Set `ISSUER_DIR` if it is elsewhere.
- `oid4vci-wallet` (not public yet) in `../oid4vci-wallet`, installed on the phone from `make payment-test-apk`. That also makes the shop's certificate,
  which only that build accepts. Set `MERCHANT_FILE` if it is elsewhere.

## Run it

1. `make issuer`, and leave it running.
2. `make shop`, and leave it running.
3. `make phone`, with the phone connected.
4. In the wallet's Settings, trust the issuer `http://localhost:18092`.
5. On the phone, open http://localhost:18092 in Chrome. Press **Create payment account offer**, note the code, press **Open in the
   wallet**, and enter the code there.
6. On the phone, open http://localhost:8770 in Chrome and pay.
7. Open http://localhost:8771 on this computer to see what the bank saw.

`make test` checks everything that doesn't need a phone.

## Differences from the browser demo

- The request carries the shop's certificate (`x5c`), an expiry, and the address it is really served from.
- It asks for no escrow (EXT-4), because nothing yet tells a real wallet where to find the trustees' keys.
- The bank also checks who issued the account, its type and its expiry, and gets the issuer's key from the issuer.
- Risk signals are only what the wallet really knows: the Android version and how its key is protected.

## Limits

- **Nothing here protects real money.** The demo issuer signs with a key that is published in its source, so anyone can make an account
  this bank accepts.
- The bank forgets used authentication codes when it restarts.
- The bank's keys are made on first use, in `live-demo/.keys`, which git ignores. Delete them and every account already in a wallet has
  to be added again.
