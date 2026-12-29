'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  EyeOff,
  KeyRound,
  Lock,
  Printer,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Truck,
  Undo2,
} from 'lucide-react';
import {
  GENESIS_PREV_HASH,
  shortHash,
  verifyAuditChain,
} from '@/lib/crypto';
import {
  formatMoney,
  getActiveMilestone,
  getMilestoneProgress,
  isMilestoneEscrow,
  type AddDisputeEvidenceInput,
  type AddDisputeMessageInput,
  type EscrowAction,
  type TransitionPayload,
} from '@/lib/escrow-engine';
import { fromMinorUnits } from '@/lib/ledger';
import {
  evaluateTransactionSla,
  isSlaRefundEligible,
} from '@/lib/expiry-engine';
import { MAX_PIN_ATTEMPTS } from '@/lib/idempotency';
import {
  computeSellerTrustScore,
  type SellerTrustReport,
} from '@/lib/trust-score';
import { DisputeEvidencePanel } from '@/components/DisputeEvidencePanel';
import { SellerTrustBadge } from '@/components/SellerTrustBadge';
import type {
  ActorView,
  EscrowStatus,
  EscrowTransaction,
  Lang,
  MilestoneStatus,
  PaymentRail,
} from '@/lib/types';

type EscrowDetailViewProps = {
  lang: Lang;
  transaction: EscrowTransaction;
  actorView: ActorView;
  onTransition: (
    action: EscrowAction,
    payload?: TransitionPayload
  ) => { ok: boolean; error?: string };
  onAddDisputeEvidence: (
    input: AddDisputeEvidenceInput
  ) => { ok: boolean; error?: string };
  onAddDisputeMessage: (
    input: AddDisputeMessageInput
  ) => { ok: boolean; error?: string };
  onSimulateSla?: (hours?: number) => { ok: boolean; expiredCount: number };
  sellerTrustReport?: SellerTrustReport;
  onBack: () => void;
};

const RAIL_LABELS: Record<PaymentRail, { fr: string; en: string }> = {
  mtn_momo: { fr: 'MTN MoMo', en: 'MTN MoMo' },
  orange_money: { fr: 'Orange Money', en: 'Orange Money' },
  card_stripe: { fr: 'Carte / Stripe', en: 'Card / Stripe' },
};

const STATUS_META: Record<
  EscrowStatus,
  { fr: string; en: string; badgeClass: string }
> = {
  CREATED: {
    fr: 'Créé · En attente de dépôt',
    en: 'Created · Awaiting Deposit',
    badgeClass: 'border-slate-300 bg-slate-100 text-slate-700',
  },
  FUNDED: {
    fr: 'Fonds bloqués en séquestre',
    en: 'Funds Locked in Escrow',
    badgeClass: 'border-[#D97706]/30 bg-[#D97706]/10 text-[#D97706]',
  },
  SHIPPED: {
    fr: 'Livré · En attente du PIN',
    en: 'Delivered · Awaiting PIN',
    badgeClass: 'border-[#0F766E]/30 bg-[#0F766E]/10 text-[#0F766E]',
  },
  PARTIALLY_RELEASED: {
    fr: 'Libéré partiel · Jalon suivant actif',
    en: 'Partially Released · Next Milestone',
    badgeClass: 'border-trust/30 bg-trust-soft text-trust',
  },
  RELEASED: {
    fr: 'Fonds libérés au vendeur',
    en: 'Funds Released to Seller',
    badgeClass: 'border-[#15803D]/30 bg-[#15803D]/10 text-[#15803D]',
  },
  DISPUTED: {
    fr: 'Litige ouvert · Fonds gelés',
    en: 'Disputed · Settlement Frozen',
    badgeClass: 'border-[#DC2626]/30 bg-[#DC2626]/10 text-[#DC2626]',
  },
  REFUNDED: {
    fr: 'Remboursé à l’acheteur',
    en: 'Refunded to Buyer',
    badgeClass: 'border-slate-300 bg-slate-100 text-slate-700',
  },
};

