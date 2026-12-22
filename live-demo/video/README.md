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
