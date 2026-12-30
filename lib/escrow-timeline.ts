import {
  getActiveMilestone,
  getMilestoneProgress,
  isMilestoneEscrow,
  type MilestoneProgressSummary,
} from './escrow-engine.ts';
import {
  evaluateTransactionSla,
  isSlaRefundEligible,
  type SlaEvaluation,
} from './expiry-engine.ts';
import type {
  AuditEvent,
  EscrowStatus,
  EscrowTransaction,
  MilestoneStatus,
} from './types';

export type TimelineStepId = 'created' | 'funded' | 'shipped' | 'released';

export type TimelineStepState =
  | 'completed'
  | 'active'
  | 'disputed'
  | 'refunded'
  | 'pending';

export type TimelineStepItem = {
  id: TimelineStepId;
  index: 1 | 2 | 3 | 4;
  label: { fr: string; en: string };
  caption: { fr: string; en: string };
  state: TimelineStepState;
  timestamp: string | null;
};

export type TimelineMilestoneNode = {
  id: string;
  index: number;
  title: string;
  percentage: number;
  amount: number;
  netSellerAmount: number;
  amountMinor: number;
  netMinor: number;
  status: MilestoneStatus;
  isCurrent: boolean;
  pinLocked: boolean;
  timestamp: string | null;
};

export type SlaTone = 'neutral' | 'trust' | 'warning' | 'danger' | 'settled';

export type SlaCountdownSnapshot = {
  sla: SlaEvaluation;
  hours: number;
  minutes: number;
  seconds: number;
  isOverdue: boolean;
  isLiveTicking: boolean;
  formattedClock: string;
  progressPct: number;
  tone: SlaTone;
  headline: { fr: string; en: string };
  detail: { fr: string; en: string };
};

export type TimelineOutcomeBanner = {
  variant: 'disputed' | 'auto_refunded' | 'refunded' | 'released';
  title: { fr: string; en: string };
  body: { fr: string; en: string };
};

export type EscrowTimelineModel = {
  steps: TimelineStepItem[];
  currentStepIndex: 0 | 1 | 2 | 3;
  overallProgressPct: number;
  isMilestone: boolean;
  milestones: TimelineMilestoneNode[];
  milestoneProgress: MilestoneProgressSummary;
  sla: SlaCountdownSnapshot;
  slaEligible: boolean;
  banner: TimelineOutcomeBanner | null;
};

function findLatestEventTimestamp(
  events: readonly AuditEvent[] | undefined,
  actions: readonly string[]
): string | null {
  if (!Array.isArray(events) || events.length === 0) return null;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev && actions.includes(ev.action) && ev.timestamp) {
      return ev.timestamp;
    }
  }
  return null;
}

function getBaseStepIndex(status: EscrowStatus): 0 | 1 | 2 | 3 {
  switch (status) {
    case 'CREATED':
      return 0;
    case 'FUNDED':
    case 'PARTIALLY_RELEASED':
      return 1;
    case 'SHIPPED':
    case 'DISPUTED':
      return 2;
    case 'RELEASED':
      return 3;
    case 'REFUNDED':
      return 1;
  }
}

function pad2(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(2, '0');
}

