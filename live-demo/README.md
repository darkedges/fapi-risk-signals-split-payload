# Live demo: a real wallet pays in Chrome

The browser demo in `../wallet-demo` plays every party on one page. Here the wallet is real: an app on an Android phone, asked by Chrome
through the Digital Credentials API. The shop, the PSP and the bank are small servers, so their private keys are never in the browser. They reuse
`../wallet-demo/protocol.js` unchanged and need Node 24 and nothing else.

| Part | Address | Holds |
|---|---|---|
| Shop | http://localhost:8770 | Its signing key and certificate, and a new response key for each order |
| PSP | http://localhost:8773 | Nothing secret: it routes on what is in clear |
| Bank | http://localhost:8771 | The key payments are encrypted to, and the key that signs its results |
| Disputes | http://localhost:8775 | The three trustees' keys. Really three organizations; the demo plays all of them |
| Phone company | http://localhost:8772 | Whether the customer's number moved to a new SIM. A stand-in |
| Issuer | http://localhost:18092 | Puts the payment account in the wallet |

All of them listen on this machine only. The phone reaches the shop and the issuer over adb.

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
7. Open http://localhost:8771 on this computer to see what the bank saw, and http://localhost:8773 for the little the
   PSP saw.
8. Open http://localhost:8772 on this computer, press **Move to a new SIM now**, and pay again. The bank declines. **Undo** puts it back.

9. Open http://localhost:8775 on this computer, tick two trustees and open the sealed copy of a payment. One alone can't.

`make test` checks everything that doesn't need a phone.

## Run it on the internet

`make public` runs all of it, the issuer too, so that a phone anywhere can pay. No cable and no `make phone`.

| Name | Who should reach it |
|---|---|
| `pay-shop.<domain>`, `pay-issuer.<domain>` | Anyone: the phone's browser and the wallet |
| `pay-bank`, `pay-psp`, `pay-disputes`, `pay-phone` | Only you. Put a sign-in in front of them, such as Cloudflare Access: they have none of their own |

- **A Cloudflare Tunnel** must send all six names to port 8774 on this machine. Set `PUBLIC_DOMAIN` for a domain other than `zkp.au`.
- **Only the pages a visitor needs are served there.** The parts still listen on this machine alone, so nobody outside can ask the bank to
  authorize something, or read what the PSP keeps.
- **Port 8774 is also open to your local network,** where no sign-in applies. `PUBLIC_ADDRESS` limits it to one of this machine's addresses.
- **The issuer signs with its own key,** made in `live-demo/.keys/` on first use. The key in its source is public, so anybody could forge
  accounts signed with that one.
- In the wallet's Settings, trust `https://pay-issuer.<domain>` and add an account from there. An account from the local issuer works only
  with the local shop, and the other way round.

## Differences from the browser demo

- The request carries the shop's certificate (`x5c`), an expiry, and the address it is really served from.
- The trustees' keys for a dispute (EXT-4) come from the bank, in the account's type metadata. An account issued without them still pays,
  with no sealed copy.
- The PSP keeps the sealed copies, which it can't read, and doesn't pass them on to the bank.
- The bank also checks who issued the account, its type and its expiry, and gets the issuer's key from the issuer.
- Risk signals from the wallet are only what it really knows: the Android version and how its key is protected.
- The bank gets one more signal itself, from the phone company. See below.

## What is proved

`make prove` checks each promise of the design against running servers, with the wallet half of `protocol.js` paying.

| # | Use case |
|---|---|
| 1 | A shopper pays, and the bank approves exactly the amount and payee they saw |
| 2 | The shop gets the delivery details, and nothing about the account, the signature or the risk |
| 3 | The bank gets the account and the risk signals, and none of the delivery details |
| 4 | The PSP can route the payment, and read nothing about the payer |
| 5 | Neither the shop nor the PSP can tell that two payments came from the same person |
| 6 | A PSP that raises the amount or changes the payee is refused |
| 7 | A PSP can't turn a declined payment into an approved one |
| 8 | An approval can't be used twice, or for another payment |
| 9 | Another shop can't use a payment made to this one |
| 10 | Delivery details that the payer didn't approve are refused, even with a real approval |
| 11 | Risk signals changed after the payer approved are refused |
| 12 | A copied account is useless without the phone's key |
| 13 | After a SIM swap the bank declines, and the shop isn't told why. `protect.test.mjs` covers the same with PingOne Protect |
| 14 | In a dispute, any two trustees can show what the payer approved |
| 15 | No trustee can open a sealed copy alone, and neither can the PSP that keeps it |
| 16 | A sealed copy can't be passed off as evidence of another payment |

