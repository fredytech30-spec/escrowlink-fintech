import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_MILESTONE_PRESET,
  SAMPLE_TRANSACTIONS,
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';
import { simulateSlaTimeAdvance } from '../lib/expiry-engine.ts';
import {
  computeAllSellerTrustScores,
  computeSellerTrustScore,
  normalizeSellerName,
  resolveSellerVerificationProfile,
} from '../lib/trust-score.ts';

function buildReleasedTx({
  sellerName,
  amount,
  currency,
  escrowMode,
}) {
  let tx = createEscrowTransaction({
    title: 'Trust Benchmark Contract',
    category: 'B2B Electronics',
    buyerName: 'Buyer Corp',
    sellerName,
    amount,
    currency,
    paymentRail: currency === 'XAF' ? 'mtn_momo' : 'card_stripe',
    escrowMode,
  });
  let res = transitionEscrow(tx, 'FUND', {
    timestamp: '2026-12-20T09:00:00.000Z',
  });
  assert.equal(res.ok, true);
  tx = res.transaction;

  res = transitionEscrow(tx, 'SHIP', {
    timestamp: '2026-12-20T10:00:00.000Z',
  });
  assert.equal(res.ok, true);
  tx = res.transaction;

  res = transitionEscrow(tx, 'RELEASE', {
    pin: tx.deliveryPin,
    timestamp: '2026-12-20T12:00:00.000Z',
  });
  assert.equal(res.ok, true);
  return res.transaction;
}

test('resolves seeded KYC/KYB profiles and computes deterministic Trust Scores for SAMPLE_TRANSACTIONS', () => {
  const map = computeAllSellerTrustScores(SAMPLE_TRANSACTIONS);
  assert.equal(map.size, 3);

  const douala = map.get(normalizeSellerName('Douala Tech Vault SARL'));
  assert.ok(douala);
  assert.equal(douala.verification.kycLevel, 'KYB_VERIFIED');
  assert.equal(douala.tier, 'VERIFIED');
  assert.equal(douala.metrics.auditChainsVerified, true);
  assert.equal(douala.metrics.ledgerBalanced, true);
  assert.ok(douala.score >= 70 && douala.score <= 84);
  assert.ok(douala.metrics.consolidatedVolumeEurMinor > 120_000);

  const amina = map.get(normalizeSellerName('Amina Kouyaté (Product Designer)'));
  assert.ok(amina);
  assert.equal(amina.verification.kycLevel, 'KYC_BASIC');
  assert.equal(amina.tier, 'VERIFIED');

  const voltgrid = map.get(normalizeSellerName('Shenzhen VoltGrid Export Ltd.'));
  assert.ok(voltgrid);
  assert.equal(voltgrid.verification.kycLevel, 'ENTERPRISE_ESCROW');
  assert.ok(voltgrid.riskFlags.includes('ACTIVE_DISPUTE'));
  assert.ok(voltgrid.score < douala.score);
});

test('promotes KYB-verified seller with clean multi-currency released history to PLATINUM', () => {
  const tx1 = buildReleasedTx({
    sellerName: 'Douala Tech Vault SARL',
    amount: 3_500_000,
    currency: 'XAF',
  });
  const tx2 = buildReleasedTx({
    sellerName: 'Douala Tech Vault SARL',
    amount: 6_500,
    currency: 'EUR',
  });

  const report = computeSellerTrustScore('Douala Tech Vault SARL', [tx1, tx2]);
  assert.equal(report.tier, 'PLATINUM');
  assert.ok(report.score >= 85);
  assert.equal(report.metrics.releasedContracts, 2);
  assert.equal(report.metrics.completionRateBps, 10_000);
  assert.equal(report.breakdown.integrityPoints, 10);
  assert.equal(report.riskFlags.length, 0);
});

