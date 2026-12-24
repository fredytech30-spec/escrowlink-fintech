import {
  GENESIS_PREV_HASH,
  buildReceiptChecksum,
  sha256Bytes,
  verifyAuditChain,
} from './crypto.ts';
import { resolveTransactionAmountsMinor } from './ledger.ts';
import type {
  Currency,
  EscrowMode,
  EscrowStatus,
  EscrowTransaction,
  PaymentRail,
} from './types';

export const WEBHOOK_SIGNATURE_HEADER = 'X-EscrowLink-Signature';
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;
export const MAX_WEBHOOK_TOLERANCE_SECONDS = 86_400;
export const WEBHOOK_API_VERSION = '2026-01-01';
export const WEBHOOK_RETRY_DELAYS_SECONDS = [5, 30, 120, 600, 3600] as const;

const SHA256_BLOCK_SIZE_BYTES = 64;
const HEX_64_REGEX = /^[0-9a-f]{64}$/i;
const textEncoder = new TextEncoder();

export type EscrowWebhookEventType =
  | 'escrow.created'
  | 'escrow.funded'
  | 'escrow.shipped'
  | 'escrow.milestone_released'
  | 'escrow.released'
  | 'escrow.disputed'
  | 'escrow.refunded'
  | 'escrow.expired_auto_refund'
  | 'escrow.pin_locked';

export type EscrowWebhookEventData = {
  transactionId: string;
  reference: string;
  status: EscrowStatus;
  amount: number;
  amountMinor: number;
  feeMinor: number;
  netSellerMinor: number;
  currency: Currency;
  paymentRail: PaymentRail;
  escrowMode: EscrowMode;
  buyerName: string;
  sellerName: string;
  auditHeadHash: string;
  receiptChecksum: string;
};

export type EscrowWebhookEvent = {
  id: string;
  apiVersion: typeof WEBHOOK_API_VERSION;
  type: EscrowWebhookEventType;
  createdAt: string;
  livemode: false;
  data: EscrowWebhookEventData;
};

export type ParsedWebhookSignature =
  | {
      ok: true;
      timestampSeconds: number;
      signatures: string[];
    }
  | {
      ok: false;
      code:
        | 'SIGNATURE_HEADER_MISSING'
        | 'SIGNATURE_HEADER_MALFORMED'
        | 'TIMESTAMP_INVALID'
        | 'V1_SIGNATURE_MISSING';
      error: string;
    };

export type WebhookVerificationCode =
  | 'VALID'
  | 'SECRET_MISSING'
  | 'PAYLOAD_INVALID'
  | 'INVALID_TOLERANCE'
  | 'SIGNATURE_HEADER_MISSING'
  | 'SIGNATURE_HEADER_MALFORMED'
  | 'TIMESTAMP_INVALID'
  | 'V1_SIGNATURE_MISSING'
  | 'TIMESTAMP_EXPIRED'
  | 'TIMESTAMP_IN_FUTURE'
  | 'SIGNATURE_MISMATCH';

export type WebhookVerificationResult = {
  valid: boolean;
  code: WebhookVerificationCode;
  timestampSeconds?: number;
  ageSeconds?: number;
  matchedSignature?: string;
  error?: string;
};

export type SignedWebhookResult = {
  headerName: typeof WEBHOOK_SIGNATURE_HEADER;
  timestampSeconds: number;
  rawBody: string;
  signedPayload: string;
  signatures: string[];
  signatureHeader: string;
};

export type WebhookRetryStep = {
  attempt: number;
  delaySeconds: number;
  cumulativeSeconds: number;
};

