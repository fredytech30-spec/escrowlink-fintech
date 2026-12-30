/**
 * Pure view-model builders for the Wise-style FxPreviewCard and Consolidated TVL KPI.
 * Uses integer minor-unit arithmetic and exact BEAC/FX rational conversions from fx-engine.ts.
 */

import { getRemainingVaultMinor } from './escrow-engine.ts';
import {
  BEAC_EUR_TO_XAF,
  ESCROWLINK_FX_SPREAD_BPS,
  computeConsolidatedTvlMinor,
  formatFxRate,
  getEffectiveRate,
  getMidMarketRate,
  quoteFxConversionMinor,
  type BankComparisonRow,
  type FxQuote,
} from './fx-engine.ts';
import {
  DEFAULT_FEE_BPS,
  computeFeeSplitMinor,
  formatMinorMoney,
  toMinorUnits,
} from './ledger.ts';
import type { Currency, EscrowTransaction } from './types';

export const SUPPORTED_FX_CURRENCIES: readonly Currency[] = [
  'XAF',
  'EUR',
  'USD',
] as const;

export type FxPreviewModel = {
  isValid: boolean;
  from: Currency;
  to: Currency;
  pair: `${Currency}/${Currency}`;
  isCrossCurrency: boolean;
  isBeacPegged: boolean;
  midMarketRate: number;
  effectiveRate: number;
  midRateLabel: string;
  effectiveRateLabel: string;
  spreadBps: number;
  grossSourceFormatted: string;
  netSourceFormatted: string;
  grossQuote: FxQuote | null;
  netQuote: FxQuote | null;
  bestBankRow: BankComparisonRow | null;
};

export type ConsolidatedVaultCurrencyRow = {
  currency: Currency;
  originalMinor: number;
  originalFormatted: string;
  convertedMinor: number;
  convertedFormatted: string;
  rateUsed: number;
  rateFormatted: string;
  sharePercent: number;
};

export type ConsolidatedVaultSummary = {
  targetCurrency: Currency;
  totalMinor: number;
  totalFormatted: string;
  activeVaultCount: number;
  hasMixedCurrencies: boolean;
  beacParityLabel: string;
  breakdown: ConsolidatedVaultCurrencyRow[];
};

const VAULT_LOCKED_STATUSES = new Set<EscrowTransaction['status']>([
  'FUNDED',
  'SHIPPED',
  'PARTIALLY_RELEASED',
  'DISPUTED',
]);

/**
 * Picks a meaningful default conversion corridor for a given source currency.
 */
export function defaultTargetCurrencyForSource(source: Currency): Currency {
  return source === 'XAF' ? 'EUR' : 'XAF';
}

/**
 * Builds a complete Wise-style FX conversion preview for both gross escrow lock
 * and net seller payout (after the 2.5% protection fee).
 */
