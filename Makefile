# The live demo: a real wallet on a phone pays in Chrome. See live-demo/README.md.
.PHONY: help issuer phone shop public prove test video-tools video-voice video-refusal video-stage video-film video video-protect-voice video-protect-payments video-protect-swap video-protect-console video-protect

# The domain of the public names, pay-shop.<domain> and so on.
PUBLIC_DOMAIN ?= zkp.au
export PUBLIC_DOMAIN

help:
	@echo make issuer - run the demo issuer that puts a payment account in the wallet
	@echo make phone  - let the phone connected by adb reach the shop and the issuer
	@echo make shop   - run the shop, the PSP, the bank, the dispute trustees and a stand-in phone company
	@echo make public - run all of it, issuer too, for a Cloudflare Tunnel to serve
	@echo make prove  - check each use case the design promises
	@echo make test   - run every check in Node
	@echo make video  - put the demo video together. How to film it: live-demo/video/README.md

issuer:
	node live-demo/run.mjs issuer

phone:
	node live-demo/run.mjs phone

shop:
	node live-demo/run.mjs shop

public:
	node live-demo/run.mjs public

prove:
	node --test live-demo/use-cases.test.mjs

test:
	node wallet-demo/test/run.mjs
	node --test live-demo/live.test.mjs live-demo/use-cases.test.mjs live-demo/protect.test.mjs

# The demo video. See live-demo/video/README.md for the order.
VOICE_IMAGE ?= risk-e-onboarding-showcase-tools-voiceover:latest
VOICE_MODELS ?= risk-e-onboarding-showcase-tools_models
VIDEO := live-demo/video

video-tools:
	cd $(VIDEO) && npm install && npx playwright install chromium

video-voice:
	docker run --rm --network none -e HF_HUB_OFFLINE=1 -v "$(CURDIR)/$(VIDEO):/demo:ro" -v "$(CURDIR)/$(VIDEO)/out/voice:/voice" -v $(VOICE_MODELS):/cache --entrypoint python $(VOICE_IMAGE) /demo/narrate.py /demo/script.json /voice

video-protect-voice:
	docker run --rm --network none -e HF_HUB_OFFLINE=1 -v "$(CURDIR)/$(VIDEO):/demo:ro" -v "$(CURDIR)/$(VIDEO)/out/protect/voice:/voice" -v $(VOICE_MODELS):/cache --entrypoint python $(VOICE_IMAGE) /demo/narrate.py /demo/script-protect.json /voice

video-protect-payments:
	node $(VIDEO)/film-protect.mjs payments

video-protect-swap:
	node $(VIDEO)/film-protect.mjs swap

video-protect-console:
	node $(VIDEO)/film-protect.mjs console

video-protect:
	node $(VIDEO)/assemble.mjs protect

video-refusal:
	node $(VIDEO)/film-phone.mjs add

video-stage:
	node $(VIDEO)/stage.mjs

video-film:
	node $(VIDEO)/film-phone.mjs prepare
	node $(VIDEO)/film-phone.mjs pay
	node $(VIDEO)/film-desk.mjs parties
	node $(VIDEO)/film-desk.mjs swap
	node $(VIDEO)/film-phone.mjs declined
	node $(VIDEO)/film-desk.mjs reason

video:
	node $(VIDEO)/assemble.mjs