function toBytes(input: string | Uint8Array): Uint8Array {
  return typeof input === 'string' ? textEncoder.encode(input) : input;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Synchronous, zero-dependency RFC 2104 HMAC-SHA256 implementation built on
 * our FIPS 180-4 SHA-256 primitive (`sha256Bytes`), safe in browser & server runtimes.
 */
export function hmacSha256Bytes(
  secret: string | Uint8Array,
  message: string | Uint8Array
): Uint8Array {
  const rawKey = toBytes(secret);
  const normalizedKey =
    rawKey.length > SHA256_BLOCK_SIZE_BYTES ? sha256Bytes(rawKey) : rawKey;

  const keyBlock = new Uint8Array(SHA256_BLOCK_SIZE_BYTES);
  keyBlock.set(normalizedKey);

  const messageBytes = toBytes(message);
  const innerInput = new Uint8Array(SHA256_BLOCK_SIZE_BYTES + messageBytes.length);
  for (let i = 0; i < SHA256_BLOCK_SIZE_BYTES; i += 1) {
    innerInput[i] = keyBlock[i] ^ 0x36;
  }
  innerInput.set(messageBytes, SHA256_BLOCK_SIZE_BYTES);

  const innerHash = sha256Bytes(innerInput);

  const outerInput = new Uint8Array(SHA256_BLOCK_SIZE_BYTES + innerHash.length);
  for (let i = 0; i < SHA256_BLOCK_SIZE_BYTES; i += 1) {
    outerInput[i] = keyBlock[i] ^ 0x5c;
  }
  outerInput.set(innerHash, SHA256_BLOCK_SIZE_BYTES);

  return sha256Bytes(outerInput);
}

/**
 * Returns the lowercase 64-character HMAC-SHA256 hex digest.
 */
export function hmacSha256Hex(
  secret: string | Uint8Array,
  message: string | Uint8Array
): string {
  return bytesToHex(hmacSha256Bytes(secret, message));
}

/**
 * Constant-time string equality check preventing timing side-channels on MAC checks.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    const codeA = i < a.length ? a.charCodeAt(i) : 0;
    const codeB = i < b.length ? b.charCodeAt(i) : 0;
    diff |= codeA ^ codeB;
  }
  return diff === 0;
}

/**
 * Computes the canonical `v1` HMAC-SHA256 signature over `${timestampSeconds}.${payload}`.
 */
export function computeWebhookSignature(params: {
  payload: string;
  secret: string;
  timestampSeconds: number;
}): string {
  if (!Number.isSafeInteger(params.timestampSeconds) || params.timestampSeconds < 0) {
    throw new RangeError(
      `Webhook timestampSeconds must be a non-negative safe integer; got ${String(params.timestampSeconds)}.`
    );
  }
  if (!params.secret) {
    throw new Error('Webhook signing secret must be a non-empty string.');
  }

  const signedPayload = `${params.timestampSeconds}.${params.payload}`;
  return hmacSha256Hex(params.secret, signedPayload);
}

/**
 * Formats a Stripe-compatible `t=<unix_sec>,v1=<hex_sig>` header string.
 */
export function formatWebhookSignatureHeader(params: {
  timestampSeconds: number;
  signatures: readonly string[];
}): string {
  if (!Number.isSafeInteger(params.timestampSeconds) || params.timestampSeconds < 0) {
    throw new RangeError('timestampSeconds must be a non-negative safe integer.');
  }
  if (params.signatures.length === 0) {
    throw new Error('At least one v1 signature is required.');
  }

  const parts = [`t=${params.timestampSeconds}`];
  for (const sig of params.signatures) {
    if (!HEX_64_REGEX.test(sig)) {
      throw new Error(`Invalid v1 HMAC-SHA256 hex signature: "${sig}".`);
    }
    parts.push(`v1=${sig.toLowerCase()}`);
  }
  return parts.join(',');
}

/**
 * Parses and validates an incoming `t=...,v1=...` signature header.
 * Supports multiple `v1=` signatures for zero-downtime webhook secret rotation.
 */
export function parseWebhookSignatureHeader(
  header: string | null | undefined
): ParsedWebhookSignature {
  if (typeof header !== 'string' || !header.trim()) {
    return {
      ok: false,
      code: 'SIGNATURE_HEADER_MISSING',
      error: `Missing ${WEBHOOK_SIGNATURE_HEADER} signature header.`,
    };
  }

  const segments = header.split(',');
  let timestampSeconds: number | undefined;
  const signatures: string[] = [];

  for (const rawSegment of segments) {
    const segment = rawSegment.trim();
    if (!segment) {
      return {
        ok: false,
        code: 'SIGNATURE_HEADER_MALFORMED',
        error: 'Signature header contains an empty key=value segment.',
      };
    }

    const eqIndex = segment.indexOf('=');
    if (eqIndex <= 0 || eqIndex === segment.length - 1) {
      return {
        ok: false,
        code: 'SIGNATURE_HEADER_MALFORMED',
        error: `Malformed signature header segment "${segment}". Expected key=value pairs.`,
      };
    }

    const key = segment.slice(0, eqIndex).trim();
    const value = segment.slice(eqIndex + 1).trim();

    if (key === 't') {
      if (!/^\d+$/.test(value)) {
        return {
          ok: false,
          code: 'TIMESTAMP_INVALID',
          error: `Invalid webhook timestamp "${value}". Expected integer Unix seconds.`,
        };
      }
      const parsedTs = Number(value);
      if (!Number.isSafeInteger(parsedTs) || parsedTs < 0) {
        return {
          ok: false,
          code: 'TIMESTAMP_INVALID',
          error: 'Webhook timestamp is out of safe integer range.',
        };
      }
      if (timestampSeconds !== undefined && timestampSeconds !== parsedTs) {
        return {
          ok: false,
          code: 'SIGNATURE_HEADER_MALFORMED',
          error: 'Conflicting t= timestamps found in signature header.',
        };
      }
      timestampSeconds = parsedTs;
    } else if (key === 'v1') {
      if (!HEX_64_REGEX.test(value)) {
        return {
          ok: false,
          code: 'SIGNATURE_HEADER_MALFORMED',
          error: 'Invalid v1 signature format; expected 64 hexadecimal characters.',
        };
      }
      signatures.push(value.toLowerCase());
    }
    // Future schemes (e.g. v2=...) are ignored for forward compatibility.
  }

  if (timestampSeconds === undefined) {
    return {
      ok: false,
      code: 'TIMESTAMP_INVALID',
      error: 'Signature header is missing required t=<unix_seconds> timestamp.',
    };
  }

  if (signatures.length === 0) {
    return {
      ok: false,
      code: 'V1_SIGNATURE_MISSING',
      error: 'Signature header does not contain any valid v1=<hmac> signature.',
    };
  }

  return {
    ok: true,
    timestampSeconds,
    signatures,
  };
}

/**
 * Signs a webhook payload (raw string or JSON-serializable object) with `t=...,v1=...`.
 * Accepts optional `rotationSecrets` to emit dual `v1=` signatures during key rotation.
 */
export function signWebhookPayload(params: {
  payload: string | Record<string, unknown>;
  secret: string;
  timestampSeconds?: number;
  rotationSecrets?: readonly string[];
}): SignedWebhookResult {
  if (!params.secret) {
    throw new Error('Webhook signing secret must be non-empty.');
  }

  const rawBody =
    typeof params.payload === 'string'
      ? params.payload
      : JSON.stringify(params.payload);

  const timestampSeconds =
    params.timestampSeconds ?? Math.floor(Date.now() / 1000);

  const secrets = [params.secret, ...(params.rotationSecrets ?? [])].filter(
    (s) => typeof s === 'string' && s.length > 0
  );
  const signatures = secrets.map((secret) =>
    computeWebhookSignature({
      payload: rawBody,
      secret,
      timestampSeconds,
    })
  );

  return {
    headerName: WEBHOOK_SIGNATURE_HEADER,
    timestampSeconds,
    rawBody,
    signedPayload: `${timestampSeconds}.${rawBody}`,
    signatures,
    signatureHeader: formatWebhookSignatureHeader({
      timestampSeconds,
      signatures,
    }),
  };
}

/**
 * Verifies an incoming `t=...,v1=...` HMAC-SHA256 webhook signature with
 * constant-time MAC comparison and anti-replay timestamp tolerance checks.
 */
export function verifyWebhookSignature(params: {
  payload: string;
  signatureHeader: string | null | undefined;
  secret: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}): WebhookVerificationResult {
  if (typeof params.secret !== 'string' || params.secret.length === 0) {
    return {
      valid: false,
      code: 'SECRET_MISSING',
      error: 'Webhook signing secret is required for verification.',
    };
  }

  if (typeof params.payload !== 'string') {
    return {
      valid: false,
      code: 'PAYLOAD_INVALID',
      error: 'Raw string webhook payload is required for HMAC verification.',
    };
  }

  const toleranceSeconds =
    params.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  if (
    !Number.isFinite(toleranceSeconds) ||
    toleranceSeconds < 0 ||
    toleranceSeconds > MAX_WEBHOOK_TOLERANCE_SECONDS
  ) {
    return {
      valid: false,
      code: 'INVALID_TOLERANCE',
      error: `toleranceSeconds must be between 0 and ${MAX_WEBHOOK_TOLERANCE_SECONDS}.`,
    };
  }

  const parsed = parseWebhookSignatureHeader(params.signatureHeader);
  if (!parsed.ok) {
    return {
      valid: false,
      code: parsed.code,
      error: parsed.error,
    };
  }

  const nowSeconds =
    params.nowSeconds !== undefined
      ? Math.floor(params.nowSeconds)
      : Math.floor(Date.now() / 1000);

  if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0) {
    return {
      valid: false,
      code: 'TIMESTAMP_INVALID',
      error: 'Reference nowSeconds must be a non-negative integer.',
    };
  }

  const ageSeconds = nowSeconds - parsed.timestampSeconds;
  if (ageSeconds > toleranceSeconds) {
    return {
      valid: false,
      code: 'TIMESTAMP_EXPIRED',
      timestampSeconds: parsed.timestampSeconds,
      ageSeconds,
      error: `Webhook timestamp expired (${ageSeconds}s old; tolerance ${toleranceSeconds}s).`,
    };
  }

  if (-ageSeconds > toleranceSeconds) {
    return {
      valid: false,
      code: 'TIMESTAMP_IN_FUTURE',
      timestampSeconds: parsed.timestampSeconds,
      ageSeconds,
      error: `Webhook timestamp is ${-ageSeconds}s in the future (tolerance ${toleranceSeconds}s).`,
    };
  }

  const expectedSignature = computeWebhookSignature({
    payload: params.payload,
    secret: params.secret,
    timestampSeconds: parsed.timestampSeconds,
  });

  // Check every v1 candidate uniformly without early exit to preserve constant-time behavior.
  let matchedSignature: string | undefined;
  for (const candidate of parsed.signatures) {
    if (constantTimeEqual(expectedSignature, candidate)) {
      matchedSignature = matchedSignature ?? candidate;
    }
  }

  if (!matchedSignature) {
    return {
      valid: false,
      code: 'SIGNATURE_MISMATCH',
      timestampSeconds: parsed.timestampSeconds,
      ageSeconds,
      error: 'HMAC-SHA256 signature verification failed for the provided secret.',
    };
  }

  return {
    valid: true,
    code: 'VALID',
    timestampSeconds: parsed.timestampSeconds,
    ageSeconds,
    matchedSignature,
  };
}

