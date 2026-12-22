'use client';

import { useEffect, useState, type FormEvent } from 'react';
import {
  CreditCard,
  Lock,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import {
  ESCROW_FEE_RATE,
  createEscrowTransaction,
  formatMoney,
} from '@/lib/escrow-engine';
import type {
  Currency,
  EscrowTransaction,
  Lang,
  PaymentRail,
} from '@/lib/types';

type CreateEscrowModalProps = {
  lang: Lang;
  onClose: () => void;
  onCreated: (tx: EscrowTransaction) => void;
};

const CATEGORIES: Record<Lang, string[]> = {
  fr: [
    'Électronique & Social Commerce',
    'Freelance & Prestations Digitales',
    'Logistique B2B & Import',
    'Caution & Immobilier',
    'Véhicules & Équipements',
  ],
  en: [
    'Electronics & High-Ticket Social Commerce',
    'Freelance & Digital Services',
    'B2B Cross-Border Logistics',
    'Real Estate & Security Deposit',
    'Vehicles & Industrial Equipment',
  ],
};

const RAIL_OPTIONS: {
  id: PaymentRail;
  labelFr: string;
  labelEn: string;
  sub: string;
}[] = [
  {
    id: 'mtn_momo',
    labelFr: 'MTN MoMo',
    labelEn: 'MTN MoMo',
    sub: 'CEMAC / West Africa',
  },
  {
    id: 'orange_money',
    labelFr: 'Orange Money',
    labelEn: 'Orange Money',
    sub: 'Instant Mobile Vault',
  },
  {
    id: 'card_stripe',
    labelFr: 'Carte / Stripe',
    labelEn: 'Card / Stripe',
    sub: 'Visa · Mastercard · SEPA',
  },
];

const COPY = {
  fr: {
    badge: 'Nouveau contrat séquestre',
    heading: 'Créer un lien EscrowLink',
    subtitle:
      'Générez un lien de paiement protégé avec code PIN de livraison à 6 chiffres et journal d’audit immuable.',
    titleLabel: 'Objet de la transaction',
    titlePlaceholder: 'Ex. iPhone 16 Pro Max 256 Go — Livraison Douala',
    categoryLabel: 'Catégorie',
    buyerLabel: 'Nom de l’acheteur',
    buyerPlaceholder: 'Ex. Yannick Mbarga',
    sellerLabel: 'Nom du vendeur',
    sellerPlaceholder: 'Ex. Kribi Mobile Store SARL',
    amountLabel: 'Montant brut',
    currencyLabel: 'Devise',
    railLabel: 'Rail de règlement',
    breakdownTitle: 'Ventilation séquestre en temps réel',
    gross: 'Montant bloqué en séquestre',
    fee: 'Commission de protection (2,5%)',
    net: 'Net versé au vendeur à la libération',
    cancel: 'Annuler',
    submit: 'Créer le lien séquestre',
    submitting: 'Création en cours...',
    errTitle: 'Veuillez saisir un intitulé d’au moins 3 caractères.',
    errParties: 'Veuillez renseigner le nom de l’acheteur et du vendeur.',
    errAmount: 'Veuillez indiquer un montant valide supérieur à 0.',
  },
  en: {
    badge: 'New Escrow Contract',
    heading: 'Create an EscrowLink',
    subtitle:
      'Generate a protected payment link with a private 6-digit buyer Delivery PIN and immutable settlement ledger.',
    titleLabel: 'Transaction Title',
    titlePlaceholder: 'e.g. MacBook Pro 14" M3 — Milestone Delivery',
    categoryLabel: 'Category',
    buyerLabel: 'Buyer Name',
    buyerPlaceholder: 'e.g. Clara Beaumont',
    sellerLabel: 'Seller Name',
    sellerPlaceholder: 'e.g. Douala Tech Vault SARL',
    amountLabel: 'Gross Amount',
    currencyLabel: 'Currency',
    railLabel: 'Payment Rail',
    breakdownTitle: 'Live Escrow Settlement Breakdown',
    gross: 'Gross Escrow Lock',
    fee: 'Escrow Protection Fee (2.5%)',
    net: 'Net Seller Payout on Release',
    cancel: 'Cancel',
    submit: 'Create Escrow Link',
    submitting: 'Creating...',
    errTitle: 'Please enter a transaction title of at least 3 characters.',
    errParties: 'Both buyer and seller names are required.',
    errAmount: 'Please enter a valid amount greater than 0.',
  },
} as const;

function computeFeePreview(amount: number, currency: Currency) {
  if (!Number.isFinite(amount) || amount <= 0) {
    return { gross: 0, fee: 0, net: 0 };
  }
  const round = (v: number) =>
    currency === 'XAF' ? Math.round(v) : Math.round(v * 100) / 100;
  const gross = round(amount);
  const fee = round(gross * ESCROW_FEE_RATE);
  const net = round(gross - fee);
  return { gross, fee, net };
}

export function CreateEscrowModal({
  lang,
  onClose,
  onCreated,
}: CreateEscrowModalProps) {
  const t = COPY[lang];
  const categories = CATEGORIES[lang];

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState(categories[0]);
  const [buyerName, setBuyerName] = useState('');
  const [sellerName, setSellerName] = useState('');
  const [amountRaw, setAmountRaw] = useState('250000');
  const [currency, setCurrency] = useState<Currency>('XAF');
  const [paymentRail, setPaymentRail] = useState<PaymentRail>('mtn_momo');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const numericAmount = Number(amountRaw.replace(/\s+/g, '').replace(',', '.'));
  const preview = computeFeePreview(numericAmount, currency);

  const handleCurrencyChange = (nextCurrency: Currency) => {
    setCurrency(nextCurrency);
    if (nextCurrency === 'XAF' && numericAmount < 5000) {
      setAmountRaw('250000');
    } else if (nextCurrency !== 'XAF' && numericAmount > 50000) {
      setAmountRaw('1200');
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    if (title.trim().length < 3) {
      setError(t.errTitle);
      return;
    }
    if (!buyerName.trim() || !sellerName.trim()) {
      setError(t.errParties);
      return;
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setError(t.errAmount);
      return;
    }

    setIsSubmitting(true);

    const payload = {
      title: title.trim(),
      category: category.trim() || categories[0],
      buyerName: buyerName.trim(),
      sellerName: sellerName.trim(),
      amount: numericAmount,
      currency,
      paymentRail,
    };

    const idempotencyKey =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `create-${crypto.randomUUID()}`
        : `create-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    try {
      const response = await fetch('/api/escrow', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({ operation: 'create', ...payload }),
      });

      const data = (await response.json()) as {
        ok?: boolean;
        transaction?: EscrowTransaction;
        error?: string;
      };

      if (response.ok && data.ok && data.transaction) {
        onCreated(data.transaction);
        onClose();
        return;
      }

      if (data.error) {
        setError(data.error);
        setIsSubmitting(false);
        return;
      }
    } catch {
      // Fallback to local deterministic engine if API route is unavailable
    }

    const fallbackTx = createEscrowTransaction(payload);
    onCreated(fallbackTx);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1220]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-escrow-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-6 py-4">
          <div>
            <div className="mb-1 inline-flex items-center gap-1.5 rounded-full border border-[#0F766E]/20 bg-[#0F766E]/10 px-2.5 py-0.5 text-[11px] font-semibold tracking-wide text-[#0F766E] uppercase">
              <ShieldCheck className="h-3.5 w-3.5" />
              {t.badge}
            </div>
            <h2
              id="create-escrow-title"
              className="text-lg font-semibold tracking-tight text-[#0B1220]"
            >
              {t.heading}
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">{t.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.cancel}
            className="rounded-lg border border-transparent p-1.5 text-slate-500 transition-colors hover:border-[#E2E8F0] hover:bg-white hover:text-[#0B1220]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="max-h-[82vh] overflow-y-auto px-6 py-5">
          <div className="space-y-4">
            {/* Title */}
            <div>
              <label
                htmlFor="escrow-title"
                className="mb-1.5 block text-xs font-medium text-[#0B1220]"
              >
                {t.titleLabel}
              </label>
              <input
                id="escrow-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t.titlePlaceholder}
                required
                className="w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-sm text-[#0B1220] placeholder:text-slate-400 focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/15 focus:outline-none"
              />
            </div>

            {/* Category */}
            <div>
              <label
                htmlFor="escrow-category"
                className="mb-1.5 block text-xs font-medium text-[#0B1220]"
              >
                {t.categoryLabel}
              </label>
              <select
                id="escrow-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-sm text-[#0B1220] focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/15 focus:outline-none"
              >
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            {/* Buyer & Seller */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="escrow-buyer"
                  className="mb-1.5 block text-xs font-medium text-[#0B1220]"
                >
                  {t.buyerLabel}
                </label>
                <input
                  id="escrow-buyer"
                  type="text"
                  value={buyerName}
                  onChange={(e) => setBuyerName(e.target.value)}
                  placeholder={t.buyerPlaceholder}
                  required
                  className="w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-sm text-[#0B1220] placeholder:text-slate-400 focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/15 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="escrow-seller"
                  className="mb-1.5 block text-xs font-medium text-[#0B1220]"
                >
                  {t.sellerLabel}
                </label>
                <input
                  id="escrow-seller"
                  type="text"
                  value={sellerName}
                  onChange={(e) => setSellerName(e.target.value)}
                  placeholder={t.sellerPlaceholder}
                  required
                  className="w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-sm text-[#0B1220] placeholder:text-slate-400 focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/15 focus:outline-none"
                />
              </div>
            </div>

            {/* Amount & Currency */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label
                  htmlFor="escrow-amount"
                  className="mb-1.5 block text-xs font-medium text-[#0B1220]"
                >
                  {t.amountLabel}
                </label>
                <input
                  id="escrow-amount"
                  type="number"
                  min="1"
                  step={currency === 'XAF' ? '1' : '0.01'}
                  value={amountRaw}
                  onChange={(e) => setAmountRaw(e.target.value)}
                  required
                  className="w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-sm font-medium text-[#0B1220] tabular-nums focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/15 focus:outline-none"
                />
              </div>
              <div>
                <span className="mb-1.5 block text-xs font-medium text-[#0B1220]">
                  {t.currencyLabel}
                </span>
                <div className="grid grid-cols-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
                  {(['XAF', 'EUR', 'USD'] as const).map((curr) => (
                    <button
                      key={curr}
                      type="button"
                      onClick={() => handleCurrencyChange(curr)}
                      className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
                        currency === curr
                          ? 'bg-[#0B1220] text-white shadow-xs'
                          : 'text-slate-600 hover:text-[#0B1220]'
                      }`}
                    >
                      {curr}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Payment Rail */}
            <div>
              <span className="mb-1.5 block text-xs font-medium text-[#0B1220]">
                {t.railLabel}
              </span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {RAIL_OPTIONS.map((rail) => {
                  const selected = paymentRail === rail.id;
                  const Icon = rail.id === 'card_stripe' ? CreditCard : Smartphone;
                  return (
                    <button
                      key={rail.id}
                      type="button"
                      onClick={() => setPaymentRail(rail.id)}
                      className={`flex flex-col items-start rounded-lg border p-2.5 text-left transition-all ${
                        selected
                          ? 'border-[#0F766E] bg-[#0F766E]/5 ring-1 ring-[#0F766E]'
                          : 'border-[#E2E8F0] bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <Icon
                          className={`h-3.5 w-3.5 ${
                            selected ? 'text-[#0F766E]' : 'text-slate-500'
                          }`}
                        />
                        <span className="text-xs font-semibold text-[#0B1220]">
                          {lang === 'fr' ? rail.labelFr : rail.labelEn}
                        </span>
                      </div>
                      <span className="mt-0.5 text-[11px] text-slate-500">
                        {rail.sub}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Live 2.5% Fee Breakdown */}
            <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                  {t.breakdownTitle}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0F766E]">
                  <Lock className="h-3 w-3" />
                  2.5%
                </span>
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between text-slate-600">
                  <span>{t.gross}</span>
                  <span className="font-medium text-[#0B1220] tabular-nums">
                    {formatMoney(preview.gross, currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>{t.fee}</span>
                  <span className="font-medium text-[#D97706] tabular-nums">
                    -{formatMoney(preview.fee, currency)}
                  </span>
                </div>
                <div className="my-2 border-t border-[#E2E8F0]" />
                <div className="flex items-center justify-between text-sm font-semibold">
                  <span className="text-[#0B1220]">{t.net}</span>
                  <span className="text-[#15803D] tabular-nums">
                    {formatMoney(preview.net, currency)}
                  </span>
                </div>
              </div>
            </div>

            {error && (
              <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/5 px-3 py-2 text-xs font-medium text-[#DC2626]">
                {error}
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="mt-5 flex items-center justify-end gap-2.5 border-t border-[#E2E8F0] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#E2E8F0] bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-[#F8FAFC]"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#0D635C] disabled:opacity-60"
            >
              <ShieldCheck className="h-4 w-4" />
              {isSubmitting ? t.submitting : t.submit}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
