import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SAMPLE_TRANSACTIONS,
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';
import {
  buildConsolidatedVaultSummary,
  buildFxPreviewModel,
  defaultTargetCurrencyForSource,
} from '../lib/fx-preview.ts';

describe('EscrowLink FX Preview & Consolidated Vault TVL (lib/fx-preview.ts)', () => {
  it('selects sensible default target currency per source currency', () => {
    assert.equal(defaultTargetCurrencyForSource('XAF'), 'EUR');
    assert.equal(defaultTargetCurrencyForSource('EUR'), 'XAF');
    assert.equal(defaultTargetCurrencyForSource('USD'), 'XAF');
  });

  it('builds BEAC-pegged gross and net-seller Wise-style FX preview with bank savings', () => {
    const model = buildFxPreviewModel({
      amount: 1_000,
      from: 'EUR',
      to: 'XAF',
    });

    assert.equal(model.isValid, true);
    assert.equal(model.pair, 'EUR/XAF');
    assert.equal(model.isCrossCurrency, true);
    assert.equal(model.isBeacPegged, true);
    assert.equal(model.spreadBps, 45);
    assert.ok(model.grossQuote);
    assert.ok(model.netQuote);
    assert.equal(model.grossQuote.convertedMinor, 653_005);
    // Net seller in EUR after 2.5% fee = 975.00 EUR (97,500 cents) -> 636,680 XAF after 45 bps
    assert.equal(model.netQuote.sourceMinor, 97_500);
    assert.equal(model.netQuote.convertedMinor, 636_680);
    assert.ok(model.bestBankRow);
    assert.ok(model.bestBankRow.savingsTargetMinor > 0);
    assert.ok(model.effectiveRateLabel.includes('EUR'));
    assert.ok(model.midRateLabel.includes('655.957'));
  });

  it('handles same-currency pairs with 0 bps spread and invalid/zero amounts safely', () => {
    const same = buildFxPreviewModel({
      amount: 250_000,
      from: 'XAF',
      to: 'XAF',
    });
    assert.equal(same.isValid, true);
    assert.equal(same.isCrossCurrency, false);
    assert.equal(same.isBeacPegged, false);
    assert.equal(same.spreadBps, 0);
    assert.equal(same.bestBankRow, null);
    assert.equal(same.grossQuote?.convertedMinor, 250_000);

    for (const badAmount of [0, -100, Number.NaN, 0.001]) {
      const invalid = buildFxPreviewModel({
        amount: badAmount,
        from: 'EUR',
        to: 'XAF',
      });
      assert.equal(invalid.isValid, false);
      assert.equal(invalid.grossQuote, null);
      assert.equal(invalid.netQuote, null);
      assert.equal(invalid.bestBankRow, null);
    }
  });

  it('consolidates multi-currency locked vault TVL across XAF, EUR, and USD', () => {
    const summaryXaf = buildConsolidatedVaultSummary(SAMPLE_TRANSACTIONS, 'XAF');
    const summaryEur = buildConsolidatedVaultSummary(SAMPLE_TRANSACTIONS, 'EUR');
    const summaryUsd = buildConsolidatedVaultSummary(SAMPLE_TRANSACTIONS, 'USD');

    assert.ok(summaryXaf.activeVaultCount > 0);
    assert.ok(summaryXaf.totalMinor > 0);
    assert.ok(summaryEur.totalMinor > 0);
    assert.ok(summaryUsd.totalMinor > 0);
    assert.equal(summaryXaf.beacParityLabel, '1 EUR = 655.957 XAF');

    const totalBreakdownXaf = summaryXaf.breakdown.reduce(
      (acc, row) => acc + row.convertedMinor,
      0
    );
    assert.equal(totalBreakdownXaf, summaryXaf.totalMinor);
  });

  it('returns zeroed consolidated TVL when no transactions hold locked vault funds', () => {
    const createdOnly = createEscrowTransaction({
      title: 'Unfunded contract',
      category: 'Test',
      buyerName: 'Buyer A',
      sellerName: 'Seller B',
      amount: 100,
      currency: 'EUR',
      paymentRail: 'card_stripe',
    });

    const emptySummary = buildConsolidatedVaultSummary([createdOnly], 'EUR');
    assert.equal(emptySummary.activeVaultCount, 0);
    assert.equal(emptySummary.totalMinor, 0);
    assert.equal(emptySummary.hasMixedCurrencies, false);

    // Fund then refund -> vault returns to 0
    const funded = transitionEscrow(createdOnly, 'FUND').transaction;
    const refunded = transitionEscrow(funded, 'REFUND').transaction;
    const closedSummary = buildConsolidatedVaultSummary([refunded], 'EUR');
    assert.equal(closedSummary.activeVaultCount, 0);
    assert.equal(closedSummary.totalMinor, 0);
  });
});
