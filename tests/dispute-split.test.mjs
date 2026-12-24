import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SAMPLE_TRANSACTIONS,
  addDisputeEvidence,
  addDisputeMessage,
  computeSellerWallet,
  computeSplitSettlementAmountsMinor,
  createEscrowTransaction,
  transitionEscrow,
  verifyDisputeEvidenceHash,
} from '../lib/escrow-engine.ts';
import { verifyAuditChain } from '../lib/crypto.ts';
import { computeTrialBalance, deriveCanonicalLedgerEntries } from '../lib/ledger.ts';

function buildDisputedSingleTx(currency = 'USD', amount = 3200) {
  let tx = createEscrowTransaction({
    title: 'Solar Inverter Import Batch',
    category: 'B2B Cross-Border Logistics',
    buyerName: 'Helios Energy',
    sellerName: 'VoltGrid Ltd',
    amount,
    currency,
    paymentRail: 'card_stripe',
  });
  let res = transitionEscrow(tx, 'FUND', {
    timestamp: '2026-12-24T08:00:00.000Z',
  });
  assert.equal(res.ok, true);
  tx = res.transaction;

  res = transitionEscrow(tx, 'SHIP', {
    timestamp: '2026-12-24T08:15:00.000Z',
  });
  assert.equal(res.ok, true);
  tx = res.transaction;

  res = transitionEscrow(tx, 'DISPUTE', {
    reason: '2 crates arrived with broken seals at Kribi inspection.',
    timestamp: '2026-12-24T08:30:00.000Z',
  });
  assert.equal(res.ok, true);
  return res.transaction;
}

test('computeSplitSettlementAmountsMinor enforces exact BigInt conservation across currencies and odd amounts', () => {
  const usd60 = computeSplitSettlementAmountsMinor(320_000, 60);
  assert.equal(usd60.sellerSharePct, 60);
  assert.equal(usd60.buyerSharePct, 40);
  assert.equal(usd60.sellerGrossMinor, 192_000);
  assert.equal(usd60.feeMinor, 4_800);
  assert.equal(usd60.sellerNetMinor, 187_200);
  assert.equal(usd60.buyerRefundMinor, 128_000);
  assert.equal(
    usd60.sellerNetMinor + usd60.feeMinor + usd60.buyerRefundMinor,
    320_000
  );

  // Odd minor unit test (10,001 cents at 37/63)
  const oddSplit = computeSplitSettlementAmountsMinor(10_001, 37);
  assert.equal(
    oddSplit.sellerNetMinor + oddSplit.feeMinor + oddSplit.buyerRefundMinor,
    10_001
  );

  const zeroSeller = computeSplitSettlementAmountsMinor(850_000, 0);
  assert.equal(zeroSeller.sellerNetMinor, 0);
  assert.equal(zeroSeller.feeMinor, 0);
  assert.equal(zeroSeller.buyerRefundMinor, 850_000);

  const fullSeller = computeSplitSettlementAmountsMinor(850_000, 100);
  assert.equal(fullSeller.buyerRefundMinor, 0);
  assert.equal(fullSeller.sellerNetMinor + fullSeller.feeMinor, 850_000);

  assert.throws(() => computeSplitSettlementAmountsMinor(10_000, -1));
  assert.throws(() => computeSplitSettlementAmountsMinor(10_000, 101));
  assert.throws(() => computeSplitSettlementAmountsMinor(10_000, 50.5));
});

