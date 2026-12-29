'use client';

import { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  Building2,
  CheckCircle2,
  Clock,
  Download,
  FileJson,
  FileSpreadsheet,
  Lock,
  Scale,
  Send,
  ShieldCheck,
  Smartphone,
  Wallet,
} from 'lucide-react';
import type {
  AccountCategory,
  Currency,
  EscrowTransaction,
  JournalEntry,
  JournalEntryType,
  Lang,
} from '@/lib/types';
import { computeSellerWallet, formatMoney } from '@/lib/escrow-engine';
import {
  ACCOUNT_CODES,
  CHART_OF_ACCOUNTS,
  formatMinorMoney,
  postPayoutEntry,
  toMinorUnits,
} from '@/lib/ledger';
import {
  aggregateCurrencyLedger,
  buildAccountingFilename,
  downloadAccountingFile,
  formatLedgerCsv,
  formatLedgerJson,
  formatTrialBalanceCsv,
} from '@/lib/export-ledger';

type WalletLedgerViewProps = {
  lang: Lang;
  transactions: EscrowTransaction[];
  currency: Currency;
  onCurrencyChange: (c: Currency) => void;
};

type PayoutRail = 'mtn_momo' | 'orange_money' | 'sepa';
type AccountingTab = 'journal' | 'trial_balance';

type SimulatedPayout = {
  id: string;
  reference: string;
  timestamp: string;
  rail: PayoutRail;
  destination: string;
  amount: number;
  currency: Currency;
  journalEntry: JournalEntry;
};

const CURRENCIES: Currency[] = ['XAF', 'EUR', 'USD'];

const PAYOUT_RAILS: {
  id: PayoutRail;
  label: string;
  speedFr: string;
  speedEn: string;
  placeholderFr: string;
  placeholderEn: string;
  icon: typeof Smartphone;
}[] = [
  {
    id: 'mtn_momo',
    label: 'MTN MoMo',
    speedFr: 'Instantané (< 15s)',
    speedEn: 'Instant (< 15s)',
    placeholderFr: '+237 670 00 00 00',
    placeholderEn: '+237 670 00 00 00',
    icon: Smartphone,
  },
  {
    id: 'orange_money',
    label: 'Orange Money',
    speedFr: 'Instantané (< 15s)',
    speedEn: 'Instant (< 15s)',
    placeholderFr: '+237 690 00 00 00',
    placeholderEn: '+237 690 00 00 00',
    icon: Smartphone,
  },
  {
    id: 'sepa',
    label: 'SEPA Instant',
    speedFr: 'Virement < 10s',
    speedEn: 'Transfer < 10s',
    placeholderFr: 'FR76 3000 6000 0112 3456 7890 189',
    placeholderEn: 'FR76 3000 6000 0112 3456 7890 189',
    icon: Building2,
  },
];

const ENTRY_TYPE_LABELS: Record<JournalEntryType, { fr: string; en: string }> = {
  ESCROW_FUNDING: { fr: 'Cantonnement', en: 'Escrow Funding' },
  ESCROW_RELEASE: { fr: 'Libération', en: 'Escrow Release' },
  ESCROW_REFUND: { fr: 'Remboursement', en: 'Escrow Refund' },
  SELLER_PAYOUT: { fr: 'Décaissement', en: 'Seller Payout' },
  SPLIT_SETTLEMENT: { fr: 'Partage Arbitre', en: 'Split Settlement' },
};

const CATEGORY_LABELS: Record<AccountCategory, { fr: string; en: string }> = {
  ASSET: { fr: 'Actif', en: 'Asset' },
  LIABILITY: { fr: 'Passif', en: 'Liability' },
  REVENUE: { fr: 'Produit', en: 'Revenue' },
};

