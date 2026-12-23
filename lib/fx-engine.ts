import {
  CURRENCY_SCALE,
  LedgerInvariantError,
  assertMinorAmount,
  formatMinorMoney,
  fromMinorUnits,
  toMinorUnits,
} from './ledger.ts';
import type { Currency } from './types';

/**
 * Official CEMAC / BEAC fixed peg: 1 EUR = 655.957 XAF.
 */
export const BEAC_EUR_TO_XAF = 655.957;

/**
 * Reference mid-market EUR/USD rate used for deterministic cross-rate triangulation.
 */
export const EUR_TO_USD_MID = 1.085;

/**
 * EscrowLink transparent FX spread in basis points (45 bps = 0.45%).
 */
export const ESCROWLINK_FX_SPREAD_BPS = 45;

export const MAX_FX_SPREAD_BPS = 5_000;

export type FxRateFraction = {
  /** Numerator converting 1 minor unit of `from` to minor units of `to`. */
  num: bigint;
  /** Denominator converting 1 minor unit of `from` to minor units of `to`. */
  den: bigint;
};

export type BankBenchmarkConfig = {
  id: 'cemac_swift_bank' | 'card_dcc' | 'legacy_mto';
  nameFr: string;
  nameEn: string;
  markupBps: number;
  /** Fixed flat wire fee expressed in EUR minor units (cents), converted via mid-rate to target currency. */
  fixedFeeEurCents: number;
};

export const BANK_COMPARISON_BENCHMARKS: readonly BankBenchmarkConfig[] = [
  {
    id: 'cemac_swift_bank',
    nameFr: 'Banque Traditionnelle (SWIFT / CEMAC)',
    nameEn: 'Traditional Bank Wire (SWIFT / CEMAC)',
    markupBps: 350, // 3.50% hidden FX margin
    fixedFeeEurCents: 1_500, // €15.00 wire fee
  },
  {
    id: 'card_dcc',
    nameFr: 'Conversion Carte Bancaire (DCC)',
    nameEn: 'Card Issuer / Dynamic Conversion (DCC)',
    markupBps: 420, // 4.20% FX markup
    fixedFeeEurCents: 0,
  },
  {
    id: 'legacy_mto',
    nameFr: 'Opérateur Transfert Classique',
    nameEn: 'Legacy Money Transfer Operator',
    markupBps: 280, // 2.80% FX margin
    fixedFeeEurCents: 600, // €6.00 transfer fee
  },
] as const;

export type BankComparisonRow = {
  id: BankBenchmarkConfig['id'];
  nameFr: string;
  nameEn: string;
  markupBps: number;
  effectiveRate: number;
  fixedFeeTargetMinor: number;
  fxMarkupTargetMinor: number;
  totalCostTargetMinor: number;
  recipientGetsMinor: number;
  recipientGetsFormatted: string;
  /** Positive integer minor units saved by using EscrowLink instead of this provider. */
  savingsTargetMinor: number;
  savingsFormatted: string;
  savingsPercent: number;
};

export type FxQuote = {
  from: Currency;
  to: Currency;
  pair: `${Currency}/${Currency}`;
  isCrossCurrency: boolean;
  isBeacPegged: boolean;
  sourceAmount: number;
  sourceMinor: number;
  sourceFormatted: string;
  midMarketRate: number;
  effectiveRate: number;
  spreadBps: number;
  midConvertedMinor: number;
  midConvertedFormatted: string;
  convertedMinor: number;
  convertedAmount: number;
  convertedFormatted: string;
  spreadTargetMinor: number;
  spreadTargetFormatted: string;
  bankComparisons: BankComparisonRow[];
  bestBankSavingsMinor: number;
  bestBankSavingsFormatted: string;
};

export type ConsolidatedTvlEntry = {
  currency: Currency;
  originalMinor: number;
  convertedMinor: number;
  rateUsed: number;
};

export type ConsolidatedTvlResult = {
  targetCurrency: Currency;
  totalMinor: number;
  totalAmount: number;
  totalFormatted: string;
  breakdown: ConsolidatedTvlEntry[];
};

