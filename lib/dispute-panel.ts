import {
  computeSplitSettlementAmountsMinor,
  getActiveMilestone,
  getRemainingVaultMinor,
  isMilestoneEscrow,
  verifyDisputeEvidenceHash,
  type SplitSettlementCalculation,
} from './escrow-engine.ts';
import {
  DEFAULT_FEE_BPS,
  formatMinorMoney,
  fromMinorUnits,
  resolveTransactionAmountsMinor,
} from './ledger.ts';
import type {
  Currency,
  DisputeEvidenceType,
  EscrowTransaction,
  Lang,
} from './types';

export const DISPUTE_SPLIT_PRESETS = [0, 25, 40, 50, 60, 75, 80, 100] as const;

export const EVIDENCE_TYPE_OPTIONS: {
  id: DisputeEvidenceType;
  labelFr: string;
  labelEn: string;
}[] = [
  {
    id: 'inspection_report',
    labelFr: 'Rapport d’inspection',
    labelEn: 'Inspection Report',
  },
  {
    id: 'photo',
    labelFr: 'Preuve photo / colis',
    labelEn: 'Photo / Seal Evidence',
  },
  {
    id: 'document',
    labelFr: 'Facture / Connaissement',
    labelEn: 'Invoice / Bill of Lading',
  },
  {
    id: 'tracking',
    labelFr: 'Suivi transporteur',
    labelEn: 'Carrier Tracking',
  },
  {
    id: 'chat_log',
    labelFr: 'Échange contractuel',
    labelEn: 'Contract Chat Log',
  },
];

export type DisputeStepId = 'OPENED' | 'EVIDENCE' | 'REVIEW' | 'SETTLED';
export type DisputeStepState = 'done' | 'active' | 'pending';

export type DisputeTrackingStep = {
  id: DisputeStepId;
  label: string;
  detail: string;
  state: DisputeStepState;
};

export type EvidenceIntegritySummary = {
  totalCount: number;
  verifiedCount: number;
  tamperedIds: string[];
  allVerified: boolean;
  verifiedById: Record<string, boolean>;
};

export type LiveSplitPreview = SplitSettlementCalculation & {
  currency: Currency;
  sellerGrossFormatted: string;
  feeFormatted: string;
  sellerNetFormatted: string;
  buyerRefundFormatted: string;
  grossVaultFormatted: string;
  sellerNetMajor: number;
  buyerRefundMajor: number;
  conserved: boolean;
};

/**
 * Evaluates SHA-256 tamper integrity for every attached dispute evidence record.
 */
export function evaluateEvidenceIntegrity(
  tx: Pick<EscrowTransaction, 'id' | 'dispute'>
): EvidenceIntegritySummary {
  const items = tx.dispute?.evidence ?? [];
  const verifiedById: Record<string, boolean> = {};
  const tamperedIds: string[] = [];
  let verifiedCount = 0;

  for (const ev of items) {
    const ok = verifyDisputeEvidenceHash(tx.id, ev);
    verifiedById[ev.id] = ok;
    if (ok) {
      verifiedCount += 1;
    } else {
      tamperedIds.push(ev.id);
    }
  }

  return {
    totalCount: items.length,
    verifiedCount,
    tamperedIds,
    allVerified: tamperedIds.length === 0,
    verifiedById,
  };
}

/**
 * Resolves the exact minor-unit escrow amount subject to dispute arbitration.
 * For staged milestone escrows, targets the disputed (or resolved-dispute) milestone;
 * for single escrows, uses remaining vault balance (or resolved split gross).
 */
