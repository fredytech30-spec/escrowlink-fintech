# Changelog

All notable changes to this project are documented in this file (Keep a Changelog format).

## [Unreleased]
- **Cryptographic SHA-256 Audit Chaining (`lib/crypto.ts`, `lib/escrow-engine.ts`, `lib/types.ts`, `components/EscrowDetailView.tsx`)**: Replaced FNV-1a pseudo-hashes with an isomorphic FIPS 180-4 SHA-256 `prevHash → eventHash` chain anchored to `GENESIS_PREV_HASH`, added `verifyAuditChain` tamper detection and `buildReceiptChecksum`, updated `SAMPLE_TRANSACTIONS` and `EscrowDetailView` to surface live chain verification status, and added automated `node --test` coverage (`tests/crypto.test.mjs`).
- **Double-Entry Ledger (`lib/ledger.ts`, `lib/types.ts`)**: Added minor-unit integer accounting engine (`AccountCode`, `CHART_OF_ACCOUNTS`, `JournalEntry`, `TrialBalance` with `deltaMinor === 0` invariant), BigInt fee-split arithmetic, lifecycle journal posting helpers (`postFundingEntry`, `postReleaseEntry`, `postRefundEntry`, `postPayoutEntry`, `postSplitSettlementEntry`), and automated `node --test` suite (`tests/ledger.test.mjs`).
- Added Principal-grade ARCHITECTURE.md and 20+ task ROADMAP.md for autonomous 6x/day continuous delivery.
