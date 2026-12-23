import { sha256Prefixed } from './crypto.ts';
import type { EscrowTransaction } from './types';

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_IDEMPOTENCY_MAX_ENTRIES = 500;
export const MAX_PIN_ATTEMPTS = 5;

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:/-]+$/;

export type IdempotencyStoreEntry = {
  key: string;
  requestHash: string;
  status: number;
  body: Record<string, unknown>;
  createdAtMs: number;
};

export type IdempotencyStore = {
  get: (key: string, nowMs?: number) => IdempotencyStoreEntry | null;
  set: (entry: IdempotencyStoreEntry, nowMs?: number) => void;
  size: () => number;
  clear: () => void;
};

export type IdempotentOperationResult = {
  status: number;
  replayed: boolean;
  body: Record<string, unknown>;
  headers: Record<string, string>;
};

export type PinAttemptRecord = {
  pinAttempts: number;
  pinLocked: boolean;
  pinLockedAt?: string;
};

export type PinAttemptGuard = {
  hydrateTransaction: (tx: EscrowTransaction) => EscrowTransaction;
  syncFromTransaction: (tx: EscrowTransaction) => void;
  get: (txId: string) => PinAttemptRecord | null;
  clear: () => void;
};

/**
 * Normalizes and validates an `Idempotency-Key` header string.
 */
export function normalizeIdempotencyKey(
  rawKey: string | null | undefined
): { ok: true; key: string } | { ok: false; error: string } {
  if (rawKey === null || rawKey === undefined) {
    return { ok: false, error: 'Idempotency-Key header is missing.' };
  }

  const trimmed = rawKey.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Idempotency-Key header cannot be empty.',
    };
  }

  if (trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return {
      ok: false,
      error: `Idempotency-Key exceeds maximum length of ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`,
    };
  }

  if (!IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error:
        'Idempotency-Key contains invalid characters. Allowed: A-Z, a-z, 0-9, ., _, :, /, -.',
    };
  }

  return { ok: true, key: trimmed };
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }

  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const out: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    const val = record[key];
    if (val !== undefined) {
      out[key] = canonicalizeValue(val);
    }
  }
  return out;
}

/**
 * Produces an order-independent canonical SHA-256 request fingerprint (`0x...`).
 */
export function computeRequestFingerprint(payload: unknown): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(payload)) ?? 'null';
  return sha256Prefixed(canonicalJson);
}

/**
 * Creates a bounded, TTL-aware in-memory idempotency store.
 */
export function createIdempotencyStore(options?: {
  ttlMs?: number;
  maxEntries?: number;
}): IdempotencyStore {
  const ttlMs = options?.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
  const maxEntries = options?.maxEntries ?? DEFAULT_IDEMPOTENCY_MAX_ENTRIES;
  const records = new Map<string, IdempotencyStoreEntry>();

  function pruneExpired(nowMs: number): void {
    for (const [k, entry] of records.entries()) {
      if (nowMs - entry.createdAtMs > ttlMs) {
        records.delete(k);
      }
    }
  }

  return {
    get(key: string, nowMs: number = Date.now()): IdempotencyStoreEntry | null {
      pruneExpired(nowMs);
      const found = records.get(key);
      return found ? structuredClone(found) : null;
    },

    set(entry: IdempotencyStoreEntry, nowMs: number = entry.createdAtMs): void {
      pruneExpired(nowMs);
      if (!records.has(entry.key)) {
        while (records.size >= maxEntries) {
          const oldest = records.keys().next().value;
          if (oldest === undefined) break;
          records.delete(oldest);
        }
      }
      records.set(entry.key, structuredClone(entry));
    },

    size(): number {
      return records.size;
    },

    clear(): void {
      records.clear();
    },
  };
}

/**
 * Executes an operation under `Idempotency-Key` protection:
 * - Missing header: executes directly without caching
 * - Malformed header: returns `400 INVALID_IDEMPOTENCY_KEY`
 * - Matching key + identical payload fingerprint: returns `200` replay (`idempotentReplay: true`)
 * - Matching key + divergent payload fingerprint: returns `409 Conflict` (`IDEMPOTENCY_CONFLICT`)
 */
export async function executeIdempotentOperation(params: {
  store: IdempotencyStore;
  idempotencyKey: string | null | undefined;
  fingerprintPayload: unknown;
  nowMs?: number;
  run: () =>
    | { status: number; body: Record<string, unknown> }
    | Promise<{ status: number; body: Record<string, unknown> }>;
}): Promise<IdempotentOperationResult> {
  const { store, idempotencyKey, fingerprintPayload, run } = params;
  const nowMs = params.nowMs ?? Date.now();

  if (idempotencyKey === null || idempotencyKey === undefined) {
    const direct = await run();
    return {
      status: direct.status,
      replayed: false,
      body: direct.body,
      headers: {},
    };
  }

  const keyCheck = normalizeIdempotencyKey(idempotencyKey);
  if (!keyCheck.ok) {
    return {
      status: 400,
      replayed: false,
      body: {
        ok: false,
        code: 'INVALID_IDEMPOTENCY_KEY',
        error: keyCheck.error,
      },
      headers: {},
    };
  }

  const normalizedKey = keyCheck.key;
  const requestHash = computeRequestFingerprint(fingerprintPayload);
  const existing = store.get(normalizedKey, nowMs);

  if (existing) {
    if (existing.requestHash !== requestHash) {
      return {
        status: 409,
        replayed: false,
        body: {
          ok: false,
          code: 'IDEMPOTENCY_CONFLICT',
          error:
            'Idempotency-Key was already used with a different request payload.',
        },
        headers: {
          [IDEMPOTENCY_HEADER]: normalizedKey,
          'X-Idempotency-Replayed': 'false',
          'X-Idempotency-Conflict': 'true',
        },
      };
    }

    return {
      status: 200,
      replayed: true,
      body: {
        ...structuredClone(existing.body),
        idempotentReplay: true,
      },
      headers: {
        [IDEMPOTENCY_HEADER]: normalizedKey,
        'X-Idempotency-Replayed': 'true',
        'X-Original-Status': String(existing.status),
      },
    };
  }

  const outcome = await run();
  store.set(
    {
      key: normalizedKey,
      requestHash,
      status: outcome.status,
      body: outcome.body,
      createdAtMs: nowMs,
    },
    nowMs
  );

  return {
    status: outcome.status,
    replayed: false,
    body: outcome.body,
    headers: {
      [IDEMPOTENCY_HEADER]: normalizedKey,
      'X-Idempotency-Replayed': 'false',
    },
  };
}