**Not proved here**
- **That a sealed copy is there and can be opened.** Nobody can check that when the payment is made: a dishonest shop or PSP could drop it,
  and a changed wallet could seal nonsense. What does open is always what the payer signed.
- **5 covers only what the payment itself carries.** A shop that asks for an address or email knows who that is, and a website can
  recognize a browser in other ways.
- **That risk signals are true.** The wallet reports its own, so a changed wallet could lie. See issue #4.

## The SIM check

Thieves move a victim's number to their own SIM to take over accounts, so a recent swap is a warning. The bank asks the phone company,
because whoever controls a phone also controls what its wallet says.

- **API:** `POST /sim-swap/v2/check` of the [CAMARA SIM Swap API](https://github.com/camaraproject/SimSwap) (release r4.3), which phone
  companies offer. The stand-in answers the same request, errors included, but takes a plain token instead of OpenID Connect.
- **What is asked:** only whether the SIM changed in the last 7 days, with the number from the bank's own records. It is asked only after
  the payment's signatures check out.
- **Adding an account** is checked the same way: the issuer asks the bank before it makes an offer. A thief with the customer's new SIM
  would otherwise get the code, and a key of their own that can pay. So `make issuer` needs the bank running when an offer is made.
- **What happens:** after a swap, or if the phone company can't be asked, the bank signs a result of `declined`. The shop sees no reason,
  and neither shop nor wallet learns that a check was made.
- **Law:** a swap record is personal data. The API needs the customer's own authorization wherever they have the right to opt out, and
  the demo doesn't show that step.

A real bank would weigh this with other signals, and might ask the customer to confirm another way instead of declining.

### With PingOne Protect

On its own, the bank applies one rule: no recent SIM swap. It can instead leave the decision to PingOne Protect, through AuthStack, so that
one swap counts everywhere that customer is scored, signing in included. Set these where `make shop` or `make public` runs:

| Variable | Value |
|---|---|
| `PROTECT_URL` | AuthStack's API, such as `http://localhost:3001` |
| `PROTECT_ENVIRONMENT_ID` | The AuthStack environment |
| `PROTECT_KEY` | That environment's key in AuthStack's `PROTECT_WORKLOAD_KEYS`. It can score and report, and clear nothing |
| `PROTECT_USER_ID` | Optional. Who the demo's customer is there: a user ID, email or username. Otherwise the account reference is used |

- **The phone company tells the bank** as soon as a SIM changes (CAMARA SIM Swap Subscriptions, v0.4), and the bank tells AuthStack: the
  customer, the kind of event and its time, never the phone number. The bank still asks at every payment, and reports a swap it finds then,
  in case the event was missed.
- **A payment is scored as `TRANSACTION` and a new account as `REGISTRATION`.** Only LOW goes ahead. Nothing does if Protect, or the
  phone company, can't be asked.
- **Undo at the phone company doesn't undo this.** AuthStack remembers a swap for 7 days, or until the bank's staff have checked who the
  customer is and clear it in the AuthStack console.
- **The bank doesn't know the payer's IP address,** so Protect is given the PSP's. A shop's own checks are where that address belongs.

## Limits

- **Nothing here protects real money.** The demo issuer signs with a key that is published in its source, so anyone can make an account
  this bank accepts.
- The bank forgets used authentication codes when it restarts, and the phone company forgets SIM swaps.
- The phone company sends each event once. A real one tries again.
- The bank's keys are made on first use, in `live-demo/.keys`, which git ignores. Delete them and every account already in a wallet has
  to be added again.
