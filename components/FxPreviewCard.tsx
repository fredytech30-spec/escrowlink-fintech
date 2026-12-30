'use client';

import { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Landmark,
  ShieldCheck,
  TrendingDown,
} from 'lucide-react';
import {
  SUPPORTED_FX_CURRENCIES,
  buildFxPreviewModel,
  defaultTargetCurrencyForSource,
} from '@/lib/fx-preview';
import type { Currency, Lang } from '@/lib/types';

type FxPreviewCardProps = {
  lang: Lang;
  amount: number;
  sourceCurrency: Currency;
  targetCurrency: Currency;
  onTargetCurrencyChange: (currency: Currency) => void;
};

const COPY = {
  fr: {
    title: 'Aperçu conversion FX (Wise-style)',
    targetLabel: 'Devise cible du bénéficiaire',
    beacBadge: 'Parité fixe BEAC',
    crossBadge: 'Taux croisé EUR',
    sameCurrencyTitle: 'Règlement en devise identique (0 bps FX)',
    sameCurrencyDesc:
      'Aucun change requis pour cette paire. Sélectionnez une devise cible différente pour simuler un règlement transfrontalier.',
    switchToPrefix: 'Simuler vers',
    effectiveRate: 'Taux effectif garanti',
    midRate: 'Taux interbancaire',
    spreadLabel: 'Spread FX transparent',
    grossConverted: 'Montant séquestre converti',
    netConverted: 'Net vendeur estimé (après 2,5 % + FX)',
    savingsPrefix: 'Économie vs',
    compareToggle: 'Comparer aux banques traditionnelles',
    hideCompare: 'Masquer le comparateur bancaire',
    providerCol: 'Prestataire',
    recipientCol: 'Reçu bénéficiaire',
    savingsCol: 'Économie',
    invalidAmount: 'Saisissez un montant valide pour afficher la cotation FX.',
  },
  en: {
    title: 'Live FX Conversion Preview (Wise-style)',
    targetLabel: 'Recipient settlement currency',
    beacBadge: 'BEAC Fixed Peg',
    crossBadge: 'EUR Cross-Rate',
    sameCurrencyTitle: 'Same-currency settlement (0 bps FX)',
    sameCurrencyDesc:
      'No currency conversion is needed for this pair. Pick a different target currency to preview cross-border settlement.',
    switchToPrefix: 'Preview in',
    effectiveRate: 'Guaranteed effective rate',
    midRate: 'Mid-market rate',
    spreadLabel: 'Transparent FX spread',
    grossConverted: 'Converted gross escrow',
    netConverted: 'Est. net seller payout (after 2.5% + FX)',
    savingsPrefix: 'Save vs',
    compareToggle: 'Compare against traditional banks',
    hideCompare: 'Hide bank comparison',
    providerCol: 'Provider',
    recipientCol: 'Recipient gets',
    savingsCol: 'Savings',
    invalidAmount: 'Enter a valid amount to display a live FX quote.',
  },
} as const;

