# EscrowLink — Engineering Roadmap

Each item is a real, verifiable feature or quality upgrade. Mark `[x]` only after `tsc --noEmit` and `next build` succeed.

- [ ] Add Multi-Milestone Escrow support (split a deal into 30% / 40% / 30% staged releases with per-milestone PIN)
- [ ] Add Shareable Escrow Payment Link & QR Code modal for WhatsApp/SMS buyer onboarding
- [ ] Add Dispute Evidence Attachment viewer (delivery photos, tracking number, timestamped messages between Buyer & Seller)
- [ ] Add unit tests for `lib/escrow-engine.ts` verifying state transitions, PIN enforcement, idempotency, and conservation of funds
- [ ] Add Currency Conversion Estimator (`XAF ↔ EUR ↔ USD`) with transparent FX spread preview
- [ ] Add Seller KYC Verification Badge & Trust Score calculation based on completed vs disputed escrows
- [ ] Add CSV & JSON Ledger Export for accounting reconciliation in `WalletLedgerView.tsx`
- [ ] Add Webhook Event Simulator panel showing signed `escrow.funded`, `escrow.released`, `escrow.disputed` JSON payloads
- [ ] Add Automatic Escrow Expiry Timer (auto-refund buyer if seller never ships within 72h)
- [ ] Add GitHub Actions CI workflow (`.github/workflows/ci.yml`) running `tsc --noEmit` and `next build`
- [ ] Add Accessibility (WCAG AA) polish: keyboard navigation across stepper, modal focus management, screen-reader status badges
- [ ] Add Printable Cryptographic Receipt with SHA-256 verification summary
