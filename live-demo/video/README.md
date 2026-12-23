# The demo video

A two-minute video with a voice-over: add an account, pay, see what each side can read, a SIM swap, and a dispute. The words are in `script.json`.
Each picture or clip lasts as long as the words over it, plus `pause`, or `section_pause` before a new section, so there is nothing to trim. Everything made goes in `out/`, which isn't committed.

## You need

- Docker, with the `jrottenberg/ffmpeg:7.1-ubuntu` image and the voice-over image and its model from `bank-onboarding/demo` in
  [spring-boot-oid4vci](https://github.com/darkedges/spring-boot-oid4vci). `VOICE_IMAGE` and `VOICE_MODELS` name others.
- An Android emulator with Chrome, a fingerprint enrolled, and the test build of `oid4vci-wallet`. The scripts refuse a real phone.
- In the wallet's Settings, the issuer `https://pay-issuer.<domain>` trusted, and made-up payment details saved.
- The Cloudflare Tunnel for `make public`. See `../README.md`.

## Make it

1. `make video-tools`, once.
2. `make video-voice`. Only cues whose words changed are spoken again.
3. With `make public` running, `make video-refusal`: the real issuer's offer, which the emulator can't accept.
4. Stop `make public`. Run `make video-stage` and leave it running. **Until you stop it, the public demo takes only the stand-in issuer's accounts.**
5. `make video-film`. To film again, restart `make video-stage` first, so that the pages start empty.
6. Stop `make video-stage`, and start `make public` again if you want it.
7. `make video` writes `out/payment-demo.mp4`, with subtitles inside it and in `out/payment-demo.srt`.

## What isn't real in it

The video says each of these.

- **The account.** An emulator has no secure hardware, so the wallet refuses to add one. A stand-in issuer signs one for a software key, and the
  bank page shows the key as `software`.
- **The fingerprint prompt.** Android blacks it out in recordings, so it is drawn. The emulator's fingerprint is what approves the payment.
- **The SIM swap.** The phone company is a stand-in.

The payments themselves are real runs of the demo: the shop, the PSP and the bank check them as they would any other.
Pages are shown from this machine, because their public names are behind a sign-in. The yellow highlighting is added.

## The second video: one SIM swap, everywhere

`script-protect.json` shows what changes when the bank leaves the decision to PingOne Protect: one swap, reported once, declines a payment,
refuses a new payment account, and makes a sign-in need more than a password. It makes `out/protect-demo.mp4`.

You also need the first video's clips in `out/clips`, `make public` running with the Protect settings in `../README.md`, a person who can sign in
at a site whose sign-in is scored in the same environment, and somebody who may clear a SIM swap in the AuthStack console.

1. `make video-protect-voice`.
2. Pay on a real phone after a swap, so that it is declined. Clear the swap in the console, not at the phone company, and pay again.
   Then `make video-protect-payments` takes a picture of each, from the bank's page. The bank forgets them when it stops.
3. Set `SIGN_IN_URL` to the site and run `make video-protect-swap`. **It really moves the customer's SIM.** It opens a window to sign in at the
   site. Afterwards, clear the swap in the console yourself, in any browser.
4. Set `CONSOLE_URL` to the environment's Protect page and run `make video-protect-console`. It needs no sign-in: it shows the console's own page
   with a made-up customer, and answers every API call itself.
5. `make video-protect`.

Nothing typed in the sign-in window is read or kept. Pictures are taken only at the steps the video shows, with filled boxes and anything like
an email address blurred.

**What isn't real in it:** the phone's screens come from the first video, where the bank's own rule declined the payment. The bank's page
shows a payment that Protect scored, from a real phone. Protect is an emulator, and the phone company is a stand-in.
The console's customer is made up. The video names no products: "the risk service" is AuthStack with the Protect
emulator, and the pages are filmed with that name in place of theirs.
