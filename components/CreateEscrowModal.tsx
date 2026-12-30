'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Layers,
  Lock,
  Plus,
  Scale,
  ShieldCheck,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { FxPreviewCard } from '@/components/FxPreviewCard';
import {
  MAX_MILESTONES,
  MIN_MILESTONES,
  createEscrowTransaction,
  formatMoney,
} from '@/lib/escrow-engine';
import { defaultTargetCurrencyForSource } from '@/lib/fx-preview';
import {
  MILESTONE_PRESETS,
  computeEscrowPreviewBreakdown,
  createEmptyMilestoneDraft,
  createMilestoneDraftsFromPreset,
  evaluateMilestoneDrafts,
  rebalanceMilestonePercentages,
  type MilestoneDraft,
  type MilestonePresetId,
} from '@/lib/milestone-builder';
import type {
  Currency,
  EscrowMode,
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

const SEGMENT_TONES = [
  'bg-trust',
  'bg-ink',
  'bg-released',
  'bg-amber-700',
  'bg-trust-hover',
] as const;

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
    modeLabel: 'Structure de libération',
    singleTitle: 'Paiement Unique',
    singleDesc: '100 % libéré à la validation d’un code PIN unique.',
    milestoneTitle: 'Jalons Progressifs',
    milestoneDesc: '30/40/30 % ou sur mesure · 1 PIN unique par étape.',
    presetsLabel: 'Modèles rapides',
    scheduleTitle: 'Échéancier des jalons',
    addMilestone: 'Ajouter un jalon',
    rebalance: 'Équilibrer 100 %',
    milestonePlaceholder: 'Intitulé du jalon',
    removeMilestone: 'Supprimer ce jalon',
    sumValid: 'Total : 100 % · Équilibré',
    sumMissing: 'Total :',
    remainingShort: 'restant',
    excessShort: 'en excès',
    railLabel: 'Rail de règlement',
    breakdownTitle: 'Ventilation séquestre en temps réel',
    gross: 'Montant bloqué en séquestre',
    fee: 'Commission de protection (2,5%)',
    net: 'Net versé au vendeur à la libération',
    milestoneNetPrefix: 'Net jalon',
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
    modeLabel: 'Release Structure',
    singleTitle: 'Single Payment',
    singleDesc: '100% released upon a single 6-digit Delivery PIN.',
    milestoneTitle: 'Staged Milestones',
    milestoneDesc: '30/40/30% or custom · distinct PIN per stage.',
    presetsLabel: 'Quick templates',
    scheduleTitle: 'Milestone schedule',
    addMilestone: 'Add milestone',
    rebalance: 'Rebalance 100%',
    milestonePlaceholder: 'Milestone title',
    removeMilestone: 'Remove milestone',
    sumValid: 'Total: 100% · Balanced',
    sumMissing: 'Total:',
    remainingShort: 'remaining',
    excessShort: 'over',
    railLabel: 'Payment Rail',
    breakdownTitle: 'Live Escrow Settlement Breakdown',
    gross: 'Gross Escrow Lock',
    fee: 'Escrow Protection Fee (2.5%)',
    net: 'Net Seller Payout on Release',
    milestoneNetPrefix: 'Stage net',
    cancel: 'Cancel',
    submit: 'Create Escrow Link',
    submitting: 'Creating...',
    errTitle: 'Please enter a transaction title of at least 3 characters.',
    errParties: 'Both buyer and seller names are required.',
    errAmount: 'Please enter a valid amount greater than 0.',
  },
} as const;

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
  const [fxTargetCurrency, setFxTargetCurrency] = useState<Currency>(() =>
    defaultTargetCurrencyForSource('XAF')
  );
  const [paymentRail, setPaymentRail] = useState<PaymentRail>('mtn_momo');
  const [escrowMode, setEscrowMode] = useState<EscrowMode>('SINGLE');
  const [activePreset, setActivePreset] =
    useState<MilestonePresetId | null>('standard_30_40_30');
  const [milestoneDrafts, setMilestoneDrafts] = useState<MilestoneDraft[]>(() =>
    createMilestoneDraftsFromPreset('standard_30_40_30', lang)
  );
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    titleInputRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);

        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus?.();
    };
  }, [onClose]);

  const numericAmount = Number(amountRaw.replace(/\s+/g, '').replace(',', '.'));

  const milestoneValidation = useMemo(
    () => evaluateMilestoneDrafts(milestoneDrafts, lang),
    [milestoneDrafts, lang]
  );

  const preview = useMemo(
    () =>
      computeEscrowPreviewBreakdown(
        numericAmount,
        currency,
        escrowMode,
        milestoneValidation.normalizedInputs
      ),
    [numericAmount, currency, escrowMode, milestoneValidation.normalizedInputs]
  );

  const handleCurrencyChange = (nextCurrency: Currency) => {
    setCurrency(nextCurrency);
    if (fxTargetCurrency === nextCurrency) {
      setFxTargetCurrency(defaultTargetCurrencyForSource(nextCurrency));
    }
    if (nextCurrency === 'XAF' && numericAmount < 5000) {
      setAmountRaw('250000');
    } else if (nextCurrency !== 'XAF' && numericAmount > 50000) {
      setAmountRaw('1200');
    }
  };

  const handleSelectMode = (nextMode: EscrowMode) => {
    setEscrowMode(nextMode);
    setError(null);
    if (nextMode === 'MILESTONE' && milestoneDrafts.length < MIN_MILESTONES) {
      setActivePreset('standard_30_40_30');
      setMilestoneDrafts(
        createMilestoneDraftsFromPreset('standard_30_40_30', lang)
      );
    }
  };

  const handleApplyPreset = (presetId: MilestonePresetId) => {
    setActivePreset(presetId);
    setMilestoneDrafts(createMilestoneDraftsFromPreset(presetId, lang));
    setError(null);
  };

  const handleUpdateMilestone = (
    id: string,
    patch: Partial<Pick<MilestoneDraft, 'title' | 'percentageRaw'>>
  ) => {
    setActivePreset(null);
    setError(null);
    setMilestoneDrafts((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  };

  const handleAddMilestone = () => {
    if (milestoneDrafts.length >= MAX_MILESTONES) return;
    setActivePreset(null);
    setError(null);
    const suggested =
      milestoneValidation.remainingPercentage > 0
        ? milestoneValidation.remainingPercentage
        : 10;
    setMilestoneDrafts((prev) => [
      ...prev,
      createEmptyMilestoneDraft(prev.length + 1, lang, suggested),
    ]);
  };

  const handleRemoveMilestone = (id: string) => {
    if (milestoneDrafts.length <= MIN_MILESTONES) return;
    setActivePreset(null);
    setError(null);
    setMilestoneDrafts((prev) => prev.filter((item) => item.id !== id));
  };

  const handleRebalance = () => {
    setActivePreset(null);
    setError(null);
    setMilestoneDrafts((prev) => rebalanceMilestonePercentages(prev));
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

    if (
      escrowMode === 'MILESTONE' &&
      (!milestoneValidation.isValid || !milestoneValidation.normalizedInputs)
    ) {
      setError(
        milestoneValidation.summaryError ??
          (lang === 'fr'
            ? 'La somme des jalons doit être exactement égale à 100 %.'
            : 'Milestone percentages must sum to 100%.')
      );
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
      escrowMode,
      ...(escrowMode === 'MILESTONE' && milestoneValidation.normalizedInputs
        ? { milestones: milestoneValidation.normalizedInputs }
        : {}),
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

  const canSubmit =
    !isSubmitting &&
    (escrowMode === 'SINGLE' || milestoneValidation.isValid);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-escrow-title"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="animate-modal-enter w-full max-w-2xl overflow-hidden rounded-xl border border-border-hairline bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between border-b border-border-hairline bg-canvas px-6 py-4">
          <div>
            <div className="mb-1 inline-flex items-center gap-1.5 rounded-full border border-trust/25 bg-trust-soft px-2.5 py-0.5 text-[11px] font-semibold tracking-wide text-trust uppercase">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              {t.badge}
            </div>
            <h2
              id="create-escrow-title"
              className="text-lg font-semibold tracking-tight text-ink"
            >
              {t.heading}
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">{t.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.cancel}
            className="rounded-lg border border-transparent p-1.5 text-ink-muted transition-colors duration-150 hover:border-border-hairline hover:bg-surface hover:text-ink motion-reduce:transition-none"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Form Body */}
        <form
          onSubmit={handleSubmit}
          className="max-h-[82vh] overflow-y-auto px-6 py-5"
        >
          <div className="space-y-4">
            {/* Title */}
            <div>
              <label
                htmlFor="escrow-title"
                className="mb-1.5 block text-xs font-medium text-ink"
              >
                {t.titleLabel}
              </label>
              <input
                ref={titleInputRef}
                id="escrow-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t.titlePlaceholder}
                required
                className="w-full rounded-lg border border-border-hairline bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:border-trust focus:ring-2 focus:ring-trust/20 focus:outline-none"
              />
            </div>

            {/* Category */}
            <div>
              <label
                htmlFor="escrow-category"
                className="mb-1.5 block text-xs font-medium text-ink"
              >
                {t.categoryLabel}
              </label>
              <select
                id="escrow-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-lg border border-border-hairline bg-surface px-3 py-2 text-sm text-ink focus:border-trust focus:ring-2 focus:ring-trust/20 focus:outline-none"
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
                  className="mb-1.5 block text-xs font-medium text-ink"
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
                  className="w-full rounded-lg border border-border-hairline bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:border-trust focus:ring-2 focus:ring-trust/20 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="escrow-seller"
                  className="mb-1.5 block text-xs font-medium text-ink"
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
                  className="w-full rounded-lg border border-border-hairline bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:border-trust focus:ring-2 focus:ring-trust/20 focus:outline-none"
                />
              </div>
            </div>

            {/* Amount & Currency */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label
                  htmlFor="escrow-amount"
                  className="mb-1.5 block text-xs font-medium text-ink"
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
                  className="w-full rounded-lg border border-border-hairline bg-surface px-3 py-2 text-sm font-medium text-ink tabular-nums focus:border-trust focus:ring-2 focus:ring-trust/20 focus:outline-none"
                />
              </div>
              <div>
                <span className="mb-1.5 block text-xs font-medium text-ink">
                  {t.currencyLabel}
                </span>
                <div className="grid grid-cols-3 rounded-lg border border-border-hairline bg-canvas p-0.5">
                  {(['XAF', 'EUR', 'USD'] as const).map((curr) => (
                    <button
                      key={curr}
                      type="button"
                      aria-pressed={currency === curr}
                      onClick={() => handleCurrencyChange(curr)}
                      className={`rounded-md py-1.5 text-xs font-semibold transition-colors duration-150 motion-reduce:transition-none ${
                        currency === curr
                          ? 'bg-ink text-surface shadow-xs'
                          : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      {curr}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Escrow Release Mode Selector: Single vs Staged Milestones */}
            <div>
              <span
                id="escrow-mode-label"
                className="mb-1.5 block text-xs font-medium text-ink"
              >
                {t.modeLabel}
              </span>
              <div
                role="radiogroup"
                aria-labelledby="escrow-mode-label"
                className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={escrowMode === 'SINGLE'}
                  onClick={() => handleSelectMode('SINGLE')}
                  className={`flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors duration-150 motion-reduce:transition-none ${
                    escrowMode === 'SINGLE'
                      ? 'border-trust bg-trust-soft ring-1 ring-trust'
                      : 'border-border-hairline bg-surface hover:border-border-strong'
                  }`}
                >
                  <div
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
                      escrowMode === 'SINGLE'
                        ? 'border-trust bg-trust text-surface'
                        : 'border-border-hairline bg-canvas text-ink-muted'
                    }`}
                  >
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-ink">
                      {t.singleTitle}
                    </p>
                    <p className="mt-0.5 text-xs leading-snug text-ink-muted">
                      {t.singleDesc}
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={escrowMode === 'MILESTONE'}
                  onClick={() => handleSelectMode('MILESTONE')}
                  className={`flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors duration-150 motion-reduce:transition-none ${
                    escrowMode === 'MILESTONE'
                      ? 'border-trust bg-trust-soft ring-1 ring-trust'
                      : 'border-border-hairline bg-surface hover:border-border-strong'
                  }`}
                >
                  <div
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
                      escrowMode === 'MILESTONE'
                        ? 'border-trust bg-trust text-surface'
                        : 'border-border-hairline bg-canvas text-ink-muted'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-ink">
                      {t.milestoneTitle}
                    </p>
                    <p className="mt-0.5 text-xs leading-snug text-ink-muted">
                      {t.milestoneDesc}
                    </p>
                  </div>
                </button>
              </div>
            </div>

            {/* Milestone Schedule Builder */}
            {escrowMode === 'MILESTONE' && (
              <div className="space-y-3 rounded-lg border border-border-hairline bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-ink">
                      {t.scheduleTitle}
                    </p>
                    <p className="text-xs text-ink-muted">{t.presetsLabel}</p>
                  </div>

                  {/* Live Sum = 100% Badge */}
                  <div
                    role="status"
                    aria-live="polite"
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold tabular-nums ${
                      milestoneValidation.isValid
                        ? 'border-released/30 bg-released-soft text-released'
                        : 'border-dispute/30 bg-dispute-soft text-dispute'
                    }`}
                  >
                    {milestoneValidation.isValid ? (
                      <>
                        <CheckCircle2
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>{t.sumValid}</span>
                      </>
                    ) : (
                      <>
                        <AlertCircle
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>
                          {t.sumMissing} {milestoneValidation.totalPercentage}%
                          {milestoneValidation.remainingPercentage !== 0
                            ? ` (${
                                milestoneValidation.remainingPercentage > 0
                                  ? `+${milestoneValidation.remainingPercentage}% ${t.remainingShort}`
                                  : `${Math.abs(milestoneValidation.remainingPercentage)}% ${t.excessShort}`
                              })`
                            : ''}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* Quick Presets */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {MILESTONE_PRESETS.map((preset) => {
                    const isSelected = activePreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleApplyPreset(preset.id)}
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium tabular-nums transition-colors duration-150 motion-reduce:transition-none ${
                          isSelected
                            ? 'border-trust bg-surface text-trust ring-1 ring-trust'
                            : 'border-border-hairline bg-surface text-ink-muted hover:border-border-strong hover:text-ink'
                        }`}
                      >
                        <span className="font-semibold">{preset.badge}</span>
                        <span>· {preset.label[lang]}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Proportional Visual Bar */}
                <div
                  aria-hidden="true"
                  className="flex h-2 w-full overflow-hidden rounded-full bg-border-hairline"
                >
                  {milestoneValidation.rows.map((row, idx) => {
                    const pct = row.parsedPercentage ?? 0;
                    const clampedPct = Math.max(0, Math.min(100, pct));
                    const toneClass =
                      SEGMENT_TONES[idx % SEGMENT_TONES.length];
                    return (
                      <div
                        key={row.id}
                        style={{ width: `${clampedPct}%` }}
                        className={`h-full transition-all duration-150 motion-reduce:transition-none ${
                          milestoneValidation.totalPercentage > 100
                            ? 'bg-dispute'
                            : toneClass
                        } ${idx > 0 ? 'border-l border-surface' : ''}`}
                      />
                    );
                  })}
                </div>

                {/* Editable Milestone Rows */}
                <div className="space-y-2">
                  {milestoneDrafts.map((draft, idx) => {
                    const evalRow = milestoneValidation.rows[idx];
                    const rowPreview = preview.milestones[idx];
                    return (
                      <div
                        key={draft.id}
                        className="flex flex-wrap items-center gap-2 rounded-lg border border-border-hairline bg-surface p-2 sm:flex-nowrap"
                      >
                        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-canvas font-mono text-xs font-semibold text-ink-muted tabular-nums">
                          #{idx + 1}
                        </span>

                        <input
                          type="text"
                          value={draft.title}
                          onChange={(e) =>
                            handleUpdateMilestone(draft.id, {
                              title: e.target.value,
                            })
                          }
                          placeholder={t.milestonePlaceholder}
                          aria-label={`${t.milestonePlaceholder} #${idx + 1}`}
                          aria-invalid={!evalRow?.titleValid}
                          className={`min-w-0 flex-1 rounded-md border px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-subtle focus:outline-none ${
                            evalRow?.titleValid
                              ? 'border-border-hairline bg-surface focus:border-trust focus:ring-2 focus:ring-trust/20'
                              : 'border-dispute bg-dispute-soft focus:border-dispute focus:ring-2 focus:ring-dispute/20'
                          }`}
                        />

                        <div className="flex items-center gap-1.5">
                          <div className="relative w-20">
                            <input
                              type="number"
                              min={1}
                              max={100}
                              step={1}
                              value={draft.percentageRaw}
                              onChange={(e) =>
                                handleUpdateMilestone(draft.id, {
                                  percentageRaw: e.target.value,
                                })
                              }
                              aria-label={`Percentage #${idx + 1}`}
                              aria-invalid={
                                !evalRow?.percentageValid ||
                                !milestoneValidation.isSumValid
                              }
                              className={`w-full rounded-md border py-1.5 pr-6 pl-2 text-right text-xs font-semibold text-ink tabular-nums focus:outline-none ${
                                evalRow?.percentageValid &&
                                milestoneValidation.isSumValid
                                  ? 'border-border-hairline bg-surface focus:border-trust focus:ring-2 focus:ring-trust/20'
                                  : 'border-dispute bg-dispute-soft focus:border-dispute focus:ring-2 focus:ring-dispute/20'
                              }`}
                            />
                            <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs font-medium text-ink-muted">
                              %
                            </span>
                          </div>

                          <span className="w-24 text-right font-mono text-xs text-ink-muted tabular-nums">
                            {rowPreview
                              ? formatMoney(rowPreview.gross, currency)
                              : '—'}
                          </span>

                          <button
                            type="button"
                            disabled={milestoneDrafts.length <= MIN_MILESTONES}
                            onClick={() => handleRemoveMilestone(draft.id)}
                            aria-label={`${t.removeMilestone} #${idx + 1}`}
                            className="rounded-md p-1.5 text-ink-muted transition-colors duration-150 hover:bg-dispute-soft hover:text-dispute disabled:cursor-not-allowed disabled:opacity-35 motion-reduce:transition-none"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Add / Rebalance Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={milestoneDrafts.length >= MAX_MILESTONES}
                    onClick={handleAddMilestone}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border-hairline bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:border-border-strong hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:transition-none"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.addMilestone}</span>
                  </button>

                  {!milestoneValidation.isSumValid && (
                    <button
                      type="button"
                      onClick={handleRebalance}
                      className="inline-flex items-center gap-1.5 rounded-md border border-trust/30 bg-trust-soft px-2.5 py-1.5 text-xs font-semibold text-trust transition-colors duration-150 hover:bg-trust hover:text-surface motion-reduce:transition-none"
                    >
                      <Scale className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t.rebalance}</span>
                    </button>
                  )}
                </div>

                {milestoneValidation.summaryError && (
                  <p className="text-xs font-medium text-dispute" role="alert">
                    {milestoneValidation.summaryError}
                  </p>
                )}
              </div>
            )}

            {/* Payment Rail */}
            <div>
              <span className="mb-1.5 block text-xs font-medium text-ink">
                {t.railLabel}
              </span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {RAIL_OPTIONS.map((rail) => {
                  const selected = paymentRail === rail.id;
                  const Icon =
                    rail.id === 'card_stripe' ? CreditCard : Smartphone;
                  return (
                    <button
                      key={rail.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setPaymentRail(rail.id)}
                      className={`flex flex-col items-start rounded-lg border p-2.5 text-left transition-colors duration-150 motion-reduce:transition-none ${
                        selected
                          ? 'border-trust bg-trust-soft ring-1 ring-trust'
                          : 'border-border-hairline bg-surface hover:border-border-strong'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <Icon
                          className={`h-3.5 w-3.5 ${
                            selected ? 'text-trust' : 'text-ink-muted'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="text-xs font-semibold text-ink">
                          {lang === 'fr' ? rail.labelFr : rail.labelEn}
                        </span>
                      </div>
                      <span className="mt-0.5 text-xs text-ink-muted">
                        {rail.sub}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Live 2.5% Fee Breakdown (Minor-Unit Exact) */}
            <div className="rounded-lg border border-border-hairline bg-canvas p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-[11px] font-semibold tracking-wide text-ink-muted uppercase">
                  {t.breakdownTitle}
                </span>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-trust tabular-nums">
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  2.5%
                </span>
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between text-ink-muted">
                  <span>{t.gross}</span>
                  <span className="font-medium text-ink tabular-nums">
                    {formatMoney(preview.gross, currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-ink-muted">
                  <span>{t.fee}</span>
                  <span className="font-medium text-held-ink tabular-nums">
                    -{formatMoney(preview.fee, currency)}
                  </span>
                </div>
                <div className="my-2 border-t border-border-hairline" />
                <div className="flex items-center justify-between text-sm font-semibold">
                  <span className="text-ink">{t.net}</span>
                  <span className="text-released tabular-nums">
                    {formatMoney(preview.net, currency)}
                  </span>
                </div>

                {escrowMode === 'MILESTONE' && preview.milestones.length > 0 && (
                  <div className="mt-2.5 space-y-1 border-t border-border-hairline pt-2.5">
                    {preview.milestones.map((ms) => (
                      <div
                        key={ms.index}
                        className="flex items-center justify-between text-xs text-ink-muted"
                      >
                        <span className="truncate pr-2 tabular-nums">
                          #{ms.index} {ms.title} ({ms.percentage}%)
                        </span>
                        <span className="shrink-0 font-mono font-medium text-ink tabular-nums">
                          {t.milestoneNetPrefix} {formatMoney(ms.net, currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Wise-style Live FX Conversion Preview */}
            <FxPreviewCard
              lang={lang}
              amount={numericAmount}
              sourceCurrency={currency}
              targetCurrency={fxTargetCurrency}
              onTargetCurrencyChange={setFxTargetCurrency}
            />

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-dispute/30 bg-dispute-soft px-3 py-2 text-xs font-medium text-dispute"
              >
                {error}
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="mt-5 flex items-center justify-end gap-2.5 border-t border-border-hairline pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-border-hairline bg-surface px-4 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas motion-reduce:transition-none"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="inline-flex items-center gap-2 rounded-lg bg-trust px-4 py-2 text-xs font-semibold text-surface shadow-xs transition-colors duration-150 hover:bg-trust-hover disabled:cursor-not-allowed disabled:opacity-55 motion-reduce:transition-none"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {isSubmitting ? t.submitting : t.submit}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
