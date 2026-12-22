# The live demo: a real wallet on a phone pays in Chrome. See live-demo/README.md.
.PHONY: help issuer phone shop prove test

help:
	@echo make issuer - run the demo issuer that puts a payment account in the wallet
	@echo make phone  - let the phone connected by adb reach the shop and the issuer
	@echo make shop   - run the shop, the PSP, the bank and a stand-in phone company
	@echo make prove  - check each use case the design promises
	@echo make test   - run every check in Node

issuer:
	node live-demo/run.mjs issuer

phone:
	node live-demo/run.mjs phone

shop:
	node live-demo/run.mjs shop

prove:
	node --test live-demo/use-cases.test.mjs

test:
	node wallet-demo/test/run.mjs
	node --test live-demo/live.test.mjs live-demo/use-cases.test.mjs
