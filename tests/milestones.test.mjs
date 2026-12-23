import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyAuditChain } from '../lib/crypto.ts';
import {
  DEFAULT_MILESTONE_PRESET,
  computeSellerWallet,
  createEscrowTransaction,
  getActiveMilestone,
  getMilestoneProgress,
  getRemainingVaultMinor,
  transitionEscrow,
  validateMilestoneInputs,
} from '../lib/escrow-engine.ts';
import { MAX_PIN_ATTEMPTS, createPinAttemptGuard } from '../lib/idempotency.ts';
import {
  LedgerInvariantError,
  allocateMilestoneAmountsMinor,
  computeFeeSplitMinor,
  computeTrialBalance,
  deriveCanonicalLedgerEntries,
  toMinorUnits,
} from '../lib/ledger.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

function makeMilestoneEscrow(overrides = {}) {
  return createEscrowTransaction({
    title: 'FinTech Core API & Mobile Delivery',
    category: 'Freelance & Digital Services',
    buyerName: 'Studio Lumière Paris SAS',
    sellerName: 'Amina Kouyaté',
    amount: 1000.01,
    currency: 'EUR',
    paymentRail: 'card_stripe',
    escrowMode: 'MILESTONE',
    milestones: [...DEFAULT_MILESTONE_PRESET],
    ...overrides,
  });
}

