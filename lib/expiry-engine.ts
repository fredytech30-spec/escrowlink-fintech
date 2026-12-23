import {
  DEFAULT_SLA_HOURS,
  computeSlaExpiresAt,
  normalizeSlaHours,
  transitionEscrow,
} from './escrow-engine.ts';
import type { Currency, EscrowTransaction } from './types';

export { DEFAULT_SLA_HOURS };

export const DEFAULT_SLA_MS = DEFAULT_SLA_HOURS * 60 * 60 * 1000;
export const SLA_WARNING_WINDOW_MS = 12 * 60 * 60 * 1000;
export const SLA_WATCHDOG_ACTOR = 'EscrowLink SLA Watchdog';

export type SlaState =
  | 'NOT_STARTED'
  | 'ACTIVE'
  | 'WARNING'
  | 'EXPIRED'
  | 'CLOSED';

export type SlaWindow = {
  slaHours: number;
  startedAt: string | null;
  expiresAt: string | null;
};

export type SlaEvaluation = {
  transactionId: string;
  reference: string;
  slaHours: number;
  startedAt: string | null;
  expiresAt: string | null;
  evaluatedAt: string;
  elapsedMs: number;
  remainingMs: number;
  progressRatio: number;
  isEligible: boolean;
  isExpired: boolean;
  state: SlaState;
  remainingLabel: {
    fr: string;
    en: string;
  };
};

export type EvaluateExpiredError = {
  transactionId: string;
  reference: string;
  error: string;
};

export type EvaluateExpiredResult = {
  evaluatedAt: string;
  transactions: EscrowTransaction[];
  expiredTransactions: EscrowTransaction[];
  expiredIds: string[];
  expiredCount: number;
  refundedMinorByCurrency: Record<Currency, number>;
  errors: EvaluateExpiredError[];
};

export type SimulateSlaOptions = {
  hours?: number;
  baseNow?: Date | string | number;
  targetTransactionId?: string;
};

export type SlaSimulationResult = EvaluateExpiredResult & {
  hoursAdvanced: number;
  baseAt: string;
  simulatedAt: string;
};

function resolveNowMs(nowInput?: Date | string | number): number {
  if (nowInput instanceof Date) {
    const ms = nowInput.getTime();
    return Number.isFinite(ms) ? ms : Date.now();
  }
  if (typeof nowInput === 'number') {
    return Number.isFinite(nowInput) ? nowInput : Date.now();
  }
  if (typeof nowInput === 'string' && nowInput.trim()) {
    const ms = Date.parse(nowInput);
    return Number.isFinite(ms) ? ms : Date.now();
  }
  return Date.now();
}