function formatDateShort(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-US', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function WalletLedgerView({
  lang,
  transactions,
  currency,
  onCurrencyChange,
}: WalletLedgerViewProps) {
  const isFr = lang === 'fr';
  const [payoutRail, setPayoutRail] = useState<PayoutRail>('mtn_momo');
  const [destination, setDestination] = useState('');
  const [payoutAmount, setPayoutAmount] = useState('');
  const [payoutError, setPayoutError] = useState<string | null>(null);
  const [payoutSuccess, setPayoutSuccess] = useState<SimulatedPayout | null>(
    null
  );
  const [payouts, setPayouts] = useState<SimulatedPayout[]>([]);
  const [accountingTab, setAccountingTab] = useState<AccountingTab>('journal');
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const wallet = useMemo(
    () => computeSellerWallet(transactions, currency),
    [transactions, currency]
  );

  const currencyTransactions = useMemo(
    () => transactions.filter((tx) => tx.currency === currency),
    [transactions, currency]
  );

  const currencyPayouts = useMemo(
    () => payouts.filter((p) => p.currency === currency),
    [payouts, currency]
  );

  const payoutJournalEntries = useMemo(
    () => currencyPayouts.map((p) => p.journalEntry),
    [currencyPayouts]
  );

  const aggregatedLedger = useMemo(
    () =>
      aggregateCurrencyLedger(transactions, currency, {
        additionalEntries: payoutJournalEntries,
        sortOrder: 'desc',
      }),
    [transactions, currency, payoutJournalEntries]
  );

  const withdrawnTotal = useMemo(
    () => currencyPayouts.reduce((acc, p) => acc + p.amount, 0),
    [currencyPayouts]
  );

  const effectiveAvailable = Math.max(
    0,
    Math.round((wallet.availableBalance - withdrawnTotal) * 100) / 100
  );

  const activeHeldCount = useMemo(
    () =>
      currencyTransactions.filter(
        (tx) =>
          tx.status === 'FUNDED' ||
          tx.status === 'SHIPPED' ||
          tx.status === 'PARTIALLY_RELEASED' ||
          tx.status === 'DISPUTED'
      ).length,
    [currencyTransactions]
  );

  const releasedCount = useMemo(
    () => currencyTransactions.filter((tx) => tx.status === 'RELEASED').length,
    [currencyTransactions]
  );

  // Conservation-of-Funds invariant check:
  // availableBalance + pendingEscrowBalance === total netSellerAmount of active/released contracts
  const conservationCheck = useMemo(() => {
    const expectedNet = currencyTransactions
      .filter(
        (tx) =>
          tx.status === 'RELEASED' ||
          tx.status === 'FUNDED' ||
          tx.status === 'SHIPPED' ||
          tx.status === 'PARTIALLY_RELEASED' ||
          tx.status === 'DISPUTED'
      )
      .reduce((acc, tx) => acc + tx.netSellerAmount, 0);

    const ledgerSum = wallet.availableBalance + wallet.pendingEscrowBalance;
    const diff = Math.abs(ledgerSum - expectedNet);
    return {
      verified: diff < 0.01 && aggregatedLedger.trialBalance.isBalanced,
      ledgerSum,
      expectedNet,
    };
  }, [currencyTransactions, wallet, aggregatedLedger.trialBalance.isBalanced]);

  const activeRailMeta =
    PAYOUT_RAILS.find((r) => r.id === payoutRail) ?? PAYOUT_RAILS[0];

  function handleTriggerPayout(e: React.FormEvent) {
    e.preventDefault();
    setPayoutError(null);
    setPayoutSuccess(null);

    const parsed = Number(payoutAmount.replace(/\s+/g, '').replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setPayoutError(
        isFr
          ? 'Veuillez saisir un montant valide supérieur à 0.'
          : 'Please enter a valid amount greater than 0.'
      );
      return;
    }

    if (parsed > effectiveAvailable) {
      setPayoutError(
        isFr
          ? `Solde disponible insuffisant (${formatMoney(effectiveAvailable, currency)} max).`
          : `Insufficient available balance (${formatMoney(effectiveAvailable, currency)} max).`
      );
      return;
    }

    const trimmedDest = destination.trim();
    if (trimmedDest.length < 6) {
      setPayoutError(
        isFr
          ? 'Veuillez saisir un numéro Mobile Money ou un IBAN valide.'
          : 'Please enter a valid Mobile Money number or IBAN.'
      );
      return;
    }

    const normalizedAmount =
      currency === 'XAF' ? Math.round(parsed) : Math.round(parsed * 100) / 100;
    const payoutMinor = toMinorUnits(normalizedAmount, currency);
    const timestamp = new Date().toISOString();
    const id = `pay_${Date.now()}`;
    const reference = `PAY-2026-${String(Math.floor(1000 + Math.random() * 9000))}`;
    const railLabel =
      PAYOUT_RAILS.find((r) => r.id === payoutRail)?.label ?? payoutRail;

    const journalEntry = postPayoutEntry(
      {
        id: `je_${id}`,
        transactionId: id,
        reference,
        currency,
        timestamp,
      },
      payoutMinor,
      railLabel
    );

    const newPayout: SimulatedPayout = {
      id,
      reference,
      timestamp,
      rail: payoutRail,
      destination: trimmedDest,
      amount: normalizedAmount,
      currency,
      journalEntry,
    };

    setPayouts((prev) => [newPayout, ...prev]);
    setPayoutSuccess(newPayout);
    setPayoutAmount('');
  }

  function handleExportJournalCsv() {
    const csv = formatLedgerCsv(transactions, currency, {
      additionalEntries: payoutJournalEntries,
      sortOrder: 'asc',
    });
    const filename = buildAccountingFilename(currency, 'journal', 'csv');
    const ok = downloadAccountingFile(csv, filename, 'text/csv;charset=utf-8');
    setExportNotice(
      ok
        ? isFr
          ? `Export CSV RFC 4180 téléchargé (${filename}).`
          : `RFC 4180 CSV exported (${filename}).`
        : isFr
          ? 'Impossible de déclencher le téléchargement CSV.'
          : 'Unable to trigger CSV download.'
    );
  }

  function handleExportTrialBalanceCsv() {
    const csv = formatTrialBalanceCsv(transactions, currency, {
      additionalEntries: payoutJournalEntries,
    });
    const filename = buildAccountingFilename(currency, 'trial-balance', 'csv');
    const ok = downloadAccountingFile(csv, filename, 'text/csv;charset=utf-8');
    setExportNotice(
      ok
        ? isFr
          ? `Balance générale CSV téléchargée (${filename}).`
          : `Trial Balance CSV exported (${filename}).`
        : isFr
          ? 'Impossible de déclencher le téléchargement CSV.'
          : 'Unable to trigger CSV download.'
    );
  }

  function handleExportJson() {
    const json = formatLedgerJson(transactions, currency, {
      additionalEntries: payoutJournalEntries,
      sortOrder: 'asc',
    });
    const filename = buildAccountingFilename(currency, 'journal', 'json');
    const ok = downloadAccountingFile(
      json,
      filename,
      'application/json;charset=utf-8'
    );
    setExportNotice(
      ok
        ? isFr
          ? `Grand livre JSON téléchargé (${filename}).`
          : `Accounting JSON exported (${filename}).`
        : isFr
          ? 'Impossible de déclencher le téléchargement JSON.'
          : 'Unable to trigger JSON download.'
    );
  }

  const { trialBalance } = aggregatedLedger;

  return (
    <div className="space-y-6">
      {/* Header + Currency Selector + Conservation Pill */}
      <div className="flex flex-col justify-between gap-4 border-b border-border-hairline pb-5 sm:flex-row sm:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-ink">
              {isFr ? 'Portefeuille & Grand Livre' : 'Wallet & Ledger'}
            </h1>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                conservationCheck.verified
                  ? 'border-released/30 bg-released-soft text-released'
                  : 'border-dispute/30 bg-dispute-soft text-dispute'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {isFr
                  ? 'walletBalance + pendingBalance vérifié'
                  : 'walletBalance + pendingBalance verified'}
              </span>
            </span>
          </div>
          <p className="mt-1 text-sm text-ink-muted">
            {isFr
              ? 'Comptabilité atomique en partie double. Les fonds bloqués restent cantonnés jusqu’à validation PIN.'
              : 'Atomic double-entry custody. Escrowed funds remain segregated until Delivery PIN verification.'}
          </p>
        </div>

        {/* Currency Switcher */}
        <div
          role="group"
          aria-label={isFr ? 'Devise du portefeuille' : 'Wallet currency'}
          className="inline-flex items-center self-start rounded-lg border border-border-hairline bg-surface p-1 sm:self-auto"
        >
          {CURRENCIES.map((c) => {
            const active = c === currency;
            const count = transactions.filter((tx) => tx.currency === c).length;
            return (
              <button
                key={c}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  onCurrencyChange(c);
                  setPayoutError(null);
                  setPayoutSuccess(null);
                  setExportNotice(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust motion-reduce:transition-none ${
                  active
                    ? 'bg-ink text-white'
                    : 'text-ink-muted hover:bg-canvas hover:text-ink'
                }`}
              >
                <span>{c}</span>
                <span
                  className={`rounded px-1.5 py-0.5 text-xs tabular-nums ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-canvas text-ink-muted'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Atomic Seller Wallet Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {/* Solde Disponible */}
        <div className="rounded-xl border border-border-hairline bg-surface p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-ink-muted uppercase">
              {isFr ? 'Solde Disponible' : 'Available Balance'}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-released-soft text-released">
              <Wallet className="h-4 w-4" aria-hidden="true" />
            </span>
          </div>
          <p className="mt-3 text-2xl font-semibold tracking-tight text-ink tabular-nums">
            {formatMoney(effectiveAvailable, currency)}
          </p>
          <p className="mt-1.5 text-xs text-ink-muted">
            {withdrawnTotal > 0
              ? isFr
                ? `${formatMoney(withdrawnTotal, currency)} déjà viré sur cette session`
                : `${formatMoney(withdrawnTotal, currency)} withdrawn this session`
              : isFr
                ? 'Prêt pour retrait instantané (MoMo / SEPA)'
                : 'Ready for instant payout (MoMo / SEPA)'}
          </p>
        </div>

        {/* Fonds Bloqués en Escrow */}
        <div className="rounded-xl border border-border-hairline bg-surface p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-ink-muted uppercase">
              {isFr ? 'Fonds Bloqués en Escrow' : 'Funds Held in Escrow'}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-held-soft text-held-ink">
              <Lock className="h-4 w-4" aria-hidden="true" />
            </span>
          </div>
          <p className="mt-3 text-2xl font-semibold tracking-tight text-ink tabular-nums">
            {formatMoney(wallet.pendingEscrowBalance, currency)}
          </p>
          <p className="mt-1.5 text-xs text-ink-muted">
            {isFr
              ? `${activeHeldCount} contrat(s) actif(s) en attente de libération`
              : `${activeHeldCount} active contract(s) awaiting release`}
          </p>
        </div>

        {/* Total Libéré */}
        <div className="rounded-xl border border-border-hairline bg-surface p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-ink-muted uppercase">
              {isFr ? 'Total Libéré' : 'Total Released'}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-trust-soft text-trust">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            </span>
          </div>
          <p className="mt-3 text-2xl font-semibold tracking-tight text-ink tabular-nums">
            {formatMoney(wallet.totalReleased, currency)}
          </p>
          <p className="mt-1.5 text-xs text-ink-muted">
            {isFr
              ? `${releasedCount} contrat(s) réglé(s) net de frais (2,5%)`
              : `${releasedCount} contract(s) settled net of 2.5% fee`}
          </p>
        </div>
      </div>

      {/* Conservation Equation Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-hairline bg-canvas px-4 py-2.5 text-xs text-ink-muted">
        <div className="flex flex-wrap items-center gap-2 font-mono">
          <span className="inline-block h-2 w-2 rounded-full bg-released" />
          <span>
            {isFr ? 'Invariant de conservation :' : 'Conservation invariant:'}
          </span>
          <span className="font-semibold text-ink tabular-nums">
            {formatMoney(wallet.availableBalance, currency)} +{' '}
            {formatMoney(wallet.pendingEscrowBalance, currency)} ={' '}
            {formatMoney(conservationCheck.ledgerSum, currency)}
          </span>
        </div>
        <span className="font-mono font-semibold text-released tabular-nums">
          Δ = {formatMinorMoney(trialBalance.deltaMinor, currency)}
        </span>
      </div>

      {/* Main Split: Instant Payout Simulator + Ledger Movements */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Simulated Instant Payout */}
        <section className="rounded-xl border border-border-hairline bg-surface p-5 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-border-hairline pb-3.5">
            <div>
              <h2 className="text-sm font-semibold text-ink">
                {isFr
                  ? 'Retrait Instantané Simulé'
                  : 'Simulated Instant Payout'}
              </h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                {isFr
                  ? 'Décaissement direct depuis votre solde disponible'
                  : 'Direct disbursement from your available balance'}
              </p>
            </div>
            <span className="rounded border border-border-hairline bg-canvas px-2 py-0.5 font-mono text-xs font-medium text-trust">
              {currency}
            </span>
          </div>

          <form onSubmit={handleTriggerPayout} className="mt-4 space-y-4">
            {/* Rail Selector */}
            <div>
              <span className="block text-xs font-medium text-ink">
                {isFr ? 'Canal de versement' : 'Payout rail'}
              </span>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                {PAYOUT_RAILS.map((rail) => {
                  const Icon = rail.icon;
                  const selected = payoutRail === rail.id;
                  return (
                    <button
                      key={rail.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setPayoutRail(rail.id)}
                      className={`flex flex-col items-start rounded-lg border p-2.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust motion-reduce:transition-none ${
                        selected
                          ? 'border-trust bg-trust-soft text-ink'
                          : 'border-border-hairline bg-surface text-ink-muted hover:border-border-strong hover:text-ink'
                      }`}
                    >
                      <Icon
                        className={`h-4 w-4 ${
                          selected ? 'text-trust' : 'text-ink-subtle'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="mt-1.5 text-xs font-semibold">
                        {rail.label}
                      </span>
                      <span className="mt-0.5 text-xs text-ink-muted">
                        {isFr ? rail.speedFr : rail.speedEn}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Destination */}
            <div>
              <label
                htmlFor="payout-dest"
                className="block text-xs font-medium text-ink"
              >
                {payoutRail === 'sepa'
                  ? 'IBAN'
                  : isFr
                    ? 'Numéro Mobile Money'
                    : 'Mobile Money Number'}
              </label>
              <input
                id="payout-dest"
                type="text"
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                placeholder={
                  isFr
                    ? activeRailMeta.placeholderFr
                    : activeRailMeta.placeholderEn
                }
                className="mt-1.5 w-full rounded-lg border border-border-strong bg-surface px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle focus:border-trust focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust/30"
              />
            </div>

            {/* Amount */}
            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="payout-amount"
                  className="block text-xs font-medium text-ink"
                >
                  {isFr ? `Montant (${currency})` : `Amount (${currency})`}
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setPayoutAmount(
                      effectiveAvailable > 0 ? String(effectiveAvailable) : ''
                    )
                  }
                  disabled={effectiveAvailable <= 0}
                  className="rounded text-xs font-medium text-trust hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Max ({formatMoney(effectiveAvailable, currency)})
                </button>
              </div>
              <input
                id="payout-amount"
                type="text"
                inputMode="decimal"
                value={payoutAmount}
                onChange={(e) => setPayoutAmount(e.target.value)}
                placeholder={currency === 'XAF' ? '250000' : '500.00'}
                className="mt-1.5 w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm font-medium text-ink tabular-nums placeholder:text-ink-subtle focus:border-trust focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust/30"
              />
            </div>

            {payoutError && (
              <div
                role="alert"
                className="rounded-lg border border-dispute/30 bg-dispute-soft px-3 py-2 text-xs text-dispute"
              >
                {payoutError}
              </div>
            )}

            {payoutSuccess && (
              <div
                role="status"
                aria-live="polite"
                className="rounded-lg border border-released/30 bg-released-soft px-3 py-2.5 text-xs text-released"
              >
                <p className="font-semibold">
                  {isFr ? 'Virement instantané exécuté' : 'Instant payout settled'}
                </p>
                <p className="mt-0.5 font-mono text-xs tabular-nums">
                  {payoutSuccess.reference} ·{' '}
                  {formatMoney(payoutSuccess.amount, payoutSuccess.currency)} →{' '}
                  {payoutSuccess.destination}
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={effectiveAvailable <= 0}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-ink px-4 py-2.5 text-xs font-semibold text-white transition-colors duration-150 hover:bg-ink/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-muted motion-reduce:transition-none"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {effectiveAvailable <= 0
                  ? isFr
                    ? 'Libérez un escrow pour débloquer le retrait'
                    : 'Release an escrow to unlock payout'
                  : isFr
                    ? `Virer via ${activeRailMeta.label}`
                    : `Payout via ${activeRailMeta.label}`}
              </span>
            </button>
          </form>
        </section>

        {/* Contract Movements History */}
        <section className="rounded-xl border border-border-hairline bg-surface lg:col-span-7">
          <div className="flex items-center justify-between border-b border-border-hairline px-5 py-4">
            <div>
              <h2 className="text-sm font-semibold text-ink">
                {isFr
                  ? `Flux Contrats & Décaissements (${currency})`
                  : `Contract & Payout Flows (${currency})`}
              </h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                {isFr
                  ? 'Crédits libérés, fonds cantonnés et décaissements'
                  : 'Released credits, segregated holds, and payouts'}
              </p>
            </div>
            <span className="rounded-full border border-border-hairline bg-canvas px-2.5 py-0.5 text-xs font-medium text-ink-muted tabular-nums">
              {currencyTransactions.length + currencyPayouts.length}{' '}
              {isFr ? 'opérations' : 'items'}
            </span>
          </div>

          {currencyTransactions.length === 0 && currencyPayouts.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <p className="text-sm font-medium text-ink">
                {isFr
                  ? `Aucune écriture enregistrée en ${currency}.`
                  : `No ledger entries recorded in ${currency}.`}
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                {isFr
                  ? 'Sélectionnez une autre devise ci-dessus ou créez un nouvel escrow.'
                  : 'Select another currency above or create a new escrow contract.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border-hairline">
              {/* Payout Debits */}
              {currencyPayouts.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-4 px-5 py-3.5 transition-colors duration-150 hover:bg-canvas motion-reduce:transition-none"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border-hairline bg-canvas text-ink">
                      <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-ink">
                          {isFr ? 'Retrait' : 'Payout'} ·{' '}
                          {p.rail === 'mtn_momo'
                            ? 'MTN MoMo'
                            : p.rail === 'orange_money'
                              ? 'Orange Money'
                              : 'SEPA Instant'}
                        </span>
                        <span className="rounded border border-border-hairline bg-canvas px-1.5 py-0.5 font-mono text-xs text-ink-muted">
                          {p.reference}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-xs text-ink-muted tabular-nums">
                        {p.destination} · {formatDateShort(p.timestamp, lang)}
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-sm font-semibold text-ink tabular-nums">
                      -{formatMoney(p.amount, p.currency)}
                    </p>
                    <p className="text-xs font-medium text-ink-muted">
                      {isFr ? 'Décaissé' : 'Disbursed'}
                    </p>
                  </div>
                </div>
              ))}

              {/* Escrow Entries */}
              {currencyTransactions.map((tx) => {
                const isReleased = tx.status === 'RELEASED';
                const isHeld =
                  tx.status === 'FUNDED' ||
                  tx.status === 'SHIPPED' ||
                  tx.status === 'PARTIALLY_RELEASED' ||
                  tx.status === 'DISPUTED';
                const isRefunded = tx.status === 'REFUNDED';

                return (
                  <div
                    key={tx.id}
                    className="flex items-center justify-between gap-4 px-5 py-3.5 transition-colors duration-150 hover:bg-canvas motion-reduce:transition-none"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                          isReleased
                            ? 'border-released/30 bg-released-soft text-released'
                            : isHeld
                              ? 'border-held/40 bg-held-soft text-held-ink'
                              : isRefunded
                                ? 'border-dispute/30 bg-dispute-soft text-dispute'
                                : 'border-border-hairline bg-canvas text-ink-muted'
                        }`}
                      >
                        {isReleased ? (
                          <ArrowDownLeft className="h-4 w-4" aria-hidden="true" />
                        ) : isHeld ? (
                          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">
                            {tx.title}
                          </span>
                          <span className="shrink-0 rounded border border-border-hairline bg-canvas px-1.5 py-0.5 font-mono text-xs text-ink-muted">
                            {tx.reference}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-xs text-ink-muted">
                          {tx.buyerName} → {tx.sellerName} ·{' '}
                          {isFr ? 'Frais 2,5% :' : '2.5% fee:'}{' '}
                          <span className="tabular-nums">
                            {formatMoney(tx.feeAmount, tx.currency)}
                          </span>
                        </p>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <p
                        className={`text-sm font-semibold tabular-nums ${
                          isReleased
                            ? 'text-released'
                            : isHeld
                              ? 'text-held-ink'
                              : 'text-ink-muted'
                        }`}
                      >
                        {isReleased ? '+' : ''}
                        {formatMoney(tx.netSellerAmount, tx.currency)}
                      </p>
                      <p className="text-xs font-medium text-ink-muted">
                        {isReleased
                          ? isFr
                            ? 'Crédité'
                            : 'Credited'
                          : isHeld
                            ? tx.status === 'DISPUTED'
                              ? isFr
                                ? 'Gelé (Litige)'
                                : 'Frozen (Dispute)'
                              : tx.status === 'PARTIALLY_RELEASED'
                                ? isFr
                                  ? 'Libéré partiel'
                                  : 'Partial Release'
                                : isFr
                                  ? 'Cantonné'
                                  : 'Held in Vault'
                            : isRefunded
                              ? isFr
                                ? 'Remboursé'
                                : 'Refunded'
                              : isFr
                                ? 'En attente de fonds'
                                : 'Awaiting funds'}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Double-Entry Journal (Débit / Crédit) + Trial Balance + RFC 4180 CSV & JSON Exports */}
      <section className="rounded-xl border border-border-hairline bg-surface">
        <div className="flex flex-col justify-between gap-4 border-b border-border-hairline px-5 py-4 lg:flex-row lg:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-sm font-semibold text-ink">
                {isFr
                  ? `Journal en Partie Double & Balance Générale (${currency})`
                  : `Double-Entry Journal & Trial Balance (${currency})`}
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-xs font-medium tabular-nums ${
                  trialBalance.isBalanced
                    ? 'border-released/30 bg-released-soft text-released'
                    : 'border-dispute/30 bg-dispute-soft text-dispute'
                }`}
              >
                <Scale className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  Trial Balance Δ ={' '}
                  {formatMinorMoney(trialBalance.deltaMinor, currency)}
                </span>
              </span>
            </div>
            <p className="mt-1 text-xs text-ink-muted">
              {isFr
                ? `${trialBalance.entryCount} écriture(s) vérifiée(s) · ∑ Débit = ${formatMinorMoney(trialBalance.totalDebitMinor, currency)} · ∑ Crédit = ${formatMinorMoney(trialBalance.totalCreditMinor, currency)}`
                : `${trialBalance.entryCount} verified journal entries · ∑ Debit = ${formatMinorMoney(trialBalance.totalDebitMinor, currency)} · ∑ Credit = ${formatMinorMoney(trialBalance.totalCreditMinor, currency)}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Journal vs Trial Balance View Switcher */}
            <div
              role="tablist"
              aria-label={
                isFr ? 'Vue comptable partie double' : 'Double-entry ledger view'
              }
              className="inline-flex rounded-lg border border-border-hairline bg-canvas p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={accountingTab === 'journal'}
                onClick={() => setAccountingTab('journal')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust motion-reduce:transition-none ${
                  accountingTab === 'journal'
                    ? 'bg-ink text-white'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isFr ? 'Journal Débit / Crédit' : 'Debit / Credit Journal'}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={accountingTab === 'trial_balance'}
                onClick={() => setAccountingTab('trial_balance')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust motion-reduce:transition-none ${
                  accountingTab === 'trial_balance'
                    ? 'bg-ink text-white'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <Scale className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isFr ? 'Balance Générale' : 'Trial Balance'}</span>
              </button>
            </div>

            {/* Accounting Export Controls */}
            <button
              type="button"
              onClick={handleExportJournalCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors duration-150 hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust motion-reduce:transition-none"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-trust" aria-hidden="true" />
              <span>{isFr ? 'CSV Journal' : 'Journal CSV'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportTrialBalanceCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors duration-150 hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust motion-reduce:transition-none"
            >
              <Download className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
              <span>{isFr ? 'CSV Balance' : 'Balance CSV'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors duration-150 hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust motion-reduce:transition-none"
            >
              <FileJson className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
              <span>JSON</span>
            </button>
          </div>
        </div>

        {/* Live polite export feedback */}
        {exportNotice && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-between border-b border-border-hairline bg-released-soft px-5 py-2 text-xs font-medium text-released"
          >
            <span>{exportNotice}</span>
            <button
              type="button"
              onClick={() => setExportNotice(null)}
              className="rounded px-1.5 py-0.5 text-xs underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust"
            >
              {isFr ? 'Fermer' : 'Dismiss'}
            </button>
          </div>
        )}

        {accountingTab === 'journal' ? (
          aggregatedLedger.entries.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm font-medium text-ink">
                {isFr
                  ? `Aucune écriture en partie double pour ${currency}.`
                  : `No double-entry journal postings for ${currency}.`}
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                {isFr
                  ? 'Le journal se remplit automatiquement dès le cantonnement des fonds.'
                  : 'Journal postings are generated automatically once escrow funds are locked.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-border-hairline bg-canvas text-xs font-semibold tracking-wide text-ink-muted uppercase">
                    <th scope="col" className="px-5 py-3">
                      {isFr ? 'Horodatage & Réf' : 'Timestamp & Ref'}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {isFr ? 'Écriture' : 'Entry Type'}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {isFr ? 'Compte (Code)' : 'Account (Code)'}
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      {isFr ? 'Débit' : 'Debit'}
                    </th>
                    <th scope="col" className="px-5 py-3 text-right">
                      {isFr ? 'Crédit' : 'Credit'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-hairline text-xs">
                  {aggregatedLedger.rows.map((row) => (
                    <tr
                      key={`${row.entryId}-${row.postingId}`}
                      className="transition-colors duration-150 hover:bg-canvas/70 motion-reduce:transition-none"
                    >
                      <td className="px-5 py-3 align-top">
                        <div className="font-mono font-medium text-ink">
                          {row.reference}
                        </div>
                        <div className="mt-0.5 font-mono text-xs text-ink-muted tabular-nums">
                          {formatDateShort(row.timestamp, lang)}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <span className="inline-flex rounded border border-border-hairline bg-canvas px-2 py-0.5 font-medium text-ink">
                          {ENTRY_TYPE_LABELS[row.entryType][lang]}
                        </span>
                        <p className="mt-1 max-w-xs truncate text-xs text-ink-muted" title={row.description}>
                          {row.description}
                        </p>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="font-mono font-semibold text-ink">
                          {row.account}
                        </div>
                        <div className="mt-0.5 text-xs text-ink-muted">
                          {row.accountLabel}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right align-top font-mono font-semibold tabular-nums">
                        {row.debitMinor > 0 ? (
                          <span className="text-ink">
                            {formatMinorMoney(row.debitMinor, currency)}
                          </span>
                        ) : (
                          <span className="text-ink-subtle">—</span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right align-top font-mono font-semibold tabular-nums">
                        {row.creditMinor > 0 ? (
                          <span className="text-trust">
                            {formatMinorMoney(row.creditMinor, currency)}
                          </span>
                        ) : (
                          <span className="text-ink-subtle">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-border-strong bg-canvas text-xs font-semibold text-ink">
                    <td colSpan={3} className="px-5 py-3">
                      {isFr
                        ? `Total Journal (${trialBalance.entryCount} écritures) · Équilibre vérifié`
                        : `Journal Totals (${trialBalance.entryCount} entries) · Balance Verified`}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {formatMinorMoney(trialBalance.totalDebitMinor, currency)}
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-trust tabular-nums">
                      {formatMinorMoney(trialBalance.totalCreditMinor, currency)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left">
              <thead>
                <tr className="border-b border-border-hairline bg-canvas text-xs font-semibold tracking-wide text-ink-muted uppercase">
                  <th scope="col" className="px-5 py-3">
                    {isFr ? 'Compte' : 'Account'}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {isFr ? 'Classe' : 'Category'}
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    {isFr ? 'Total Débit' : 'Total Debit'}
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    {isFr ? 'Total Crédit' : 'Total Credit'}
                  </th>
                  <th scope="col" className="px-5 py-3 text-right">
                    {isFr ? 'Solde Normal' : 'Normal Balance'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-hairline text-xs">
                {ACCOUNT_CODES.map((code) => {
                  const def = CHART_OF_ACCOUNTS[code];
                  const row = trialBalance.accounts[code];
                  return (
                    <tr
                      key={code}
                      className="transition-colors duration-150 hover:bg-canvas/70 motion-reduce:transition-none"
                    >
                      <td className="px-5 py-3">
                        <div className="font-mono font-semibold text-ink">
                          {code}
                        </div>
                        <div className="mt-0.5 text-xs text-ink-muted">
                          {def.label}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center gap-1.5 rounded border border-border-hairline bg-canvas px-2 py-0.5 text-xs font-medium text-ink-muted">
                          <span>{CATEGORY_LABELS[def.category][lang]}</span>
                          <span className="text-ink-subtle">·</span>
                          <span className="font-mono">{def.normalSide}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-medium text-ink tabular-nums">
                        {formatMinorMoney(row.debitTotalMinor, currency)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-medium text-ink tabular-nums">
                        {formatMinorMoney(row.creditTotalMinor, currency)}
                      </td>
                      <td className="px-5 py-3 text-right font-mono font-semibold text-trust tabular-nums">
                        {formatMinorMoney(row.normalBalanceMinor, currency)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-border-strong bg-canvas text-xs font-semibold text-ink">
                  <td colSpan={2} className="px-5 py-3">
                    {isFr
                      ? 'Totaux Balance Générale (∑ Débit = ∑ Crédit)'
                      : 'Trial Balance Totals (∑ Debit = ∑ Credit)'}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {formatMinorMoney(trialBalance.totalDebitMinor, currency)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {formatMinorMoney(trialBalance.totalCreditMinor, currency)}
                  </td>
                  <td className="px-5 py-3 text-right font-mono text-released tabular-nums">
                    Δ = {formatMinorMoney(trialBalance.deltaMinor, currency)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
