'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  CreditCard,
  KeyRound,
  Lock,
  Plus,
  RotateCcw,
  Scale,
  Search,
  ShieldCheck,
  Smartphone,
  Wallet,
} from 'lucide-react';
import { Navbar, type NavTab } from '@/components/Navbar';
import { CreateEscrowModal } from '@/components/CreateEscrowModal';
import { EscrowDetailView } from '@/components/EscrowDetailView';
import { SellerTrustBadge } from '@/components/SellerTrustBadge';
import { WalletLedgerView } from '@/components/WalletLedgerView';
import { WebhookSimulatorPanel } from '@/components/WebhookSimulatorPanel';
import {
  DashboardHydrationSkeleton,
  ToastProvider,
  useToast,
} from '@/components/ToastProvider';
import { buildEscrowTransitionToastContent } from '@/lib/toast-queue';
import {
  SAMPLE_TRANSACTIONS,
  addDisputeEvidence,
  addDisputeMessage,
  formatMoney,
  getMilestoneProgress,
  getRemainingVaultMinor,
  isMilestoneEscrow,
  transitionEscrow,
  type AddDisputeEvidenceInput,
  type AddDisputeMessageInput,
  type EscrowAction,
  type TransitionPayload,
} from '@/lib/escrow-engine';
import { simulateSlaTimeAdvance } from '@/lib/expiry-engine';
import {
  SUPPORTED_FX_CURRENCIES,
  buildConsolidatedVaultSummary,
} from '@/lib/fx-preview';
import {
  computeAllSellerTrustScores,
  computeSellerTrustScore,
  normalizeSellerName,
} from '@/lib/trust-score';
import type {
  ActorView,
  Currency,
  EscrowStatus,
  EscrowTransaction,
  Lang,
  PaymentRail,
} from '@/lib/types';

type FilterTab = 'all' | 'active' | 'disputed' | 'completed';

const STORAGE_KEY = 'escrowlink_transactions_v1';

const STATUS_BADGE: Record<
  EscrowStatus,
  { fr: string; en: string; className: string }
> = {
  CREATED: {
    fr: 'Créé',
    en: 'Created',
    className: 'border-border-strong bg-canvas text-ink-muted',
  },
  FUNDED: {
    fr: 'Fonds bloqués',
    en: 'Funds Locked',
    className: 'border-held/40 bg-held-soft text-held-ink',
  },
  SHIPPED: {
    fr: 'Livré · PIN requis',
    en: 'Delivered · PIN Required',
    className: 'border-trust/35 bg-trust-soft text-trust',
  },
  PARTIALLY_RELEASED: {
    fr: 'Libéré partiel · Jalons',
    en: 'Partial Release · Staged',
    className: 'border-trust/35 bg-trust-soft text-trust',
  },
  RELEASED: {
    fr: 'Libéré',
    en: 'Released',
    className: 'border-released/35 bg-released-soft text-released',
  },
  DISPUTED: {
    fr: 'Litige · Gelé',
    en: 'Disputed · Frozen',
    className: 'border-dispute/35 bg-dispute-soft text-dispute-ink',
  },
  REFUNDED: {
    fr: 'Remboursé',
    en: 'Refunded',
    className: 'border-border-strong bg-canvas text-ink-muted',
  },
};

const RAIL_LABELS: Record<PaymentRail, string> = {
  mtn_momo: 'MTN MoMo',
  orange_money: 'Orange Money',
  card_stripe: 'Card / Stripe',
};