test('dispute evidence and messages carry verifiable SHA-256 hashes and chain cleanly into AuditEvent log', () => {
  // Verify seeded sample transaction evidence hashes
  const sampleDisputed = SAMPLE_TRANSACTIONS.find((t) => t.id === 'esc_demo_logi_03');
  assert.ok(sampleDisputed?.dispute);
  assert.equal(sampleDisputed.dispute.evidence.length, 2);
  for (const ev of sampleDisputed.dispute.evidence) {
    assert.equal(verifyDisputeEvidenceHash(sampleDisputed.id, ev), true);
  }

  let tx = buildDisputedSingleTx('USD', 3200);
  assert.ok(tx.dispute);
  assert.equal(tx.dispute.evidence.length, 0);

  const evRes = addDisputeEvidence(tx, {
    submittedBy: 'buyer',
    type: 'inspection_report',
    title: 'Port Inspection Photos',
    description: 'High-resolution photos showing broken tamper seal on crate #4.',
    fileName: 'crate-4-seal.jpg',
    fileSizeBytes: 245_120,
    contentDigest: '0xabc123',
    timestamp: '2026-12-24T08:45:00.000Z',
  });
  assert.equal(evRes.ok, true);
  tx = evRes.transaction;
  assert.equal(verifyDisputeEvidenceHash(tx.id, evRes.evidence), true);

  // Tampering with evidence title or description invalidates SHA-256 digest
  assert.equal(
    verifyDisputeEvidenceHash(tx.id, { ...evRes.evidence, title: 'Tampered Title' }),
    false
  );

  const msgRes = addDisputeMessage(tx, {
    senderRole: 'seller',
    body: 'We accept a 60/40 arbiter split covering the two damaged crates.',
    evidenceId: evRes.evidence.id,
    timestamp: '2026-12-24T08:50:00.000Z',
  });
  assert.equal(msgRes.ok, true);
  tx = msgRes.transaction;

  assert.equal(tx.dispute?.evidence.length, 1);
  assert.equal(tx.dispute?.messages.length, 1);
  const chainCheck = verifyAuditChain(tx.id, tx.events);
  assert.equal(chainCheck.valid, true);

  // Rejects attaching evidence on non-DISPUTED transactions
  const fundedTx = createEscrowTransaction({
    title: 'Funded Only',
    category: 'Services',
    buyerName: 'Alice',
    sellerName: 'Bob',
    amount: 500,
    currency: 'EUR',
    paymentRail: 'card_stripe',
  });
  const badEv = addDisputeEvidence(fundedTx, {
    submittedBy: 'buyer',
    type: 'document',
    title: 'Invoice',
    description: 'Should not attach when CREATED.',
  });
  assert.equal(badEv.ok, false);
  if (!badEv.ok) assert.equal(badEv.code, 'DISPUTE_NOT_OPEN');
});

