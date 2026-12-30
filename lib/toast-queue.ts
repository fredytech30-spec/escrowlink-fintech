/**
 * Pure toast notification queue and Escrow action message builders.
 * Framework-agnostic so queue invariants are directly testable with node --test.
 */

import type { EscrowAction } from './escrow-engine.ts';
import type { EscrowStatus, Lang } from './types';

export type ToastVariant = 'success' | 'info' | 'warning' | 'error';

export type ToastItem = {
  id: string;
  variant: ToastVariant;
  title: string;
  description?: string;
  durationMs: number;
  createdAtMs: number;
};

export type EnqueueToastInput = {
  id?: string;
  variant?: ToastVariant;
  title: string;
  description?: string;
  durationMs?: number;
  nowMs?: number;
};

export const DEFAULT_TOAST_DURATION_MS = 4200;
export const MAX_VISIBLE_TOASTS = 4;
export const TOAST_DEDUP_WINDOW_MS = 600;

let fallbackCounter = 0;

/**
 * Adds a toast to the queue while enforcing non-empty titles, deduplicating rapid
 * identical notifications, and bounding stack height to MAX_VISIBLE_TOASTS.
 */
export function enqueueToast(
  queue: readonly ToastItem[],
  input: EnqueueToastInput
): { queue: ToastItem[]; addedId: string | null } {
  const title = input.title.trim();
  if (!title) {
    return { queue: [...queue], addedId: null };
  }

  const variant: ToastVariant = input.variant ?? 'info';
  const description = input.description?.trim() || undefined;
  const nowMs =
    input.nowMs !== undefined && Number.isFinite(input.nowMs)
      ? Math.floor(input.nowMs)
      : Date.now();
  const durationMs =
    input.durationMs !== undefined &&
    Number.isFinite(input.durationMs) &&
    input.durationMs >= 0
      ? Math.floor(input.durationMs)
      : DEFAULT_TOAST_DURATION_MS;

  const last = queue[queue.length - 1];
  if (
    last &&
    last.variant === variant &&
    last.title === title &&
    last.description === description &&
    nowMs - last.createdAtMs <= TOAST_DEDUP_WINDOW_MS
  ) {
    const refreshed = queue.map((item, idx) =>
      idx === queue.length - 1 ? { ...item, createdAtMs: nowMs } : item
    );
    return { queue: refreshed, addedId: last.id };
  }

  fallbackCounter += 1;
  const id = input.id?.trim() || `toast_${nowMs}_${fallbackCounter}`;

  const nextItem: ToastItem = {
    id,
    variant,
    title,
    description,
    durationMs,
    createdAtMs: nowMs,
  };

  const combined = [...queue, nextItem];
  const bounded =
    combined.length > MAX_VISIBLE_TOASTS
      ? combined.slice(combined.length - MAX_VISIBLE_TOASTS)
      : combined;

  return { queue: bounded, addedId: id };
}

/**
 * Removes a toast notification by its id.
 */
export function dismissToast(
  queue: readonly ToastItem[],
  id: string
): ToastItem[] {
  return queue.filter((item) => item.id !== id);
}

/**
 * Maps an Escrow lifecycle transition result to a bilingual toast payload.
 */
export function buildEscrowTransitionToastContent(params: {
  action: EscrowAction;
  reference: string;
  ok: boolean;
  resultingStatus?: EscrowStatus;
  error?: string;
  lang: Lang;
}): Omit<EnqueueToastInput, 'id' | 'nowMs' | 'durationMs'> {
  const isFr = params.lang === 'fr';

  if (!params.ok) {
    return {
      variant: 'error',
      title: isFr
        ? `Action bloquée · ${params.reference}`
        : `Action blocked · ${params.reference}`,
      description:
        params.error ??
        (isFr
          ? 'La transition Escrow a été refusée.'
          : 'The escrow transition was rejected.'),
    };
  }

  switch (params.action) {
    case 'FUND':
      return {
        variant: 'success',
        title: isFr
          ? `Fonds cantonnés · ${params.reference}`
          : `Funds locked in vault · ${params.reference}`,
        description: isFr
          ? 'Le séquestre est financé et protégé par PIN 6 chiffres.'
          : 'Escrow is funded and protected by the 6-digit Delivery PIN.',
      };
    case 'SHIP':
      return {
        variant: 'info',
        title: isFr
          ? `Expédition confirmée · ${params.reference}`
          : `Dispatch confirmed · ${params.reference}`,
        description: isFr
          ? 'En attente de validation du code PIN acheteur.'
          : 'Awaiting buyer Delivery PIN verification.',
      };
    case 'RELEASE':
      return {
        variant: 'success',
        title:
          params.resultingStatus === 'PARTIALLY_RELEASED'
            ? isFr
              ? `Jalon libéré · ${params.reference}`
              : `Milestone released · ${params.reference}`
            : isFr
              ? `Fonds libérés · ${params.reference}`
              : `Funds released · ${params.reference}`,
        description:
          params.resultingStatus === 'PARTIALLY_RELEASED'
            ? isFr
              ? 'Écriture double proportionnelle enregistrée.'
              : 'Proportional double-entry ledger posting recorded.'
            : isFr
              ? 'Règlement atomique crédité sur le portefeuille vendeur.'
              : 'Atomic settlement credited to the seller wallet.',
      };
    case 'DISPUTE':
      return {
        variant: 'warning',
        title: isFr
          ? `Litige ouvert · ${params.reference}`
          : `Dispute opened · ${params.reference}`,
        description: isFr
          ? 'Les fonds sont gelés dans le coffre jusqu’à décision arbitrale.'
          : 'Funds are frozen in vault custody pending arbiter ruling.',
      };
    case 'RESOLVE_SELLER':
      return {
        variant: 'success',
        title: isFr
          ? `Arbitrage en faveur du vendeur · ${params.reference}`
          : `Arbiter ruled for seller · ${params.reference}`,
        description: isFr
          ? 'Le solde restant du coffre a été libéré.'
          : 'Remaining vault balance has been released.',
      };
    case 'SPLIT_SETTLEMENT':
      return {
        variant: 'success',
        title: isFr
          ? `Partage arbitral exécuté · ${params.reference}`
          : `Split settlement executed · ${params.reference}`,
        description: isFr
          ? 'Répartition acheteur/vendeur équilibrée (Δ = 0).'
          : 'Balanced buyer/seller split posted (Δ = 0).',
      };
    case 'REFUND':
      return {
        variant: 'info',
        title: isFr
          ? `Remboursement effectué · ${params.reference}`
          : `Refund completed · ${params.reference}`,
        description: isFr
          ? 'Le montant cantonné a été restitué à l’acheteur.'
          : 'Locked vault funds have been returned to the buyer.',
      };
  }
}
