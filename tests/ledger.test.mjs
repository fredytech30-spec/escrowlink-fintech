import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCOUNT_CODES,
  CHART_OF_ACCOUNTS,
  LedgerInvariantError,
  computeFeeSplitMinor,
  computeTrialBalance,
  createJournalEntry,
  deriveCanonicalLedgerEntries,
  formatMinorMoney,
  fromMinorUnits,
  getTransactionLedgerEntries,
  postFundingEntry,
  postPayoutEntry,
  postRefundEntry,
  postReleaseEntry,
  postSplitSettlementEntry,
  resolveTransactionAmountsMinor,
  toMinorUnits,
  verifyJournalEntry,
} from '../lib/ledger.ts';

describe('Double-Entry Ledger Engine (lib/ledger.ts)', () => {
  it('converts major units to integer minor units and formats without float drift', () => {
    assert.equal(toMinorUnits(850000, 'XAF'), 850000);
    assert.equal(toMinorUnits(1800.5, 'EUR'), 180050);
    assert.equal(toMinorUnits(19.99, 'USD'), 1999);
    assert.equal(fromMinorUnits(180050, 'EUR'), 1800.5);
    assert.equal(formatMinorMoney(850000, 'XAF'), '850 000 XAF');
    assert.equal(formatMinorMoney(180050, 'EUR'), '€1,800.50');
    assert.equal(formatMinorMoney(-1999, 'USD'), '-$19.99');
  });

  it('computes fee splits using exact integer arithmetic with zero remainder loss', () => {
    const xafSplit = computeFeeSplitMinor(850000);
    assert.deepEqual(xafSplit, {
      grossMinor: 850000,
      feeMinor: 21250,
      netMinor: 828750,
    });
    assert.equal(xafSplit.feeMinor + xafSplit.netMinor, xafSplit.grossMinor);

    // Odd minor unit amount (e.g. $10.01 = 1001 cents at 2.5% = 25.025 -> 25 cents)
    const oddSplit = computeFeeSplitMinor(1001);
    assert.equal(oddSplit.feeMinor, 25);
    assert.equal(oddSplit.netMinor, 976);
    assert.equal(oddSplit.feeMinor + oddSplit.netMinor, 1001);
  });

  it('enforces Chart of Accounts and rejects unbalanced or non-integer entries', () => {
    assert.equal(ACCOUNT_CODES.length, 6);
    for (const code of ACCOUNT_CODES) {
      assert.ok(CHART_OF_ACCOUNTS[code]);
    }

    assert.throws(
      () =>
        createJournalEntry({
          transactionId: 'tx_1',
          reference: 'ESC-2026-0001',
          entryType: 'ESCROW_FUNDING',
          currency: 'EUR',
          description: 'Unbalanced entry',
          postings: [
            { account: 'BUYER_CLEARING', direction: 'DEBIT', amountMinor: 1000 },
            { account: 'ESCROW_VAULT', direction: 'CREDIT', amountMinor: 999 },
          ],
        }),
      LedgerInvariantError
    );

    assert.throws(
      () =>
        createJournalEntry({
          transactionId: 'tx_2',
          reference: 'ESC-2026-0002',
          entryType: 'ESCROW_FUNDING',
          currency: 'EUR',
          description: 'Float amount rejected',
          postings: [
            { account: 'BUYER_CLEARING', direction: 'DEBIT', amountMinor: 10.5 },
            { account: 'ESCROW_VAULT', direction: 'CREDIT', amountMinor: 10.5 },
          ],
        }),
      LedgerInvariantError
    );

    assert.throws(
      () =>
        createJournalEntry({
          transactionId: 'tx_3',
          reference: 'ESC-2026-0003',
          entryType: 'ESCROW_FUNDING',
          currency: 'EUR',
          description: 'Single posting rejected',
          postings: [
            { account: 'BUYER_CLEARING', direction: 'DEBIT', amountMinor: 1000 },
          ],
        }),
      LedgerInvariantError
    );
  });

  it('maintains TrialBalance delta === 0 across full funding -> release -> payout lifecycle', () => {
    const ctx = {
      transactionId: 'esc_101',
      reference: 'ESC-2026-1001',
      currency: 'EUR',
      timestamp: '2026-12-22T10:00:00.000Z',
    };
    const grossMinor = toMinorUnits(1800, 'EUR'); // 180000 cents
    const { feeMinor, netMinor } = computeFeeSplitMinor(grossMinor); // 4500, 175500

    const funding = postFundingEntry(ctx, grossMinor, 'card_stripe');
    const tbAfterFund = computeTrialBalance([funding], 'EUR');
    assert.equal(tbAfterFund.isBalanced, true);
    assert.equal(tbAfterFund.deltaMinor, 0);
    assert.equal(tbAfterFund.accounts.BUYER_CLEARING.normalBalanceMinor, 180000);
    assert.equal(tbAfterFund.accounts.ESCROW_VAULT.normalBalanceMinor, 180000);

    const release = postReleaseEntry(ctx, grossMinor, netMinor, feeMinor);
    const tbAfterRelease = computeTrialBalance([funding, release], 'EUR');
    assert.equal(tbAfterRelease.isBalanced, true);
    assert.equal(tbAfterRelease.deltaMinor, 0);
    assert.equal(tbAfterRelease.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
    assert.equal(tbAfterRelease.accounts.SELLER_AVAILABLE.normalBalanceMinor, 175500);
    assert.equal(tbAfterRelease.accounts.PLATFORM_FEES.normalBalanceMinor, 4500);

    const payout = postPayoutEntry(ctx, netMinor, 'SEPA Instant');
    const tbAfterPayout = computeTrialBalance([funding, release, payout], 'EUR');
    assert.equal(tbAfterPayout.isBalanced, true);
    assert.equal(tbAfterPayout.deltaMinor, 0);
    assert.equal(tbAfterPayout.entryCount, 3);
    assert.equal(tbAfterPayout.accounts.SELLER_AVAILABLE.normalBalanceMinor, 0);
    assert.equal(tbAfterPayout.accounts.PAYOUT_SETTLEMENT.normalBalanceMinor, 175500);
    assert.equal(
      tbAfterPayout.accounts.BUYER_CLEARING.normalBalanceMinor,
      tbAfterPayout.accounts.PAYOUT_SETTLEMENT.normalBalanceMinor +
        tbAfterPayout.accounts.PLATFORM_FEES.normalBalanceMinor
    );
  });

  it('handles full refund and arbiter split settlement with zero vault residue', () => {
    const refundCtx = {
      transactionId: 'esc_102',
      reference: 'ESC-2026-1002',
      currency: 'XAF',
      timestamp: '2026-12-22T10:05:00.000Z',
    };
    const xafGross = 500000;
    const f1 = postFundingEntry(refundCtx, xafGross, 'mtn_momo');
    const r1 = postRefundEntry(refundCtx, xafGross, 'SLA 72h expired');
    const tbRefund = computeTrialBalance([f1, r1], 'XAF');
    assert.equal(tbRefund.isBalanced, true);
    assert.equal(tbRefund.deltaMinor, 0);
    assert.equal(tbRefund.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
    assert.equal(tbRefund.accounts.REFUND_CLEARING.normalBalanceMinor, 500000);

    const splitCtx = {
      transactionId: 'esc_103',
      reference: 'ESC-2026-1003',
      currency: 'USD',
      timestamp: '2026-12-22T10:10:00.000Z',
    };
    const usdGross = 320000; // $3,200.00
    const f2 = postFundingEntry(splitCtx, usdGross, 'card_stripe');
    const split = postSplitSettlementEntry(splitCtx, {
      grossMinor: usdGross,
      sellerNetMinor: 187200,
      feeMinor: 4800,
      buyerRefundMinor: 128000,
    });
    const tbSplit = computeTrialBalance([f2, split], 'USD');
    assert.equal(tbSplit.isBalanced, true);
    assert.equal(tbSplit.deltaMinor, 0);
    assert.equal(tbSplit.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
    assert.equal(tbSplit.accounts.SELLER_AVAILABLE.normalBalanceMinor, 187200);
    assert.equal(tbSplit.accounts.PLATFORM_FEES.normalBalanceMinor, 4800);
    assert.equal(tbSplit.accounts.REFUND_CLEARING.normalBalanceMinor, 128000);
  });

  it('detects tampered journal entries during TrialBalance computation', () => {
    const entry = postFundingEntry(
      {
        transactionId: 'esc_104',
        reference: 'ESC-2026-1004',
        currency: 'XAF',
      },
      100000
    );
    const tampered = {
      ...entry,
      postings: [
        entry.postings[0],
        { ...entry.postings[1], amountMinor: 99999 },
      ],
    };
    const check = verifyJournalEntry(tampered);
    assert.equal(check.ok, false);
    assert.equal(check.deltaMinor, 1);
    assert.throws(() => computeTrialBalance([tampered], 'XAF'), LedgerInvariantError);
  });

  it('resolves minor-unit amounts and derives/validates canonical transaction ledger entries', () => {
    const resolved = resolveTransactionAmountsMinor({
      amount: 10.01,
      feeAmount: 0.25,
      netSellerAmount: 9.76,
      currency: 'EUR',
    });
    assert.deepEqual(resolved, {
      grossMinor: 1001,
      feeMinor: 25,
      netMinor: 976,
    });

    // Inconsistent float fields fall back to exact computeFeeSplitMinor
    const recomputed = resolveTransactionAmountsMinor({
      amount: 10.01,
      feeAmount: 0.30,
      netSellerAmount: 9.70,
      currency: 'EUR',
    });
    assert.deepEqual(recomputed, {
      grossMinor: 1001,
      feeMinor: 25,
      netMinor: 976,
    });

    const legacyReleased = {
      id: 'esc_legacy_1',
      reference: 'ESC-2026-8888',
      title: 'Legacy Snapshot',
      category: 'Services',
      buyerName: 'Buyer A',
      sellerName: 'Seller B',
      amount: 100,
      feeAmount: 2.5,
      netSellerAmount: 97.5,
      currency: 'USD',
      paymentRail: 'card_stripe',
      status: 'RELEASED',
      deliveryPin: '123456',
      createdAt: '2026-12-23T08:00:00.000Z',
      events: [],
    };
    const derived = deriveCanonicalLedgerEntries(legacyReleased);
    assert.equal(derived.length, 2);
    assert.equal(derived[0].entryType, 'ESCROW_FUNDING');
    assert.equal(derived[1].entryType, 'ESCROW_RELEASE');

    const tb = computeTrialBalance(getTransactionLedgerEntries(legacyReleased), 'USD');
    assert.equal(tb.isBalanced, true);
    assert.equal(tb.deltaMinor, 0);
    assert.equal(tb.accounts.ESCROW_VAULT.normalBalanceMinor, 0);
    assert.equal(tb.accounts.SELLER_AVAILABLE.normalBalanceMinor, 9750);
    assert.equal(tb.accounts.PLATFORM_FEES.normalBalanceMinor, 250);

    // Rejects stored ledger entries whose currency mismatches the transaction
    assert.throws(
      () =>
        getTransactionLedgerEntries({
          ...legacyReleased,
          ledgerEntries: [
            postFundingEntry(
              {
                transactionId: 'esc_legacy_1',
                reference: 'ESC-2026-8888',
                currency: 'EUR',
              },
              10000
            ),
          ],
        }),
      LedgerInvariantError
    );
  });
});