/**
 * Constant-time string comparison for 6-digit Delivery PIN verification.
 */
export function constantTimePinEqual(a: string, b: string): boolean {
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
 * Server-side monotonic PIN attempt tracker preventing stale client snapshot replay.
 */
export function createPinAttemptGuard(): PinAttemptGuard {
  const records = new Map<string, PinAttemptRecord>();

  return {
    hydrateTransaction(tx: EscrowTransaction): EscrowTransaction {
      if (Array.isArray(tx.milestones) && tx.milestones.length > 0) {
        let changed = false;
        const hydratedMilestones = tx.milestones.map((ms) => {
          const stored = records.get(`${tx.id}:ms:${ms.id}`);
          if (!stored) return ms;
          const clientAttempts = Math.max(0, ms.pinAttempts ?? 0);
          const pinAttempts = Math.max(clientAttempts, stored.pinAttempts);
          const pinLocked =
            Boolean(ms.pinLocked) ||
            stored.pinLocked ||
            pinAttempts >= MAX_PIN_ATTEMPTS;
          changed = true;
          return {
            ...ms,
            pinAttempts,
            pinLocked,
            pinLockedAt: ms.pinLockedAt ?? stored.pinLockedAt,
          };
        });

        if (!changed) return tx;
        const activeShipped = hydratedMilestones.find(
          (m) => m.status === 'SHIPPED'
        );
        return {
          ...tx,
          milestones: hydratedMilestones,
          pinAttempts: activeShipped ? activeShipped.pinAttempts : tx.pinAttempts,
          pinLocked: activeShipped ? activeShipped.pinLocked : tx.pinLocked,
          pinLockedAt: activeShipped ? activeShipped.pinLockedAt : tx.pinLockedAt,
        };
      }

      const stored = records.get(tx.id);
      if (!stored) return tx;

      const clientAttempts = Math.max(0, tx.pinAttempts ?? 0);
      const pinAttempts = Math.max(clientAttempts, stored.pinAttempts);
      const pinLocked =
        Boolean(tx.pinLocked) ||
        stored.pinLocked ||
        pinAttempts >= MAX_PIN_ATTEMPTS;

      return {
        ...tx,
        pinAttempts,
        pinLocked,
        pinLockedAt: tx.pinLockedAt ?? stored.pinLockedAt,
      };
    },

    syncFromTransaction(tx: EscrowTransaction): void {
      if (Array.isArray(tx.milestones) && tx.milestones.length > 0) {
        for (const ms of tx.milestones) {
          const key = `${tx.id}:ms:${ms.id}`;
          const existing = records.get(key);
          const txAttempts = Math.max(0, ms.pinAttempts ?? 0);
          const pinAttempts = Math.max(existing?.pinAttempts ?? 0, txAttempts);
          const pinLocked =
            Boolean(ms.pinLocked) ||
            Boolean(existing?.pinLocked) ||
            pinAttempts >= MAX_PIN_ATTEMPTS;
          const pinLockedAt = ms.pinLockedAt ?? existing?.pinLockedAt;

          if (pinAttempts > 0 || pinLocked) {
            records.set(key, {
              pinAttempts,
              pinLocked,
              pinLockedAt,
            });
          }
        }
        return;
      }

      const existing = records.get(tx.id);
      const txAttempts = Math.max(0, tx.pinAttempts ?? 0);
      const pinAttempts = Math.max(existing?.pinAttempts ?? 0, txAttempts);
      const pinLocked =
        Boolean(tx.pinLocked) ||
        Boolean(existing?.pinLocked) ||
        pinAttempts >= MAX_PIN_ATTEMPTS;
      const pinLockedAt = tx.pinLockedAt ?? existing?.pinLockedAt;

      if (pinAttempts > 0 || pinLocked) {
        records.set(tx.id, {
          pinAttempts,
          pinLocked,
          pinLockedAt,
        });
      }
    },

    get(txId: string): PinAttemptRecord | null {
      const found = records.get(txId);
      return found ? { ...found } : null;
    },

    clear(): void {
      records.clear();
    },
  };
}

export const escrowIdempotencyStore = createIdempotencyStore();
export const escrowPinAttemptGuard = createPinAttemptGuard();