test('tracks partial milestone completion rate and penalizes SLA auto-refunds and PIN lockouts', () => {
  let staged = createEscrowTransaction({
    title: 'Staged ERP Rollout',
    category: 'Software',
    buyerName: 'Client SA',
    sellerName: 'Acme Integration SARL',
    amount: 5000,
    currency: 'EUR',
    paymentRail: 'card_stripe',
    escrowMode: 'MILESTONE',
    milestones: [...DEFAULT_MILESTONE_PRESET],
  });
  staged = transitionEscrow(staged, 'FUND', {
    timestamp: '2026-12-21T08:00:00.000Z',
  }).transaction;
  staged = transitionEscrow(staged, 'SHIP', {
    milestoneId: staged.milestones[0].id,
    timestamp: '2026-12-21T09:00:00.000Z',
  }).transaction;
  staged = transitionEscrow(staged, 'RELEASE', {
    milestoneId: staged.milestones[0].id,
    pin: staged.milestones[0].deliveryPin,
    timestamp: '2026-12-21T10:00:00.000Z',
  }).transaction;

  const partialReport = computeSellerTrustScore('Acme Integration SARL', [staged], {
    verificationOverride: {
      kycLevel: 'KYB_VERIFIED',
      taxIdVerified: true,
      bankOrMomoVerified: true,
    },
  });
  assert.equal(partialReport.metrics.completionRateBps, 3000);

  // Simulate SLA 72h expiry on an unshipped contract + PIN lockout on another
  let unshipped = createEscrowTransaction({
    title: 'Late Hardware Order',
    category: 'Hardware',
    buyerName: 'Buyer B',
    sellerName: 'Risky Vendor',
    amount: 400,
    currency: 'USD',
    paymentRail: 'card_stripe',
  });
  unshipped = transitionEscrow(unshipped, 'FUND', {
    timestamp: '2026-12-10T08:00:00.000Z',
  }).transaction;
  const expiredSim = simulateSlaTimeAdvance([unshipped], { hours: 72 });
  assert.equal(expiredSim.expiredCount, 1);

  let pinLockedTx = createEscrowTransaction({
    title: 'Locked Delivery',
    category: 'Retail',
    buyerName: 'Buyer C',
    sellerName: 'Risky Vendor',
    amount: 200,
    currency: 'EUR',
    paymentRail: 'card_stripe',
  });
  pinLockedTx = transitionEscrow(pinLockedTx, 'FUND').transaction;
  pinLockedTx = transitionEscrow(pinLockedTx, 'SHIP').transaction;
  for (let i = 0; i < 5; i += 1) {
    pinLockedTx = transitionEscrow(pinLockedTx, 'RELEASE', { pin: '000000' }).transaction;
  }
  assert.equal(pinLockedTx.pinLocked, true);

  const riskyReport = computeSellerTrustScore('Risky Vendor', [
    expiredSim.transactions[0],
    pinLockedTx,
  ]);
  assert.equal(riskyReport.tier, 'WATCHLIST');
  assert.ok(riskyReport.riskFlags.includes('UNVERIFIED_IDENTITY'));
  assert.ok(riskyReport.riskFlags.includes('SLA_AUTO_REFUND_HISTORY'));
  assert.ok(riskyReport.riskFlags.includes('PIN_LOCKOUT_INCIDENT'));
  assert.ok(riskyReport.breakdown.slaAndDisputePoints < 12);
});

test('caps score to WATCHLIST on audit chain tampering or double-entry imbalance', () => {
  const cleanTx = buildReleasedTx({
    sellerName: 'Douala Tech Vault SARL',
    amount: 2500,
    currency: 'EUR',
  });

  const tampered = structuredClone(cleanTx);
  tampered.events[1].detail = 'Tampered payout description';

  const tamperedReport = computeSellerTrustScore('Douala Tech Vault SARL', [tampered]);
  assert.equal(tamperedReport.metrics.auditChainsVerified, false);
  assert.equal(tamperedReport.breakdown.integrityPoints, 0);
  assert.ok(tamperedReport.score <= 35);
  assert.equal(tamperedReport.tier, 'WATCHLIST');
  assert.ok(tamperedReport.riskFlags.includes('AUDIT_CHAIN_OR_LEDGER_ANOMALY'));

  const unknownProfile = resolveSellerVerificationProfile('  New   Merchant  ');
  assert.equal(unknownProfile.sellerKey, 'new merchant');
  assert.equal(unknownProfile.kycLevel, 'UNVERIFIED');

  const blankProfile = resolveSellerVerificationProfile('   ');
  assert.equal(blankProfile.displayName, 'Unknown Seller');
  assert.equal(blankProfile.sellerKey, 'unknown seller');
});

test('SellerTrustBadge component enforces zero hardcoded hex and accessibility semantics', () => {
  const badgePath = path.join(process.cwd(), 'components', 'SellerTrustBadge.tsx');
  const source = fs.readFileSync(badgePath, 'utf8');
  assert.equal(/#[0-9a-fA-F]{3,8}/.test(source), false);
  assert.ok(source.includes('tabular-nums'));
  assert.ok(source.includes('focus-visible:'));
  assert.ok(source.includes('motion-reduce:transition-none'));
  assert.ok(source.includes("e.key === 'Escape'"));
  assert.ok(source.includes('role="progressbar"'));
  assert.ok(source.includes('aria-valuenow={pillar.value}'));
  assert.ok(source.includes('triggerRef.current?.focus()'));
});
