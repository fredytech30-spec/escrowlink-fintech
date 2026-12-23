import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BANK_COMPARISON_BENCHMARKS,
  BEAC_EUR_TO_XAF,
  ESCROWLINK_FX_SPREAD_BPS,
  EUR_TO_USD_MID,
  compareAgainstTraditionalBanks,
  computeConsolidatedTvlMinor,
  convertMinorBetweenCurrencies,
  formatFxRate,
  getEffectiveRate,
  getMidMarketRate,
  quoteFxConversion,
  quoteFxConversionMinor,
} from '../lib/fx-engine.ts';
import { LedgerInvariantError } from '../lib/ledger.ts';

describe('EscrowLink Multi-Currency FX Engine (lib/fx-engine.ts)', () => {
  it('enforces exact BEAC fixed parity (1 EUR = 655.957 XAF) and exact round-trip conversion', () => {
    assert.equal(BEAC_EUR_TO_XAF, 655.957);
    assert.equal(getMidMarketRate('EUR', 'XAF'), 655.957);
    assert.equal(getMidMarketRate('EUR', 'USD'), EUR_TO_USD_MID);

    // €1,000.00 (100,000 cents) -> 655,957 XAF exact at mid-market
    const eurToXafMid = convertMinorBetweenCurrencies(100_000, 'EUR', 'XAF', 0);
    assert.equal(eurToXafMid, 655_957);

    // 655,957 XAF -> €1,000.00 (100,000 cents) exact at mid-market
    const xafToEurMid = convertMinorBetweenCurrencies(655_957, 'XAF', 'EUR', 0);
    assert.equal(xafToEurMid, 100_000);

    // Triangular consistency: EUR -> USD -> XAF matches EUR -> XAF
    const eurToUsdMid = convertMinorBetweenCurrencies(100_000, 'EUR', 'USD', 0);
    assert.equal(eurToUsdMid, 108_500);
    const usdToXafMid = convertMinorBetweenCurrencies(eurToUsdMid, 'USD', 'XAF', 0);
    assert.equal(usdToXafMid, 655_957);
  });

  it('applies transparent 45 bps FX spread on cross-currency quotes and 0 bps on identity pairs', () => {
    const quote = quoteFxConversion({
      amount: 1000,
      from: 'EUR',
      to: 'XAF',
    });

    assert.equal(quote.pair, 'EUR/XAF');
    assert.equal(quote.isCrossCurrency, true);
    assert.equal(quote.isBeacPegged, true);
    assert.equal(quote.spreadBps, ESCROWLINK_FX_SPREAD_BPS);
    assert.equal(quote.midConvertedMinor, 655_957);
    // 655,957 * (10000 - 45) / 10000 = 653,005.1935 -> 653,005 XAF
    assert.equal(quote.convertedMinor, 653_005);
    assert.equal(quote.spreadTargetMinor, 2_952);
    assert.equal(
      quote.convertedMinor + quote.spreadTargetMinor,
      quote.midConvertedMinor
    );
    assert.equal(quote.effectiveRate, getEffectiveRate('EUR', 'XAF', 45));
    assert.equal(formatFxRate(quote.midMarketRate, 'EUR', 'XAF'), '655.957');

    // Reverse XAF -> EUR quote
    const reverseQuote = quoteFxConversion({
      amount: 850_000,
      from: 'XAF',
      to: 'EUR',
    });
    assert.equal(reverseQuote.isBeacPegged, true);
    assert.equal(reverseQuote.spreadBps, 45);
    assert.equal(
      reverseQuote.convertedMinor + reverseQuote.spreadTargetMinor,
      reverseQuote.midConvertedMinor
    );

    // Same-currency quote charges 0 FX spread
    const identity = quoteFxConversion({
      amount: 250_000,
      from: 'XAF',
      to: 'XAF',
    });
    assert.equal(identity.isCrossCurrency, false);
    assert.equal(identity.isBeacPegged, false);
    assert.equal(identity.spreadBps, 0);
    assert.equal(identity.midMarketRate, 1);
    assert.equal(identity.effectiveRate, 1);
    assert.equal(identity.convertedMinor, 250_000);
    assert.equal(identity.spreadTargetMinor, 0);
  });

  it('benchmarks EscrowLink 45 bps against traditional banks and proves positive recipient savings', () => {
    const quote = quoteFxConversion({
      amount: 1800,
      from: 'EUR',
      to: 'XAF',
    });

    assert.equal(quote.bankComparisons.length, BANK_COMPARISON_BENCHMARKS.length);
    for (const row of quote.bankComparisons) {
      assert.ok(
        row.recipientGetsMinor < quote.convertedMinor,
        `Expected ${row.id} (${row.recipientGetsMinor}) < EscrowLink (${quote.convertedMinor})`
      );
      assert.equal(
        row.savingsTargetMinor,
        quote.convertedMinor - row.recipientGetsMinor
      );
      assert.ok(row.savingsTargetMinor > 0);
      assert.ok(row.savingsPercent > 0);
    }

    assert.equal(
      quote.bestBankSavingsMinor,
      Math.max(...quote.bankComparisons.map((b) => b.savingsTargetMinor))
    );

    // Direct bank comparator call across XAF -> USD
    const xafQuote = quoteFxConversionMinor({
      amountMinor: 1_500_000,
      from: 'XAF',
      to: 'USD',
      includeBankComparison: false,
    });
    assert.deepEqual(xafQuote.bankComparisons, []);
    const rows = compareAgainstTraditionalBanks({
      amountMinor: 1_500_000,
      from: 'XAF',
      to: 'USD',
      escrowLinkNetMinor: xafQuote.convertedMinor,
    });
    assert.equal(rows.length, 3);
    assert.ok(rows.every((r) => r.savingsTargetMinor > 0));
  });

  it('consolidates multi-currency TVL balances cleanly into XAF, EUR, and USD', () => {
    const balances = {
      XAF: 850_000,
      EUR: 180_000, // €1,800.00
      USD: 320_000, // $3,200.00
    };

    const tvlXaf = computeConsolidatedTvlMinor(balances, 'XAF');
    assert.equal(tvlXaf.targetCurrency, 'XAF');
    assert.equal(tvlXaf.breakdown.length, 3);
    assert.equal(
      tvlXaf.totalMinor,
      tvlXaf.breakdown.reduce((sum, item) => sum + item.convertedMinor, 0)
    );
    // 850,000 + round(1800 * 655.957) + round(3200 * 655.957 / 1.085)
    // = 850,000 + 1,180,723 + 1,934,620 = 3,965,343 XAF
    assert.equal(tvlXaf.totalMinor, 3_965_343);
    assert.equal(tvlXaf.totalAmount, 3_965_343);

    const tvlEur = computeConsolidatedTvlMinor(balances, 'EUR');
    assert.equal(tvlEur.targetCurrency, 'EUR');
    assert.equal(
      tvlEur.totalMinor,
      tvlEur.breakdown.reduce((sum, item) => sum + item.convertedMinor, 0)
    );
  });

  it('rejects invalid amounts, non-integer minor units, and out-of-bounds spreadBps', () => {
    assert.throws(
      () => quoteFxConversion({ amount: 0, from: 'EUR', to: 'XAF' }),
      LedgerInvariantError
    );
    assert.throws(
      () => quoteFxConversion({ amount: -100, from: 'USD', to: 'XAF' }),
      LedgerInvariantError
    );
    assert.throws(
      () => convertMinorBetweenCurrencies(10.5, 'EUR', 'XAF'),
      LedgerInvariantError
    );
    assert.throws(
      () =>
        quoteFxConversion({
          amount: 100,
          from: 'EUR',
          to: 'XAF',
          spreadBps: -1,
        }),
      LedgerInvariantError
    );
    assert.throws(
      () =>
        quoteFxConversion({
          amount: 100,
          from: 'EUR',
          to: 'XAF',
          spreadBps: 5001,
        }),
      LedgerInvariantError
    );
  });
});