const BIGINT_ZERO = BigInt(0);
const BIGINT_ONE = BigInt(1);
const BIGINT_TWO = BigInt(2);
const BIGINT_TEN_THOUSAND = BigInt(10_000);
const EUR_TO_XAF_MAJOR_NUM = BigInt(655_957);
const EUR_TO_XAF_MAJOR_DEN = BigInt(1_000);
const EUR_TO_USD_MAJOR_NUM = BigInt(1_085);
const EUR_TO_USD_MAJOR_DEN = BigInt(1_000);

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < BIGINT_ZERO ? -a : a;
  let y = b < BIGINT_ZERO ? -b : b;
  while (y !== BIGINT_ZERO) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === BIGINT_ZERO ? BIGINT_ONE : x;
}

function reduceFraction(num: bigint, den: bigint): FxRateFraction {
  if (den <= BIGINT_ZERO) {
    throw new LedgerInvariantError('FX fraction denominator must be positive.');
  }
  const divisor = gcdBigInt(num, den);
  return { num: num / divisor, den: den / divisor };
}

/**
 * Returns the exact rational fraction converting 1 major unit of `from` to major units of `to`.
 * All cross-rates triangulate through EUR to maintain strict arbitrage consistency with the BEAC peg.
 */
function getMajorMidRateFraction(from: Currency, to: Currency): FxRateFraction {
  if (from === to) return { num: BIGINT_ONE, den: BIGINT_ONE };

  // Express each currency per 1 EUR in major units: 1 EUR = eurRatio(C) units of C
  const eurToCurrency = (c: Currency): FxRateFraction => {
    if (c === 'EUR') return { num: BIGINT_ONE, den: BIGINT_ONE };
    if (c === 'XAF') return { num: EUR_TO_XAF_MAJOR_NUM, den: EUR_TO_XAF_MAJOR_DEN };
    return { num: EUR_TO_USD_MAJOR_NUM, den: EUR_TO_USD_MAJOR_DEN };
  };

  const fromPerEur = eurToCurrency(from);
  const toPerEur = eurToCurrency(to);
  // rate(from -> to) = (to / EUR) / (from / EUR)
  return reduceFraction(toPerEur.num * fromPerEur.den, toPerEur.den * fromPerEur.num);
}

/**
 * Returns the exact rational fraction converting 1 minor unit of `from` to minor units of `to`.
 */
export function getMinorMidRateFraction(from: Currency, to: Currency): FxRateFraction {
  if (from === to) return { num: BIGINT_ONE, den: BIGINT_ONE };
  const major = getMajorMidRateFraction(from, to);
  const scaleFrom = BigInt(CURRENCY_SCALE[from]);
  const scaleTo = BigInt(CURRENCY_SCALE[to]);
  return reduceFraction(major.num * scaleTo, major.den * scaleFrom);
}

/**
 * Rounds `num / den` (non-negative BigInts) to the nearest integer using half-up rounding.
 */
function roundHalfUpBigInt(num: bigint, den: bigint): number {
  if (den <= BIGINT_ZERO) {
    throw new LedgerInvariantError('Denominator must be strictly positive.');
  }
  if (num <= BIGINT_ZERO) return 0;
  const quotient = (num + den / BIGINT_TWO) / den;
  const result = Number(quotient);
  if (!Number.isSafeInteger(result)) {
    throw new LedgerInvariantError('FX conversion exceeded Number.MAX_SAFE_INTEGER.');
  }
  return result;
}

function validateSpreadBps(spreadBps: number): number {
  if (!Number.isSafeInteger(spreadBps) || spreadBps < 0 || spreadBps > MAX_FX_SPREAD_BPS) {
    throw new LedgerInvariantError(
      `spreadBps must be an integer between 0 and ${MAX_FX_SPREAD_BPS}; received ${String(spreadBps)}.`
    );
  }
  return spreadBps;
}

/**
 * Returns the mid-market major-unit exchange rate (`1 from = rate to`).
 */
export function getMidMarketRate(from: Currency, to: Currency): number {
  const { num, den } = getMajorMidRateFraction(from, to);
  return Number(num) / Number(den);
}

/**
 * Returns the effective customer major-unit exchange rate after applying `spreadBps`
 * (defaults to 45 bps for cross-currency conversions, 0 bps for identical currencies).
 */