const COPY = {
  fr: {
    back: 'Retour au registre',
    print: 'Imprimer / Reçu',
    buyer: 'Acheteur',
    seller: 'Vendeur',
    steps: ['Créé', 'Fonds bloqués', 'Livré', 'Libéré'],
    breakdownTitle: 'Détail financier du séquestre',
    gross: 'Montant brut séquestré',
    fee: 'Frais de protection (2,5%)',
    net: 'Net vendeur garanti',
    rail: 'Rail de règlement',
    vaultNote: 'Fonds cantonnés sur compte séquestre dédié jusqu’à confirmation PIN.',
    actorPanelTitle: 'Panneau d’action',
    roleLabels: {
      buyer: 'Vue Acheteur',
      seller: 'Vue Vendeur',
      arbiter: 'Vue Arbitre',
    },
    fundBtn: 'Bloquer les fonds en séquestre',
    fundDesc:
      'Déposez le montant sur le coffre séquestre EscrowLink. Le vendeur est notifié immédiatement pour expédier.',
    waitingShip:
      'Vos fonds sont protégés dans le coffre séquestre. En attente de confirmation d’expédition / livraison par le vendeur.',
    pinTitle: 'Validation par code PIN de livraison (6 chiffres)',
    pinDesc:
      'Saisissez votre code PIN privé uniquement après réception conforme pour déclencher le versement atomique au vendeur.',
    pinPlaceholder: '000000',
    pinHintLabel: 'PIN privé acheteur (démo) :',
    fillPin: 'Pré-remplir',
    releaseBtn: 'Libérer les fonds atomiquement',
    pinLockedTitle: 'PIN_LOCKED · Vérification bloquée après 5 échecs',
    pinLockedDesc:
      'Par sécurité anti-bruteforce, la libération par PIN est verrouillée après 5 tentatives erronées. Ouvrez un litige ci-dessous pour intervention de l’Arbitre.',
    pinAttemptsWarning: 'Tentatives PIN restantes avant verrouillage :',
    openDisputeToggle: 'Signaler un problème / Ouvrir un litige',
    disputePlaceholder: 'Décrivez précisément le motif du litige (ex. colis endommagé, non conforme)...',
    submitDispute: 'Geler les fonds & escalader à l’Arbitre',
    cancel: 'Annuler',
    sellerWaitingFund:
      'En attente du dépôt des fonds par l’acheteur avant toute expédition.',
    sellerShipBtn: 'Marquer comme expédié / livré',
    sellerShipDesc:
      'Confirmez la remise ou l’expédition du bien/livrable. L’acheteur devra saisir son code PIN à 6 chiffres pour libérer votre paiement.',
    sellerPinHiddenTitle: 'Sécurité anti-fraude : PIN masqué pour le vendeur',
    sellerPinHiddenDesc:
      'Le code PIN de livraison à 6 chiffres reste strictement confidentiel côté acheteur jusqu’à la confirmation physique ou digitale.',
    sellerAwaitingPin:
      'Livraison signalée. En attente de la saisie du code PIN par l’acheteur pour débloquer votre règlement net.',
    arbiterDisputeTitle: 'Décision d’arbitrage EscrowLink',
    arbiterDisputeDesc:
      'Les fonds sont gelés. Examinez le motif ci-dessous puis exécutez le règlement définitif.',
    arbiterReasonLabel: 'Motif déclaré par l’acheteur',
    resolveSellerBtn: 'Libérer au vendeur',
    refundBuyerBtn: 'Rembourser l’acheteur',
    arbiterIdle:
      'Aucun litige actif sur cette transaction. L’arbitre n’intervient qu’en cas de gel ou de contestation.',
    settledReleased:
      'Transaction clôturée : le règlement net a été libéré au vendeur et horodaté dans le registre.',
    settledRefunded:
      'Transaction clôturée : le remboursement intégral a été retourné à l’acheteur.',
    disputedFrozen:
      'Règlement gelé : un litige est en cours d’examen par l’Arbitre EscrowLink. Basculez sur la Vue Arbitre pour trancher.',
    auditTitle: 'Journal d’audit immuable',
    auditSub: 'Chaque transition d’état est horodatée et scellée par empreinte cryptographique.',
    colTime: 'Horodatage',
    colAction: 'Événement',
    colActor: 'Acteur',
    colDetail: 'Détail',
    colHash: 'Empreinte SHA-256',
    chainVerified: 'Chaîne SHA-256 vérifiée',
    chainBroken: 'Chaîne altérée',
    chainEvents: 'événements',
    genesisPrev: 'Genèse',
    copied: 'Copié',
    successMsg: 'Transition enregistrée et scellée dans le registre.',
    slaTitle: 'Horloge SLA d’expédition (72h)',
    slaSimBtn: 'Simuler +72h',
    slaSimSuccess: 'SLA 72h expiré : auto-remboursement atomique exécuté et scellé.',
    slaSimIneligible: 'Aucune expiration applicable dans cet état.',
  },
  en: {
    back: 'Back to Ledger',
    print: 'Print / Receipt',
    buyer: 'Buyer',
    seller: 'Seller',
    steps: ['Created', 'Funds Locked', 'Delivered', 'Released'],
    breakdownTitle: 'Escrow Financial Breakdown',
    gross: 'Escrow Gross Amount',
    fee: 'Protection Fee (2.5%)',
    net: 'Net Seller Settlement',
    rail: 'Payment Rail',
    vaultNote: 'Funds are held in a segregated vault until 6-digit PIN verification.',
    actorPanelTitle: 'Action Panel',
    roleLabels: {
      buyer: 'Buyer View',
      seller: 'Seller View',
      arbiter: 'Arbiter View',
    },
    fundBtn: 'Fund Escrow Vault',
    fundDesc:
      'Lock the gross amount into the segregated EscrowLink vault. The seller will be notified to dispatch immediately.',
    waitingShip:
      'Your funds are safely held in escrow. Waiting for the seller to confirm shipment or delivery.',
    pinTitle: '6-Digit Delivery PIN Verification',
    pinDesc:
      'Enter your private Delivery PIN only after verifying the deliverable to release funds atomically to the seller.',
    pinPlaceholder: '000000',
    pinHintLabel: 'Private Buyer PIN (demo):',
    fillPin: 'Auto-fill',
    releaseBtn: 'Release Funds Atomically',
    pinLockedTitle: 'PIN_LOCKED · Verification Locked After 5 Attempts',
    pinLockedDesc:
      'Anti-bruteforce protection locked PIN release after 5 failed attempts. Open a dispute below to escalate settlement to the EscrowLink Arbiter.',
    pinAttemptsWarning: 'Remaining PIN attempts before lockout:',
    openDisputeToggle: 'Report Issue / Open Dispute',
    disputePlaceholder: 'Describe the dispute reason clearly (e.g. damaged seal, missing item)...',
    submitDispute: 'Freeze Settlement & Escalate to Arbiter',
    cancel: 'Cancel',
    sellerWaitingFund:
      'Waiting for the buyer to fund escrow before dispatching goods or deliverables.',
    sellerShipBtn: 'Mark Delivered / Shipped',
    sellerShipDesc:
      'Confirm shipment or delivery completion. The buyer will verify receipt with their private 6-digit PIN to trigger payout.',
    sellerPinHiddenTitle: 'Anti-Fraud Guard: Delivery PIN Hidden from Seller',
    sellerPinHiddenDesc:
      'The 6-digit Delivery PIN is exclusively visible to the buyer and cannot be accessed by the seller prior to confirmation.',
    sellerAwaitingPin:
      'Delivery confirmed. Waiting for buyer 6-digit PIN verification to settle your net payout.',
    arbiterDisputeTitle: 'EscrowLink Arbiter Resolution',
    arbiterDisputeDesc:
      'Settlement is currently frozen. Review the dispute evidence below and execute a binding resolution.',
    arbiterReasonLabel: 'Buyer Dispute Statement',
    resolveSellerBtn: 'Release to Seller',
    refundBuyerBtn: 'Refund Buyer',
    arbiterIdle:
      'No active dispute on this contract. Arbiter controls activate automatically if a party freezes settlement.',
    settledReleased:
      'Contract settled: net funds have been atomically released to the seller and sealed on the ledger.',
    settledRefunded:
      'Contract closed: full escrow deposit has been refunded to the buyer.',
    disputedFrozen:
      'Settlement frozen: this contract is under EscrowLink Arbiter review. Switch to Arbiter View to resolve.',
    auditTitle: 'Immutable Audit Trail',
    auditSub: 'Every state transition is timestamped and cryptographically hashed.',
    colTime: 'Timestamp',
    colAction: 'Event',
    colActor: 'Actor',
    colDetail: 'Detail',
    colHash: 'SHA-256 Digest',
    chainVerified: 'SHA-256 Chain Verified',
    chainBroken: 'Chain Tampered',
    chainEvents: 'events',
    genesisPrev: 'Genesis',
    copied: 'Copied',
    successMsg: 'State transition recorded and sealed in the audit ledger.',
    slaTitle: 'Dispatch SLA Watchdog (72h)',
    slaSimBtn: 'Simulate +72h',
    slaSimSuccess: '72h SLA expired: atomic auto-refund executed and sealed on ledger.',
    slaSimIneligible: 'No SLA timeout applies in the current contract state.',
  },
} as const;