function splitDurationToHms(absMs: number): {
  hours: number;
  minutes: number;
  seconds: number;
} {
  const totalSeconds = Math.max(0, Math.floor(absMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return { hours, minutes, seconds };
}

/**
 * Computes a live-ticking SLA countdown snapshot (`HH:MM:SS`, progress %, semantic tone)
 * from `evaluateTransactionSla`.
 */
export function computeSlaCountdownSnapshot(
  tx: EscrowTransaction,
  nowInput?: Date | string | number
): SlaCountdownSnapshot {
  const sla = evaluateTransactionSla(tx, nowInput);
  const progressPct = Math.round(sla.progressRatio * 100);

  if (sla.state === 'NOT_STARTED') {
    const { hours, minutes, seconds } = splitDurationToHms(sla.remainingMs);
    return {
      sla,
      hours,
      minutes,
      seconds,
      isOverdue: false,
      isLiveTicking: false,
      formattedClock: `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`,
      progressPct: 0,
      tone: 'neutral',
      headline: {
        fr: `Horloge SLA ${sla.slaHours}h · En attente de dépôt`,
        en: `${sla.slaHours}h SLA Watchdog · Standby`,
      },
      detail: {
        fr: 'Le compte à rebours démarre automatiquement dès le cantonnement des fonds.',
        en: 'Countdown starts automatically as soon as escrow funds are locked.',
      },
    };
  }

  if (sla.state === 'CLOSED') {
    const tone: SlaTone =
      tx.status === 'DISPUTED' || (tx.status === 'REFUNDED' && Boolean(tx.expiredAutoRefundedAt))
        ? 'danger'
        : tx.status === 'SHIPPED' || tx.status === 'RELEASED'
          ? 'settled'
          : 'neutral';

    const detail =
      tx.status === 'DISPUTED'
        ? {
            fr: 'Horloge SLA suspendue pendant l’arbitrage contradictoire.',
            en: 'SLA clock frozen while dispute arbitration is active.',
          }
        : tx.status === 'SHIPPED'
          ? {
              fr: 'Expédition confirmée dans la fenêtre SLA. En attente du PIN acheteur.',
              en: 'Dispatch confirmed within SLA window. Awaiting buyer PIN.',
            }
          : tx.status === 'REFUNDED' && tx.expiredAutoRefundedAt
            ? {
                fr: 'Délai dépassé : remboursement automatique exécuté (Δ = 0).',
                en: 'Deadline exceeded: atomic auto-refund executed (Δ = 0).',
              }
            : {
                fr: 'Cycle SLA clôturé sur ce contrat.',
                en: 'SLA lifecycle closed for this contract.',
              };

    return {
      sla,
      hours: 0,
      minutes: 0,
      seconds: 0,
      isOverdue: Boolean(tx.status === 'REFUNDED' && tx.expiredAutoRefundedAt),
      isLiveTicking: false,
      formattedClock: '--:--:--',
      progressPct: tx.status === 'REFUNDED' && tx.expiredAutoRefundedAt ? 100 : progressPct,
      tone,
      headline: sla.remainingLabel,
      detail,
    };
  }

  if (sla.state === 'EXPIRED') {
    const { hours, minutes, seconds } = splitDurationToHms(Math.abs(sla.remainingMs));
    return {
      sla,
      hours,
      minutes,
      seconds,
      isOverdue: true,
      isLiveTicking: true,
      formattedClock: `+${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`,
      progressPct: 100,
      tone: 'danger',
      headline: {
        fr: 'Fenêtre SLA dépassée · Éligible auto-remboursement',
        en: 'SLA Window Exceeded · Auto-Refund Eligible',
      },
      detail: {
        fr: 'Aucune expédition confirmée avant échéance. Exécutez la simulation +72h ou le watchdog.',
        en: 'No dispatch confirmed before deadline. Trigger +72h simulation or watchdog.',
      },
    };
  }

  const { hours, minutes, seconds } = splitDurationToHms(sla.remainingMs);
  const tone: SlaTone = sla.state === 'WARNING' ? 'warning' : 'trust';

  return {
    sla,
    hours,
    minutes,
    seconds,
    isOverdue: false,
    isLiveTicking: true,
    formattedClock: `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`,
    progressPct,
    tone,
    headline:
      sla.state === 'WARNING'
        ? {
            fr: `Alerte SLA < 12h · Expédition urgente requise`,
            en: `SLA Warning < 12h · Urgent Dispatch Required`,
          }
        : {
            fr: `Fenêtre d’expédition protégée (${sla.slaHours}h)`,
            en: `Protected Dispatch Window (${sla.slaHours}h)`,
          },
    detail: {
      fr: 'Sans confirmation d’expédition avant l’échéance, les fonds restants sont auto-remboursés.',
      en: 'Without shipment confirmation before expiry, remaining vault funds auto-refund.',
    },
  };
}

/**
 * Builds the unified EscrowTimeline view-model (4 lifecycle stages, animated progress %,
 * staged milestone nodes, live SLA countdown, and terminal/dispute outcome banner).
 */
export function buildEscrowTimelineModel(
  tx: EscrowTransaction,
  nowInput?: Date | string | number
): EscrowTimelineModel {
  const isMilestone = isMilestoneEscrow(tx);
  const milestoneProgress = getMilestoneProgress(tx);
  const activeMilestone = getActiveMilestone(tx);
  const currentStepIndex = getBaseStepIndex(tx.status);
  const slaEligible = isSlaRefundEligible(tx);
  const sla = computeSlaCountdownSnapshot(tx, nowInput);

  const createdTs =
    findLatestEventTimestamp(tx.events, ['ESCROW_CREATED']) ?? tx.createdAt ?? null;
  const fundedTs =
    tx.fundedAt ?? findLatestEventTimestamp(tx.events, ['ESCROW_FUNDED']);
  const shippedTs = findLatestEventTimestamp(tx.events, [
    'DELIVERY_DISPATCHED',
    'DELIVERY_CONFIRMED',
    'DISPUTE_OPENED',
  ]);
  const settledTs =
    tx.expiredAutoRefundedAt ??
    findLatestEventTimestamp(tx.events, [
      'FUNDS_RELEASED',
      'ESCROW_RELEASED',
      'ARBITER_RELEASED_SELLER',
      'ARBITER_SPLIT_SETTLEMENT',
      'BUYER_REFUNDED',
      'SLA_EXPIRED_AUTO_REFUND',
    ]);

  const isRefunded = tx.status === 'REFUNDED';
  const isDisputed = tx.status === 'DISPUTED';
  const isReleased = tx.status === 'RELEASED';
  const isPartial = tx.status === 'PARTIALLY_RELEASED';

  const steps: TimelineStepItem[] = [
    {
      id: 'created',
      index: 1,
      label: { fr: 'Créé', en: 'Created' },
      caption: {
        fr: tx.status === 'CREATED' ? 'En attente de dépôt' : 'Contrat initialisé',
        en: tx.status === 'CREATED' ? 'Awaiting buyer deposit' : 'Contract initialized',
      },
      state: tx.status === 'CREATED' ? 'active' : 'completed',
      timestamp: createdTs,
    },
    {
      id: 'funded',
      index: 2,
      label: { fr: 'Fonds bloqués', en: 'Funds Locked' },
      caption: isPartial
        ? {
            fr: `${milestoneProgress.releasedCount}/${milestoneProgress.totalCount} jalons libérés`,
            en: `${milestoneProgress.releasedCount}/${milestoneProgress.totalCount} milestones released`,
          }
        : tx.status === 'CREATED'
          ? { fr: 'Coffre séquestre prêt', en: 'Vault standby' }
          : isRefunded && !shippedTs
            ? { fr: 'Cantonnement clos', en: 'Vault closed' }
            : { fr: 'Coffre séquestre actif', en: 'Vault secured' },
      state:
        tx.status === 'CREATED'
          ? 'pending'
          : tx.status === 'FUNDED' || isPartial
            ? 'active'
            : 'completed',
      timestamp: fundedTs,
    },
    {
      id: 'shipped',
      index: 3,
      label: isDisputed
        ? { fr: 'Litige gelé', en: 'Dispute Frozen' }
        : isRefunded
          ? { fr: 'Clôture / Retour', en: 'Closure / Return' }
          : { fr: 'Livré · PIN', en: 'Delivered · PIN' },
      caption: isDisputed
        ? { fr: 'Arbitrage contradictoire', en: 'Arbiter dossier review' }
        : isRefunded
          ? {
              fr: tx.expiredAutoRefundedAt
                ? 'Expiration SLA 72h'
                : 'Remboursement déclenché',
              en: tx.expiredAutoRefundedAt ? '72h SLA expired' : 'Refund triggered',
            }
          : tx.status === 'SHIPPED'
            ? { fr: 'Saisie PIN 6 chiffres', en: 'Awaiting 6-digit PIN' }
            : isReleased
              ? { fr: 'Livraison vérifiée', en: 'Delivery verified' }
              : { fr: 'Confirmation vendeur', en: 'Seller dispatch proof' },
      state: isDisputed
        ? 'disputed'
        : isRefunded
          ? 'refunded'
          : tx.status === 'SHIPPED'
            ? 'active'
            : isReleased
              ? 'completed'
              : 'pending',
      timestamp: shippedTs,
    },
    {
      id: 'released',
      index: 4,
      label: isRefunded
        ? { fr: 'Remboursé', en: 'Refunded' }
        : { fr: 'Libéré', en: 'Released' },
      caption: isRefunded
        ? { fr: 'Fonds retournés acheteur', en: 'Funds returned to buyer' }
        : isReleased
          ? { fr: 'Règlement net versé', en: 'Net payout settled' }
          : { fr: 'Versement atomique', en: 'Atomic settlement' },
      state: isReleased
        ? 'completed'
        : isRefunded
          ? 'refunded'
          : 'pending',
      timestamp: settledTs,
    },
  ];

  let overallProgressPct = 0;
  if (tx.status === 'CREATED') {
    overallProgressPct = 0;
  } else if (tx.status === 'FUNDED') {
    overallProgressPct = 33;
  } else if (tx.status === 'PARTIALLY_RELEASED') {
    overallProgressPct = Math.min(
      64,
      33 + Math.round((milestoneProgress.completionPercentage / 100) * 33)
    );
  } else if (tx.status === 'SHIPPED' || tx.status === 'DISPUTED') {
    overallProgressPct = 66;
  } else if (tx.status === 'RELEASED' || tx.status === 'REFUNDED') {
    overallProgressPct = 100;
  }

  const milestones: TimelineMilestoneNode[] = (tx.milestones ?? []).map((ms) => ({
    id: ms.id,
    index: ms.index,
    title: ms.title,
    percentage: ms.percentage,
    amount: ms.amount,
    netSellerAmount: ms.netSellerAmount,
    amountMinor: ms.amountMinor,
    netMinor: ms.netMinor,
    status: ms.status,
    isCurrent: activeMilestone?.id === ms.id,
    pinLocked: ms.pinLocked,
    timestamp: ms.releasedAt ?? ms.shippedAt ?? ms.refundedAt ?? null,
  }));

  let banner: TimelineOutcomeBanner | null = null;
  if (tx.status === 'DISPUTED' && tx.disputeReason) {
    banner = {
      variant: 'disputed',
      title: {
        fr: 'Litige actif · Fonds gelés sous arbitrage',
        en: 'Active Dispute · Settlement Frozen for Arbitration',
      },
      body: {
        fr: tx.disputeReason,
        en: tx.disputeReason,
      },
    };
  } else if (tx.status === 'REFUNDED' && tx.expiredAutoRefundedAt) {
    banner = {
      variant: 'auto_refunded',
      title: {
        fr: 'Auto-remboursement SLA 72h exécuté',
        en: '72h SLA Auto-Refund Executed',
      },
      body: {
        fr: 'Les fonds non expédiés ont été restitués atomiquement à l’acheteur (ESCROW_VAULT = 0).',
        en: 'Unshipped vault funds were atomically returned to the buyer (ESCROW_VAULT = 0).',
      },
    };
  } else if (tx.status === 'REFUNDED') {
    banner = {
      variant: 'refunded',
      title: {
        fr: 'Contrat clôturé par remboursement',
        en: 'Contract Closed via Buyer Refund',
      },
      body: {
        fr: 'Le séquestre a été soldé en partie double vers REFUND_CLEARING.',
        en: 'Escrow vault has been cleared via double-entry REFUND_CLEARING.',
      },
    };
  }

  return {
    steps,
    currentStepIndex,
    overallProgressPct,
    isMilestone,
    milestones,
    milestoneProgress,
    sla,
    slaEligible,
    banner,
  };
}
