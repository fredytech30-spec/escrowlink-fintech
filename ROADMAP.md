# EscrowLink — Principal FinTech Roadmap (20 Tasks)

> Every task must satisfy `ARCHITECTURE.md` and pass `tsc --noEmit` + `next build` (and unit tests once configured) before checking `[x]` and pushing.

- [x] [P1-Ledger] Créer le moteur comptable en partie double en unités mineures (`AccountCode`, `JournalEntry`, `TrialBalance Δ = 0`) — `lib/ledger.ts`, `lib/types.ts`
- [ ] [P1-Ledger] Remplacer le pseudo-hash FNV-1a par un chaînage cryptographique SHA-256 (`prevHash → eventHash`) — `lib/crypto.ts`, `lib/escrow-engine.ts`
- [ ] [P1-Ledger] Intégrer les écritures doubles dans `transitionEscrow` et `computeSellerWallet` sans flottants — `lib/escrow-engine.ts`, `lib/ledger.ts`
- [ ] [P1-Sec] Implémenter la garde `Idempotency-Key` (`200 replay` / `409 Conflict`) et le verrouillage anti-bruteforce 5 essais sur le Delivery PIN — `lib/idempotency.ts`, `app/api/escrow/route.ts`, `lib/escrow-engine.ts`
- [ ] [P1-QA] Ajouter la suite de tests unitaires (`node --test`) prouvant conservation des fonds, FSM, PIN lockout et idempotence + CI GitHub Actions — `tests/escrow-ledger.test.mjs`, `package.json`, `.github/workflows/ci.yml`
- [ ] [P2-Milestones] Supporter le Multi-Milestone Staged Escrow (jalons %, PIN par jalon, libération partielle et écritures doubles proportionnelles) — `lib/types.ts`, `lib/escrow-engine.ts`
- [ ] [P2-Milestones] Ajouter le sélecteur Paiement Unique vs Jalons (30/40/30) avec validation somme = 100 % dans `CreateEscrowModal.tsx` — `components/CreateEscrowModal.tsx`
- [ ] [P2-Expiry] Implémenter le moteur d'expiration SLA (`72h`, `evaluateExpiredEscrows`, auto-remboursement atomique + simulateur `+72h`) — `lib/expiry-engine.ts`, `lib/escrow-engine.ts`
- [ ] [P2-FX] Créer le moteur FX `XAF ↔ EUR ↔ USD` (parité BEAC `655.957`, spread transparent `45 bps`, comparateur bancaire) — `lib/fx-engine.ts`
- [ ] [P2-Webhooks] Construire le générateur et vérificateur de Webhooks signés `HMAC-SHA256` (`t=...,v1=...`) + route API — `lib/webhooks.ts`, `app/api/webhooks/verify/route.ts`
- [ ] [P3-Dispute] Étendre le modèle de litige avec pièces justificatives horodatées SHA-256 et règlement Arbitre *Split Settlement* (ex. 60/40) — `lib/types.ts`, `lib/escrow-engine.ts`
- [ ] [P3-Dispute] Créer le panneau interactif `DisputeEvidencePanel` (preuves, suivi, fil messages, curseur partage arbitre) — `components/DisputeEvidencePanel.tsx`, `components/EscrowDetailView.tsx`
- [ ] [P3-Trust] Créer le calculateur `Seller Trust Score (0–100)` + badge KYC/KYB réutilisable — `lib/trust-score.ts`, `components/SellerTrustBadge.tsx`, `app/page.tsx`
- [ ] [P4-UX] Créer le système de Toasts flottants (`aria-live="polite"`) et des Skeletons d'hydratation zéro-CLS — `components/ToastProvider.tsx`, `app/page.tsx`
- [ ] [P4-UX] Refondre le stepper en `EscrowTimeline` animée avec jalons, compte à rebours SLA et bouton *Simuler +72h* — `components/EscrowTimeline.tsx`, `components/EscrowDetailView.tsx`
- [ ] [P4-UX] Créer `PaymentLinkSheet` avec QR Code SVG généré sans dépendance, lien court et partage WhatsApp FR/EN — `components/PaymentLinkSheet.tsx`, `components/EscrowDetailView.tsx`
- [ ] [P4-UX] Intégrer `FxPreviewCard` (Wise-style) dans `CreateEscrowModal.tsx` et conversion TVL consolidée sur les KPIs — `components/FxPreviewCard.tsx`, `components/CreateEscrowModal.tsx`, `app/page.tsx`
- [ ] [P4-UX] Ajouter le panneau développeur `WebhookSimulatorPanel` (payload signé, test vérification HMAC, retry backoff) — `components/WebhookSimulatorPanel.tsx`, `components/Navbar.tsx`, `app/page.tsx`
- [ ] [P5-Accounting] Afficher le Journal en Partie Double (`Débit / Crédit` + `Trial Balance`) et l'export comptable CSV (RFC 4180) & JSON dans `WalletLedgerView.tsx` — `lib/export-ledger.ts`, `components/WalletLedgerView.tsx`
- [ ] [P5-PrintA11y] Créer `CryptographicReceipt` A4 (`@media print` complet), refondre la liste en table Mercury responsive et passer l'audit WCAG AA — `components/CryptographicReceipt.tsx`, `app/globals.css`, `app/page.tsx`
