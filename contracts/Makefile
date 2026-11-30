# AevumPay HSK contracts. Run from this directory.
SHELL := /bin/bash
HSK_RPC ?= https://testnet.hsk.xyz

.PHONY: help build check test test-fork fmt
help: ## Show this list
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE) | awk -F':.*## ' '{printf "  \033[36mmake %-10s\033[0m %s\n", $$1, $$2}'

build: ## Compile (0 warnings) + Shanghai opcode check
	forge build
	node check-shanghai.mjs out

check: build test test-fork ## Everything CI runs

test: ## Unit tests (local, no network)
	forge test --no-match-path 'test/fork/*'

test-fork: ## Fork tests vs the real testnet USDC on HSK testnet
	forge test --match-path 'test/fork/*' --fork-url $(HSK_RPC)

fmt: ## Format Solidity
	forge fmt