/**
 * Maps an EscrowTransaction's current state and latest audit event to a canonical webhook event type.
 */
export function resolveWebhookEventType(
  tx: EscrowTransaction
): EscrowWebhookEventType {
  const latestAction = tx.events[tx.events.length - 1]?.action;
  if (latestAction === 'SLA_EXPIRED_AUTO_REFUND' || tx.expiredAutoRefundedAt) {
    return 'escrow.expired_auto_refund';
  }
  if (latestAction === 'PIN_LOCKED' || tx.pinLocked) {
    return 'escrow.pin_locked';
  }

  switch (tx.status) {
    case 'CREATED':
      return 'escrow.created';
    case 'FUNDED':
      return 'escrow.funded';
    case 'SHIPPED':
      return 'escrow.shipped';
    case 'PARTIALLY_RELEASED':
      return 'escrow.milestone_released';
    case 'RELEASED':
      return 'escrow.released';
    case 'DISPUTED':
      return 'escrow.disputed';
    case 'REFUNDED':
      return 'escrow.refunded';
  }
}

/**
 * Builds a deterministic, audit-anchored webhook event payload from an EscrowTransaction.
 */
export function buildEscrowWebhookEvent(
  tx: EscrowTransaction,
  options?: {
    eventType?: EscrowWebhookEventType;
    timestamp?: string;
    eventId?: string;
  }
): EscrowWebhookEvent {
  const eventType = options?.eventType ?? resolveWebhookEventType(tx);
  const amounts = resolveTransactionAmountsMinor(tx);
  const chainCheck = verifyAuditChain(tx.id, tx.events);
  const auditHeadHash =
    chainCheck.headHash ||
    tx.events[tx.events.length - 1]?.eventHash ||
    GENESIS_PREV_HASH;

  const receiptChecksum = buildReceiptChecksum({
    transactionId: tx.id,
    reference: tx.reference,
    amount: tx.amount,
    currency: tx.currency,
    status: tx.status,
    headHash: auditHeadHash,
  });

  const createdAt =
    options?.timestamp ??
    tx.events[tx.events.length - 1]?.timestamp ??
    tx.createdAt;

  const eventId =
    options?.eventId ??
    `evt_wh_${tx.reference.replace(/[^A-Za-z0-9]/g, '').toLowerCase()}_${tx.events.length}`;

  return {
    id: eventId,
    apiVersion: WEBHOOK_API_VERSION,
    type: eventType,
    createdAt,
    livemode: false,
    data: {
      transactionId: tx.id,
      reference: tx.reference,
      status: tx.status,
      amount: tx.amount,
      amountMinor: amounts.grossMinor,
      feeMinor: amounts.feeMinor,
      netSellerMinor: amounts.netMinor,
      currency: tx.currency,
      paymentRail: tx.paymentRail,
      escrowMode: tx.escrowMode ?? 'SINGLE',
      buyerName: tx.buyerName,
      sellerName: tx.sellerName,
      auditHeadHash,
      receiptChecksum,
    },
  };
}

/**
 * Computes the exponential retry backoff schedule for failed webhook deliveries.
 */
export function computeWebhookRetrySchedule(
  maxAttempts: number = WEBHOOK_RETRY_DELAYS_SECONDS.length
): WebhookRetryStep[] {
  const count = Math.max(
    1,
    Math.min(WEBHOOK_RETRY_DELAYS_SECONDS.length, Math.floor(maxAttempts))
  );
  const schedule: WebhookRetryStep[] = [];
  let cumulative = 0;

  for (let i = 0; i < count; i += 1) {
    const delaySeconds = WEBHOOK_RETRY_DELAYS_SECONDS[i];
    cumulative += delaySeconds;
    schedule.push({
      attempt: i + 1,
      delaySeconds,
      cumulativeSeconds: cumulative,
    });
  }

  return schedule;
}
