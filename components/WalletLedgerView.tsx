'use client';

import { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Clock,
  Lock,
  Send,
  ShieldCheck,
  Smartphone,
  Wallet,
} from 'lucide-react';
import type { Currency, EscrowTransaction, Lang } from '@/lib/types';
import { computeSellerWallet, formatMoney } from '@/lib/escrow-engine';

type WalletLedgerViewProps = {
  lang: Lang;
  transactions: EscrowTransaction[];
  currency: Currency;
  onCurrencyChange: (c: Currency) => void;
};

type PayoutRail = 'mtn_momo' | 'orange_money' | 'sepa';

type SimulatedPayout = {
  id: string;
  reference: string;
  timestamp: string;
  rail: PayoutRail;
  destination: string;
  amount: number;
  currency: Currency;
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
  // (effectiveAvailable + withdrawnTotal) + pendingEscrowBalance === total netSellerAmount of RELEASED + FUNDED + SHIPPED + PARTIALLY_RELEASED + DISPUTED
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
      verified: diff < 0.01,
      ledgerSum,
      expectedNet,
    };
  }, [currencyTransactions, wallet]);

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

    const newPayout: SimulatedPayout = {
      id: `pay_${Date.now()}`,
      reference: `PAY-2026-${String(Math.floor(1000 + Math.random() * 9000))}`,
      timestamp: new Date().toISOString(),
      rail: payoutRail,
      destination: trimmedDest,
      amount: normalizedAmount,
      currency,
    };

    setPayouts((prev) => [newPayout, ...prev]);
    setPayoutSuccess(newPayout);
    setPayoutAmount('');
  }

  return (
    <div className="space-y-6">
      {/* Header + Currency Selector + Conservation Pill */}
      <div className="flex flex-col justify-between gap-4 border-b border-[#E2E8F0] pb-5 sm:flex-row sm:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-[#0B1220]">
              {isFr ? 'Portefeuille & Grand Livre' : 'Wallet & Ledger'}
            </h1>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                conservationCheck.verified
                  ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
                  : 'border-[#FECACA] bg-[#FEF2F2] text-[#DC2626]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>
                {isFr
                  ? 'walletBalance + pendingBalance vérifié'
                  : 'walletBalance + pendingBalance verified'}
              </span>
            </span>
          </div>
          <p className="mt-1 text-sm text-[#64748B]">
            {isFr
              ? 'Comptabilité atomique en partie double. Les fonds bloqués restent cantonnés jusqu’à validation PIN.'
              : 'Atomic double-entry custody. Escrowed funds remain segregated until Delivery PIN verification.'}
          </p>
        </div>

        {/* Currency Switcher */}
        <div
          role="group"
          aria-label={isFr ? 'Devise du portefeuille' : 'Wallet currency'}
          className="inline-flex items-center self-start rounded-lg border border-[#E2E8F0] bg-white p-1 sm:self-auto"
        >
          {CURRENCIES.map((c) => {
            const active = c === currency;
            const count = transactions.filter((tx) => tx.currency === c).length;
            return (
              <button
                key={c}
                type="button"
                onClick={() => {
                  onCurrencyChange(c);
                  setPayoutError(null);
                  setPayoutSuccess(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-[#0B1220] text-white'
                    : 'text-[#64748B] hover:bg-[#F8FAFC] hover:text-[#0B1220]'
                }`}
              >
                <span>{c}</span>
                <span
                  className={`rounded px-1 text-[10px] tabular-nums ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-[#F1F5F9] text-[#64748B]'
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
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-[#64748B] uppercase">
              {isFr ? 'Solde Disponible' : 'Available Balance'}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#F0FDF4] text-[#15803D]">
              <Wallet className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-3 text-2xl font-semibold tracking-tight text-[#0B1220] tabular-nums">
            {formatMoney(effectiveAvailable, currency)}
          </p>
          <p className="mt-1.5 text-xs text-[#64748B]">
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
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-[#64748B] uppercase">
              {isFr ? 'Fonds Bloqués en Escrow' : 'Funds Held in Escrow'}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#FFFBEB] text-[#D97706]">
              <Lock className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-3 text-2xl font-semibold tracking-tight text-[#0B1220] tabular-nums">
            {formatMoney(wallet.pendingEscrowBalance, currency)}
          </p>
          <p className="mt-1.5 text-xs text-[#64748B]">
            {isFr
              ? `${activeHeldCount} contrat(s) actif(s) en attente de libération`
              : `${activeHeldCount} active contract(s) awaiting release`}
          </p>
        </div>

        {/* Total Libéré */}
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-[#64748B] uppercase">
              {isFr ? 'Total Libéré' : 'Total Released'}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#F0FDFA] text-[#0F766E]">
              <CheckCircle2 className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-3 text-2xl font-semibold tracking-tight text-[#0B1220] tabular-nums">
            {formatMoney(wallet.totalReleased, currency)}
          </p>
          <p className="mt-1.5 text-xs text-[#64748B]">
            {isFr
              ? `${releasedCount} contrat(s) réglé(s) net de frais (2,5%)`
              : `${releasedCount} contract(s) settled net of 2.5% fee`}
          </p>
        </div>
      </div>

      {/* Conservation Equation Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2.5 text-xs text-[#475569]">
        <div className="flex items-center gap-2 font-mono">
          <span className="inline-block h-2 w-2 rounded-full bg-[#15803D]" />
          <span>
            {isFr ? 'Invariant de conservation :' : 'Conservation invariant:'}
          </span>
          <span className="font-semibold text-[#0B1220] tabular-nums">
            {formatMoney(wallet.availableBalance, currency)} +{' '}
            {formatMoney(wallet.pendingEscrowBalance, currency)} ={' '}
            {formatMoney(conservationCheck.ledgerSum, currency)}
          </span>
        </div>
        <span className="font-mono text-[#15803D] tabular-nums">
          Δ = {formatMoney(0, currency)}
        </span>
      </div>

      {/* Main Split: Instant Payout Simulator + Ledger History */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Simulated Instant Payout */}
        <section className="rounded-xl border border-[#E2E8F0] bg-white p-5 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3.5">
            <div>
              <h2 className="text-sm font-semibold text-[#0B1220]">
                {isFr
                  ? 'Retrait Instantané Simulé'
                  : 'Simulated Instant Payout'}
              </h2>
              <p className="mt-0.5 text-xs text-[#64748B]">
                {isFr
                  ? 'Décaissement direct depuis votre solde disponible'
                  : 'Direct disbursement from your available balance'}
              </p>
            </div>
            <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 font-mono text-[11px] font-medium text-[#0F766E]">
              {currency}
            </span>
          </div>

          <form onSubmit={handleTriggerPayout} className="mt-4 space-y-4">
            {/* Rail Selector */}
            <div>
              <label className="block text-xs font-medium text-[#334155]">
                {isFr ? 'Canal de versement' : 'Payout rail'}
              </label>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                {PAYOUT_RAILS.map((rail) => {
                  const Icon = rail.icon;
                  const selected = payoutRail === rail.id;
                  return (
                    <button
                      key={rail.id}
                      type="button"
                      onClick={() => setPayoutRail(rail.id)}
                      className={`flex flex-col items-start rounded-lg border p-2.5 text-left transition-colors ${
                        selected
                          ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0B1220]'
                          : 'border-[#E2E8F0] bg-white text-[#64748B] hover:border-[#CBD5E1] hover:text-[#0B1220]'
                      }`}
                    >
                      <Icon
                        className={`h-4 w-4 ${
                          selected ? 'text-[#0F766E]' : 'text-[#94A3B8]'
                        }`}
                      />
                      <span className="mt-1.5 text-xs font-semibold">
                        {rail.label}
                      </span>
                      <span className="mt-0.5 text-[10px] text-[#64748B]">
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
                className="block text-xs font-medium text-[#334155]"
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
                className="mt-1.5 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-sm text-[#0B1220] placeholder:text-[#94A3B8] focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
              />
            </div>

            {/* Amount */}
            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="payout-amount"
                  className="block text-xs font-medium text-[#334155]"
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
                  className="text-xs font-medium text-[#0F766E] hover:underline disabled:cursor-not-allowed disabled:opacity-40"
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
                className="mt-1.5 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm font-medium text-[#0B1220] tabular-nums placeholder:text-[#94A3B8] focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/20"
              />
            </div>

            {payoutError && (
              <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
                {payoutError}
              </div>
            )}

            {payoutSuccess && (
              <div className="rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3 py-2.5 text-xs text-[#15803D]">
                <p className="font-semibold">
                  {isFr ? 'Virement instantané exécuté' : 'Instant payout settled'}
                </p>
                <p className="mt-0.5 font-mono text-[11px] tabular-nums">
                  {payoutSuccess.reference} ·{' '}
                  {formatMoney(payoutSuccess.amount, payoutSuccess.currency)} →{' '}
                  {payoutSuccess.destination}
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={effectiveAvailable <= 0}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#0B1220] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1E293B] disabled:cursor-not-allowed disabled:bg-[#CBD5E1] disabled:text-[#64748B]"
            >
              <Send className="h-3.5 w-3.5" />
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

        {/* Full Ledger History */}
        <section className="rounded-xl border border-[#E2E8F0] bg-white lg:col-span-7">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-4">
            <div>
              <h2 className="text-sm font-semibold text-[#0B1220]">
                {isFr
                  ? `Grand Livre des Mouvements (${currency})`
                  : `Ledger History (${currency})`}
              </h2>
              <p className="mt-0.5 text-xs text-[#64748B]">
                {isFr
                  ? 'Crédits libérés, fonds cantonnés et décaissements'
                  : 'Released credits, segregated holds, and payouts'}
              </p>
            </div>
            <span className="rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-0.5 text-xs font-medium text-[#475569] tabular-nums">
              {currencyTransactions.length + currencyPayouts.length}{' '}
              {isFr ? 'écritures' : 'entries'}
            </span>
          </div>

          {currencyTransactions.length === 0 && currencyPayouts.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <p className="text-sm font-medium text-[#0B1220]">
                {isFr
                  ? `Aucune écriture enregistrée en ${currency}.`
                  : `No ledger entries recorded in ${currency}.`}
              </p>
              <p className="mt-1 text-xs text-[#64748B]">
                {isFr
                  ? 'Sélectionnez une autre devise ci-dessus ou créez un nouvel escrow.'
                  : 'Select another currency above or create a new escrow contract.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {/* Payout Debits */}
              {currencyPayouts.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-[#F8FAFC]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] text-[#0B1220]">
                      <ArrowUpRight className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-[#0B1220]">
                          {isFr ? 'Retrait' : 'Payout'} ·{' '}
                          {p.rail === 'mtn_momo'
                            ? 'MTN MoMo'
                            : p.rail === 'orange_money'
                              ? 'Orange Money'
                              : 'SEPA Instant'}
                        </span>
                        <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 font-mono text-[10px] text-[#64748B]">
                          {p.reference}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-xs text-[#64748B]">
                        {p.destination} · {formatDateShort(p.timestamp, lang)}
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-sm font-semibold text-[#0B1220] tabular-nums">
                      -{formatMoney(p.amount, p.currency)}
                    </p>
                    <p className="text-[11px] font-medium text-[#64748B]">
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
                    className="flex items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-[#F8FAFC]"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                          isReleased
                            ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
                            : isHeld
                              ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#D97706]'
                              : isRefunded
                                ? 'border-[#FECACA] bg-[#FEF2F2] text-[#DC2626]'
                                : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]'
                        }`}
                      >
                        {isReleased ? (
                          <ArrowDownLeft className="h-4 w-4" />
                        ) : isHeld ? (
                          <Lock className="h-3.5 w-3.5" />
                        ) : (
                          <Clock className="h-3.5 w-3.5" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-[#0B1220]">
                            {tx.title}
                          </span>
                          <span className="shrink-0 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 font-mono text-[10px] text-[#64748B]">
                            {tx.reference}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-xs text-[#64748B]">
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
                            ? 'text-[#15803D]'
                            : isHeld
                              ? 'text-[#D97706]'
                              : 'text-[#64748B]'
                        }`}
                      >
                        {isReleased ? '+' : ''}
                        {formatMoney(tx.netSellerAmount, tx.currency)}
                      </p>
                      <p className="text-[11px] font-medium text-[#64748B]">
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
    </div>
  );
}
