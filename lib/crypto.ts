import type { AuditEvent, Currency, EscrowStatus } from './types';

/**
 * Canonical 256-bit zero anchor for the first event in an Escrow audit chain.
 */
export const GENESIS_PREV_HASH = `0x${'0'.repeat(64)}`;

const SHA256_PREFIXED_REGEX = /^0x[0-9a-f]{64}$/;

const SHA256_INITIAL_STATE = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const textEncoder = new TextEncoder();

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Synchronous, zero-dependency FIPS 180-4 SHA-256 implementation.
 * Runs identically in browser client components, Edge/Node API routes, and unit tests.
 */
export function sha256Bytes(data: Uint8Array): Uint8Array {
  const byteLength = data.length;
  const bitLength = byteLength * 8;
  const paddedLength = Math.ceil((byteLength + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(data);
  padded[byteLength] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLength / 0x100000000);
  const lowBits = bitLength >>> 0;
  view.setUint32(paddedLength - 8, highBits, false);
  view.setUint32(paddedLength - 4, lowBits, false);

  const hash = new Uint32Array(SHA256_INITIAL_STATE);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = hash[0];
    let b = hash[1];
    let c = hash[2];
    let d = hash[3];
    let e = hash[4];
    let f = hash[5];
    let g = hash[6];
    let h = hash[7];

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) {
    outView.setUint32(i * 4, hash[i], false);
  }
  return out;
}

/**
 * Returns the lowercase 64-character SHA-256 hex digest of a UTF-8 string.
 */
