# Changelog

All notable changes to this project are documented in this file (Keep a Changelog format).

## [Unreleased]
- **Double-Entry Ledger (`lib/ledger.ts`, `lib/types.ts`)**: Added minor-unit integer accounting engine (`AccountCode`, `CHART_OF_ACCOUNTS`, `JournalEntry`, `TrialBalance` with `deltaMinor === 0` invariant), BigInt fee-split arithmetic, lifecycle journal posting helpers (`postFundingEntry`, `postReleaseEntry`, `postRefundEntry`, `postPayoutEntry`, `postSplitSettlementEntry`), and automated `node --test` suite (`tests/ledger.test.mjs`).
- Added Principal-grade ARCHITECTURE.md and 20+ task ROADMAP.md for autonomous 6x/day continuous delivery.
