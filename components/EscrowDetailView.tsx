'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  EyeOff,
  FileCheck2,
  KeyRound,
  Lock,
  Printer,
  QrCode,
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
  DEFAULT_SLA_HOURS,
  formatMoney,
  getActiveMilestone,
  getMilestoneProgress,
  isMilestoneEscrow,
  normalizeSlaHours,
  type AddDisputeEvidenceInput,
  type AddDisputeMessageInput,
  type EscrowAction,
  type TransitionPayload,
} from '@/lib/escrow-engine';
import { fromMinorUnits } from '@/lib/ledger';
import { MAX_PIN_ATTEMPTS } from '@/lib/idempotency';
import {
  computeSellerTrustScore,
  type SellerTrustReport,
} from '@/lib/trust-score';
import {
  CryptographicReceipt,
  CryptographicReceiptModal,
} from '@/components/CryptographicReceipt';
import { DisputeEvidencePanel } from '@/components/DisputeEvidencePanel';
import { EscrowTimeline } from '@/components/EscrowTimeline';
import { PaymentLinkSheet } from '@/components/PaymentLinkSheet';
import { SellerTrustBadge } from '@/components/SellerTrustBadge';
import { useToast } from '@/components/ToastProvider';
import type {
  ActorView,
  EscrowStatus,
  EscrowTransaction,
  Lang,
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
    badgeClass: 'border-border-strong bg-canvas text-ink-muted',
  },
  FUNDED: {
    fr: 'Fonds bloqués en séquestre',
    en: 'Funds Locked in Escrow',
    badgeClass: 'border-held/35 bg-held-soft text-held-ink',
  },
  SHIPPED: {
    fr: 'Livré · En attente du PIN',
    en: 'Delivered · Awaiting PIN',
    badgeClass: 'border-trust/30 bg-trust-soft text-trust',
  },
  PARTIALLY_RELEASED: {
    fr: 'Libéré partiel · Jalon suivant actif',
    en: 'Partially Released · Next Milestone',
    badgeClass: 'border-trust/30 bg-trust-soft text-trust',
  },
  RELEASED: {
    fr: 'Fonds libérés au vendeur',
    en: 'Funds Released to Seller',
    badgeClass: 'border-released/30 bg-released-soft text-released',
  },
  DISPUTED: {
    fr: 'Litige ouvert · Fonds gelés',
    en: 'Disputed · Settlement Frozen',
    badgeClass: 'border-dispute/30 bg-dispute-soft text-dispute-ink',
  },
  REFUNDED: {
    fr: 'Remboursé à l’acheteur',
    en: 'Refunded to Buyer',
    badgeClass: 'border-border-strong bg-canvas text-ink-muted',
  },
};