function formatShortDate(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-US', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

function isActiveStatus(status: EscrowStatus): boolean {
  return (
    status === 'CREATED' ||
    status === 'FUNDED' ||
    status === 'SHIPPED' ||
    status === 'PARTIALLY_RELEASED'
  );
}

function isCompletedStatus(status: EscrowStatus): boolean {
  return status === 'RELEASED' || status === 'REFUNDED';
}

export default function EscrowLinkApp() {
  const [lang, setLang] = useState<Lang>('fr');
  return (
    <ToastProvider lang={lang}>
      <EscrowLinkWorkspace lang={lang} onLangChange={setLang} />
    </ToastProvider>
  );
}

function EscrowLinkWorkspace({
  lang,
  onLangChange,
}: {
  lang: Lang;
  onLangChange: (nextLang: Lang) => void;
}) {
  const { pushToast } = useToast();
  const [actorView, setActorView] = useState<ActorView>('buyer');
  const [activeTab, setActiveTab] = useState<NavTab>('escrows');
  const [walletCurrency, setWalletCurrency] = useState<Currency>('XAF');
  const [tvlCurrency, setTvlCurrency] = useState<Currency>('XAF');
  const [transactions, setTransactions] =
    useState<EscrowTransaction[]>(SAMPLE_TRANSACTIONS);
  const [hydrated, setHydrated] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  const isFr = lang === 'fr';

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // Hydrate from localStorage and resolve ?escrow=<id|reference> deep-links
  useEffect(() => {
    let loadedTransactions = SAMPLE_TRANSACTIONS;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          loadedTransactions = parsed as EscrowTransaction[];
          setTransactions(loadedTransactions);
        }
      }
    } catch {
      // Fallback cleanly to SAMPLE_TRANSACTIONS
    } finally {
      try {
        const params = new URLSearchParams(window.location.search);
        const escrowParam = params.get('escrow')?.trim();
        if (escrowParam) {
          const normalized = escrowParam.toUpperCase();
          const matched = loadedTransactions.find(
            (tx) =>
              tx.id === escrowParam || tx.reference.toUpperCase() === normalized
          );
          if (matched) {
            setSelectedId(matched.id);
            setActiveTab('escrows');
          }
        }
      } catch {
        // Ignore malformed URL query parameters
      }
      setHydrated(true);
    }
  }, []);

  // Persist to localStorage after hydration
  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(transactions));
    } catch {
      // Ignore storage quota errors
    }
  }, [transactions, hydrated]);

  const selectedTransaction = useMemo(
    () => transactions.find((tx) => tx.id === selectedId) ?? null,
    [transactions, selectedId]
  );

  const sellerTrustScores = useMemo(
    () => computeAllSellerTrustScores(transactions),
    [transactions]
  );

  const consolidatedVault = useMemo(
    () => buildConsolidatedVaultSummary(transactions, tvlCurrency),
    [transactions, tvlCurrency]
  );

  // KPI computations
  const kpis = useMemo(() => {
    const activeCount = transactions.filter((tx) =>
      isActiveStatus(tx.status)
    ).length;
    const disputedCount = transactions.filter(
      (tx) => tx.status === 'DISPUTED'
    ).length;
    const releasedCount = transactions.filter(
      (tx) => tx.status === 'RELEASED'
    ).length;
    const completedCount = transactions.filter((tx) =>
      isCompletedStatus(tx.status)
    ).length;

    return {
      totalCount: transactions.length,
      activeCount,
      disputedCount,
      releasedCount,
      completedCount,
    };
  }, [transactions]);

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (filter === 'active' && !isActiveStatus(tx.status)) return false;
      if (filter === 'disputed' && tx.status !== 'DISPUTED') return false;
      if (filter === 'completed' && !isCompletedStatus(tx.status)) return false;

      if (!q) return true;
      return (
        tx.reference.toLowerCase().includes(q) ||
        tx.title.toLowerCase().includes(q) ||
        tx.buyerName.toLowerCase().includes(q) ||
        tx.sellerName.toLowerCase().includes(q) ||
        tx.category.toLowerCase().includes(q)
      );
    });
  }, [transactions, filter, searchQuery]);

  function handleTabChange(tab: NavTab) {
    setActiveTab(tab);
    if (tab !== 'escrows') {
      setSelectedId(null);
    }
  }

  function handleCreated(newTx: EscrowTransaction) {
    setTransactions((prev) => [newTx, ...prev]);
    setWalletCurrency(newTx.currency);
    setActiveTab('escrows');
    setSelectedId(newTx.id);
    pushToast({
      variant: 'success',
      title: isFr
        ? `Escrow créé · ${newTx.reference}`
        : `Escrow created · ${newTx.reference}`,
      description: isFr
        ? `${formatMoney(newTx.amount, newTx.currency)} · Prêt pour le dépôt sécurisé.`
        : `${formatMoney(newTx.amount, newTx.currency)} · Ready for secure vault funding.`,
    });
  }

  function handleTransition(
    txId: string,
    action: EscrowAction,
    payload?: TransitionPayload
  ): { ok: boolean; error?: string } {
    const target = transactions.find((tx) => tx.id === txId);
    if (!target) {
      const msg = isFr ? 'Transaction introuvable.' : 'Transaction not found.';
      pushToast({ variant: 'error', title: msg });
      return {
        ok: false,
        error: msg,
      };
    }

    const result = transitionEscrow(target, action, payload);
    if (result.transaction !== target) {
      setTransactions((prev) =>
        prev.map((tx) => (tx.id === txId ? result.transaction : tx))
      );
    }
    pushToast(
      buildEscrowTransitionToastContent({
        action,
        reference: target.reference,
        ok: result.ok,
        resultingStatus: result.transaction.status,
        error: result.error,
        lang,
      })
    );
    if (!result.ok) {
      return { ok: false, error: result.error };
    }

    return { ok: true };
  }

  function handleAddDisputeEvidence(
    txId: string,
    input: AddDisputeEvidenceInput
  ): { ok: boolean; error?: string } {
    const target = transactions.find((tx) => tx.id === txId);
    if (!target) {
      return {
        ok: false,
        error: isFr ? 'Transaction introuvable.' : 'Transaction not found.',
      };
    }
    const result = addDisputeEvidence(target, input);
    if (!result.ok) {
      pushToast({
        variant: 'error',
        title: isFr ? 'Preuve refusée' : 'Evidence rejected',
        description: result.error,
      });
      return { ok: false, error: result.error };
    }
    setTransactions((prev) =>
      prev.map((tx) => (tx.id === txId ? result.transaction : tx))
    );
    pushToast({
      variant: 'success',
      title: isFr
        ? `Pièce SHA-256 ajoutée · ${target.reference}`
        : `SHA-256 evidence logged · ${target.reference}`,
      description: input.fileName,
    });
    return { ok: true };
  }

  function handleAddDisputeMessage(
    txId: string,
    input: AddDisputeMessageInput
  ): { ok: boolean; error?: string } {
    const target = transactions.find((tx) => tx.id === txId);
    if (!target) {
      return {
        ok: false,
        error: isFr ? 'Transaction introuvable.' : 'Transaction not found.',
      };
    }
    const result = addDisputeMessage(target, input);
    if (!result.ok) {
      pushToast({
        variant: 'error',
        title: isFr ? 'Message refusé' : 'Message rejected',
        description: result.error,
      });
      return { ok: false, error: result.error };
    }
    setTransactions((prev) =>
      prev.map((tx) => (tx.id === txId ? result.transaction : tx))
    );
    pushToast({
      variant: 'info',
      title: isFr
        ? `Message d’arbitrage enregistré · ${target.reference}`
        : `Dispute message recorded · ${target.reference}`,
    });
    return { ok: true };
  }

  function handleSimulateSlaExpiry(
    txId: string,
    hours = 72
  ): { ok: boolean; expiredCount: number } {
    const simResult = simulateSlaTimeAdvance(transactions, {
      hours,
      targetTransactionId: txId,
    });
    if (simResult.expiredCount > 0) {
      setTransactions(simResult.transactions);
      pushToast({
        variant: 'warning',
        title: isFr
          ? `Expiration SLA +${hours}h · Auto-remboursement`
          : `SLA +${hours}h expired · Auto-refunded`,
        description: isFr
          ? `${simResult.expiredCount} contrat(s) remboursé(s) atomiquement (Δ = 0).`
          : `${simResult.expiredCount} contract(s) atomically refunded (Δ = 0).`,
      });
      return { ok: true, expiredCount: simResult.expiredCount };
    }
    pushToast({
      variant: 'info',
      title: isFr
        ? 'Aucun contrat éligible à l’expiration SLA'
        : 'No contracts eligible for SLA expiry',
    });
    return { ok: false, expiredCount: 0 };
  }

  function handleResetDemo() {
    setTransactions(SAMPLE_TRANSACTIONS);
    setSelectedId(null);
    setFilter('all');
    setSearchQuery('');
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(SAMPLE_TRANSACTIONS)
      );
    } catch {
      // Ignore storage errors
    }
    pushToast({
      variant: 'info',
      title: isFr
        ? 'Données de démonstration réinitialisées'
        : 'Demo ledger reset',
      description: isFr
        ? 'Les 4 contrats Escrow initiaux ont été restaurés.'
        : 'The 4 baseline escrow contracts have been restored.',
    });
  }

  const filterTabs: { id: FilterTab; label: string; count: number }[] = [
    { id: 'all', label: isFr ? 'Tous' : 'All', count: kpis.totalCount },
    { id: 'active', label: isFr ? 'Actifs' : 'Active', count: kpis.activeCount },
    {
      id: 'disputed',
      label: isFr ? 'Litiges' : 'Disputes',
      count: kpis.disputedCount,
    },
    {
      id: 'completed',
      label: isFr ? 'Terminés' : 'Completed',
      count: kpis.completedCount,
    },
  ];

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <Navbar
        lang={lang}
        onLangChange={onLangChange}
        actorView={actorView}
        onActorViewChange={setActorView}
        activeTab={activeTab}
        onTabChange={handleTabChange}
        onOpenCreate={() => setIsCreateOpen(true)}
      />

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8 print:max-w-none print:p-0">
        {activeTab === 'wallet' ? (
          <WalletLedgerView
            lang={lang}
            transactions={transactions}
            currency={walletCurrency}
            onCurrencyChange={setWalletCurrency}
          />
        ) : activeTab === 'webhooks' ? (
          <WebhookSimulatorPanel lang={lang} transactions={transactions} />
        ) : selectedTransaction ? (
          <EscrowDetailView
            lang={lang}
            transaction={selectedTransaction}
            actorView={actorView}
            sellerTrustReport={
              sellerTrustScores.get(
                normalizeSellerName(selectedTransaction.sellerName)
              ) ?? computeSellerTrustScore(selectedTransaction.sellerName, transactions)
            }
            onTransition={(action, payload) =>
              handleTransition(selectedTransaction.id, action, payload)
            }
            onAddDisputeEvidence={(input) =>
              handleAddDisputeEvidence(selectedTransaction.id, input)
            }
            onAddDisputeMessage={(input) =>
              handleAddDisputeMessage(selectedTransaction.id, input)
            }
            onSimulateSla={(hours) =>
              handleSimulateSlaExpiry(selectedTransaction.id, hours)
            }
            onBack={() => setSelectedId(null)}
          />
        ) : (
          <div className="space-y-6">
            {/* Hero Trust Strip */}
            <section className="rounded-xl border border-border-hairline bg-surface p-6">
              <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-center">
                <div className="max-w-2xl space-y-2.5">
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-trust/25 bg-trust-soft px-2.5 py-0.5 text-xs font-semibold tracking-wide text-trust uppercase">
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {isFr
                        ? 'Séquestre Atomique · Mobile Money & Cartes'
                        : 'Atomic Escrow · Mobile Money & Cards'}
                    </span>
                  </div>
                  <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-[26px]">
                    {isFr
                      ? 'Paiements séquestres protégés par code PIN de livraison.'
                      : 'Escrow payments protected by 6-digit Delivery PIN.'}
                  </h1>
                  <p className="text-sm leading-relaxed text-ink-muted">
                    {isFr
                      ? 'Cantonnez les fonds en toute neutralité, vérifiez la réception via code PIN privé et déclenchez un règlement atomique. Basculez entre Acheteur, Vendeur et Arbitre en 1 clic dans la barre supérieure.'
                      : 'Hold funds in segregated custody, verify delivery with a private 6-digit PIN, and trigger atomic settlement. Switch between Buyer, Seller, and Arbiter views in 1 click from the top bar.'}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setIsCreateOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-trust px-4 py-2.5 text-xs font-semibold text-surface shadow-xs transition-colors duration-150 hover:bg-trust-hover motion-reduce:transition-none"
                  >
                    <Plus className="h-4 w-4" strokeWidth={2.4} aria-hidden="true" />
                    <span>{isFr ? 'Créer un Escrow' : 'Create Escrow'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTabChange('wallet')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border-hairline bg-surface px-4 py-2.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas motion-reduce:transition-none"
                  >
                    <Wallet className="h-4 w-4 text-trust" aria-hidden="true" />
                    <span>{isFr ? 'Portefeuille' : 'Wallet Ledger'}</span>
                  </button>
                </div>
              </div>

              {/* Trust Invariants Bar */}
              <div className="mt-5 grid grid-cols-1 gap-3 border-t border-border-hairline pt-4 text-xs text-ink-muted sm:grid-cols-3">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 shrink-0 text-trust" aria-hidden="true" />
                  <span>
                    {isFr
                      ? 'Fonds cantonnés · Conservation vérifiée'
                      : 'Segregated vault · Verified conservation'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 shrink-0 text-trust" aria-hidden="true" />
                  <span>
                    {isFr
                      ? 'PIN 6 chiffres invisible côté vendeur'
                      : '6-digit Delivery PIN hidden from seller'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Scale className="h-4 w-4 shrink-0 text-trust" aria-hidden="true" />
                  <span>
                    {isFr
                      ? 'Arbitrage impartial & journal horodaté'
                      : 'Impartial arbitration & hashed audit trail'}
                  </span>
                </div>
              </div>
            </section>

            {!hydrated ? (
              <DashboardHydrationSkeleton lang={lang} />
            ) : (
              <>
            {/* KPI Summary Row */}
            <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {/* Consolidated Multi-Currency Vault TVL */}
              <div className="rounded-xl border border-border-hairline bg-surface p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
                    {isFr ? 'TVL Coffre Consolidée' : 'Consolidated Vault TVL'}
                  </span>
                  <div
                    role="group"
                    aria-label={
                      isFr
                        ? 'Devise de consolidation TVL'
                        : 'TVL consolidation currency'
                    }
                    className="inline-flex items-center rounded-md border border-border-hairline bg-canvas p-0.5"
                  >
                    {SUPPORTED_FX_CURRENCIES.map((curr) => {
                      const active = tvlCurrency === curr;
                      return (
                        <button
                          key={curr}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setTvlCurrency(curr)}
                          className={`rounded px-1.5 py-0.5 text-xs font-semibold transition-colors duration-150 motion-reduce:transition-none ${
                            active
                              ? 'bg-ink text-surface'
                              : 'text-ink-muted hover:text-ink'
                          }`}
                        >
                          {curr}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-2 flex items-baseline justify-between gap-2">
                  <p className="text-xl font-semibold tracking-tight text-ink tabular-nums">
                    {consolidatedVault.totalFormatted}
                  </p>
                  <Lock className="h-4 w-4 shrink-0 text-held-ink" aria-hidden="true" />
                </div>

                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted tabular-nums">
                  {consolidatedVault.breakdown
                    .filter((row) => row.originalMinor > 0)
                    .map((row) => (
                      <span key={row.currency}>
                        {row.originalFormatted}
                      </span>
                    ))}
                  {consolidatedVault.activeVaultCount === 0 && (
                    <span>
                      {isFr ? 'Aucun fonds bloqué' : 'No locked funds'}
                    </span>
                  )}
                </div>

                <p className="mt-1 font-mono text-xs text-ink-subtle tabular-nums">
                  {consolidatedVault.beacParityLabel}
                </p>
              </div>

              {/* Active Escrows */}
              <div className="rounded-xl border border-border-hairline bg-surface p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
                    {isFr ? 'Contrats Actifs' : 'Active Contracts'}
                  </span>
                  <ShieldCheck className="h-4 w-4 text-trust" aria-hidden="true" />
                </div>
                <p className="mt-2 text-xl font-semibold tracking-tight text-ink tabular-nums">
                  {kpis.activeCount}
                </p>
                <p className="mt-1 text-xs text-ink-muted">
                  {isFr
                    ? 'En dépôt, expédition ou attente PIN'
                    : 'Funding, in-transit, or awaiting PIN'}
                </p>
              </div>

              {/* Disputes */}
              <div className="rounded-xl border border-border-hairline bg-surface p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
                    {isFr ? 'Litiges Ouverts' : 'Open Disputes'}
                  </span>
                  <AlertTriangle
                    aria-hidden="true"
                    className={`h-4 w-4 ${
                      kpis.disputedCount > 0
                        ? 'text-dispute-ink'
                        : 'text-ink-subtle'
                    }`}
                  />
                </div>
                <p
                  className={`mt-2 text-xl font-semibold tracking-tight tabular-nums ${
                    kpis.disputedCount > 0
                      ? 'text-dispute-ink'
                      : 'text-ink'
                  }`}
                >
                  {kpis.disputedCount}
                </p>
                <p className="mt-1 text-xs text-ink-muted">
                  {isFr
                    ? 'Fonds gelés en attente d’arbitrage'
                    : 'Settlement frozen pending arbiter ruling'}
                </p>
              </div>

              {/* Released */}
              <div className="rounded-xl border border-border-hairline bg-surface p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
                    {isFr ? 'Contrats Libérés' : 'Released Contracts'}
                  </span>
                  <CheckCircle2 className="h-4 w-4 text-released" aria-hidden="true" />
                </div>
                <p className="mt-2 text-xl font-semibold tracking-tight text-released tabular-nums">
                  {kpis.releasedCount}
                </p>
                <p className="mt-1 text-xs text-ink-muted tabular-nums">
                  {isFr
                    ? `Sur ${kpis.totalCount} contrats au registre`
                    : `Out of ${kpis.totalCount} total ledger contracts`}
                </p>
              </div>
            </section>

            {/* Mercury-Style Responsive Escrow Ledger Table */}
            <section className="overflow-hidden rounded-xl border border-border-hairline bg-surface">
              {/* Filter Bar */}
              <div className="flex flex-col justify-between gap-3 border-b border-border-hairline px-5 py-4 md:flex-row md:items-center">
                <div
                  role="tablist"
                  aria-label={isFr ? 'Filtrer les escrows' : 'Filter escrows'}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {filterTabs.map((tab) => {
                    const active = filter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setFilter(tab.id)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors duration-150 motion-reduce:transition-none ${
                          active
                            ? 'bg-ink text-surface'
                            : 'border border-border-hairline bg-surface text-ink-muted hover:bg-canvas hover:text-ink'
                        }`}
                      >
                        <span>{tab.label}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-xs tabular-nums ${
                            active
                              ? 'bg-surface/20 text-surface'
                              : 'bg-canvas text-ink-muted'
                          }`}
                        >
                          {tab.count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative flex-1 md:w-64">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-subtle"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      aria-label={
                        isFr
                          ? 'Rechercher une transaction escrow'
                          : 'Search escrow transactions'
                      }
                      placeholder={
                        isFr
                          ? 'Référence, titre, acheteur...'
                          : 'Reference, title, party...'
                      }
                      className="w-full rounded-lg border border-border-hairline bg-canvas py-1.5 pr-3 pl-8 text-xs text-ink placeholder:text-ink-subtle focus:border-trust focus:bg-surface focus:ring-2 focus:ring-trust/15 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleResetDemo}
                    title={
                      isFr
                        ? 'Réinitialiser les données de démonstration'
                        : 'Reset demo transactions'
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-border-hairline bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-muted transition-colors duration-150 hover:bg-canvas hover:text-ink motion-reduce:transition-none"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">
                      {isFr ? 'Démo' : 'Reset'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Transaction Rows */}
              {filteredTransactions.length === 0 ? (
                <div className="px-6 py-12 text-center">
                  <p className="text-sm font-medium text-ink">
                    {isFr
                      ? 'Aucune transaction ne correspond à ce filtre.'
                      : 'No escrow contracts match this filter.'}
                  </p>
                  <p className="mt-1 text-xs text-ink-subtle">
                    {isFr
                      ? 'Essayez un autre onglet ou créez un nouvel escrow sécurisé.'
                      : 'Try another filter tab or create a new protected escrow.'}
                  </p>
                </div>
              ) : (
                <>
                  {/* Desktop Mercury Table */}
                  <div className="hidden overflow-x-auto md:block">
                    <table
                      aria-label={
                        isFr
                          ? 'Registre des contrats séquestres'
                          : 'Escrow contracts ledger'
                      }
                      className="w-full border-collapse text-left text-xs"
                    >
                      <thead>
                        <tr className="border-b border-border-hairline bg-canvas text-xs font-semibold tracking-wide text-ink-muted uppercase">
                          <th scope="col" className="px-5 py-3">
                            {isFr ? 'Contrat' : 'Contract'}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {isFr ? 'Parties & Trust' : 'Counterparties'}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {isFr ? 'Statut' : 'Status'}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {isFr ? 'Rail' : 'Rail'}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {isFr ? 'Création' : 'Created'}
                          </th>
                          <th scope="col" className="px-5 py-3 text-right">
                            {isFr ? 'Montant & Net' : 'Gross / Net'}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-hairline">
                        {filteredTransactions.map((tx) => {
                          const badge = STATUS_BADGE[tx.status];
                          const RailIcon =
                            tx.paymentRail === 'card_stripe'
                              ? CreditCard
                              : Smartphone;
                          const sellerReport =
                            sellerTrustScores.get(
                              normalizeSellerName(tx.sellerName)
                            ) ?? computeSellerTrustScore(tx.sellerName, transactions);
                          const milestoneCount = isMilestoneEscrow(tx)
                            ? getMilestoneProgress(tx)
                            : null;

                          return (
                            <tr
                              key={tx.id}
                              onClick={() => setSelectedId(tx.id)}
                              className="group cursor-pointer transition-colors duration-150 hover:bg-canvas/85 motion-reduce:transition-none"
                            >
                              <td className="px-5 py-3.5 align-top">
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="rounded border border-border-hairline bg-canvas px-2 py-0.5 font-mono text-xs font-semibold text-ink tabular-nums">
                                      {tx.reference}
                                    </span>
                                    {milestoneCount && (
                                      <span className="inline-flex items-center rounded-full border border-border-hairline bg-surface px-2 py-0.5 text-xs font-semibold text-ink tabular-nums">
                                        {milestoneCount.releasedCount}/
                                        {milestoneCount.totalCount}{' '}
                                        {isFr ? 'jalons' : 'milestones'}
                                      </span>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedId(tx.id);
                                    }}
                                    aria-label={
                                      isFr
                                        ? `Ouvrir le contrat ${tx.reference} : ${tx.title}`
                                        : `Open contract ${tx.reference}: ${tx.title}`
                                    }
                                    className="block max-w-xs truncate text-left text-sm font-semibold text-ink transition-colors duration-150 group-hover:text-trust motion-reduce:transition-none"
                                  >
                                    {tx.title}
                                  </button>
                                  <p className="text-xs text-ink-subtle">
                                    {tx.category}
                                  </p>
                                </div>
                              </td>

                              <td className="px-4 py-3.5 align-middle">
                                <div className="space-y-1.5">
                                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                    <span className="font-medium text-ink">
                                      {tx.buyerName}
                                    </span>
                                    <ArrowRight
                                      className="h-3 w-3 text-ink-subtle"
                                      aria-hidden="true"
                                    />
                                    <span className="font-medium text-ink">
                                      {tx.sellerName}
                                    </span>
                                  </div>
                                  <SellerTrustBadge
                                    lang={lang}
                                    report={sellerReport}
                                    variant="compact"
                                  />
                                </div>
                              </td>

                              <td className="whitespace-nowrap px-4 py-3.5 align-middle">
                                <span
                                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.className}`}
                                >
                                  {isFr ? badge.fr : badge.en}
                                </span>
                              </td>

                              <td className="whitespace-nowrap px-4 py-3.5 align-middle">
                                <span className="inline-flex items-center gap-1.5 rounded border border-border-hairline bg-surface px-2 py-0.5 text-xs font-medium text-ink-muted">
                                  <RailIcon
                                    className="h-3.5 w-3.5 text-trust"
                                    aria-hidden="true"
                                  />
                                  {RAIL_LABELS[tx.paymentRail]}
                                </span>
                              </td>

                              <td className="whitespace-nowrap px-4 py-3.5 align-middle text-xs text-ink-muted tabular-nums">
                                {formatShortDate(tx.createdAt, lang)}
                              </td>

                              <td className="whitespace-nowrap px-5 py-3.5 text-right align-middle">
                                <div className="inline-flex items-center gap-3">
                                  <div>
                                    <p className="text-sm font-semibold tracking-tight text-ink tabular-nums">
                                      {formatMoney(tx.amount, tx.currency)}
                                    </p>
                                    <p className="text-xs text-ink-muted tabular-nums">
                                      {isFr ? 'Net :' : 'Net:'}{' '}
                                      <span className="font-semibold text-released">
                                        {formatMoney(
                                          tx.netSellerAmount,
                                          tx.currency
                                        )}
                                      </span>
                                    </p>
                                  </div>
                                  <ChevronRight
                                    className="h-4 w-4 text-ink-subtle transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-trust motion-reduce:transition-none motion-reduce:group-hover:translate-x-0"
                                    aria-hidden="true"
                                  />
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Mercury Cards */}
                  <div className="divide-y divide-border-hairline md:hidden">
                    {filteredTransactions.map((tx) => {
                      const badge = STATUS_BADGE[tx.status];
                      const RailIcon =
                        tx.paymentRail === 'card_stripe'
                          ? CreditCard
                          : Smartphone;
                      const sellerReport =
                        sellerTrustScores.get(
                          normalizeSellerName(tx.sellerName)
                        ) ?? computeSellerTrustScore(tx.sellerName, transactions);
                      return (
                        <button
                          key={tx.id}
                          type="button"
                          onClick={() => setSelectedId(tx.id)}
                          className="group flex w-full flex-col justify-between gap-3 px-4 py-4 text-left transition-colors duration-150 hover:bg-canvas motion-reduce:transition-none"
                        >
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded border border-border-hairline bg-canvas px-2 py-0.5 font-mono text-xs font-semibold text-ink tabular-nums">
                                {tx.reference}
                              </span>
                              <span
                                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.className}`}
                              >
                                {isFr ? badge.fr : badge.en}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded border border-border-hairline bg-surface px-2 py-0.5 text-xs font-medium text-ink-muted">
                                <RailIcon
                                  className="h-3 w-3 text-trust"
                                  aria-hidden="true"
                                />
                                {RAIL_LABELS[tx.paymentRail]}
                              </span>
                              {isMilestoneEscrow(tx) && (() => {
                                const msProgress = getMilestoneProgress(tx);
                                return (
                                  <span className="inline-flex items-center rounded-full border border-border-hairline bg-canvas px-2 py-0.5 text-xs font-semibold text-ink tabular-nums">
                                    {msProgress.releasedCount}/{msProgress.totalCount}{' '}
                                    {isFr ? 'jalons' : 'milestones'}
                                  </span>
                                );
                              })()}
                            </div>

                            <p className="truncate text-sm font-semibold text-ink group-hover:text-trust">
                              {tx.title}
                            </p>

                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                              <span className="font-medium text-ink">
                                {tx.buyerName}
                              </span>
                              <ArrowRight
                                className="h-3 w-3 text-ink-subtle"
                                aria-hidden="true"
                              />
                              <span className="font-medium text-ink">
                                {tx.sellerName}
                              </span>
                              <SellerTrustBadge
                                lang={lang}
                                report={sellerReport}
                                variant="compact"
                              />
                              <span className="text-border-strong">·</span>
                              <span>{tx.category}</span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-4 border-t border-border-hairline pt-2.5">
                            <div>
                              <p className="text-base font-semibold tracking-tight text-ink tabular-nums">
                                {formatMoney(tx.amount, tx.currency)}
                              </p>
                              <p className="text-xs text-ink-muted tabular-nums">
                                {isFr ? 'Net vendeur :' : 'Seller net:'}{' '}
                                <span className="font-medium text-released">
                                  {formatMoney(tx.netSellerAmount, tx.currency)}
                                </span>
                              </p>
                            </div>
                            <ChevronRight
                              className="h-4 w-4 text-ink-subtle transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-trust motion-reduce:transition-none"
                              aria-hidden="true"
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </section>
              </>
            )}
          </div>
        )}
      </main>

      <footer className="print:hidden mt-12 border-t border-border-hairline bg-surface">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-2 px-4 py-5 text-xs text-ink-muted sm:flex-row sm:px-6">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-trust" aria-hidden="true" />
            <span className="font-medium text-ink">EscrowLink</span>
            <span>·</span>
            <span>
              {isFr
                ? 'Séquestre atomique & validation par PIN de livraison'
                : 'Atomic escrow & Delivery PIN settlement engine'}
            </span>
          </div>
          <span className="font-mono text-xs text-ink-subtle tabular-nums">
            XAF · EUR · USD · 2.5% Fee
          </span>
        </div>
      </footer>

      {isCreateOpen && (
        <CreateEscrowModal
          lang={lang}
          onClose={() => setIsCreateOpen(false)}
          onCreated={handleCreated}
        />
      )}
    </div>
  );
}
