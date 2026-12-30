/**
 * Pure simulation & view-model builders for WebhookSimulatorPanel.
 * Reuses canonical HMAC-SHA256 signing, verification, and backoff schedules from lib/webhooks.ts.
 */

import {
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  WEBHOOK_RETRY_DELAYS_SECONDS,
  WEBHOOK_SIGNATURE_HEADER,
  buildEscrowWebhookEvent,
  computeWebhookRetrySchedule,
  parseWebhookSignatureHeader,
  resolveWebhookEventType,
  signWebhookPayload,
  type EscrowWebhookEvent,
  type EscrowWebhookEventType,
  type SignedWebhookResult,
} from './webhooks.ts';
import type { EscrowTransaction, Lang } from './types';

export const DEFAULT_WEBHOOK_SECRET = 'whsec_escrowlink_live_2026_9f8a7b6c';
export const DEFAULT_ROTATION_SECRET = 'whsec_escrowlink_prev_2025_4e3d2c1b';
export const DEFAULT_WEBHOOK_ENDPOINT =
  'https://merchant.example.com/webhooks/escrowlink';

export const WEBHOOK_EVENT_CATALOG: readonly {
  type: EscrowWebhookEventType;
  labelFr: string;
  labelEn: string;
}[] = [
  { type: 'escrow.created', labelFr: 'Contrat créé', labelEn: 'Contract created' },
  { type: 'escrow.funded', labelFr: 'Fonds bloqués', labelEn: 'Funds locked' },
  { type: 'escrow.shipped', labelFr: 'Livraison expédiée', labelEn: 'Delivery shipped' },
  {
    type: 'escrow.milestone_released',
    labelFr: 'Jalon libéré',
    labelEn: 'Milestone released',
  },
  { type: 'escrow.released', labelFr: 'Fonds libérés', labelEn: 'Funds released' },
  { type: 'escrow.disputed', labelFr: 'Litige ouvert', labelEn: 'Dispute opened' },
  { type: 'escrow.refunded', labelFr: 'Remboursé', labelEn: 'Refunded' },
  {
    type: 'escrow.expired_auto_refund',
    labelFr: 'Auto-remboursement SLA 72h',
    labelEn: '72h SLA auto-refund',
  },
  {
    type: 'escrow.pin_locked',
    labelFr: 'PIN verrouillé (5 essais)',
    labelEn: 'PIN locked (5 attempts)',
  },
] as const;

export type WebhookDeliveryScenario =
  | 'healthy_200'
  | 'transient_502_then_200'
  | 'permanent_500_dlq';

export type WebhookDeliveryAttempt = {
  attempt: number;
  delayBeforeSeconds: number;
  cumulativeSeconds: number;
  scheduledAtIso: string;
  httpStatus: number;
  latencyMs: number;
  outcome: 'DELIVERED' | 'RETRY_SCHEDULED' | 'FAILED_DLQ';
  noteFr: string;
  noteEn: string;
};

export type WebhookDeliverySimulation = {
  endpointUrl: string;
  scenario: WebhookDeliveryScenario;
  finalStatus: 'DELIVERED' | 'DLQ_EXHAUSTED';
  totalAttempts: number;
  totalElapsedSeconds: number;
  attempts: WebhookDeliveryAttempt[];
};

export function buildFormattedWebhookEvent(
  tx: EscrowTransaction,
  options?: {
    eventType?: EscrowWebhookEventType | 'auto';
    timestamp?: string;
    eventId?: string;
  }
): {
  resolvedType: EscrowWebhookEventType;
  event: EscrowWebhookEvent;
  rawJson: string;
} {
  const resolvedType =
    !options?.eventType || options.eventType === 'auto'
      ? resolveWebhookEventType(tx)
      : options.eventType;

  const event = buildEscrowWebhookEvent(tx, {
    eventType: resolvedType,
    timestamp: options?.timestamp,
    eventId: options?.eventId,
  });

  return {
    resolvedType,
    event,
    rawJson: JSON.stringify(event, null, 2),
  };
}

export function signWebhookSimulation(params: {
  rawPayload: string;
  secret: string;
  rotationSecret?: string;
  enableRotation?: boolean;
  timestampSeconds: number;
}): SignedWebhookResult {
  const rotationSecrets =
    params.enableRotation && params.rotationSecret?.trim()
      ? [params.rotationSecret.trim()]
      : undefined;

  return signWebhookPayload({
    payload: params.rawPayload,
    secret: params.secret,
    timestampSeconds: params.timestampSeconds,
    rotationSecrets,
  });
}

/**
 * Deterministically mutates a serialized webhook payload to test HMAC rejection (`SIGNATURE_MISMATCH`).
 */
export function tamperWebhookPayload(rawPayload: string): string {
  try {
    const parsed = JSON.parse(rawPayload) as Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      parsed.data &&
      typeof parsed.data === 'object' &&
      !Array.isArray(parsed.data)
    ) {
      const data = parsed.data as Record<string, unknown>;
      const currentMinor =
        typeof data.amountMinor === 'number' && Number.isFinite(data.amountMinor)
          ? data.amountMinor
          : 0;
      const mutated = {
        ...parsed,
        data: {
          ...data,
          amountMinor: currentMinor + 1000,
        },
      };
      return JSON.stringify(mutated, null, 2);
    }
  } catch {
    // Non-JSON payload falls through to deterministic string mutation.
  }

  return `${rawPayload}\n/* tampered */`;
}

/**
 * Corrupts the first v1 HMAC signature while keeping the header syntactically valid (`t=...,v1=<64-hex>`),
 * proving constant-time MAC mismatch detection rather than format-error rejection.
 */
