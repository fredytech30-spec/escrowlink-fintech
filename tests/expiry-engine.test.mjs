import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { verifyAuditChain } from '../lib/crypto.ts';
import {
  DEFAULT_SLA_HOURS,
  computeSellerWallet,
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';
import {
  SLA_WATCHDOG_ACTOR,
  evaluateExpiredEscrows,
  evaluateTransactionSla,
  isSlaRefundEligible,
  simulateSlaTimeAdvance,
} from '../lib/expiry-engine.ts';
import { computeTrialBalance } from '../lib/ledger.ts';

function makeEscrow(overrides = {}) {
  return createEscrowTransaction({
    title: 'SLA Watchdog Test Contract',
    category: 'B2B Cross-Border Logistics',
    buyerName: 'Cameroon Importers SARL',
    sellerName: 'Douala Export Group',
    amount: 500000,
    currency: 'XAF',
    paymentRail: 'mtn_momo',
    ...overrides,
  });
}

describe('EscrowLink 72h SLA Expiry Engine (lib/expiry-engine.ts & lib/escrow-engine.ts)', () => {
  it('initializes 72h SLA deadline on FUND and transitions ACTIVE -> WARNING -> EXPIRED accurately', () => {
    const t0 = '2026-06-01T10:00:00.000Z';
    const created = makeEscrow();
    assert.equal(created.slaHours, DEFAULT_SLA_HOURS);

    const beforeFundEval = evaluateTransactionSla(created, t0);
    assert.equal(beforeFundEval.state, 'NOT_STARTED');
    assert.equal(beforeFundEval.isEligible, false);
    assert.equal(beforeFundEval.isExpired, false);

    const funded = transitionEscrow(created, 'FUND', { timestamp: t0 });
    assert.equal(funded.ok, true);
    assert.equal(funded.transaction.fundedAt, t0);
    assert.equal(funded.transaction.expiresAt, '2026-06-04T10:00:00.000Z');
    assert.equal(isSlaRefundEligible(funded.transaction), true);

    // 24h after funding -> ACTIVE (48h remaining)
    const at24h = evaluateTransactionSla(
      funded.transaction,
      '2026-06-02T10:00:00.000Z'
    );
    assert.equal(at24h.state, 'ACTIVE');
    assert.equal(at24h.isExpired, false);
    assert.equal(at24h.remainingMs, 48 * 3600 * 1000);

    // 65h after funding -> WARNING (7h remaining < 12h)
    const at65h = evaluateTransactionSla(
      funded.transaction,
      '2026-06-04T03:00:00.000Z'
    );
    assert.equal(at65h.state, 'WARNING');
    assert.equal(at65h.isExpired, false);

    // Exactly 72h after funding -> EXPIRED
    const at72h = evaluateTransactionSla(
      funded.transaction,
      '2026-06-04T10:00:00.000Z'
    );
    assert.equal(at72h.state, 'EXPIRED');
    assert.equal(at72h.isExpired, true);
  });

  it('auto-refunds expired FUNDED contracts atomically with TrialBalance Δ = 0 and SHA-256 audit event', () => {
    const t0 = '2026-06-01T08:00:00.000Z';
    const fundedXaf = transitionEscrow(
      makeEscrow({ amount: 400000, currency: 'XAF' }),
      'FUND',
      { timestamp: t0 }
    ).transaction;

    const fundedEur = transitionEscrow(
      makeEscrow({ amount: 1250.5, currency: 'EUR', paymentRail: 'card_stripe' }),
      'FUND',
      { timestamp: t0 }
    ).transaction;

    // Fresh contract funded at t0 + 48h should NOT expire at t0 + 73h
    const stillActive = transitionEscrow(
      makeEscrow({ amount: 900, currency: 'USD', paymentRail: 'card_stripe' }),
      'FUND',
      { timestamp: '2026-06-03T08:00:00.000Z' }
    ).transaction;

    const evalAt73h = evaluateExpiredEscrows(
      [fundedXaf, fundedEur, stillActive],
      '2026-06-04T09:00:00.000Z'
    );

    assert.equal(evalAt73h.expiredCount, 2);
    assert.deepEqual(evalAt73h.expiredIds, [fundedXaf.id, fundedEur.id]);
    assert.equal(evalAt73h.errors.length, 0);
    assert.equal(evalAt73h.refundedMinorByCurrency.XAF, 400000);
    assert.equal(evalAt73h.refundedMinorByCurrency.EUR, 125050);
    assert.equal(evalAt73h.refundedMinorByCurrency.USD, 0);

    for (const expiredTx of evalAt73h.expiredTransactions) {
      assert.equal(expiredTx.status, 'REFUNDED');
      assert.equal(expiredTx.expiredAutoRefundedAt, '2026-06-04T09:00:00.000Z');
      const lastEvent = expiredTx.events[expiredTx.events.length - 1];
      assert.equal(lastEvent.action, 'SLA_EXPIRED_AUTO_REFUND');
      assert.equal(lastEvent.actor, SLA_WATCHDOG_ACTOR);
      assert.equal(verifyAuditChain(expiredTx.id, expiredTx.events).valid, true);

      const tb = computeTrialBalance(
        expiredTx.ledgerEntries ?? [],
        expiredTx.currency
      );
      assert.equal(tb.isBalanced, true);
      assert.equal(tb.deltaMinor, 0);
      assert.equal(tb.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
    }

    // Active contract remains FUNDED
    const thirdTx = evalAt73h.transactions[2];
    assert.equal(thirdTx.status, 'FUNDED');
  });

  it('never auto-refunds CREATED, SHIPPED, DISPUTED, or RELEASED contracts past 72h', () => {
    const t0 = '2026-06-01T00:00:00.000Z';
    const created = makeEscrow();
    const shipped = transitionEscrow(
      transitionEscrow(makeEscrow(), 'FUND', { timestamp: t0 }).transaction,
      'SHIP',
      { timestamp: '2026-06-01T02:00:00.000Z' }
    ).transaction;
    const disputed = transitionEscrow(
      transitionEscrow(makeEscrow(), 'FUND', { timestamp: t0 }).transaction,
      'DISPUTE',
      { reason: 'Awaiting inspection photos', timestamp: '2026-06-01T03:00:00.000Z' }
    ).transaction;
    const shippedAndReleased = (() => {
      const f = transitionEscrow(makeEscrow(), 'FUND', { timestamp: t0 }).transaction;
      const s = transitionEscrow(f, 'SHIP', { timestamp: '2026-06-01T02:00:00.000Z' }).transaction;
      return transitionEscrow(s, 'RELEASE', {
        pin: s.deliveryPin,
        timestamp: '2026-06-01T04:00:00.000Z',
      }).transaction;
    })();

    const result = evaluateExpiredEscrows(
      [created, shipped, disputed, shippedAndReleased],
      '2026-06-15T00:00:00.000Z'
    );

    assert.equal(result.expiredCount, 0);
    assert.equal(result.transactions[0].status, 'CREATED');
    assert.equal(result.transactions[1].status, 'SHIPPED');
    assert.equal(result.transactions[2].status, 'DISPUTED');
    assert.equal(result.transactions[3].status, 'RELEASED');
  });

  it('auto-refunds only the remaining vault balance on expired PARTIALLY_RELEASED milestone contracts', () => {
    const t0 = '2026-06-01T10:00:00.000Z';
    const staged = makeEscrow({
      amount: 1000,
      currency: 'EUR',
      paymentRail: 'card_stripe',
      escrowMode: 'MILESTONE',
      milestones: [
        { title: 'Phase 1', percentage: 30 },
        { title: 'Phase 2', percentage: 40 },
        { title: 'Phase 3', percentage: 30 },
      ],
    });

    const funded = transitionEscrow(staged, 'FUND', { timestamp: t0 }).transaction;
    const ms1 = funded.milestones[0];
    const shipped1 = transitionEscrow(funded, 'SHIP', {
      milestoneId: ms1.id,
      timestamp: '2026-06-01T12:00:00.000Z',
    }).transaction;
    const released1 = transitionEscrow(shipped1, 'RELEASE', {
      milestoneId: ms1.id,
      pin: ms1.deliveryPin,
      timestamp: '2026-06-01T14:00:00.000Z',
    }).transaction;

    assert.equal(released1.status, 'PARTIALLY_RELEASED');
    assert.equal(isSlaRefundEligible(released1), true);

    // Advance +72h from t0 + 4h (2026-06-04T15:00:00.000Z) -> expires Milestone 2 & 3
    const sim = simulateSlaTimeAdvance([released1], {
      hours: 72,
      baseNow: '2026-06-01T15:00:00.000Z',
    });

    assert.equal(sim.expiredCount, 1);
    assert.equal(sim.refundedMinorByCurrency.EUR, 70000); // 70% of 1000 EUR

    const refundedTx = sim.transactions[0];
    assert.equal(refundedTx.status, 'REFUNDED');
    assert.equal(refundedTx.milestones?.[0].status, 'RELEASED');
    assert.equal(refundedTx.milestones?.[1].status, 'REFUNDED');
    assert.equal(refundedTx.milestones?.[2].status, 'REFUNDED');
    assert.equal(verifyAuditChain(refundedTx.id, refundedTx.events).valid, true);

    const tb = computeTrialBalance(refundedTx.ledgerEntries ?? [], 'EUR');
    assert.equal(tb.isBalanced, true);
    assert.equal(tb.deltaMinor, 0);
    assert.equal(tb.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
    assert.equal(tb.accounts.SELLER_AVAILABLE.normalBalanceMinor, ms1.netMinor);
    assert.equal(tb.accounts.PLATFORM_FEES.normalBalanceMinor, ms1.feeMinor);
    assert.equal(tb.accounts.REFUND_CLEARING.normalBalanceMinor, 70000);

    const wallet = computeSellerWallet([refundedTx], 'EUR');
    assert.equal(wallet.availableMinor, ms1.netMinor);
    assert.equal(wallet.pendingEscrowMinor, 0);
    assert.equal(wallet.refundedMinor, 70000);
    assert.equal(wallet.trialBalanceDeltaMinor, 0);
  });

  it('supports targetTransactionId scoping in simulateSlaTimeAdvance and wires API route evaluate_expiry', () => {
    const t0 = '2026-06-01T12:00:00.000Z';
    const txA = transitionEscrow(makeEscrow({ title: 'Contract A' }), 'FUND', {
      timestamp: t0,
    }).transaction;
    const txB = transitionEscrow(makeEscrow({ title: 'Contract B' }), 'FUND', {
      timestamp: t0,
    }).transaction;

    const scoped = simulateSlaTimeAdvance([txA, txB], {
      hours: 72,
      baseNow: '2026-06-01T12:05:00.000Z',
      targetTransactionId: txA.id,
    });

    assert.equal(scoped.expiredCount, 1);
    assert.deepEqual(scoped.expiredIds, [txA.id]);
    assert.equal(scoped.transactions[0].status, 'REFUNDED');
    assert.equal(scoped.transactions[1].status, 'FUNDED');

    const routeSource = readFileSync(
      resolve(process.cwd(), 'app/api/escrow/route.ts'),
      'utf8'
    );
    assert.match(routeSource, /evaluate_expiry/);
    assert.match(routeSource, /simulateSlaTimeAdvance/);
    assert.match(routeSource, /evaluateExpiredEscrows/);
  });
});
