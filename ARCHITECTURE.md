# EscrowLink — Principal FinTech Architecture & Design Charter

## 1. Target FinTech Architecture (Stripe × Wise × Mercury)
- **Double-Entry Ledger (`lib/ledger.ts`)** : Montants en **unités mineures entières** (centimes EUR/USD, unités XAF), plan comptable strict (`BUYER_CLEARING`, `ESCROW_VAULT`, `SELLER_AVAILABLE`, `PLATFORM_FEES`, `PAYOUT_SETTLEMENT`, `REFUND_CLEARING`), invariant continu `∑ debit === ∑ credit` (`TrialBalance Δ = 0`).
- **Cryptographic Integrity (`lib/crypto.ts`)** : Chaînage SHA-256 (`prevHash → eventHash`) sur tous les événements d'audit et reçus imprimables.
- **Idempotency & Anti-Bruteforce (`lib/idempotency.ts`)** : Header `Idempotency-Key` (`200 replay` / `409 Conflict` sur divergence) + verrouillage Delivery PIN après 5 tentatives (`PIN_LOCKED`).
- **Advanced FinTech Modules** : Multi-Milestone Staged Escrow (30/40/30 %, PIN par jalon), Moteur d'Expiration SLA (`72h` auto-refund), Moteur FX BEAC (`1 EUR = 655.957 XAF`, spread transparent), Webhooks signés `HMAC-SHA256` (`t=...,v1=...`), Arbitrage *Split Settlement* avec dossier de preuves, Seller Trust Score KYC/KYB, Export comptable CSV RFC 4180 & JSON.

## 2. Charte de Perfection Visuelle, WCAG 2.1 AA & Performance (Bloquante)
1. **Tokens & Typographie** : Zéro hex en dur ; `tabular-nums` obligatoire sur tous montants, taux FX et horodatages ; corps `14px–16px`, minimum `12px`.
2. **Contraste WCAG AA (≥ 4.5:1)** : Ambre `#B45309`/`#92400E` sur fond clair ; `:focus-visible` systématique sur tous contrôles interactifs.
3. **Skeletons & Micro-Interactions (`< 220ms`)** : Zéro saut sec, transitions GPU uniquement, `@media (prefers-reduced-motion: reduce)`, modales avec `Escape` et focus trap.
4. **Toasts Flottants (`aria-live="polite"`)** : Confirmation explicite de chaque transition Escrow, copie de lien ou export comptable.
5. **Reçu Cryptographique A4 (`@media print`)** : `@page { size: A4; margin: 14mm 16mm; }`, `print-color-adjust: exact`, `break-inside: avoid`, empreinte SHA-256 et écritures Débit/Crédit.