test('Arbiter 60/40 SPLIT_SETTLEMENT posts balanced double-entry ledger, zeros vault, and updates SellerWallet', () => {
  const disputedTx = buildDisputedSingleTx('USD', 3200);

  // Rejects invalid split percentages
  const badPct = transitionEscrow(disputedTx, 'SPLIT_SETTLEMENT', {
    sellerSharePct: 120,
  });
  assert.equal(badPct.ok, false);
  assert.equal(badPct.code, 'INVALID_SPLIT_PERCENTAGE');

  const splitRes = transitionEscrow(disputedTx, 'SPLIT_SETTLEMENT', {
    sellerSharePct: 60,
    reason: '10/12 crates verified intact; 40% refunded for 2 damaged crates.',
    timestamp: '2026-12-24T09:00:00.000Z',
  });
  assert.equal(splitRes.ok, true);
  const settled = splitRes.transaction;

  assert.equal(settled.status, 'RELEASED');
  assert.equal(settled.disputeReason, undefined);
  assert.equal(settled.dispute?.resolutionType, 'SPLIT_SETTLEMENT');
  assert.equal(settled.dispute?.splitSettlement?.sellerSharePct, 60);
  assert.equal(settled.dispute?.splitSettlement?.buyerSharePct, 40);
  assert.equal(settled.dispute?.splitSettlement?.sellerNetMinor, 187_200);
  assert.equal(settled.dispute?.splitSettlement?.feeMinor, 4_800);
  assert.equal(settled.dispute?.splitSettlement?.buyerRefundMinor, 128_000);

  const tb = computeTrialBalance(settled.ledgerEntries ?? [], 'USD');
  assert.equal(tb.isBalanced, true);
  assert.equal(tb.deltaMinor, 0);
  assert.equal(tb.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
  assert.equal(tb.accounts.SELLER_AVAILABLE.normalBalanceMinor, 187_200);
  assert.equal(tb.accounts.PLATFORM_FEES.normalBalanceMinor, 4_800);
  assert.equal(tb.accounts.REFUND_CLEARING.normalBalanceMinor, 128_000);

  const wallet = computeSellerWallet([settled], 'USD');
  assert.equal(wallet.availableMinor, 187_200);
  assert.equal(wallet.platformFeesMinor, 4_800);
  assert.equal(wallet.refundedMinor, 128_000);
  assert.equal(wallet.vaultGrossMinor, 0);
  assert.equal(wallet.trialBalanceDeltaMinor, 0);
  assert.equal(wallet.ledgerBalanced, true);

  assert.equal(verifyAuditChain(settled.id, settled.events).valid, true);

  // Verify canonical derivation fallback when ledgerEntries is omitted
  const legacySnapshot = { ...settled, ledgerEntries: undefined };
  const derived = deriveCanonicalLedgerEntries(legacySnapshot);
  const derivedTb = computeTrialBalance(derived, 'USD');
  assert.equal(derivedTb.deltaMinor, 0);
  assert.equal(derivedTb.accounts.SELLER_AVAILABLE.normalBalanceMinor, 187_200);
  assert.equal(derivedTb.accounts.REFUND_CLEARING.normalBalanceMinor, 128_000);
});

test('Multi-milestone SPLIT_SETTLEMENT settles disputed milestone proportionally and keeps remaining vault intact', () => {
  let tx = createEscrowTransaction({
    title: 'ERP Integration — Staged',
    category: 'Digital Services',
    buyerName: 'Camtel Corp',
    sellerName: 'Douala Dev Studio',
    amount: 1000,
    currency: 'EUR',
    paymentRail: 'card_stripe',
    escrowMode: 'MILESTONE',
    milestones: [
      { title: 'Kickoff', percentage: 30 },
      { title: 'Core Build', percentage: 40 },
      { title: 'Handover', percentage: 30 },
    ],
  });

  tx = transitionEscrow(tx, 'FUND', { timestamp: '2026-12-24T08:00:00.000Z' }).transaction;

  // Release milestone 1 (30% = 30,000 cents)
  tx = transitionEscrow(tx, 'SHIP', { timestamp: '2026-12-24T08:05:00.000Z' }).transaction;
  tx = transitionEscrow(tx, 'RELEASE', {
    pin: tx.milestones[0].deliveryPin,
    timestamp: '2026-12-24T08:10:00.000Z',
  }).transaction;
  assert.equal(tx.status, 'PARTIALLY_RELEASED');

  // Ship & dispute milestone 2 (40% = 40,000 cents)
  tx = transitionEscrow(tx, 'SHIP', { timestamp: '2026-12-24T08:15:00.000Z' }).transaction;
  tx = transitionEscrow(tx, 'DISPUTE', {
    reason: 'API module incomplete; requesting partial split.',
    timestamp: '2026-12-24T08:20:00.000Z',
  }).transaction;
  assert.equal(tx.status, 'DISPUTED');

  // Split milestone 2 50/50 (20,000 seller gross -> 19,500 net + 500 fee; 20,000 buyer refund)
  const splitRes = transitionEscrow(tx, 'SPLIT_SETTLEMENT', {
    sellerSharePct: 50,
    milestoneId: tx.milestones[1].id,
    reason: '50/50 compromise on Milestone 2.',
    timestamp: '2026-12-24T08:25:00.000Z',
  });
  assert.equal(splitRes.ok, true);
  tx = splitRes.transaction;

  assert.equal(tx.status, 'PARTIALLY_RELEASED');
  assert.equal(tx.milestones[1].status, 'RELEASED');
  assert.equal(tx.milestones[2].status, 'FUNDED');

  const tb = computeTrialBalance(tx.ledgerEntries ?? [], 'EUR');
  assert.equal(tb.deltaMinor, 0);
  // Only Milestone 3 (30,000 cents) remains in ESCROW_VAULT
  assert.equal(tb.accounts.ESCROW_VAULT.normalBalanceMinor, 30_000);
  assert.equal(tb.accounts.REFUND_CLEARING.normalBalanceMinor, 20_000);
});