function formatDurationMs(absMs: number): string {
  const totalMinutes = Math.max(0, Math.floor(absMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes}m`;
  }
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

/**
 * Only funded contracts awaiting seller dispatch (`FUNDED`) or staged contracts
 * waiting for the next milestone dispatch (`PARTIALLY_RELEASED` with no shipped/disputed
 * milestone) are eligible for SLA timeout auto-refund.
 */
export function isSlaRefundEligible(tx: EscrowTransaction): boolean {
  if (tx.status === 'FUNDED') {
    return true;
  }
  if (tx.status === 'PARTIALLY_RELEASED') {
    const milestones = tx.milestones ?? [];
    const hasShippedOrDisputed = milestones.some(
      (m) => m.status === 'SHIPPED' || m.status === 'DISPUTED'
    );
    return !hasShippedOrDisputed;
  }
  return false;
}

/**
 * Resolves the SLA countdown window (`startedAt`, `expiresAt`, `slaHours`)
 * from explicit contract fields or canonical `ESCROW_FUNDED` / milestone timestamps.
 */
export function resolveSlaWindow(tx: EscrowTransaction): SlaWindow {
  const slaHours = normalizeSlaHours(tx.slaHours);
  if (tx.status === 'CREATED') {
    return { slaHours, startedAt: null, expiresAt: null };
  }

  const events = Array.isArray(tx.events) ? tx.events : [];
  const fundedEventTs = events.find(
    (ev) => ev.action === 'ESCROW_FUNDED'
  )?.timestamp;

  let startedAt = tx.fundedAt ?? fundedEventTs ?? tx.createdAt;

  if (
    tx.status === 'PARTIALLY_RELEASED' &&
    Array.isArray(tx.milestones) &&
    tx.milestones.length > 0
  ) {
    let latestReleaseMs = -Infinity;
    let latestReleaseIso: string | null = null;
    for (const ms of tx.milestones) {
      if (ms.status === 'RELEASED' && ms.releasedAt) {
        const msTime = Date.parse(ms.releasedAt);
        if (Number.isFinite(msTime) && msTime > latestReleaseMs) {
          latestReleaseMs = msTime;
          latestReleaseIso = ms.releasedAt;
        }
      }
    }
    if (latestReleaseIso) {
      startedAt = latestReleaseIso;
    }
  }

  let expiresAt: string;
  if (tx.expiresAt && Number.isFinite(Date.parse(tx.expiresAt))) {
    expiresAt = new Date(Date.parse(tx.expiresAt)).toISOString();
  } else {
    expiresAt = computeSlaExpiresAt(startedAt, slaHours);
  }

  return {
    slaHours,
    startedAt: new Date(Date.parse(startedAt)).toISOString(),
    expiresAt,
  };
}

/**
 * Evaluates the 72h SLA dispatch countdown and expiration status for a single contract.
 */
export function evaluateTransactionSla(
  tx: EscrowTransaction,
  nowInput?: Date | string | number
): SlaEvaluation {
  const nowMs = resolveNowMs(nowInput);
  const evaluatedAt = new Date(nowMs).toISOString();
  const window = resolveSlaWindow(tx);
  const isEligible = isSlaRefundEligible(tx);

  if (tx.status === 'CREATED' || !window.startedAt || !window.expiresAt) {
    return {
      transactionId: tx.id,
      reference: tx.reference,
      slaHours: window.slaHours,
      startedAt: null,
      expiresAt: null,
      evaluatedAt,
      elapsedMs: 0,
      remainingMs: window.slaHours * 60 * 60 * 1000,
      progressRatio: 0,
      isEligible: false,
      isExpired: false,
      state: 'NOT_STARTED',
      remainingLabel: {
        fr: `SLA ${window.slaHours}h · Démarre au dépôt`,
        en: `${window.slaHours}h SLA · Starts on funding`,
      },
    };
  }

  const startMs = Date.parse(window.startedAt);
  const expiresMs = Date.parse(window.expiresAt);
  const totalMs = Math.max(1, expiresMs - startMs);
  const elapsedMs = Math.max(0, nowMs - startMs);
  const remainingMs = expiresMs - nowMs;
  const progressRatio = Math.min(1, Math.max(0, elapsedMs / totalMs));

  if (!isEligible) {
    const labelFr =
      tx.status === 'DISPUTED'
        ? 'SLA gelé (Litige)'
        : tx.status === 'SHIPPED'
          ? 'Expédié dans les délais'
          : tx.status === 'REFUNDED' && tx.expiredAutoRefundedAt
            ? 'Expiré · Auto-remboursé'
            : 'Contrat clôturé';
    const labelEn =
      tx.status === 'DISPUTED'
        ? 'SLA frozen (Dispute)'
        : tx.status === 'SHIPPED'
          ? 'Dispatched within SLA'
          : tx.status === 'REFUNDED' && tx.expiredAutoRefundedAt
            ? 'Expired · Auto-refunded'
            : 'Contract closed';

    return {
      transactionId: tx.id,
      reference: tx.reference,
      slaHours: window.slaHours,
      startedAt: window.startedAt,
      expiresAt: window.expiresAt,
      evaluatedAt,
      elapsedMs,
      remainingMs,
      progressRatio,
      isEligible: false,
      isExpired: false,
      state: 'CLOSED',
      remainingLabel: { fr: labelFr, en: labelEn },
    };
  }

  if (remainingMs <= 0) {
    const overdueStr = formatDurationMs(Math.abs(remainingMs));
    return {
      transactionId: tx.id,
      reference: tx.reference,
      slaHours: window.slaHours,
      startedAt: window.startedAt,
      expiresAt: window.expiresAt,
      evaluatedAt,
      elapsedMs,
      remainingMs,
      progressRatio: 1,
      isEligible: true,
      isExpired: true,
      state: 'EXPIRED',
      remainingLabel: {
        fr: `Expiré (+${overdueStr})`,
        en: `Expired (+${overdueStr})`,
      },
    };
  }

  const remainingStr = formatDurationMs(remainingMs);
  const state: SlaState =
    remainingMs <= SLA_WARNING_WINDOW_MS ? 'WARNING' : 'ACTIVE';

  return {
    transactionId: tx.id,
    reference: tx.reference,
    slaHours: window.slaHours,
    startedAt: window.startedAt,
    expiresAt: window.expiresAt,
    evaluatedAt,
    elapsedMs,
    remainingMs,
    progressRatio,
    isEligible: true,
    isExpired: false,
    state,
    remainingLabel: {
      fr: `${remainingStr} restantes`,
      en: `${remainingStr} remaining`,
    },
  };
}

/**
 * Evaluates a portfolio of escrows at `nowInput` and executes atomic double-entry
 * `SLA_EXPIRED_AUTO_REFUND` transitions for every eligible expired contract.
 */
export function evaluateExpiredEscrows(
  transactions: readonly EscrowTransaction[],
  nowInput?: Date | string | number,
  options?: { targetTransactionId?: string }
): EvaluateExpiredResult {
  const nowMs = resolveNowMs(nowInput);
  const evaluatedAt = new Date(nowMs).toISOString();
  const targetId = options?.targetTransactionId;

  const nextTransactions: EscrowTransaction[] = [];
  const expiredTransactions: EscrowTransaction[] = [];
  const expiredIds: string[] = [];
  const errors: EvaluateExpiredError[] = [];
  const refundedMinorByCurrency: Record<Currency, number> = {
    XAF: 0,
    EUR: 0,
    USD: 0,
  };

  for (const tx of transactions) {
    if (targetId && tx.id !== targetId) {
      nextTransactions.push(tx);
      continue;
    }

    const evaluation = evaluateTransactionSla(tx, nowMs);
    if (!evaluation.isExpired) {
      nextTransactions.push(tx);
      continue;
    }

    const refundResult = transitionEscrow(tx, 'REFUND', {
      timestamp: evaluatedAt,
      actorName: SLA_WATCHDOG_ACTOR,
      auditAction: 'SLA_EXPIRED_AUTO_REFUND',
      reason: `SLA dispatch deadline (${evaluation.slaHours}h) expired at ${evaluation.expiresAt} without shipment.`,
    });

    if (!refundResult.ok) {
      errors.push({
        transactionId: tx.id,
        reference: tx.reference,
        error: refundResult.error ?? 'SLA auto-refund transition failed.',
      });
      nextTransactions.push(tx);
      continue;
    }

    const updatedTx = refundResult.transaction;
    const refundEntry = updatedTx.ledgerEntries?.find(
      (entry) =>
        entry.entryType === 'ESCROW_REFUND' && entry.timestamp === evaluatedAt
    );
    const refundedMinor = refundEntry?.totalDebitMinor ?? 0;

    refundedMinorByCurrency[updatedTx.currency] += refundedMinor;
    expiredIds.push(updatedTx.id);
    expiredTransactions.push(updatedTx);
    nextTransactions.push(updatedTx);
  }

  return {
    evaluatedAt,
    transactions: nextTransactions,
    expiredTransactions,
    expiredIds,
    expiredCount: expiredIds.length,
    refundedMinorByCurrency,
    errors,
  };
}

/**
 * Simulates advancing the SLA clock by `+hours` (default +72h) from `baseNow`
 * and atomically auto-refunds any eligible contracts whose deadline has passed.
 */
export function simulateSlaTimeAdvance(
  transactions: readonly EscrowTransaction[],
  options?: SimulateSlaOptions
): SlaSimulationResult {
  const rawHours = options?.hours;
  const hoursAdvanced =
    typeof rawHours === 'number' && Number.isFinite(rawHours) && rawHours > 0
      ? rawHours
      : DEFAULT_SLA_HOURS;

  const baseMs = resolveNowMs(options?.baseNow);
  const simulatedMs = baseMs + hoursAdvanced * 60 * 60 * 1000;
  const baseAt = new Date(baseMs).toISOString();
  const simulatedAt = new Date(simulatedMs).toISOString();

  const evalResult = evaluateExpiredEscrows(transactions, simulatedMs, {
    targetTransactionId: options?.targetTransactionId,
  });

  return {
    ...evalResult,
    hoursAdvanced,
    baseAt,
    simulatedAt,
  };
}
