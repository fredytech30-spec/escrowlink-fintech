import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { verifyAuditChain } from '../lib/crypto.ts';
import {
  SAMPLE_TRANSACTIONS,
  computeSellerWallet,
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';
import {
  IDEMPOTENCY_HEADER,
  MAX_PIN_ATTEMPTS,
  createIdempotencyStore,
  createPinAttemptGuard,
  executeIdempotentOperation,
} from '../lib/idempotency.ts';
import {
  computeFeeSplitMinor,
  computeTrialBalance,
  postFundingEntry,
  postPayoutEntry,
  postRefundEntry,
  postReleaseEntry,
  postSplitSettlementEntry,
  toMinorUnits,
} from '../lib/ledger.ts';

function makeEscrow(overrides = {}) {
  return createEscrowTransaction({
    title: 'EscrowLink QA Contract',
    category: 'B2B Cross-Border',
    buyerName: 'Alpha Buyer SARL',
    sellerName: 'Beta Seller SAS',
    amount: 500000,
    currency: 'XAF',
    paymentRail: 'mtn_momo',
    ...overrides,
  });
}

describe('EscrowLink Principal QA Suite — Fund Conservation, FSM, PIN Lockout & Idempotence', () => {
  it('proves strict fund conservation (TrialBalance delta === 0) across XAF, EUR, and USD lifecycles', () => {
    const scenarios = [
      { currency: 'XAF', amount: 850000, rail: 'mtn_momo', outcome: 'RELEASE' },
      { currency: 'EUR', amount: 1800.75, rail: 'card_stripe', outcome: 'RELEASE' },
      { currency: 'USD', amount: 3200.33, rail: 'card_stripe', outcome: 'REFUND' },
      { currency: 'EUR', amount: 1000.01, rail: 'card_stripe', outcome: 'SPLIT' },
    ];

    const entriesByCurrency = { XAF: [], EUR: [], USD: [] };

    for (const sc of scenarios) {
      const tx = makeEscrow({
        amount: sc.amount,
        currency: sc.currency,
        paymentRail: sc.rail,
      });

      const grossMinor = toMinorUnits(tx.amount, sc.currency);
      const { feeMinor, netMinor } = computeFeeSplitMinor(grossMinor);
      assert.equal(feeMinor + netMinor, grossMinor);

      const ctx = {
        transactionId: tx.id,
        reference: tx.reference,
        currency: sc.currency,
        timestamp: tx.createdAt,
      };

      const funding = postFundingEntry(ctx, grossMinor, sc.rail);
      entriesByCurrency[sc.currency].push(funding);

      if (sc.outcome === 'RELEASE') {
        const release = postReleaseEntry(ctx, grossMinor, netMinor, feeMinor);
        const payout = postPayoutEntry(ctx, netMinor, sc.rail);
        entriesByCurrency[sc.currency].push(release, payout);
      } else if (sc.outcome === 'REFUND') {
        const refund = postRefundEntry(ctx, grossMinor, 'Arbiter buyer refund');
        entriesByCurrency[sc.currency].push(refund);
      } else if (sc.outcome === 'SPLIT') {
        // 60% seller gross (minus 2.5% fee on seller share), 40% buyer refund
        const sellerShareGross = Math.round(grossMinor * 0.6);
        const buyerRefundMinor = grossMinor - sellerShareGross;
        const sellerSplit = computeFeeSplitMinor(sellerShareGross);
        const split = postSplitSettlementEntry(ctx, {
          grossMinor,
          sellerNetMinor: sellerSplit.netMinor,
          feeMinor: sellerSplit.feeMinor,
          buyerRefundMinor,
        });
        entriesByCurrency[sc.currency].push(split);
      }
    }

    for (const currency of ['XAF', 'EUR', 'USD']) {
      const tb = computeTrialBalance(entriesByCurrency[currency], currency);
      assert.equal(tb.isBalanced, true, `${currency} TrialBalance must be balanced`);
      assert.equal(tb.deltaMinor, 0, `${currency} TrialBalance delta must be 0`);
      assert.equal(
        tb.accounts.ESCROW_VAULT.normalBalanceMinor,
        0,
        `${currency} ESCROW_VAULT must have zero residue after terminal settlement`
      );
      assert.equal(
        tb.accounts.BUYER_CLEARING.normalBalanceMinor,
        tb.accounts.SELLER_AVAILABLE.normalBalanceMinor +
          tb.accounts.PAYOUT_SETTLEMENT.normalBalanceMinor +
          tb.accounts.PLATFORM_FEES.normalBalanceMinor +
          tb.accounts.REFUND_CLEARING.normalBalanceMinor,
        `${currency} funds conservation invariant violated`
      );
    }
  });

  it('enforces the complete Escrow FSM matrix and rejects all illegal transitions', () => {
    const created = makeEscrow();
    assert.equal(created.status, 'CREATED');

    // Illegal transitions from CREATED
    for (const badAction of ['SHIP', 'RELEASE', 'DISPUTE', 'REFUND', 'RESOLVE_SELLER']) {
      const res = transitionEscrow(created, badAction, {
        pin: created.deliveryPin,
        reason: 'Valid length dispute reason',
      });
      assert.equal(res.ok, false, `CREATED -> ${badAction} must be rejected`);
      assert.equal(res.code, 'INVALID_TRANSITION');
      assert.equal(res.transaction.status, 'CREATED');
    }

    // CREATED -> FUNDED
    const funded = transitionEscrow(created, 'FUND');
    assert.equal(funded.ok, true);
    assert.equal(funded.transaction.status, 'FUNDED');

    // State idempotency guard: FUND on FUNDED -> ALREADY_IN_STATE
    const doubleFund = transitionEscrow(funded.transaction, 'FUND');
    assert.equal(doubleFund.ok, false);
    assert.equal(doubleFund.code, 'ALREADY_IN_STATE');

    // Illegal transitions from FUNDED
    for (const badAction of ['RELEASE', 'RESOLVE_SELLER']) {
      const res = transitionEscrow(funded.transaction, badAction, {
        pin: created.deliveryPin,
      });
      assert.equal(res.ok, false, `FUNDED -> ${badAction} must be rejected`);
      assert.equal(res.code, 'INVALID_TRANSITION');
    }

    // FUNDED -> SHIPPED
    const shipped = transitionEscrow(funded.transaction, 'SHIP');
    assert.equal(shipped.ok, true);
    assert.equal(shipped.transaction.status, 'SHIPPED');

    // SHIP on SHIPPED -> ALREADY_IN_STATE
    const doubleShip = transitionEscrow(shipped.transaction, 'SHIP');
    assert.equal(doubleShip.ok, false);
    assert.equal(doubleShip.code, 'ALREADY_IN_STATE');

    // Illegal transitions from SHIPPED
    for (const badAction of ['FUND', 'REFUND', 'RESOLVE_SELLER']) {
      const res = transitionEscrow(shipped.transaction, badAction);
      assert.equal(res.ok, false, `SHIPPED -> ${badAction} must be rejected`);
      assert.equal(res.code, 'INVALID_TRANSITION');
    }

    // DISPUTE requires reason >= 4 chars
    const shortDispute = transitionEscrow(shipped.transaction, 'DISPUTE', {
      reason: 'no',
    });
    assert.equal(shortDispute.ok, false);
    assert.equal(shortDispute.code, 'DISPUTE_REASON_REQUIRED');

    // SHIPPED -> RELEASED with valid PIN
    const released = transitionEscrow(shipped.transaction, 'RELEASE', {
      pin: created.deliveryPin,
    });
    assert.equal(released.ok, true);
    assert.equal(released.transaction.status, 'RELEASED');
    assert.equal(
      verifyAuditChain(released.transaction.id, released.transaction.events).valid,
      true
    );

    // Terminal state RELEASED rejects all further transitions
    for (const action of ['FUND', 'SHIP', 'RELEASE', 'DISPUTE', 'REFUND', 'RESOLVE_SELLER']) {
      const res = transitionEscrow(released.transaction, action, {
        pin: created.deliveryPin,
        reason: 'Attempted mutation after settlement',
      });
      assert.equal(res.ok, false, `RELEASED -> ${action} must be rejected`);
      assert.equal(res.transaction.status, 'RELEASED');
    }

    // Dispute -> Arbiter RESOLVE_SELLER path + Wallet aggregation
    const txDisputeSeller = makeEscrow({ amount: 2000, currency: 'EUR' });
    const d1 = transitionEscrow(txDisputeSeller, 'FUND');
    const d2 = transitionEscrow(d1.transaction, 'DISPUTE', {
      reason: 'Deliverable revision requested by buyer.',
    });
    assert.equal(d2.ok, true);
    assert.equal(d2.transaction.status, 'DISPUTED');

    const resolvedSeller = transitionEscrow(d2.transaction, 'RESOLVE_SELLER');
    assert.equal(resolvedSeller.ok, true);
    assert.equal(resolvedSeller.transaction.status, 'RELEASED');
    assert.equal(
      verifyAuditChain(
        resolvedSeller.transaction.id,
        resolvedSeller.transaction.events
      ).valid,
      true
    );

    // Wallet summary reflects released & pending balances accurately
    const walletEur = computeSellerWallet(
      [...SAMPLE_TRANSACTIONS, resolvedSeller.transaction],
      'EUR'
    );
    assert.equal(walletEur.availableBalance, 1950);
    assert.equal(walletEur.totalReleased, 1950);
    assert.equal(walletEur.pendingEscrowBalance, 1755);
  });

  it('enforces 5-attempt PIN lockout and idempotent retry protection without burning extra attempts', async () => {
    const store = createIdempotencyStore();
    const pinGuard = createPinAttemptGuard();

    const created = makeEscrow({ amount: 400000, currency: 'XAF' });
    const funded = transitionEscrow(created, 'FUND');
    const shipped = transitionEscrow(funded.transaction, 'SHIP');
    let tx = shipped.transaction;
    const wrongPin = tx.deliveryPin === '000000' ? '111111' : '000000';

    // Network retry with the SAME Idempotency-Key must replay 200 and NOT burn a second PIN attempt
    const retryPayload = {
      operation: 'transition',
      action: 'RELEASE',
      transactionId: tx.id,
      pin: wrongPin,
    };

    const attempt1 = await executeIdempotentOperation({
      store,
      idempotencyKey: 'release-attempt-1',
      fingerprintPayload: retryPayload,
      run: () => {
        const hydrated = pinGuard.hydrateTransaction(tx);
        const res = transitionEscrow(hydrated, 'RELEASE', { pin: wrongPin });
        pinGuard.syncFromTransaction(res.transaction);
        tx = res.transaction;
        return { status: res.ok ? 200 : 400, body: res };
      },
    });
    assert.equal(attempt1.status, 400);
    assert.equal(attempt1.body.code, 'PIN_INVALID');
    assert.equal(tx.pinAttempts, 1);

    const attempt1Replay = await executeIdempotentOperation({
      store,
      idempotencyKey: 'release-attempt-1',
      fingerprintPayload: {
        pin: wrongPin,
        transactionId: tx.id,
        action: 'RELEASE',
        operation: 'transition',
      },
      run: () => {
        throw new Error('Replay must not re-execute handler');
      },
    });
    assert.equal(attempt1Replay.status, 200);
    assert.equal(attempt1Replay.replayed, true);
    assert.equal(attempt1Replay.headers[IDEMPOTENCY_HEADER], 'release-attempt-1');
    assert.equal(attempt1Replay.headers['X-Idempotency-Replayed'], 'true');
    assert.equal(tx.pinAttempts, 1, 'Idempotent retry must not burn an extra PIN attempt');

    // Reusing the same Idempotency-Key with a DIFFERENT PIN must return 409 Conflict
    const conflict = await executeIdempotentOperation({
      store,
      idempotencyKey: 'release-attempt-1',
      fingerprintPayload: { ...retryPayload, pin: '222222' },
      run: () => {
        throw new Error('Conflicting payload must not execute handler');
      },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal(tx.pinAttempts, 1);

    // Exhaust remaining 4 distinct wrong-PIN attempts -> triggers PIN_LOCKED (423)
    for (let i = 2; i <= MAX_PIN_ATTEMPTS; i += 1) {
      const outcome = await executeIdempotentOperation({
        store,
        idempotencyKey: `release-attempt-${i}`,
        fingerprintPayload: { ...retryPayload, attempt: i },
        run: () => {
          const hydrated = pinGuard.hydrateTransaction(tx);
          const res = transitionEscrow(hydrated, 'RELEASE', { pin: wrongPin });
          pinGuard.syncFromTransaction(res.transaction);
          tx = res.transaction;
          return {
            status: res.ok ? 200 : res.code === 'PIN_LOCKED' ? 423 : 400,
            body: res,
          };
        },
      });
      if (i < MAX_PIN_ATTEMPTS) {
        assert.equal(outcome.status, 400);
        assert.equal(outcome.body.code, 'PIN_INVALID');
      } else {
        assert.equal(outcome.status, 423);
        assert.equal(outcome.body.code, 'PIN_LOCKED');
      }
    }

    assert.equal(tx.pinLocked, true);
    assert.equal(tx.pinAttempts, MAX_PIN_ATTEMPTS);
    assert.equal(verifyAuditChain(tx.id, tx.events).valid, true);

    // Valid PIN is blocked after PIN_LOCKED
    const blockedValidPin = transitionEscrow(tx, 'RELEASE', {
      pin: tx.deliveryPin,
    });
    assert.equal(blockedValidPin.ok, false);
    assert.equal(blockedValidPin.code, 'PIN_LOCKED');
  });

  it('posts double-entry ledger entries automatically on transitionEscrow and prevents float drift in computeSellerWallet', () => {
    // 1. Sample transactions ship with valid balanced ledger entries
    for (const sample of SAMPLE_TRANSACTIONS) {
      assert.ok(Array.isArray(sample.ledgerEntries) && sample.ledgerEntries.length === 1);
      const tb = computeTrialBalance(sample.ledgerEntries, sample.currency);
      assert.equal(tb.isBalanced, true);
      assert.equal(tb.deltaMinor, 0);
    }

    // 2. Odd-cent contract ($10.01 USD = 1001 cents -> 25 cents fee, 976 cents net)
    const created = makeEscrow({ amount: 10.01, currency: 'USD', paymentRail: 'card_stripe' });
    assert.equal(created.feeAmount, 0.25);
    assert.equal(created.netSellerAmount, 9.76);
    assert.deepEqual(created.ledgerEntries, []);

    const funded = transitionEscrow(created, 'FUND');
    assert.equal(funded.ok, true);
    assert.equal(funded.transaction.ledgerEntries?.length, 1);
    assert.equal(funded.transaction.ledgerEntries?.[0].entryType, 'ESCROW_FUNDING');

    // Failed SHIP/RELEASE does not post any extra journal entry
    const badRelease = transitionEscrow(funded.transaction, 'RELEASE', {
      pin: created.deliveryPin,
    });
    assert.equal(badRelease.ok, false);
    assert.equal(badRelease.transaction.ledgerEntries?.length, 1);

    const shipped = transitionEscrow(funded.transaction, 'SHIP');
    assert.equal(shipped.ok, true);
    assert.equal(shipped.transaction.ledgerEntries?.length, 1);

    const wrongPinRelease = transitionEscrow(shipped.transaction, 'RELEASE', {
      pin: created.deliveryPin === '000000' ? '111111' : '000000',
    });
    assert.equal(wrongPinRelease.ok, false);
    assert.equal(wrongPinRelease.transaction.ledgerEntries?.length, 1);

    const released = transitionEscrow(wrongPinRelease.transaction, 'RELEASE', {
      pin: created.deliveryPin,
    });
    assert.equal(released.ok, true);
    assert.equal(released.transaction.ledgerEntries?.length, 2);
    assert.equal(released.transaction.ledgerEntries?.[1].entryType, 'ESCROW_RELEASE');

    const tbReleased = computeTrialBalance(released.transaction.ledgerEntries ?? [], 'USD');
    assert.equal(tbReleased.isBalanced, true);
    assert.equal(tbReleased.deltaMinor, 0);
    assert.equal(tbReleased.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
    assert.equal(tbReleased.accounts.SELLER_AVAILABLE.normalBalanceMinor, 976);
    assert.equal(tbReleased.accounts.PLATFORM_FEES.normalBalanceMinor, 25);

    // 3. Refund lifecycle posts ESCROW_REFUND and zeroes ESCROW_VAULT
    const txRefund = makeEscrow({ amount: 250.55, currency: 'EUR', paymentRail: 'card_stripe' });
    const rFunded = transitionEscrow(txRefund, 'FUND');
    const rDisputed = transitionEscrow(rFunded.transaction, 'DISPUTE', {
      reason: 'Missing components in shipment',
    });
    assert.equal(rDisputed.transaction.ledgerEntries?.length, 1);
    const rRefunded = transitionEscrow(rDisputed.transaction, 'REFUND', {
      reason: 'Arbiter full refund',
    });
    assert.equal(rRefunded.ok, true);
    assert.equal(rRefunded.transaction.ledgerEntries?.length, 2);
    assert.equal(rRefunded.transaction.ledgerEntries?.[1].entryType, 'ESCROW_REFUND');
    const tbRefund = computeTrialBalance(rRefunded.transaction.ledgerEntries ?? [], 'EUR');
    assert.equal(tbRefund.isBalanced, true);
    assert.equal(tbRefund.deltaMinor, 0);
    assert.equal(tbRefund.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
    assert.equal(tbRefund.accounts.REFUND_CLEARING.normalBalanceMinor, 25055);

    // 4. Zero floating-point drift across 100 odd-cent transactions in computeSellerWallet
    const releasedBatch = Array.from({ length: 100 }, () => released.transaction);
    const pendingContract = makeEscrow({ amount: 19.99, currency: 'USD', paymentRail: 'card_stripe' });
    const pendingFunded = transitionEscrow(pendingContract, 'FUND').transaction;

    const wallet = computeSellerWallet([...releasedBatch, pendingFunded], 'USD');
    assert.equal(wallet.availableMinor, 97600);
    assert.equal(wallet.availableBalance, 976);
    assert.equal(wallet.totalReleasedMinor, 97600);
    assert.equal(wallet.totalReleased, 976);
    assert.equal(wallet.pendingEscrowMinor, 1949); // 1999 - 50 fee
    assert.equal(wallet.pendingEscrowBalance, 19.49);
    assert.equal(wallet.vaultGrossMinor, 1999);
    assert.equal(wallet.platformFeesMinor, 2500);
    assert.equal(wallet.trialBalanceDeltaMinor, 0);
    assert.equal(wallet.ledgerBalanced, true);
  });
});