function getStepIndex(status: EscrowStatus): number {
  switch (status) {
    case 'CREATED':
      return 0;
    case 'FUNDED':
    case 'PARTIALLY_RELEASED':
      return 1;
    case 'SHIPPED':
      return 2;
    case 'RELEASED':
      return 3;
    case 'DISPUTED':
      return 2;
    case 'REFUNDED':
      return 1;
  }
}

const MILESTONE_STATUS_LABEL: Record<
  MilestoneStatus,
  { fr: string; en: string; className: string }
> = {
  PENDING: {
    fr: 'Planifié',
    en: 'Scheduled',
    className: 'border-border-hairline bg-canvas text-ink-muted',
  },
  FUNDED: {
    fr: 'Cantonné',
    en: 'Funded',
    className: 'border-held/30 bg-held-soft text-amber-800',
  },
  SHIPPED: {
    fr: 'Livré · PIN requis',
    en: 'Delivered · PIN',
    className: 'border-trust/30 bg-trust-soft text-trust',
  },
  RELEASED: {
    fr: 'Libéré',
    en: 'Released',
    className: 'border-released/30 bg-released-soft text-released',
  },
  DISPUTED: {
    fr: 'Litige',
    en: 'Disputed',
    className: 'border-dispute/30 bg-dispute-soft text-dispute',
  },
  REFUNDED: {
    fr: 'Remboursé',
    en: 'Refunded',
    className: 'border-border-hairline bg-canvas text-ink-muted',
  },
};