export function getEffectiveRate(
  from: Currency,
  to: Currency,
  spreadBps: number = ESCROWLINK_FX_SPREAD_BPS
): number {
  if (from === to) return 1;
  const validBps = validateSpreadBps(spreadBps);
  const mid = getMidMarketRate(from, to);
  return (mid * (10_000 - validBps)) / 10_000;
}

/**
 * Formats an FX rate cleanly for institutional display (4 decimals for EUR/USD & small XAF inverses, 3 for BEAC XAF).
 */
export function formatFxRate(rate: number, from: Currency, to: Currency): string {
  if (from === to) return '1.0000';
  if (from === 'EUR' && to === 'XAF') return rate.toFixed(3);
  if (rate >= 100) return rate.toFixed(3);
  if (rate < 0.01) return rate.toFixed(6);
  return rate.toFixed(4);
}

/**
 * Converts integer minor units between currencies using exact BigInt rational arithmetic
 * and optional spread in basis points.
 */
export function convertMinorBetweenCurrencies(
  amountMinor: number,
  from: Currency,
  to: Currency,
  spreadBps: number = ESCROWLINK_FX_SPREAD_BPS
): number {
  assertMinorAmount(amountMinor, 'amountMinor', { allowZero: true });
  if (amountMinor === 0 || from === to) return amountMinor;

  const validBps = validateSpreadBps(spreadBps);
  const frac = getMinorMidRateFraction(from, to);
  const num = BigInt(amountMinor) * frac.num * BigInt(10_000 - validBps);
  const den = frac.den * BIGINT_TEN_THOUSAND;
  return roundHalfUpBigInt(num, den);
}

/**
 * Benchmarks EscrowLink's transparent 45 bps FX quote against traditional banks and remittance operators.
 */
export function compareAgainstTraditionalBanks(params: {
  amountMinor: number;
  from: Currency;
  to: Currency;
  escrowLinkNetMinor: number;
}): BankComparisonRow[] {
  const { amountMinor, from, to, escrowLinkNetMinor } = params;
  assertMinorAmount(amountMinor, 'amountMinor', { allowZero: true });
  assertMinorAmount(escrowLinkNetMinor, 'escrowLinkNetMinor', { allowZero: true });

  const midTargetMinor = convertMinorBetweenCurrencies(amountMinor, from, to, 0);

  return BANK_COMPARISON_BENCHMARKS.map((bench) => {
    const grossAfterMarkupMinor =
      from === to
        ? amountMinor
        : convertMinorBetweenCurrencies(amountMinor, from, to, bench.markupBps);

    const fixedFeeTargetMinor =
      amountMinor === 0 || bench.fixedFeeEurCents === 0
        ? 0
        : to === 'EUR'
          ? bench.fixedFeeEurCents
          : convertMinorBetweenCurrencies(bench.fixedFeeEurCents, 'EUR', to, 0);

    const fxMarkupTargetMinor = Math.max(0, midTargetMinor - grossAfterMarkupMinor);
    const recipientGetsMinor = Math.max(0, grossAfterMarkupMinor - fixedFeeTargetMinor);
    const totalCostTargetMinor = Math.max(0, midTargetMinor - recipientGetsMinor);
    const savingsTargetMinor = Math.max(0, escrowLinkNetMinor - recipientGetsMinor);
    const savingsPercent =
      escrowLinkNetMinor > 0
        ? Math.round((savingsTargetMinor / escrowLinkNetMinor) * 10_000) / 100
        : 0;

    return {
      id: bench.id,
      nameFr: bench.nameFr,
      nameEn: bench.nameEn,
      markupBps: bench.markupBps,
      effectiveRate: getEffectiveRate(from, to, bench.markupBps),
      fixedFeeTargetMinor,
      fxMarkupTargetMinor,
      totalCostTargetMinor,
      recipientGetsMinor,
      recipientGetsFormatted: formatMinorMoney(recipientGetsMinor, to),
      savingsTargetMinor,
      savingsFormatted: formatMinorMoney(savingsTargetMinor, to),
      savingsPercent,
    };
  });
}

/**
 * Generates a complete transparent FX quote from an integer minor-unit source amount.
 */