export function FxPreviewCard({
  lang,
  amount,
  sourceCurrency,
  targetCurrency,
  onTargetCurrencyChange,
}: FxPreviewCardProps) {
  const t = COPY[lang];
  const [showBenchmarks, setShowBenchmarks] = useState(false);

  const model = useMemo(
    () =>
      buildFxPreviewModel({
        amount,
        from: sourceCurrency,
        to: targetCurrency,
      }),
    [amount, sourceCurrency, targetCurrency]
  );

  const suggestedCurrency = defaultTargetCurrencyForSource(sourceCurrency);

  return (
    <section
      aria-label={t.title}
      className="rounded-lg border border-border-hairline bg-surface p-4"
    >
      {/* Header + Target Currency Selector */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-trust-soft text-trust">
            <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <span className="text-xs font-semibold text-ink">{t.title}</span>
          {model.isBeacPegged && (
            <span className="inline-flex items-center gap-1 rounded-full border border-trust/25 bg-trust-soft px-2 py-0.5 text-xs font-semibold text-trust">
              <ShieldCheck className="h-3 w-3" aria-hidden="true" />
              {t.beacBadge}
            </span>
          )}
          {model.isCrossCurrency && !model.isBeacPegged && (
            <span className="inline-flex items-center rounded-full border border-border-hairline bg-canvas px-2 py-0.5 text-xs font-medium text-ink-muted">
              {t.crossBadge}
            </span>
          )}
        </div>

        <div
          role="group"
          aria-label={t.targetLabel}
          className="inline-flex items-center rounded-lg border border-border-hairline bg-canvas p-0.5"
        >
          {SUPPORTED_FX_CURRENCIES.map((curr) => {
            const active = targetCurrency === curr;
            return (
              <button
                key={curr}
                type="button"
                aria-pressed={active}
                onClick={() => onTargetCurrencyChange(curr)}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors duration-150 motion-reduce:transition-none ${
                  active
                    ? 'bg-ink text-surface shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {curr}
              </button>
            );
          })}
        </div>
      </div>

      {/* Body */}
      {!model.isValid || !model.grossQuote ? (
        <p className="mt-3 text-xs text-ink-muted">{t.invalidAmount}</p>
      ) : !model.isCrossCurrency ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-hairline bg-canvas px-3 py-2.5">
          <div>
            <p className="text-xs font-semibold text-ink">
              {t.sameCurrencyTitle}
            </p>
            <p className="mt-0.5 text-xs text-ink-muted">
              {t.sameCurrencyDesc}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onTargetCurrencyChange(suggestedCurrency)}
            className="shrink-0 rounded-md border border-trust/30 bg-trust-soft px-2.5 py-1.5 text-xs font-semibold text-trust transition-colors duration-150 hover:bg-trust hover:text-surface motion-reduce:transition-none"
          >
            {t.switchToPrefix} {suggestedCurrency}
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          {/* Rate & Spread Strip */}
          <div className="grid grid-cols-1 gap-2 rounded-lg border border-border-hairline bg-canvas p-3 sm:grid-cols-3">
            <div>
              <p className="text-xs text-ink-muted">{t.effectiveRate}</p>
              <p className="mt-0.5 font-mono text-xs font-semibold text-ink tabular-nums">
                {model.effectiveRateLabel}
              </p>
            </div>
            <div>
              <p className="text-xs text-ink-muted">{t.midRate}</p>
              <p className="mt-0.5 font-mono text-xs font-medium text-ink-muted tabular-nums">
                {model.midRateLabel}
              </p>
            </div>
            <div>
              <p className="text-xs text-ink-muted">{t.spreadLabel}</p>
              <p className="mt-0.5 text-xs font-semibold text-held-ink tabular-nums">
                0.45% ({model.spreadBps} bps · -
                {model.grossQuote.spreadTargetFormatted})
              </p>
            </div>
          </div>

          {/* Gross & Net Seller Payout Conversion */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="rounded-lg border border-border-hairline bg-canvas px-3 py-2.5">
              <p className="text-xs text-ink-muted">{t.grossConverted}</p>
              <p className="mt-1 text-sm font-semibold text-ink tabular-nums">
                {model.grossQuote.convertedFormatted}
              </p>
              <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                {model.grossSourceFormatted} → {model.pair}
              </p>
            </div>

            <div className="rounded-lg border border-released/25 bg-released-soft px-3 py-2.5">
              <p className="text-xs text-ink-muted">{t.netConverted}</p>
              <p className="mt-1 text-sm font-semibold text-released tabular-nums">
                {model.netQuote
                  ? model.netQuote.convertedFormatted
                  : model.grossQuote.convertedFormatted}
              </p>
              <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                {model.netSourceFormatted} net
              </p>
            </div>
          </div>

          {/* Best Bank Savings Highlight + Expandable Comparator */}
          {model.bestBankRow && (
            <div className="rounded-lg border border-border-hairline bg-canvas px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <TrendingDown
                    className="h-4 w-4 shrink-0 text-released"
                    aria-hidden="true"
                  />
                  <span className="text-xs font-semibold text-ink tabular-nums">
                    {t.savingsPrefix}{' '}
                    {lang === 'fr'
                      ? model.bestBankRow.nameFr
                      : model.bestBankRow.nameEn}
                    :{' '}
                    <span className="text-released">
                      +{model.bestBankRow.savingsFormatted} (
                      {model.bestBankRow.savingsPercent.toFixed(1)}%)
                    </span>
                  </span>
                </div>

                <button
                  type="button"
                  aria-expanded={showBenchmarks}
                  onClick={() => setShowBenchmarks((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-md border border-border-hairline bg-surface px-2.5 py-1 text-xs font-medium text-ink transition-colors duration-150 hover:border-border-strong hover:bg-canvas motion-reduce:transition-none"
                >
                  <Landmark className="h-3.5 w-3.5 text-trust" aria-hidden="true" />
                  <span>{showBenchmarks ? t.hideCompare : t.compareToggle}</span>
                  {showBenchmarks ? (
                    <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>

              {showBenchmarks && (
                <div className="mt-2.5 overflow-x-auto border-t border-border-hairline pt-2.5">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="text-ink-muted">
                        <th className="pb-1.5 font-medium">{t.providerCol}</th>
                        <th className="pb-1.5 text-right font-medium">
                          {t.recipientCol}
                        </th>
                        <th className="pb-1.5 text-right font-medium">
                          {t.savingsCol}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-hairline">
                      {model.grossQuote.bankComparisons.map((row) => (
                        <tr key={row.id}>
                          <td className="py-1.5 pr-2 text-ink">
                            {lang === 'fr' ? row.nameFr : row.nameEn}
                          </td>
                          <td className="py-1.5 text-right font-mono text-ink-muted tabular-nums">
                            {row.recipientGetsFormatted}
                          </td>
                          <td className="py-1.5 pl-2 text-right font-semibold text-released tabular-nums">
                            +{row.savingsFormatted}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