function formatTimestamp(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-US', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function EscrowDetailView({
  lang,
  transaction,
  actorView,
  onTransition,
  onAddDisputeEvidence,
  onAddDisputeMessage,
  onSimulateSla,
  sellerTrustReport,
  onBack,
}: EscrowDetailViewProps) {
  const t = COPY[lang];
  const [pinInput, setPinInput] = useState('');
  const [showDisputeForm, setShowDisputeForm] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [feedback, setFeedback] = useState<{
    type: 'error' | 'success';
    message: string;
  } | null>(null);
  const [copiedHashId, setCopiedHashId] = useState<string | null>(null);

  const statusMeta = STATUS_META[transaction.status];
  const currentStep = getStepIndex(transaction.status);
  const RailIcon = transaction.paymentRail === 'card_stripe' ? CreditCard : Smartphone;
  const chainStatus = verifyAuditChain(transaction.id, transaction.events);
  const isMilestone = isMilestoneEscrow(transaction);
  const activeMilestone = getActiveMilestone(transaction);
  const milestoneProgress = getMilestoneProgress(transaction);
  const activePin = activeMilestone?.deliveryPin ?? transaction.deliveryPin;
  const pinAttempts = activeMilestone?.pinAttempts ?? transaction.pinAttempts ?? 0;
  const isPinLocked =
    Boolean(activeMilestone ? activeMilestone.pinLocked : transaction.pinLocked) ||
    pinAttempts >= MAX_PIN_ATTEMPTS;
  const remainingPinAttempts = Math.max(0, MAX_PIN_ATTEMPTS - pinAttempts);
  const activeReleaseGross = activeMilestone
    ? fromMinorUnits(activeMilestone.amountMinor, transaction.currency)
    : transaction.amount;
  const activeReleaseNet = activeMilestone
    ? fromMinorUnits(activeMilestone.netMinor, transaction.currency)
    : transaction.netSellerAmount;
  const remainingVaultMajor = fromMinorUnits(
    milestoneProgress.remainingGrossMinor,
    transaction.currency
  );
  const slaEvaluation = evaluateTransactionSla(transaction);
  const slaEligible = isSlaRefundEligible(transaction);
  const trustReport =
    sellerTrustReport ?? computeSellerTrustScore(transaction.sellerName, [transaction]);

  const handleSimulateSla = () => {
    if (!onSimulateSla) return;
    setFeedback(null);
    const res = onSimulateSla(slaEvaluation.slaHours);
    if (res.ok && res.expiredCount > 0) {
      setFeedback({ type: 'success', message: t.slaSimSuccess });
    } else {
      setFeedback({ type: 'error', message: t.slaSimIneligible });
    }
  };

  const executeTransition = (
    action: EscrowAction,
    payload?: TransitionPayload
  ): { ok: boolean; error?: string } => {
    setFeedback(null);
    const mergedPayload =
      isMilestone && activeMilestone && !payload?.milestoneId
        ? { ...payload, milestoneId: activeMilestone.id }
        : payload;
    const result = onTransition(action, mergedPayload);
    if (!result.ok) {
      setFeedback({
        type: 'error',
        message: result.error || 'Transition failed.',
      });
      return result;
    }

    setFeedback({ type: 'success', message: t.successMsg });
    if (action === 'RELEASE') setPinInput('');
    if (action === 'DISPUTE') {
      setDisputeReason('');
      setShowDisputeForm(false);
    }
    return result;
  };

  const handleCopyHash = async (eventId: string, hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedHashId(eventId);
      window.setTimeout(() => setCopiedHashId(null), 1600);
    } catch {
      // Ignore clipboard permission failure in restricted environments
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="print:hidden inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#0B1220] transition-colors hover:bg-[#F8FAFC]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {t.back}
          </button>
          <span className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 font-mono text-xs font-semibold text-[#0B1220]">
            {transaction.reference}
          </span>
          <span
            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusMeta.badgeClass}`}
          >
            {lang === 'fr' ? statusMeta.fr : statusMeta.en}
          </span>
        </div>

        <button
          type="button"
          onClick={() => window.print()}
          className="print:hidden inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#0B1220] transition-colors hover:bg-[#F8FAFC]"
        >
          <Printer className="h-3.5 w-3.5 text-slate-600" />
          {t.print}
        </button>
      </div>

      {/* Main Contract Header + Stepper */}
      <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-[#E2E8F0] pb-5 lg:flex-row lg:items-start">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-[#0F766E]">
              {transaction.category}
            </p>
            <h1 className="text-xl font-semibold tracking-tight text-[#0B1220]">
              {transaction.title}
            </h1>
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 font-medium text-[#0B1220]">
                <span className="text-slate-500">{t.buyer}:</span>
                {transaction.buyerName}
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
              <span className="inline-flex items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 font-medium text-[#0B1220]">
                <span className="text-slate-500">{t.seller}:</span>
                {transaction.sellerName}
              </span>
              <SellerTrustBadge lang={lang} report={trustReport} interactive />
            </div>
          </div>

          <div className="flex flex-col items-start lg:items-end">
            <span className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
              {t.gross}
            </span>
            <span className="mt-0.5 text-2xl font-bold tracking-tight text-[#0B1220] tabular-nums">
              {formatMoney(transaction.amount, transaction.currency)}
            </span>
            <span className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-0.5 text-[11px] font-medium text-slate-700">
              <RailIcon className="h-3 w-3 text-[#0F766E]" />
              {RAIL_LABELS[transaction.paymentRail][lang]}
            </span>
          </div>
        </div>

        {/* Status Stepper */}
        <div className="pt-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {t.steps.map((stepLabel, idx) => {
              const isDisputedStep =
                transaction.status === 'DISPUTED' && idx === 2;
              const isRefunded = transaction.status === 'REFUNDED';
              const isCompleted =
                !isRefunded &&
                (transaction.status === 'RELEASED' || idx < currentStep);
              const isActive =
                !isRefunded &&
                transaction.status !== 'RELEASED' &&
                idx === currentStep;

              return (
                <div
                  key={stepLabel}
                  className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 ${
                    isDisputedStep
                      ? 'border-[#DC2626]/40 bg-[#DC2626]/5'
                      : isCompleted
                        ? 'border-[#15803D]/30 bg-[#15803D]/5'
                        : isActive
                          ? 'border-[#0F766E]/40 bg-[#0F766E]/5'
                          : 'border-[#E2E8F0] bg-[#F8FAFC]'
                  }`}
                >
                  <div
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums ${
                      isDisputedStep
                        ? 'bg-[#DC2626] text-white'
                        : isCompleted
                          ? 'bg-[#15803D] text-white'
                          : isActive
                            ? 'bg-[#0F766E] text-white'
                            : 'border border-[#E2E8F0] bg-white text-slate-500'
                    }`}
                  >
                    {isDisputedStep ? (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    ) : isCompleted ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      idx + 1
                    )}
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      isDisputedStep
                        ? 'text-[#DC2626]'
                        : isCompleted
                          ? 'text-[#15803D]'
                          : isActive
                            ? 'text-[#0F766E]'
                            : 'text-slate-500'
                    }`}
                  >
                    {stepLabel}
                  </span>
                </div>
              );
            })}
          </div>

          {transaction.status === 'DISPUTED' && transaction.disputeReason && (
            <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/5 p-3.5 text-xs text-[#DC2626]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">{t.arbiterReasonLabel}</p>
                <p className="mt-0.5 text-[#0B1220]">{transaction.disputeReason}</p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Middle Grid: Amount Breakdown + Role-Aware Action Panel */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Financial Breakdown */}
        <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-5 lg:col-span-5">
          <h2 className="text-sm font-semibold text-[#0B1220]">
            {t.breakdownTitle}
          </h2>
          <div className="mt-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-600">{t.gross}</span>
              <span className="font-semibold text-[#0B1220] tabular-nums">
                {formatMoney(transaction.amount, transaction.currency)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-600">{t.fee}</span>
              <span className="font-semibold text-[#D97706] tabular-nums">
                -{formatMoney(transaction.feeAmount, transaction.currency)}
              </span>
            </div>
            <div className="border-t border-[#E2E8F0] pt-3">
              <div className="flex items-center justify-between text-sm">
                <span className="font-semibold text-[#0B1220]">{t.net}</span>
                <span className="font-bold text-[#15803D] tabular-nums">
                  {formatMoney(transaction.netSellerAmount, transaction.currency)}
                </span>
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-[#E2E8F0] pt-3">
              <span className="text-slate-600">{t.rail}</span>
              <span className="inline-flex items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 font-semibold text-[#0B1220]">
                <RailIcon className="h-3.5 w-3.5 text-[#0F766E]" />
                {RAIL_LABELS[transaction.paymentRail][lang]}
              </span>
            </div>
          </div>

          <div className="mt-4 flex items-start gap-2 rounded-lg border border-[#0F766E]/20 bg-[#0F766E]/5 p-3 text-[11px] text-[#0F766E]">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t.vaultNote}</span>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border-hairline bg-canvas p-3 text-xs">
            <div className="flex items-center gap-2">
              <Clock
                className={`h-4 w-4 shrink-0 ${
                  slaEvaluation.state === 'EXPIRED'
                    ? 'text-dispute'
                    : slaEvaluation.state === 'WARNING' || slaEligible
                      ? 'text-amber-800'
                      : 'text-trust'
                }`}
              />
              <div>
                <p className="font-semibold text-ink">{t.slaTitle}</p>
                <p className="text-xs text-ink-muted tabular-nums">
                  {slaEvaluation.remainingLabel[lang]}
                </p>
              </div>
            </div>
            {slaEligible && onSimulateSla && (
              <button
                type="button"
                onClick={handleSimulateSla}
                className="print:hidden rounded-md border border-held/40 bg-held-soft px-2.5 py-1 text-xs font-semibold text-amber-900 transition-colors duration-150 hover:bg-held/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
              >
                {t.slaSimBtn}
              </button>
            )}
          </div>
        </div>

        {/* Role-Aware Action Panel */}
        <div className="print:hidden rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-5 lg:col-span-7">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
            <h2 className="text-sm font-semibold text-[#0B1220]">
              {t.actorPanelTitle}
            </h2>
            <span className="rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-0.5 text-[11px] font-semibold text-[#0B1220]">
              {t.roleLabels[actorView]}
            </span>
          </div>

          <div className="mt-4 space-y-4">
            {/* BUYER VIEW */}
            {actorView === 'buyer' && (
              <>
                {transaction.status === 'CREATED' && (
                  <div className="space-y-3">
                    <p className="text-xs leading-relaxed text-slate-600">
                      {t.fundDesc}
                    </p>
                    <button
                      type="button"
                      onClick={() => executeTransition('FUND')}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#0D635C]"
                    >
                      <Lock className="h-4 w-4" />
                      {t.fundBtn} ({formatMoney(transaction.amount, transaction.currency)})
                    </button>
                  </div>
                )}

                {(transaction.status === 'FUNDED' ||
                  transaction.status === 'PARTIALLY_RELEASED') && (
                  <div className="space-y-4">
                    <div className="flex items-start gap-2.5 rounded-lg border border-[#D97706]/30 bg-[#D97706]/5 p-3.5 text-xs text-[#0B1220]">
                      <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" />
                      <p>
                        {isMilestone && activeMilestone
                          ? `${t.waitingShip} (${lang === 'fr' ? 'Jalon' : 'Milestone'} ${activeMilestone.index}/${milestoneProgress.totalCount}: ${activeMilestone.title} · ${activeMilestone.percentage}%)`
                          : t.waitingShip}
                      </p>
                    </div>
                    {!showDisputeForm ? (
                      <button
                        type="button"
                        onClick={() => setShowDisputeForm(true)}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#DC2626] hover:underline"
                      >
                        <AlertTriangle className="h-3.5 w-3.5" />
                        {t.openDisputeToggle}
                      </button>
                    ) : (
                      <div className="space-y-2.5 rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/5 p-3.5">
                        <textarea
                          rows={2}
                          value={disputeReason}
                          onChange={(e) => setDisputeReason(e.target.value)}
                          placeholder={t.disputePlaceholder}
                          className="w-full rounded-lg border border-[#E2E8F0] bg-white p-2.5 text-xs text-[#0B1220] focus:border-[#DC2626] focus:outline-none"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              executeTransition('DISPUTE', {
                                reason: disputeReason,
                              })
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#DC2626] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#B91C1C]"
                          >
                            <ShieldAlert className="h-3.5 w-3.5" />
                            {t.submitDispute}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowDisputeForm(false)}
                            className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-slate-600"
                          >
                            {t.cancel}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {transaction.status === 'SHIPPED' && (
                  <div className="space-y-4">
                    {isPinLocked ? (
                      <div
                        role="alert"
                        className="rounded-lg border border-dispute/30 bg-dispute-soft p-4"
                      >
                        <div className="flex items-start gap-2.5 text-dispute">
                          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                          <div>
                            <p className="text-xs font-semibold tabular-nums">
                              {t.pinLockedTitle}
                            </p>
                            <p className="mt-1 text-xs leading-relaxed text-ink">
                              {t.pinLockedDesc}
                            </p>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-[#0F766E]/25 bg-[#F8FAFC] p-4">
                        <div className="flex items-center gap-2 text-xs font-semibold text-[#0B1220]">
                          <KeyRound className="h-4 w-4 text-[#0F766E]" />
                          {t.pinTitle}
                        </div>
                        <p className="mt-1 text-xs text-slate-600">{t.pinDesc}</p>

                        {pinAttempts > 0 && (
                          <p className="mt-2 rounded-md border border-held/30 bg-held-soft px-3 py-1.5 text-xs font-semibold text-ink tabular-nums">
                            {t.pinAttemptsWarning} {remainingPinAttempts}/{MAX_PIN_ATTEMPTS}
                          </p>
                        )}

                        {/* Demo PIN Hint for Buyer Only */}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#E2E8F0] bg-white px-3 py-2">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="text-slate-500">
                              {isMilestone && activeMilestone
                                ? `${t.pinHintLabel} (${lang === 'fr' ? 'Jalon' : 'Milestone'} ${activeMilestone.index})`
                                : t.pinHintLabel}
                            </span>
                            <span className="font-mono text-sm font-bold tracking-[0.2em] text-[#0F766E] tabular-nums">
                              {activePin}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setPinInput(activePin)}
                            className="rounded-md border border-[#0F766E]/30 bg-[#0F766E]/5 px-2 py-0.5 text-xs font-semibold text-[#0F766E] transition-colors duration-150 hover:bg-[#0F766E]/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                          >
                            {t.fillPin}
                          </button>
                        </div>

                        <div className="mt-3 flex flex-col gap-2.5 sm:flex-row">
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={pinInput}
                            onChange={(e) =>
                              setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                            }
                            placeholder={t.pinPlaceholder}
                            aria-label={t.pinTitle}
                            className="w-full rounded-lg border border-[#E2E8F0] bg-white px-3.5 py-2 text-center font-mono text-base font-bold tracking-[0.35em] text-[#0B1220] tabular-nums focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/15 focus:outline-none sm:w-44"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              executeTransition('RELEASE', { pin: pinInput })
                            }
                            className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-[#15803D] px-4 py-2 text-xs font-semibold text-white transition-colors duration-150 hover:bg-[#166534] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-released"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                            {isMilestone && activeMilestone
                              ? `${t.releaseBtn} (${formatMoney(activeReleaseGross, transaction.currency)})`
                              : t.releaseBtn}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Buyer Dispute Option */}
                    {!showDisputeForm ? (
                      <button
                        type="button"
                        onClick={() => setShowDisputeForm(true)}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#DC2626] hover:underline"
                      >
                        <AlertTriangle className="h-3.5 w-3.5" />
                        {t.openDisputeToggle}
                      </button>
                    ) : (
                      <div className="space-y-2.5 rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/5 p-3.5">
                        <textarea
                          rows={2}
                          value={disputeReason}
                          onChange={(e) => setDisputeReason(e.target.value)}
                          placeholder={t.disputePlaceholder}
                          className="w-full rounded-lg border border-[#E2E8F0] bg-white p-2.5 text-xs text-[#0B1220] focus:border-[#DC2626] focus:outline-none"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              executeTransition('DISPUTE', {
                                reason: disputeReason,
                              })
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#DC2626] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#B91C1C]"
                          >
                            <ShieldAlert className="h-3.5 w-3.5" />
                            {t.submitDispute}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowDisputeForm(false)}
                            className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-slate-600"
                          >
                            {t.cancel}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {transaction.status === 'DISPUTED' && (
                  <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/5 p-3.5 text-xs text-[#0B1220]">
                    {t.disputedFrozen}
                  </div>
                )}

                {transaction.status === 'RELEASED' && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-[#15803D]/30 bg-[#15803D]/5 p-3.5 text-xs text-[#15803D]">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                    <p>{t.settledReleased}</p>
                  </div>
                )}

                {transaction.status === 'REFUNDED' && (
                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-slate-700">
                    {t.settledRefunded}
                  </div>
                )}
              </>
            )}

            {/* SELLER VIEW */}
            {actorView === 'seller' && (
              <>
                {transaction.status === 'CREATED' && (
                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-slate-600">
                    {t.sellerWaitingFund}
                  </div>
                )}

                {(transaction.status === 'FUNDED' ||
                  transaction.status === 'PARTIALLY_RELEASED') && (
                  <div className="space-y-3">
                    <p className="text-xs leading-relaxed text-slate-600">
                      {t.sellerShipDesc}
                    </p>
                    <button
                      type="button"
                      onClick={() => executeTransition('SHIP')}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#0D635C]"
                    >
                      <Truck className="h-4 w-4" />
                      {isMilestone && activeMilestone
                        ? `${t.sellerShipBtn} · ${lang === 'fr' ? 'Jalon' : 'Milestone'} ${activeMilestone.index}/${milestoneProgress.totalCount}`
                        : t.sellerShipBtn}
                    </button>
                  </div>
                )}

                {transaction.status === 'SHIPPED' && (
                  <div className="rounded-lg border border-[#0F766E]/25 bg-[#0F766E]/5 p-3.5 text-xs text-[#0B1220]">
                    {t.sellerAwaitingPin}
                  </div>
                )}

                {(transaction.status === 'FUNDED' ||
                  transaction.status === 'PARTIALLY_RELEASED' ||
                  transaction.status === 'SHIPPED') && (
                  <div className="flex items-start justify-between gap-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                    <div className="flex items-start gap-2.5">
                      <EyeOff className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                      <div>
                        <p className="text-xs font-semibold text-[#0B1220]">
                          {t.sellerPinHiddenTitle}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-600">
                          {t.sellerPinHiddenDesc}
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 font-mono text-xs font-bold tracking-[0.2em] text-slate-400">
                      ••••••
                    </span>
                  </div>
                )}

                {transaction.status === 'DISPUTED' && (
                  <div className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/5 p-3.5 text-xs text-[#0B1220]">
                    {t.disputedFrozen}
                  </div>
                )}

                {transaction.status === 'RELEASED' && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-[#15803D]/30 bg-[#15803D]/5 p-3.5 text-xs text-[#15803D]">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                    <p>{t.settledReleased}</p>
                  </div>
                )}

                {transaction.status === 'REFUNDED' && (
                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-slate-700">
                    {t.settledRefunded}
                  </div>
                )}
              </>
            )}

            {/* ARBITER VIEW */}
            {actorView === 'arbiter' && (
              <>
                {transaction.status === 'DISPUTED' ? (
                  <div className="space-y-4">
                    <div className="flex items-start gap-2.5">
                      <Scale className="mt-0.5 h-4 w-4 shrink-0 text-[#0B1220]" />
                      <div>
                        <p className="text-xs font-semibold text-[#0B1220]">
                          {t.arbiterDisputeTitle}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {t.arbiterDisputeDesc}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => executeTransition('RESOLVE_SELLER')}
                        className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#15803D] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#166534]"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {t.resolveSellerBtn} (
                        {formatMoney(activeReleaseNet, transaction.currency)}
                        )
                      </button>
                      <button
                        type="button"
                        onClick={() => executeTransition('REFUND')}
                        className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#DC2626] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#B91C1C]"
                      >
                        <Undo2 className="h-4 w-4" />
                        {t.refundBuyerBtn} (
                        {formatMoney(
                          isMilestone ? remainingVaultMajor : transaction.amount,
                          transaction.currency
                        )}
                        )
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-2.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-slate-600">
                    <Scale className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                    <p>{t.arbiterIdle}</p>
                  </div>
                )}
              </>
            )}

            {/* Action Feedback Banner */}
            {feedback && (
              <div
                className={`rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
                  feedback.type === 'error'
                    ? 'border-[#DC2626]/30 bg-[#DC2626]/5 text-[#DC2626]'
                    : 'border-[#15803D]/30 bg-[#15803D]/5 text-[#15803D]'
                }`}
              >
                {feedback.message}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Interactive Dispute Evidence Dossier, Thread & Arbiter Split Slider */}
      {(transaction.status === 'DISPUTED' || Boolean(transaction.dispute)) && (
        <DisputeEvidencePanel
          lang={lang}
          transaction={transaction}
          actorView={actorView}
          onAddEvidence={onAddDisputeEvidence}
          onAddMessage={onAddDisputeMessage}
          onTransition={executeTransition}
        />
      )}

      {/* Staged Milestones Schedule */}
      {isMilestone && transaction.milestones && (
        <div className="rounded-xl border border-border-hairline bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-hairline pb-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">
                {lang === 'fr'
                  ? 'Échéancier des Jalons Protégés'
                  : 'Staged Milestone Schedule'}
              </h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                {lang === 'fr'
                  ? 'Libération partielle par code PIN dédié à chaque jalon.'
                  : 'Partial vault release gated by a dedicated 6-digit PIN per milestone.'}
              </p>
            </div>
            <span className="rounded-full border border-border-hairline bg-canvas px-2.5 py-0.5 text-xs font-semibold text-ink tabular-nums">
              {milestoneProgress.completionPercentage}%{' '}
              {lang === 'fr' ? 'libéré' : 'released'} ·{' '}
              {milestoneProgress.releasedCount}/{milestoneProgress.totalCount}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
            {transaction.milestones.map((ms) => {
              const badge = MILESTONE_STATUS_LABEL[ms.status];
              const isCurrent = activeMilestone?.id === ms.id;
              return (
                <div
                  key={ms.id}
                  className={`rounded-lg border p-3.5 transition-colors duration-150 ${
                    isCurrent
                      ? 'border-trust/40 bg-trust-soft/40'
                      : 'border-border-hairline bg-canvas'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-ink-muted tabular-nums">
                      #{ms.index} · {ms.percentage}%
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${badge.className}`}
                    >
                      {lang === 'fr' ? badge.fr : badge.en}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs font-semibold text-ink">
                    {ms.title}
                  </p>
                  <p className="mt-1 text-sm font-bold text-ink tabular-nums">
                    {formatMoney(ms.amount, transaction.currency)}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                    {lang === 'fr' ? 'Net :' : 'Net:'}{' '}
                    {formatMoney(ms.netSellerAmount, transaction.currency)}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Immutable Audit Trail Table */}
      <div className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#FFFFFF]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] bg-[#F8FAFC] px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-[#0B1220]">
              {t.auditTitle}
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">{t.auditSub}</p>
          </div>
          <span
            title={chainStatus.valid ? chainStatus.headHash : chainStatus.reason}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold tabular-nums ${
              chainStatus.valid
                ? 'border-released/30 bg-released-soft text-released'
                : 'border-dispute/30 bg-dispute-soft text-dispute'
            }`}
          >
            {chainStatus.valid ? (
              <>
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>
                  {t.chainVerified} ({chainStatus.eventCount})
                </span>
              </>
            ) : (
              <>
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>{t.chainBroken}</span>
              </>
            )}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#FFFFFF] text-xs font-semibold tracking-wide text-ink-muted uppercase">
                <th className="px-5 py-3">{t.colTime}</th>
                <th className="px-4 py-3">{t.colAction}</th>
                <th className="px-4 py-3">{t.colActor}</th>
                <th className="px-4 py-3">{t.colDetail}</th>
                <th className="px-5 py-3 text-right">{t.colHash}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {transaction.events.map((event) => {
                const fullHash = event.eventHash || event.txHash;
                const prevLabel =
                  event.prevHash === GENESIS_PREV_HASH
                    ? t.genesisPrev
                    : shortHash(event.prevHash, 6, 4);

                return (
                  <tr key={event.id} className="hover:bg-[#F8FAFC]/70">
                    <td className="whitespace-nowrap px-5 py-3 font-medium text-slate-600 tabular-nums">
                      {formatTimestamp(event.timestamp, lang)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 font-mono text-xs font-semibold text-[#0B1220]">
                        {event.action}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-medium text-[#0B1220]">
                      {event.actor}
                    </td>
                    <td className="max-w-md px-4 py-3 leading-relaxed text-slate-600">
                      {event.detail}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-right">
                      <div className="flex flex-col items-end gap-1">
                        <button
                          type="button"
                          onClick={() => handleCopyHash(event.id, fullHash)}
                          title={`${fullHash}\nprev: ${event.prevHash || '—'}`}
                          className="inline-flex items-center gap-1.5 rounded border border-border-hairline bg-canvas px-2 py-0.5 font-mono text-xs text-ink-muted tabular-nums transition-colors duration-150 hover:border-trust hover:text-trust focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                        >
                          {copiedHashId === event.id ? (
                            <>
                              <Check className="h-3 w-3 text-released" />
                              <span className="text-released">{t.copied}</span>
                            </>
                          ) : (
                            <>
                              <span>{shortHash(fullHash)}</span>
                              <Copy className="print:hidden h-3 w-3 text-ink-subtle" />
                            </>
                          )}
                        </button>
                        <span className="font-mono text-xs text-ink-muted tabular-nums">
                          prev: {prevLabel}
                        </span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