const COPY = {
  fr: {
    back: 'Retour au registre',
    shareLink: 'Lien & QR Code',
    receiptPreview: 'Reçu A4',
    print: 'Imprimer A4',
    printToastTitle: 'Reçu cryptographique prêt pour impression A4',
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
    shareLink: 'Payment Link & QR',
    receiptPreview: 'A4 Receipt',
    print: 'Print A4',
    printToastTitle: 'Cryptographic A4 receipt ready to print',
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
  const { pushToast } = useToast();
  const [pinInput, setPinInput] = useState('');
  const [showDisputeForm, setShowDisputeForm] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [feedback, setFeedback] = useState<{
    type: 'error' | 'success';
    message: string;
  } | null>(null);
  const [copiedHashId, setCopiedHashId] = useState<string | null>(null);
  const [isPaymentLinkOpen, setIsPaymentLinkOpen] = useState(false);
  const [isReceiptOpen, setIsReceiptOpen] = useState(false);

  const statusMeta = STATUS_META[transaction.status];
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
  const slaHours = normalizeSlaHours(transaction.slaHours ?? DEFAULT_SLA_HOURS);
  const trustReport =
    sellerTrustReport ?? computeSellerTrustScore(transaction.sellerName, [transaction]);

  const handleSimulateSla = () => {
    if (!onSimulateSla) return;
    setFeedback(null);
    const res = onSimulateSla(slaHours);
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

  const handlePrintReceipt = () => {
    pushToast({
      variant: 'info',
      title: t.printToastTitle,
      description: transaction.reference,
    });
    window.print();
  };

  return (
    <>
    <div className="space-y-5 print:hidden">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas motion-reduce:transition-none"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {t.back}
          </button>
          <span className="rounded-md border border-border-hairline bg-surface px-2.5 py-1 font-mono text-xs font-semibold text-ink">
            {transaction.reference}
          </span>
          <span
            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusMeta.badgeClass}`}
          >
            {lang === 'fr' ? statusMeta.fr : statusMeta.en}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setIsPaymentLinkOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-trust/30 bg-trust-soft px-3 py-1.5 text-xs font-semibold text-trust transition-colors duration-150 hover:border-trust hover:bg-trust hover:text-surface motion-reduce:transition-none"
          >
            <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
            {t.shareLink}
          </button>

          <button
            type="button"
            onClick={() => setIsReceiptOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas motion-reduce:transition-none"
          >
            <FileCheck2 className="h-3.5 w-3.5 text-trust" aria-hidden="true" />
            {t.receiptPreview}
          </button>

          <button
            type="button"
            onClick={handlePrintReceipt}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas motion-reduce:transition-none"
          >
            <Printer className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
            {t.print}
          </button>
        </div>
      </div>

      {/* Main Contract Header + Stepper */}
      <div className="rounded-xl border border-border-hairline bg-surface p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-border-hairline pb-5 lg:flex-row lg:items-start">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-trust">
              {transaction.category}
            </p>
            <h1 className="text-xl font-semibold tracking-tight text-ink">
              {transaction.title}
            </h1>
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-ink-muted">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-border-hairline bg-canvas px-2.5 py-1 font-medium text-ink">
                <span className="text-ink-subtle">{t.buyer}:</span>
                {transaction.buyerName}
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-ink-subtle" aria-hidden="true" />
              <span className="inline-flex items-center gap-1.5 rounded-md border border-border-hairline bg-canvas px-2.5 py-1 font-medium text-ink">
                <span className="text-ink-subtle">{t.seller}:</span>
                {transaction.sellerName}
              </span>
              <SellerTrustBadge lang={lang} report={trustReport} interactive />
            </div>
          </div>

          <div className="flex flex-col items-start lg:items-end">
            <span className="text-xs font-semibold tracking-wide text-ink-subtle uppercase">
              {t.gross}
            </span>
            <span className="mt-0.5 text-2xl font-bold tracking-tight text-ink tabular-nums">
              {formatMoney(transaction.amount, transaction.currency)}
            </span>
            <span className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-border-hairline bg-canvas px-2.5 py-0.5 text-xs font-medium text-ink-muted">
              <RailIcon className="h-3 w-3 text-trust" />
              {RAIL_LABELS[transaction.paymentRail][lang]}
            </span>
          </div>
        </div>

        {/* Animated Escrow Timeline, Milestones & Live SLA Watchdog */}
        <EscrowTimeline
          lang={lang}
          transaction={transaction}
          onSimulateSla={onSimulateSla ? handleSimulateSla : undefined}
        />
      </div>

      {/* Middle Grid: Amount Breakdown + Role-Aware Action Panel */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Financial Breakdown */}
        <div className="rounded-xl border border-border-hairline bg-surface p-5 lg:col-span-5">
          <h2 className="text-sm font-semibold text-ink">
            {t.breakdownTitle}
          </h2>
          <div className="mt-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-ink-muted">{t.gross}</span>
              <span className="font-semibold text-ink tabular-nums">
                {formatMoney(transaction.amount, transaction.currency)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-ink-muted">{t.fee}</span>
              <span className="font-semibold text-held-ink tabular-nums">
                -{formatMoney(transaction.feeAmount, transaction.currency)}
              </span>
            </div>
            <div className="border-t border-border-hairline pt-3">
              <div className="flex items-center justify-between text-sm">
                <span className="font-semibold text-ink">{t.net}</span>
                <span className="font-bold text-released tabular-nums">
                  {formatMoney(transaction.netSellerAmount, transaction.currency)}
                </span>
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-border-hairline pt-3">
              <span className="text-ink-muted">{t.rail}</span>
              <span className="inline-flex items-center gap-1.5 rounded-md border border-border-hairline bg-canvas px-2 py-0.5 font-semibold text-ink">
                <RailIcon className="h-3.5 w-3.5 text-trust" />
                {RAIL_LABELS[transaction.paymentRail][lang]}
              </span>
            </div>
          </div>

          <div className="mt-4 flex items-start gap-2 rounded-lg border border-trust/20 bg-trust-soft p-3 text-xs text-trust">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t.vaultNote}</span>
          </div>
        </div>

        {/* Role-Aware Action Panel */}
        <div className="print:hidden rounded-xl border border-border-hairline bg-surface p-5 lg:col-span-7">
          <div className="flex items-center justify-between border-b border-border-hairline pb-3">
            <h2 className="text-sm font-semibold text-ink">
              {t.actorPanelTitle}
            </h2>
            <span className="rounded-full border border-border-hairline bg-canvas px-2.5 py-0.5 text-xs font-semibold text-ink">
              {t.roleLabels[actorView]}
            </span>
          </div>

          <div className="mt-4 space-y-4">
            {/* BUYER VIEW */}
            {actorView === 'buyer' && (
              <>
                {transaction.status === 'CREATED' && (
                  <div className="space-y-3">
                    <p className="text-xs leading-relaxed text-ink-muted">
                      {t.fundDesc}
                    </p>
                    <button
                      type="button"
                      onClick={() => executeTransition('FUND')}
                      className="inline-flex items-center gap-2 rounded-lg bg-trust px-4 py-2.5 text-xs font-semibold text-surface transition-colors duration-150 hover:bg-trust-hover motion-reduce:transition-none"
                    >
                      <Lock className="h-4 w-4" aria-hidden="true" />
                      {t.fundBtn} ({formatMoney(transaction.amount, transaction.currency)})
                    </button>
                  </div>
                )}

                {(transaction.status === 'FUNDED' ||
                  transaction.status === 'PARTIALLY_RELEASED') && (
                  <div className="space-y-4">
                    <div className="flex items-start gap-2.5 rounded-lg border border-held/35 bg-held-soft p-3.5 text-xs text-ink">
                      <Lock className="mt-0.5 h-4 w-4 shrink-0 text-held-ink" aria-hidden="true" />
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
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-dispute-ink hover:underline"
                      >
                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                        {t.openDisputeToggle}
                      </button>
                    ) : (
                      <div className="space-y-2.5 rounded-lg border border-dispute/30 bg-dispute-soft p-3.5">
                        <textarea
                          rows={2}
                          value={disputeReason}
                          onChange={(e) => setDisputeReason(e.target.value)}
                          placeholder={t.disputePlaceholder}
                          aria-label={t.disputePlaceholder}
                          className="w-full rounded-lg border border-border-hairline bg-surface p-2.5 text-xs text-ink focus:border-dispute focus:outline-none"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              executeTransition('DISPUTE', {
                                reason: disputeReason,
                              })
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-dispute px-3 py-1.5 text-xs font-semibold text-surface transition-colors duration-150 hover:bg-dispute-hover motion-reduce:transition-none"
                          >
                            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            {t.submitDispute}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowDisputeForm(false)}
                            className="rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-xs font-semibold text-ink-muted hover:text-ink"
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
                        <div className="flex items-start gap-2.5 text-dispute-ink">
                          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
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
                      <div className="rounded-lg border border-trust/25 bg-canvas p-4">
                        <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                          <KeyRound className="h-4 w-4 text-trust" aria-hidden="true" />
                          {t.pinTitle}
                        </div>
                        <p className="mt-1 text-xs text-ink-muted">{t.pinDesc}</p>

                        {pinAttempts > 0 && (
                          <p className="mt-2 rounded-md border border-held/30 bg-held-soft px-3 py-1.5 text-xs font-semibold text-held-ink tabular-nums">
                            {t.pinAttemptsWarning} {remainingPinAttempts}/{MAX_PIN_ATTEMPTS}
                          </p>
                        )}

                        {/* Demo PIN Hint for Buyer Only */}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-hairline bg-surface px-3 py-2">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="text-ink-muted">
                              {isMilestone && activeMilestone
                                ? `${t.pinHintLabel} (${lang === 'fr' ? 'Jalon' : 'Milestone'} ${activeMilestone.index})`
                                : t.pinHintLabel}
                            </span>
                            <span className="font-mono text-sm font-bold tracking-[0.2em] text-trust tabular-nums">
                              {activePin}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setPinInput(activePin)}
                            className="rounded-md border border-trust/30 bg-trust-soft px-2 py-0.5 text-xs font-semibold text-trust transition-colors duration-150 hover:bg-trust hover:text-surface motion-reduce:transition-none"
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
                            className="w-full rounded-lg border border-border-hairline bg-surface px-3.5 py-2 text-center font-mono text-base font-bold tracking-[0.35em] text-ink tabular-nums focus:border-trust focus:ring-2 focus:ring-trust/15 focus:outline-none sm:w-44"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              executeTransition('RELEASE', { pin: pinInput })
                            }
                            className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-released px-4 py-2 text-xs font-semibold text-surface transition-colors duration-150 hover:bg-released-hover motion-reduce:transition-none"
                          >
                            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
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
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-dispute-ink hover:underline"
                      >
                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                        {t.openDisputeToggle}
                      </button>
                    ) : (
                      <div className="space-y-2.5 rounded-lg border border-dispute/30 bg-dispute-soft p-3.5">
                        <textarea
                          rows={2}
                          value={disputeReason}
                          onChange={(e) => setDisputeReason(e.target.value)}
                          placeholder={t.disputePlaceholder}
                          aria-label={t.disputePlaceholder}
                          className="w-full rounded-lg border border-border-hairline bg-surface p-2.5 text-xs text-ink focus:border-dispute focus:outline-none"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              executeTransition('DISPUTE', {
                                reason: disputeReason,
                              })
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-dispute px-3 py-1.5 text-xs font-semibold text-surface transition-colors duration-150 hover:bg-dispute-hover motion-reduce:transition-none"
                          >
                            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            {t.submitDispute}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowDisputeForm(false)}
                            className="rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-xs font-semibold text-ink-muted hover:text-ink"
                          >
                            {t.cancel}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {transaction.status === 'DISPUTED' && (
                  <div className="rounded-lg border border-dispute/30 bg-dispute-soft p-3.5 text-xs text-ink">
                    {t.disputedFrozen}
                  </div>
                )}

                {transaction.status === 'RELEASED' && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-released/30 bg-released-soft p-3.5 text-xs text-released">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <p>{t.settledReleased}</p>
                  </div>
                )}

                {transaction.status === 'REFUNDED' && (
                  <div className="rounded-lg border border-border-hairline bg-canvas p-3.5 text-xs text-ink-muted">
                    {t.settledRefunded}
                  </div>
                )}
              </>
            )}

            {/* SELLER VIEW */}
            {actorView === 'seller' && (
              <>
                {transaction.status === 'CREATED' && (
                  <div className="rounded-lg border border-border-hairline bg-canvas p-3.5 text-xs text-ink-muted">
                    {t.sellerWaitingFund}
                  </div>
                )}

                {(transaction.status === 'FUNDED' ||
                  transaction.status === 'PARTIALLY_RELEASED') && (
                  <div className="space-y-3">
                    <p className="text-xs leading-relaxed text-ink-muted">
                      {t.sellerShipDesc}
                    </p>
                    <button
                      type="button"
                      onClick={() => executeTransition('SHIP')}
                      className="inline-flex items-center gap-2 rounded-lg bg-trust px-4 py-2.5 text-xs font-semibold text-surface transition-colors duration-150 hover:bg-trust-hover motion-reduce:transition-none"
                    >
                      <Truck className="h-4 w-4" aria-hidden="true" />
                      {isMilestone && activeMilestone
                        ? `${t.sellerShipBtn} · ${lang === 'fr' ? 'Jalon' : 'Milestone'} ${activeMilestone.index}/${milestoneProgress.totalCount}`
                        : t.sellerShipBtn}
                    </button>
                  </div>
                )}

                {transaction.status === 'SHIPPED' && (
                  <div className="rounded-lg border border-trust/25 bg-trust-soft p-3.5 text-xs text-ink">
                    {t.sellerAwaitingPin}
                  </div>
                )}

                {(transaction.status === 'FUNDED' ||
                  transaction.status === 'PARTIALLY_RELEASED' ||
                  transaction.status === 'SHIPPED') && (
                  <div className="flex items-start justify-between gap-3 rounded-lg border border-border-hairline bg-canvas p-3.5">
                    <div className="flex items-start gap-2.5">
                      <EyeOff className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                      <div>
                        <p className="text-xs font-semibold text-ink">
                          {t.sellerPinHiddenTitle}
                        </p>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          {t.sellerPinHiddenDesc}
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 rounded-md border border-border-hairline bg-surface px-2.5 py-1 font-mono text-xs font-bold tracking-[0.2em] text-ink-subtle">
                      ••••••
                    </span>
                  </div>
                )}

                {transaction.status === 'DISPUTED' && (
                  <div className="rounded-lg border border-dispute/30 bg-dispute-soft p-3.5 text-xs text-ink">
                    {t.disputedFrozen}
                  </div>
                )}

                {transaction.status === 'RELEASED' && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-released/30 bg-released-soft p-3.5 text-xs text-released">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <p>{t.settledReleased}</p>
                  </div>
                )}

                {transaction.status === 'REFUNDED' && (
                  <div className="rounded-lg border border-border-hairline bg-canvas p-3.5 text-xs text-ink-muted">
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
                      <Scale className="mt-0.5 h-4 w-4 shrink-0 text-ink" aria-hidden="true" />
                      <div>
                        <p className="text-xs font-semibold text-ink">
                          {t.arbiterDisputeTitle}
                        </p>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          {t.arbiterDisputeDesc}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => executeTransition('RESOLVE_SELLER')}
                        className="inline-flex items-center justify-center gap-2 rounded-lg bg-released px-4 py-2.5 text-xs font-semibold text-surface transition-colors duration-150 hover:bg-released-hover motion-reduce:transition-none"
                      >
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        {t.resolveSellerBtn} (
                        {formatMoney(activeReleaseNet, transaction.currency)}
                        )
                      </button>
                      <button
                        type="button"
                        onClick={() => executeTransition('REFUND')}
                        className="inline-flex items-center justify-center gap-2 rounded-lg bg-dispute px-4 py-2.5 text-xs font-semibold text-surface transition-colors duration-150 hover:bg-dispute-hover motion-reduce:transition-none"
                      >
                        <Undo2 className="h-4 w-4" aria-hidden="true" />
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
                  <div className="flex items-start gap-2.5 rounded-lg border border-border-hairline bg-canvas p-3.5 text-xs text-ink-muted">
                    <Scale className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                    <p>{t.arbiterIdle}</p>
                  </div>
                )}
              </>
            )}

            {/* Action Feedback Banner */}
            {feedback && (
              <div
                aria-live="polite"
                className={`rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
                  feedback.type === 'error'
                    ? 'border-dispute/30 bg-dispute-soft text-dispute-ink'
                    : 'border-released/30 bg-released-soft text-released'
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

      {/* Immutable Audit Trail Table */}
      <div className="overflow-hidden rounded-xl border border-border-hairline bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-hairline bg-canvas px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-ink">
              {t.auditTitle}
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">{t.auditSub}</p>
          </div>
          <span
            title={chainStatus.valid ? chainStatus.headHash : chainStatus.reason}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold tabular-nums ${
              chainStatus.valid
                ? 'border-released/30 bg-released-soft text-released'
                : 'border-dispute/30 bg-dispute-soft text-dispute-ink'
            }`}
          >
            {chainStatus.valid ? (
              <>
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {t.chainVerified} ({chainStatus.eventCount})
                </span>
              </>
            ) : (
              <>
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.chainBroken}</span>
              </>
            )}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border-hairline bg-surface text-xs font-semibold tracking-wide text-ink-muted uppercase">
                <th scope="col" className="px-5 py-3">{t.colTime}</th>
                <th scope="col" className="px-4 py-3">{t.colAction}</th>
                <th scope="col" className="px-4 py-3">{t.colActor}</th>
                <th scope="col" className="px-4 py-3">{t.colDetail}</th>
                <th scope="col" className="px-5 py-3 text-right">{t.colHash}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-hairline">
              {transaction.events.map((event) => {
                const fullHash = event.eventHash || event.txHash;
                const prevLabel =
                  event.prevHash === GENESIS_PREV_HASH
                    ? t.genesisPrev
                    : shortHash(event.prevHash, 6, 4);

                return (
                  <tr key={event.id} className="hover:bg-canvas/70">
                    <td className="whitespace-nowrap px-5 py-3 font-medium text-ink-muted tabular-nums">
                      {formatTimestamp(event.timestamp, lang)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <span className="rounded border border-border-hairline bg-canvas px-2 py-0.5 font-mono text-xs font-semibold text-ink">
                        {event.action}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-medium text-ink">
                      {event.actor}
                    </td>
                    <td className="max-w-md px-4 py-3 leading-relaxed text-ink-muted">
                      {event.detail}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-right">
                      <div className="flex flex-col items-end gap-1">
                        <button
                          type="button"
                          onClick={() => handleCopyHash(event.id, fullHash)}
                          title={`${fullHash}\nprev: ${event.prevHash || '—'}`}
                          className="inline-flex items-center gap-1.5 rounded border border-border-hairline bg-canvas px-2 py-0.5 font-mono text-xs text-ink-muted tabular-nums transition-colors duration-150 hover:border-trust hover:text-trust motion-reduce:transition-none"
                        >
                          {copiedHashId === event.id ? (
                            <>
                              <Check className="h-3 w-3 text-released" aria-hidden="true" />
                              <span className="text-released">{t.copied}</span>
                            </>
                          ) : (
                            <>
                              <span>{shortHash(fullHash)}</span>
                              <Copy className="h-3 w-3 text-ink-subtle" aria-hidden="true" />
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

      {isPaymentLinkOpen && (
        <PaymentLinkSheet
          lang={lang}
          transaction={transaction}
          onClose={() => setIsPaymentLinkOpen(false)}
        />
      )}

      {isReceiptOpen && (
        <CryptographicReceiptModal
          lang={lang}
          transaction={transaction}
          onClose={() => setIsReceiptOpen(false)}
          onPrint={handlePrintReceipt}
        />
      )}
    </div>

    {/* Dedicated A4 Printable Cryptographic Receipt (@media print) */}
    <div className="hidden print:block">
      <CryptographicReceipt lang={lang} transaction={transaction} />
    </div>
    </>
  );
}