export function buildFxPreviewModel(params: {
  amount: number;
  from: Currency;
  to: Currency;
  feeBps?: number;
}): FxPreviewModel {
  const { amount, from, to, feeBps = DEFAULT_FEE_BPS } = params;
  const isCrossCurrency = from !== to;
  const isBeacPegged =
    (from === 'EUR' && to === 'XAF') || (from === 'XAF' && to === 'EUR');
  const spreadBps = isCrossCurrency ? ESCROWLINK_FX_SPREAD_BPS : 0;
  const midMarketRate = getMidMarketRate(from, to);
  const effectiveRate = getEffectiveRate(from, to, spreadBps);
  const midRateLabel = `1 ${from} = ${formatFxRate(midMarketRate, from, to)} ${to}`;
  const effectiveRateLabel = `1 ${from} = ${formatFxRate(effectiveRate, from, to)} ${to}`;

  let grossMinor = 0;
  if (Number.isFinite(amount) && amount > 0) {
    try {
      grossMinor = toMinorUnits(amount, from);
    } catch {
      grossMinor = 0;
    }
  }

  if (grossMinor <= 0) {
    return {
      isValid: false,
      from,
      to,
      pair: `${from}/${to}`,
      isCrossCurrency,
      isBeacPegged,
      midMarketRate,
      effectiveRate,
      midRateLabel,
      effectiveRateLabel,
      spreadBps,
      grossSourceFormatted: formatMinorMoney(0, from),
      netSourceFormatted: formatMinorMoney(0, from),
      grossQuote: null,
      netQuote: null,
      bestBankRow: null,
    };
  }

  const { netMinor } = computeFeeSplitMinor(grossMinor, feeBps);
  const grossQuote = quoteFxConversionMinor({
    amountMinor: grossMinor,
    from,
    to,
    spreadBps,
    includeBankComparison: isCrossCurrency,
  });

  const netQuote =
    netMinor > 0
      ? quoteFxConversionMinor({
          amountMinor: netMinor,
          from,
          to,
          spreadBps,
          includeBankComparison: false,
        })
      : null;

  const bestBankRow =
    grossQuote.bankComparisons.length > 0
      ? grossQuote.bankComparisons.reduce((best, curr) =>
          curr.savingsTargetMinor > best.savingsTargetMinor ? curr : best
        )
      : null;

  return {
    isValid: true,
    from,
    to,
    pair: `${from}/${to}`,
    isCrossCurrency,
    isBeacPegged,
    midMarketRate,
    effectiveRate,
    midRateLabel,
    effectiveRateLabel,
    spreadBps,
    grossSourceFormatted: formatMinorMoney(grossMinor, from),
    netSourceFormatted: formatMinorMoney(netMinor, from),
    grossQuote,
    netQuote,
    bestBankRow,
  };
}

/**
 * Aggregates all locked vault balances across XAF/EUR/USD from double-entry ledger state
 * and consolidates them into `targetCurrency` via exact BigInt BEAC/FX conversion.
 */
export function buildConsolidatedVaultSummary(
  transactions: readonly EscrowTransaction[],
  targetCurrency: Currency
): ConsolidatedVaultSummary {
  const balancesMinor: Record<Currency, number> = {
    XAF: 0,
    EUR: 0,
    USD: 0,
  };
  let activeVaultCount = 0;

  for (const tx of transactions) {
    if (!VAULT_LOCKED_STATUSES.has(tx.status)) continue;
    const vaultMinor = getRemainingVaultMinor(tx);
    if (vaultMinor > 0) {
      balancesMinor[tx.currency] += vaultMinor;
      activeVaultCount += 1;
    }
  }

  const tvl = computeConsolidatedTvlMinor(balancesMinor, targetCurrency);
  const nonZeroCurrencies = SUPPORTED_FX_CURRENCIES.filter(
    (curr) => balancesMinor[curr] > 0
  );

  const breakdown: ConsolidatedVaultCurrencyRow[] = tvl.breakdown.map((entry) => {
    const sharePercent =
      tvl.totalMinor > 0
        ? Math.round((entry.convertedMinor / tvl.totalMinor) * 1000) / 10
        : 0;
    return {
      currency: entry.currency,
      originalMinor: entry.originalMinor,
      originalFormatted: formatMinorMoney(entry.originalMinor, entry.currency),
      convertedMinor: entry.convertedMinor,
      convertedFormatted: formatMinorMoney(entry.convertedMinor, targetCurrency),
      rateUsed: entry.rateUsed,
      rateFormatted: formatFxRate(entry.rateUsed, entry.currency, targetCurrency),
      sharePercent,
    };
  });

  return {
    targetCurrency,
    totalMinor: tvl.totalMinor,
    totalFormatted: tvl.totalFormatted,
    activeVaultCount,
    hasMixedCurrencies: nonZeroCurrencies.length > 1,
    beacParityLabel: `1 EUR = ${BEAC_EUR_TO_XAF.toFixed(3)} XAF`,
    breakdown,
  };
}