describe('Multi-Milestone Staged Escrow Engine', () => {
  it('validates milestone percentages (sum === 100%) and allocates odd-cent minor units with zero remainder loss', () => {
    assert.equal(validateMilestoneInputs([]).ok, false);
    assert.equal(
      validateMilestoneInputs([{ title: 'Only one', percentage: 100 }]).ok,
      false
    );
    assert.equal(
      validateMilestoneInputs([
        { title: 'Phase 1', percentage: 30 },
        { title: 'Phase 2', percentage: 40 },
        { title: 'Phase 3', percentage: 29 },
      ]).ok,
      false
    );
    assert.equal(
      validateMilestoneInputs([
        { title: 'Phase 1', percentage: 50.5 },
        { title: 'Phase 2', percentage: 49.5 },
      ]).ok,
      false
    );

    const grossMinor = toMinorUnits(10.01, 'EUR'); // 1001 cents
    const totalSplit = computeFeeSplitMinor(grossMinor); // fee=25, net=976
    const alloc = allocateMilestoneAmountsMinor(grossMinor, [30, 40, 30]);

    assert.equal(alloc.length, 3);
    assert.equal(
      alloc.reduce((acc, m) => acc + m.grossMinor, 0),
      grossMinor
    );
    assert.equal(
      alloc.reduce((acc, m) => acc + m.feeMinor, 0),
      totalSplit.feeMinor
    );
    assert.equal(
      alloc.reduce((acc, m) => acc + m.netMinor, 0),
      totalSplit.netMinor
    );
    for (const m of alloc) {
      assert.equal(m.feeMinor + m.netMinor, m.grossMinor);
    }

    assert.throws(
      () => allocateMilestoneAmountsMinor(1000, [50, 40]),
      LedgerInvariantError
    );
  });

  it('executes full 30/40/30 staged release with per-milestone PINs, proportional double-entry ledger, and sequential guard', () => {
    const created = makeMilestoneEscrow({ amount: 850000, currency: 'XAF' });
    assert.equal(created.escrowMode, 'MILESTONE');
    assert.equal(created.milestones?.length, 3);

    // Distinct 6-digit PINs per milestone
    const pins = new Set(created.milestones.map((m) => m.deliveryPin));
    assert.equal(pins.size, 3);
    for (const pin of pins) {
      assert.match(pin, /^\d{6}$/);
    }

    // Fund 100% into ESCROW_VAULT
    const funded = transitionEscrow(created, 'FUND');
    assert.equal(funded.ok, true);
    assert.equal(funded.transaction.status, 'FUNDED');
    assert.equal(getRemainingVaultMinor(funded.transaction), 850000);

    // Sequential guard rejects shipping Milestone 3 while Milestone 1 is still FUNDED
    const outOfOrder = transitionEscrow(funded.transaction, 'SHIP', {
      milestoneId: funded.transaction.milestones[2].id,
    });
    assert.equal(outOfOrder.ok, false);
    assert.equal(outOfOrder.code, 'INVALID_TRANSITION');

    // Milestone 1 (30% = 255,000 XAF)
    let tx = transitionEscrow(funded.transaction, 'SHIP').transaction;
    assert.equal(tx.status, 'SHIPPED');
    assert.equal(getActiveMilestone(tx)?.index, 1);

    // Using Milestone 2's PIN for Milestone 1 must fail
    const wrongMilestonePin = transitionEscrow(tx, 'RELEASE', {
      pin: tx.milestones[1].deliveryPin,
    });
    assert.equal(wrongMilestonePin.ok, false);
    assert.equal(wrongMilestonePin.code, 'PIN_INVALID');
    tx = wrongMilestonePin.transaction;

    // Release Milestone 1 with Milestone 1's PIN -> PARTIALLY_RELEASED
    const rel1 = transitionEscrow(tx, 'RELEASE', {
      pin: tx.milestones[0].deliveryPin,
    });
    assert.equal(rel1.ok, true);
    tx = rel1.transaction;
    assert.equal(tx.status, 'PARTIALLY_RELEASED');
    assert.equal(tx.milestones[0].status, 'RELEASED');
    assert.equal(tx.milestones[1].status, 'FUNDED');
    assert.equal(getRemainingVaultMinor(tx), 595000); // 70% of 850,000

    const progress1 = getMilestoneProgress(tx);
    assert.equal(progress1.releasedCount, 1);
    assert.equal(progress1.completionPercentage, 30);

    const tb1 = computeTrialBalance(tx.ledgerEntries ?? [], 'XAF');
    assert.equal(tb1.isBalanced, true);
    assert.equal(tb1.deltaMinor, 0);
    assert.equal(tb1.accounts.ESCROW_VAULT.normalBalanceMinor, 595000);
    assert.equal(tb1.accounts.SELLER_AVAILABLE.normalBalanceMinor, tx.milestones[0].netMinor);

    // Milestone 2 (40% = 340,000 XAF)
    tx = transitionEscrow(tx, 'SHIP').transaction;
    tx = transitionEscrow(tx, 'RELEASE', {
      pin: tx.milestones[1].deliveryPin,
    }).transaction;
    assert.equal(tx.status, 'PARTIALLY_RELEASED');
    assert.equal(getRemainingVaultMinor(tx), 255000); // 30% remaining

    // Milestone 3 (30% = 255,000 XAF) -> final RELEASED
    tx = transitionEscrow(tx, 'SHIP').transaction;
    tx = transitionEscrow(tx, 'RELEASE', {
      pin: tx.milestones[2].deliveryPin,
    }).transaction;
    assert.equal(tx.status, 'RELEASED');
    assert.equal(getRemainingVaultMinor(tx), 0);

    const finalTb = computeTrialBalance(tx.ledgerEntries ?? [], 'XAF');
    assert.equal(finalTb.isBalanced, true);
    assert.equal(finalTb.deltaMinor, 0);
    assert.equal(finalTb.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
    assert.equal(finalTb.accounts.SELLER_AVAILABLE.normalBalanceMinor, 828750);
    assert.equal(finalTb.accounts.PLATFORM_FEES.normalBalanceMinor, 21250);
    assert.equal(verifyAuditChain(tx.id, tx.events).valid, true);
  });

  it('isolates per-milestone PIN attempt budgets and enforces PinAttemptGuard against stale snapshots', () => {
    const guard = createPinAttemptGuard();
    const created = makeMilestoneEscrow({ amount: 300000, currency: 'XAF' });
    let tx = transitionEscrow(created, 'FUND').transaction;
    tx = transitionEscrow(tx, 'SHIP').transaction;

    const wrongPin1 = tx.milestones[0].deliveryPin === '000000' ? '111111' : '000000';

    // 2 wrong attempts on Milestone 1, then succeed on 3rd attempt
    for (let i = 0; i < 2; i += 1) {
      const fail = transitionEscrow(guard.hydrateTransaction(tx), 'RELEASE', {
        pin: wrongPin1,
      });
      guard.syncFromTransaction(fail.transaction);
      assert.equal(fail.ok, false);
      assert.equal(fail.code, 'PIN_INVALID');
      tx = fail.transaction;
    }

    const rel1 = transitionEscrow(guard.hydrateTransaction(tx), 'RELEASE', {
      pin: tx.milestones[0].deliveryPin,
    });
    guard.syncFromTransaction(rel1.transaction);
    assert.equal(rel1.ok, true);
    tx = rel1.transaction;

    // Ship Milestone 2: must have full 5 attempts (Milestone 1 failures must not bleed over)
    tx = transitionEscrow(tx, 'SHIP').transaction;
    const staleM2Snapshot = tx;
    const wrongPin2 = tx.milestones[1].deliveryPin === '000000' ? '111111' : '000000';

    for (let attempt = 1; attempt <= MAX_PIN_ATTEMPTS; attempt += 1) {
      // Simulate client replaying staleM2Snapshot (pinAttempts: 0)
      const hydrated = guard.hydrateTransaction(staleM2Snapshot);
      const res = transitionEscrow(hydrated, 'RELEASE', { pin: wrongPin2 });
      guard.syncFromTransaction(res.transaction);
      tx = res.transaction;

      if (attempt < MAX_PIN_ATTEMPTS) {
        assert.equal(res.code, 'PIN_INVALID');
        assert.equal(res.remainingAttempts, MAX_PIN_ATTEMPTS - attempt);
      } else {
        assert.equal(res.code, 'PIN_LOCKED');
      }
    }

    // Correct PIN on Milestone 2 is now blocked even if replayed with staleM2Snapshot
    const blocked = transitionEscrow(guard.hydrateTransaction(staleM2Snapshot), 'RELEASE', {
      pin: staleM2Snapshot.milestones[1].deliveryPin,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'PIN_LOCKED');
  });

  it('handles mid-contract dispute: RESOLVE_SELLER advances remaining milestones and REFUND returns only remaining vault balance', () => {
    // Path 1: M1 released -> M2 disputed -> RESOLVE_SELLER -> M3 continues to completion
    let txA = makeMilestoneEscrow({ amount: 1000.01, currency: 'EUR' });
    txA = transitionEscrow(txA, 'FUND').transaction;
    txA = transitionEscrow(txA, 'SHIP').transaction;
    txA = transitionEscrow(txA, 'RELEASE', {
      pin: txA.milestones[0].deliveryPin,
    }).transaction;

    txA = transitionEscrow(txA, 'SHIP').transaction;
    txA = transitionEscrow(txA, 'DISPUTE', {
      reason: 'Deliverable review requested by buyer on Milestone 2',
    }).transaction;
    assert.equal(txA.status, 'DISPUTED');

    const resolvedM2 = transitionEscrow(txA, 'RESOLVE_SELLER');
    assert.equal(resolvedM2.ok, true);
    txA = resolvedM2.transaction;
    assert.equal(txA.status, 'PARTIALLY_RELEASED');
    assert.equal(txA.milestones[1].status, 'RELEASED');
    assert.equal(txA.milestones[2].status, 'FUNDED');

    // Wallet reflects exact released vs pending minor units with zero float drift
    const walletMid = computeSellerWallet([txA], 'EUR');
    assert.equal(
      walletMid.availableMinor + walletMid.pendingEscrowMinor,
      toMinorUnits(txA.netSellerAmount, 'EUR')
    );
    assert.equal(walletMid.trialBalanceDeltaMinor, 0);

    // Path 2: M1 released (30%), M2 disputed -> Arbiter REFUND returns only remaining 70%
    let txB = makeMilestoneEscrow({ amount: 500000, currency: 'XAF' });
    txB = transitionEscrow(txB, 'FUND').transaction;
    txB = transitionEscrow(txB, 'SHIP').transaction;
    txB = transitionEscrow(txB, 'RELEASE', {
      pin: txB.milestones[0].deliveryPin,
    }).transaction;
    txB = transitionEscrow(txB, 'DISPUTE', {
      reason: 'Project cancelled prior to Milestone 2 delivery',
    }).transaction;

    const refunded = transitionEscrow(txB, 'REFUND', {
      reason: 'Arbiter partial refund of unreleased milestones',
    });
    assert.equal(refunded.ok, true);
    txB = refunded.transaction;
    assert.equal(txB.status, 'REFUNDED');
    assert.equal(txB.milestones[0].status, 'RELEASED');
    assert.equal(txB.milestones[1].status, 'REFUNDED');
    assert.equal(txB.milestones[2].status, 'REFUNDED');

    const tbRefund = computeTrialBalance(txB.ledgerEntries ?? [], 'XAF');
    assert.equal(tbRefund.isBalanced, true);
    assert.equal(tbRefund.deltaMinor, 0);
    assert.equal(tbRefund.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
    assert.equal(tbRefund.accounts.REFUND_CLEARING.normalBalanceMinor, 350000); // 70% of 500,000
    assert.equal(tbRefund.accounts.SELLER_AVAILABLE.normalBalanceMinor, txB.milestones[0].netMinor);

    // Derived canonical ledger entries match stored ledger entries in trial balance
    const derived = deriveCanonicalLedgerEntries({ ...txB, ledgerEntries: undefined });
    const tbDerived = computeTrialBalance(derived, 'XAF');
    assert.equal(
      tbDerived.accounts.REFUND_CLEARING.normalBalanceMinor,
      tbRefund.accounts.REFUND_CLEARING.normalBalanceMinor
    );
    assert.equal(
      tbDerived.accounts.ESCROW_VAULT.normalBalanceMinor,
      0
    );
  });

  it('wires milestone validation and milestoneId payload forwarding in app/api/escrow/route.ts', () => {
    const routeSource = readFileSync(
      join(__dirname, '..', 'app', 'api', 'escrow', 'route.ts'),
      'utf8'
    );
    assert.match(routeSource, /validateMilestoneInputs/);
    assert.match(routeSource, /milestoneId/);
    assert.match(routeSource, /escrowMode/);
  });
});