export function resolveDisputeVaultMinor(tx: EscrowTransaction): {
  grossVaultMinor: number;
  milestoneId?: string;
  milestoneLabel?: string;
} {
  const disputeMilestoneId =
    tx.dispute?.milestoneId ?? tx.dispute?.splitSettlement?.milestoneId;

  if (isMilestoneEscrow(tx) && tx.milestones) {
    const disputedMs =
      (disputeMilestoneId
        ? tx.milestones.find((m) => m.id === disputeMilestoneId)
        : undefined) ??
      tx.milestones.find((m) => m.status === 'DISPUTED') ??
      getActiveMilestone(tx);

    if (disputedMs) {
      return {
        grossVaultMinor: disputedMs.amountMinor,
        milestoneId: disputedMs.id,
        milestoneLabel: `#${disputedMs.index} · ${disputedMs.title} (${disputedMs.percentage}%)`,
      };
    }
  }

  if (tx.dispute?.splitSettlement) {
    return {
      grossVaultMinor: tx.dispute.splitSettlement.grossVaultMinor,
      milestoneId: tx.dispute.splitSettlement.milestoneId,
    };
  }

  const remaining = getRemainingVaultMinor(tx);
  if (remaining > 0) {
    return { grossVaultMinor: remaining };
  }

  return { grossVaultMinor: resolveTransactionAmountsMinor(tx).grossMinor };
}

/**
 * Computes exact minor-unit and formatted split settlement preview for the Arbiter slider.
 */
export function computeLiveSplitPreview(
  grossVaultMinor: number,
  sellerSharePct: number,
  currency: Currency,
  feeBps: number = DEFAULT_FEE_BPS
): LiveSplitPreview {
  const clampedPct = Math.max(0, Math.min(100, Math.round(sellerSharePct)));
  const calc = computeSplitSettlementAmountsMinor(
    grossVaultMinor,
    clampedPct,
    feeBps
  );
  const conserved =
    calc.sellerNetMinor + calc.feeMinor + calc.buyerRefundMinor ===
    calc.grossVaultMinor;

  return {
    ...calc,
    currency,
    sellerGrossFormatted: formatMinorMoney(calc.sellerGrossMinor, currency),
    feeFormatted: formatMinorMoney(calc.feeMinor, currency),
    sellerNetFormatted: formatMinorMoney(calc.sellerNetMinor, currency),
    buyerRefundFormatted: formatMinorMoney(calc.buyerRefundMinor, currency),
    grossVaultFormatted: formatMinorMoney(calc.grossVaultMinor, currency),
    sellerNetMajor: fromMinorUnits(calc.sellerNetMinor, currency),
    buyerRefundMajor: fromMinorUnits(calc.buyerRefundMinor, currency),
    conserved,
  };
}

/**
 * Builds the 4-stage dispute tracking stepper reflecting evidence, messages, and ruling state.
 */
export function buildDisputeResolutionSteps(
  tx: Pick<EscrowTransaction, 'status' | 'dispute'>,
  lang: Lang
): DisputeTrackingStep[] {
  const isFr = lang === 'fr';
  const evidenceCount = tx.dispute?.evidence.length ?? 0;
  const messageCount = tx.dispute?.messages.length ?? 0;
  const isSettled = Boolean(tx.dispute?.resolvedAt) || tx.status !== 'DISPUTED';
  const hasDossier = evidenceCount > 0 || messageCount > 0;

  return [
    {
      id: 'OPENED',
      label: isFr ? 'Litige & Gel' : 'Frozen & Opened',
      detail: isFr ? 'Fonds cantonnés' : 'Vault frozen',
      state: 'done',
    },
    {
      id: 'EVIDENCE',
      label: isFr ? 'Preuves SHA-256' : 'SHA-256 Dossier',
      detail: isFr
        ? `${evidenceCount} pièce(s) · ${messageCount} msg`
        : `${evidenceCount} file(s) · ${messageCount} msg`,
      state: isSettled || hasDossier ? 'done' : 'active',
    },
    {
      id: 'REVIEW',
      label: isFr ? 'Revue Arbitre' : 'Arbiter Review',
      detail: isSettled
        ? isFr
          ? 'Instruction close'
          : 'Review closed'
        : hasDossier
          ? isFr
            ? 'Prêt à trancher'
            : 'Ready for ruling'
          : isFr
            ? 'En attente dossier'
            : 'Awaiting dossier',
      state: isSettled ? 'done' : hasDossier ? 'active' : 'pending',
    },
    {
      id: 'SETTLED',
      label: isFr ? 'Règlement' : 'Settlement',
      detail: isSettled
        ? isFr
          ? 'Écriture scellée'
          : 'Ledger sealed'
        : isFr
          ? 'Décision en attente'
          : 'Pending ruling',
      state: isSettled ? 'done' : 'pending',
    },
  ];
}

export function formatFileSizeBytes(bytes?: number): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return null;
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