export function quoteFxConversionMinor(params: {
  amountMinor: number;
  from: Currency;
  to: Currency;
  spreadBps?: number;
  includeBankComparison?: boolean;
}): FxQuote {
  const {
    amountMinor,
    from,
    to,
    spreadBps = ESCROWLINK_FX_SPREAD_BPS,
    includeBankComparison = true,
  } = params;

  assertMinorAmount(amountMinor, 'amountMinor');
  const isCrossCurrency = from !== to;
  const appliedSpreadBps = isCrossCurrency ? validateSpreadBps(spreadBps) : 0;

  const midConvertedMinor = convertMinorBetweenCurrencies(amountMinor, from, to, 0);
  const convertedMinor = convertMinorBetweenCurrencies(
    amountMinor,
    from,
    to,
    appliedSpreadBps
  );
  const spreadTargetMinor = Math.max(0, midConvertedMinor - convertedMinor);

  const bankComparisons = includeBankComparison
    ? compareAgainstTraditionalBanks({
        amountMinor,
        from,
        to,
        escrowLinkNetMinor: convertedMinor,
      })
    : [];

  const bestBankSavingsMinor = bankComparisons.reduce(
    (max, row) => Math.max(max, row.savingsTargetMinor),
    0
  );

  return {
    from,
    to,
    pair: `${from}/${to}`,
    isCrossCurrency,
    isBeacPegged:
      (from === 'EUR' && to === 'XAF') || (from === 'XAF' && to === 'EUR'),
    sourceAmount: fromMinorUnits(amountMinor, from),
    sourceMinor: amountMinor,
    sourceFormatted: formatMinorMoney(amountMinor, from),
    midMarketRate: getMidMarketRate(from, to),
    effectiveRate: getEffectiveRate(from, to, appliedSpreadBps),
    spreadBps: appliedSpreadBps,
    midConvertedMinor,
    midConvertedFormatted: formatMinorMoney(midConvertedMinor, to),
    convertedMinor,
    convertedAmount: fromMinorUnits(convertedMinor, to),
    convertedFormatted: formatMinorMoney(convertedMinor, to),
    spreadTargetMinor,
    spreadTargetFormatted: formatMinorMoney(spreadTargetMinor, to),
    bankComparisons,
    bestBankSavingsMinor,
    bestBankSavingsFormatted: formatMinorMoney(bestBankSavingsMinor, to),
  };
}

/**
 * Generates a transparent FX quote from a major-unit source amount (e.g., 1800 EUR or 850000 XAF).
 */
export function quoteFxConversion(params: {
  amount: number;
  from: Currency;
  to: Currency;
  spreadBps?: number;
  includeBankComparison?: boolean;
}): FxQuote {
  const amountMinor = toMinorUnits(params.amount, params.from);
  return quoteFxConversionMinor({
    amountMinor,
    from: params.from,
    to: params.to,
    spreadBps: params.spreadBps,
    includeBankComparison: params.includeBankComparison,
  });
}

/**
 * Consolidates multi-currency vault/TVL minor balances into a single reporting currency
 * at mid-market BEAC/FX rates using exact integer BigInt conversion.
 */
export function computeConsolidatedTvlMinor(
  balancesMinor: Partial<Record<Currency, number>>,
  targetCurrency: Currency
): ConsolidatedTvlResult {
  const currencies: Currency[] = ['XAF', 'EUR', 'USD'];
  let totalMinor = 0;

  const breakdown: ConsolidatedTvlEntry[] = currencies.map((curr) => {
    const raw = balancesMinor[curr] ?? 0;
    assertMinorAmount(raw, `balancesMinor.${curr}`, { allowZero: true });
    const convertedMinor = convertMinorBetweenCurrencies(
      raw,
      curr,
      targetCurrency,
      0
    );
    totalMinor += convertedMinor;
    return {
      currency: curr,
      originalMinor: raw,
      convertedMinor,
      rateUsed: getMidMarketRate(curr, targetCurrency),
    };
  });

  return {
    targetCurrency,
    totalMinor,
    totalAmount: fromMinorUnits(totalMinor, targetCurrency),
    totalFormatted: formatMinorMoney(totalMinor, targetCurrency),
    breakdown,
  };
}