export function corruptSignatureHeader(signatureHeader: string): string {
  const parsed = parseWebhookSignatureHeader(signatureHeader);
  if (!parsed.ok || parsed.signatures.length === 0) {
    return `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`;
  }

  const corrupted = parsed.signatures.map((sig, index) => {
    if (index > 0) return sig;
    const lastChar = sig.slice(-1);
    const flipped = lastChar === '0' ? '1' : '0';
    return `${sig.slice(0, -1)}${flipped}`;
  });

  return `t=${parsed.timestampSeconds},${corrupted.map((s) => `v1=${s}`).join(',')}`;
}

export function formatDurationSeconds(seconds: number, lang: Lang): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe === 0) return lang === 'fr' ? '0 s' : '0s';

  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const rem = safe % 60;

  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(lang === 'fr' ? `${minutes} min` : `${minutes}m`);
  if (rem > 0) parts.push(lang === 'fr' ? `${rem} s` : `${rem}s`);

  return parts.join(' ');
}

export function simulateWebhookDelivery(params: {
  endpointUrl: string;
  scenario: WebhookDeliveryScenario;
  baseTimestampSeconds: number;
  maxAttempts?: number;
}): WebhookDeliverySimulation {
  const endpointUrl = params.endpointUrl.trim() || DEFAULT_WEBHOOK_ENDPOINT;
  const schedule = computeWebhookRetrySchedule(
    params.maxAttempts ?? WEBHOOK_RETRY_DELAYS_SECONDS.length
  );
  const baseTs = Math.max(0, Math.floor(params.baseTimestampSeconds));
  const attempts: WebhookDeliveryAttempt[] = [];

  if (params.scenario === 'healthy_200') {
    attempts.push({
      attempt: 1,
      delayBeforeSeconds: 0,
      cumulativeSeconds: 0,
      scheduledAtIso: new Date(baseTs * 1000).toISOString(),
      httpStatus: 200,
      latencyMs: 42,
      outcome: 'DELIVERED',
      noteFr: 'Signature vérifiée · Accusé de réception 200 OK',
      noteEn: 'Signature verified · Acknowledged 200 OK',
    });

    return {
      endpointUrl,
      scenario: params.scenario,
      finalStatus: 'DELIVERED',
      totalAttempts: 1,
      totalElapsedSeconds: 0,
      attempts,
    };
  }

  let cumulative = 0;

  for (let i = 0; i < schedule.length; i += 1) {
    const attemptNumber = i + 1;
    const delayBeforeSeconds = i === 0 ? 0 : schedule[i - 1].delaySeconds;
    cumulative += delayBeforeSeconds;
    const scheduledAtIso = new Date((baseTs + cumulative) * 1000).toISOString();

    if (params.scenario === 'transient_502_then_200' && attemptNumber === 3) {
      attempts.push({
        attempt: attemptNumber,
        delayBeforeSeconds,
        cumulativeSeconds: cumulative,
        scheduledAtIso,
        httpStatus: 200,
        latencyMs: 68,
        outcome: 'DELIVERED',
        noteFr: 'Reprise réussie après backoff exponentiel',
        noteEn: 'Recovered cleanly after exponential backoff',
      });

      return {
        endpointUrl,
        scenario: params.scenario,
        finalStatus: 'DELIVERED',
        totalAttempts: attemptNumber,
        totalElapsedSeconds: cumulative,
        attempts,
      };
    }

    const isLast = i === schedule.length - 1;
    const httpStatus =
      params.scenario === 'transient_502_then_200'
        ? attemptNumber === 1
          ? 502
          : 504
        : 500;

    attempts.push({
      attempt: attemptNumber,
      delayBeforeSeconds,
      cumulativeSeconds: cumulative,
      scheduledAtIso,
      httpStatus,
      latencyMs: 185 + attemptNumber * 45,
      outcome: isLast ? 'FAILED_DLQ' : 'RETRY_SCHEDULED',
      noteFr: isLast
        ? 'Budget de retries épuisé · Basculé vers Dead-Letter Queue'
        : `Échec HTTP ${httpStatus} · Nouvelle tentative programmée (+${schedule[i].delaySeconds}s)`,
      noteEn: isLast
        ? 'Retry budget exhausted · Routed to Dead-Letter Queue'
        : `HTTP ${httpStatus} failure · Next retry scheduled (+${schedule[i].delaySeconds}s)`,
    });
  }

  return {
    endpointUrl,
    scenario: params.scenario,
    finalStatus: 'DLQ_EXHAUSTED',
    totalAttempts: attempts.length,
    totalElapsedSeconds: cumulative,
    attempts,
  };
}

export function buildWebhookCurlCommand(params: {
  origin?: string;
  rawPayload: string;
  signatureHeader: string;
  secret: string;
  toleranceSeconds?: number;
}): string {
  const baseUrl = params.origin || 'http://localhost:3003';
  const body = JSON.stringify({
    operation: 'verify',
    payload: params.rawPayload,
    secret: params.secret,
    signatureHeader: params.signatureHeader,
    toleranceSeconds:
      params.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  });
  const escapedBody = body.replace(/'/g, `'\\''`);

  return [
    `curl -sS -X POST "${baseUrl}/api/webhooks/verify" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -H "${WEBHOOK_SIGNATURE_HEADER}: ${params.signatureHeader}" \\`,
    `  -d '${escapedBody}'`,
  ].join('\n');
}

export function buildGeneratedWebhookSecret(seedOffset = 0): string {
  const nowHex = (Math.floor(Date.now()) + seedOffset).toString(16);
  return `whsec_rot_${nowHex.slice(-8)}_escrowlink`;
}