export function sha256Hex(input: string): string {
  const digest = sha256Bytes(textEncoder.encode(input));
  let hex = '';
  for (let i = 0; i < digest.length; i += 1) {
    hex += digest[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Returns a `0x`-prefixed 64-character SHA-256 digest.
 */
export function sha256Prefixed(input: string): string {
  return `0x${sha256Hex(input)}`;
}

/**
 * Checks whether a string is a valid `0x`-prefixed 256-bit hex digest.
 */
export function isValidSha256Prefixed(value: string): boolean {
  return SHA256_PREFIXED_REGEX.test(value);
}

export type AuditHashInput = {
  transactionId: string;
  eventId: string;
  seq: number;
  timestamp: string;
  actor: string;
  action: string;
  detail: string;
  prevHash: string;
};

/**
 * Produces an unambiguous, length-safe canonical string for SHA-256 audit hashing.
 */
export function canonicalizeAuditPayload(input: AuditHashInput): string {
  return (
    'escrowlink:audit:v1:' +
    JSON.stringify([
      input.transactionId,
      input.eventId,
      input.seq,
      input.timestamp,
      input.actor,
      input.action,
      input.detail,
      input.prevHash,
    ])
  );
}

/**
 * Computes the `0x`-prefixed SHA-256 `eventHash` linking the event payload to `prevHash`.
 */
export function computeAuditEventHash(input: AuditHashInput): string {
  return sha256Prefixed(canonicalizeAuditPayload(input));
}

export type CreateChainedAuditEventInput = {
  transactionId: string;
  eventId: string;
  seq: number;
  timestamp: string;
  actor: string;
  action: string;
  detail: string;
  prevHash?: string;
};

/**
 * Builds an immutable, SHA-256 chained AuditEvent (`prevHash -> eventHash`).
 */
export function createChainedAuditEvent(
  input: CreateChainedAuditEventInput
): AuditEvent {
  if (!Number.isSafeInteger(input.seq) || input.seq < 1) {
    throw new RangeError(`AuditEvent seq must be a positive integer; got ${input.seq}.`);
  }

  const prevHash = input.prevHash ?? GENESIS_PREV_HASH;
  if (!isValidSha256Prefixed(prevHash)) {
    throw new Error(`Invalid prevHash format: expected 0x + 64 hex chars, got "${prevHash}".`);
  }

  const eventHash = computeAuditEventHash({
    transactionId: input.transactionId,
    eventId: input.eventId,
    seq: input.seq,
    timestamp: input.timestamp,
    actor: input.actor,
    action: input.action,
    detail: input.detail,
    prevHash,
  });

  return {
    id: input.eventId,
    seq: input.seq,
    timestamp: input.timestamp,
    actor: input.actor,
    action: input.action,
    detail: input.detail,
    prevHash,
    eventHash,
    txHash: eventHash,
  };
}

export type AuditChainVerificationResult = {
  valid: boolean;
  eventCount: number;
  headHash: string;
  brokenAtIndex?: number;
  brokenEventId?: string;
  reason?: string;
};

/**
 * Verifies the entire `prevHash -> eventHash` cryptographic chain of an Escrow's audit log.
 * Detects genesis tampering, missing links, reordering, or any altered field.
 */
export function verifyAuditChain(
  transactionId: string,
  events: readonly AuditEvent[]
): AuditChainVerificationResult {
  if (!Array.isArray(events) || events.length === 0) {
    return {
      valid: false,
      eventCount: 0,
      headHash: GENESIS_PREV_HASH,
      brokenAtIndex: 0,
      reason: 'Audit trail is empty.',
    };
  }

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    const expectedSeq = i + 1;

    if (ev.seq !== expectedSeq) {
      return {
        valid: false,
        eventCount: events.length,
        headHash: events[events.length - 1]?.eventHash || GENESIS_PREV_HASH,
        brokenAtIndex: i,
        brokenEventId: ev.id,
        reason: `Sequence discontinuity at index ${i}: expected seq ${expectedSeq}, found ${String(ev.seq)}.`,
      };
    }

    const expectedPrevHash = i === 0 ? GENESIS_PREV_HASH : events[i - 1].eventHash;
    if (!isValidSha256Prefixed(ev.prevHash)) {
      return {
        valid: false,
        eventCount: events.length,
        headHash: events[events.length - 1]?.eventHash || GENESIS_PREV_HASH,
        brokenAtIndex: i,
        brokenEventId: ev.id,
        reason: `Event ${ev.id} has malformed SHA-256 prevHash.`,
      };
    }

    if (ev.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        eventCount: events.length,
        headHash: events[events.length - 1]?.eventHash || GENESIS_PREV_HASH,
        brokenAtIndex: i,
        brokenEventId: ev.id,
        reason: `Broken chain link at ${ev.id}: prevHash does not match previous eventHash.`,
      };
    }

    if (!isValidSha256Prefixed(ev.eventHash)) {
      return {
        valid: false,
        eventCount: events.length,
        headHash: events[events.length - 1]?.eventHash || GENESIS_PREV_HASH,
        brokenAtIndex: i,
        brokenEventId: ev.id,
        reason: `Event ${ev.id} has malformed SHA-256 eventHash.`,
      };
    }

    const recomputed = computeAuditEventHash({
      transactionId,
      eventId: ev.id,
      seq: ev.seq,
      timestamp: ev.timestamp,
      actor: ev.actor,
      action: ev.action,
      detail: ev.detail,
      prevHash: ev.prevHash,
    });

    if (ev.eventHash !== recomputed) {
      return {
        valid: false,
        eventCount: events.length,
        headHash: events[events.length - 1]?.eventHash || GENESIS_PREV_HASH,
        brokenAtIndex: i,
        brokenEventId: ev.id,
        reason: `Integrity violation at ${ev.id}: SHA-256 digest mismatch.`,
      };
    }

    if (ev.txHash !== ev.eventHash) {
      return {
        valid: false,
        eventCount: events.length,
        headHash: events[events.length - 1]?.eventHash || GENESIS_PREV_HASH,
        brokenAtIndex: i,
        brokenEventId: ev.id,
        reason: `Hash alias mismatch at ${ev.id}: txHash diverges from eventHash.`,
      };
    }
  }

  return {
    valid: true,
    eventCount: events.length,
    headHash: events[events.length - 1].eventHash,
  };
}

/**
 * Formats a `0x...` SHA-256 digest into a compact display fingerprint (e.g. `0x9f31a2c4…7b8e11`).
 */
export function shortHash(hash: string, head = 10, tail = 6): string {
  if (!hash) return '—';
  if (hash.length <= head + tail + 1) return hash;
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

/**
 * Computes a deterministic SHA-256 receipt fingerprint binding contract terms to the audit head.
 */
export function buildReceiptChecksum(params: {
  transactionId: string;
  reference: string;
  amount: number;
  currency: Currency;
  status: EscrowStatus;
  headHash: string;
}): string {
  return sha256Prefixed(
    'escrowlink:receipt:v1:' +
      JSON.stringify([
        params.transactionId,
        params.reference,
        params.amount,
        params.currency,
        params.status,
        params.headHash,
      ])
  );
}
