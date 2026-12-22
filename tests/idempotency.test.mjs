import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyAuditChain } from '../lib/crypto.ts';
import {
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';
import {
  IDEMPOTENCY_HEADER,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_PIN_ATTEMPTS,
  computeRequestFingerprint,
  constantTimePinEqual,
  createIdempotencyStore,
  createPinAttemptGuard,
  executeIdempotentOperation,
  normalizeIdempotencyKey,
} from '../lib/idempotency.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

function createShippedEscrow() {
  const created = createEscrowTransaction({
    title: 'Industrial Solar Kit — Douala Port',
    category: 'B2B Logistics',
    buyerName: 'Yannick Mbarga',
    sellerName: 'VoltGrid Cameroun SARL',
    amount: 750000,
    currency: 'XAF',
    paymentRail: 'mtn_momo',
  });
  const funded = transitionEscrow(created, 'FUND');
  assert.equal(funded.ok, true);
  const shipped = transitionEscrow(funded.transaction, 'SHIP');
  assert.equal(shipped.ok, true);
  return shipped.transaction;
}

describe('Idempotency-Key Guard & Anti-Bruteforce PIN Lockout (lib/idempotency.ts & lib/escrow-engine.ts)', () => {
  it('validates Idempotency-Key headers and rejects malformed or oversized keys', () => {
    assert.deepEqual(normalizeIdempotencyKey('  req-abc_123:v1/ok  '), {
      ok: true,
      key: 'req-abc_123:v1/ok',
    });

    assert.equal(normalizeIdempotencyKey('').ok, false);
    assert.equal(normalizeIdempotencyKey('   ').ok, false);
    assert.equal(normalizeIdempotencyKey('has space').ok, false);
    assert.equal(normalizeIdempotencyKey('bad\nnewline').ok, false);
    assert.equal(
      normalizeIdempotencyKey('k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1)).ok,
      false
    );
    assert.equal(
      normalizeIdempotencyKey('k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH)).ok,
      true
    );
  });

  it('produces order-independent canonical SHA-256 request fingerprints', () => {
    const fpA = computeRequestFingerprint({
      operation: 'create',
      amount: 250000,
      currency: 'XAF',
      nested: { b: 2, a: 1 },
      ignored: undefined,
    });
    const fpB = computeRequestFingerprint({
      currency: 'XAF',
      nested: { a: 1, b: 2 },
      amount: 250000,
      operation: 'create',
    });
    const fpChanged = computeRequestFingerprint({
      operation: 'create',
      amount: 250001,
      currency: 'XAF',
      nested: { a: 1, b: 2 },
    });

    assert.equal(fpA, fpB);
    assert.notEqual(fpA, fpChanged);
    assert.match(fpA, /^0x[0-9a-f]{64}$/);
  });

  it('enforces 200 replay on matching Idempotency-Key and 409 Conflict on payload divergence', async () => {
    const store = createIdempotencyStore({ ttlMs: 60_000, maxEntries: 2 });
    let executionCount = 0;

    const first = await executeIdempotentOperation({
      store,
      idempotencyKey: 'idem-create-001',
      fingerprintPayload: { operation: 'create', amount: 1800, currency: 'EUR' },
      nowMs: 1_000,
      run: () => {
        executionCount += 1;
        const tx = createEscrowTransaction({
          title: 'Design System Sprint',
          category: 'Digital Services',
          buyerName: 'Studio Lumière',
          sellerName: 'Amina Kouyaté',
          amount: 1800,
          currency: 'EUR',
          paymentRail: 'card_stripe',
        });
        return { status: 201, body: { ok: true, transaction: tx } };
      },
    });

    assert.equal(first.status, 201);
    assert.equal(first.replayed, false);
    assert.equal(first.headers[IDEMPOTENCY_HEADER], 'idem-create-001');
    assert.equal(first.headers['X-Idempotency-Replayed'], 'false');
    assert.equal(executionCount, 1);

    // Exact replay (with reordered keys) must return 200 without re-running handler
    const replay = await executeIdempotentOperation({
      store,
      idempotencyKey: 'idem-create-001',
      fingerprintPayload: { currency: 'EUR', amount: 1800, operation: 'create' },
      nowMs: 2_000,
      run: () => {
        executionCount += 1;
        return { status: 201, body: { ok: true } };
      },
    });

    assert.equal(replay.status, 200);
    assert.equal(replay.replayed, true);
    assert.equal(replay.body.idempotentReplay, true);
    assert.equal(replay.headers['X-Idempotency-Replayed'], 'true');
    assert.equal(replay.headers['X-Original-Status'], '201');
    assert.deepEqual(replay.body.transaction, first.body.transaction);
    assert.equal(executionCount, 1);

    // Divergent payload under same key must return 409 Conflict
    const conflict = await executeIdempotentOperation({
      store,
      idempotencyKey: 'idem-create-001',
      fingerprintPayload: { operation: 'create', amount: 1900, currency: 'EUR' },
      nowMs: 3_000,
      run: () => {
        executionCount += 1;
        return { status: 201, body: { ok: true } };
      },
    });

    assert.equal(conflict.status, 409);
    assert.equal(conflict.replayed, false);
    assert.equal(conflict.body.ok, false);
    assert.equal(conflict.body.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal(executionCount, 1);

    // Malformed header returns 400
    const badKey = await executeIdempotentOperation({
      store,
      idempotencyKey: '   ',
      fingerprintPayload: { operation: 'create' },
      run: () => ({ status: 201, body: { ok: true } }),
    });
    assert.equal(badKey.status, 400);
    assert.equal(badKey.body.code, 'INVALID_IDEMPOTENCY_KEY');

    // Capacity eviction + TTL expiry
    await executeIdempotentOperation({
      store,
      idempotencyKey: 'idem-create-002',
      fingerprintPayload: { seq: 2 },
      nowMs: 4_000,
      run: () => ({ status: 201, body: { ok: true, seq: 2 } }),
    });
    await executeIdempotentOperation({
      store,
      idempotencyKey: 'idem-create-003',
      fingerprintPayload: { seq: 3 },
      nowMs: 5_000,
      run: () => ({ status: 201, body: { ok: true, seq: 3 } }),
    });
    assert.equal(store.size(), 2);
    assert.equal(store.get('idem-create-001', 5_000), null);
    assert.equal(store.get('idem-create-002', 65_000), null);
  });

  it('locks Delivery PIN after 5 failed attempts (PIN_LOCKED) and blocks even the valid PIN afterward', () => {
    let tx = createShippedEscrow();
    const wrongPin = tx.deliveryPin === '000000' ? '111111' : '000000';

    // Empty PIN must not consume an attempt
    const missing = transitionEscrow(tx, 'RELEASE', { pin: '   ' });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'PIN_REQUIRED');
    assert.equal(missing.remainingAttempts, MAX_PIN_ATTEMPTS);
    assert.equal(missing.transaction.pinAttempts ?? 0, 0);

    // 4 invalid attempts leave 1 attempt remaining
    for (let attempt = 1; attempt <= MAX_PIN_ATTEMPTS - 1; attempt += 1) {
      const res = transitionEscrow(tx, 'RELEASE', { pin: wrongPin });
      assert.equal(res.ok, false);
      assert.equal(res.code, 'PIN_INVALID');
      assert.equal(res.remainingAttempts, MAX_PIN_ATTEMPTS - attempt);
      assert.equal(res.transaction.pinAttempts, attempt);
      assert.equal(res.transaction.pinLocked, false);
      tx = res.transaction;
    }

    // 5th invalid attempt triggers PIN_LOCKED
    const lockedRes = transitionEscrow(tx, 'RELEASE', { pin: wrongPin });
    assert.equal(lockedRes.ok, false);
    assert.equal(lockedRes.code, 'PIN_LOCKED');
    assert.equal(lockedRes.remainingAttempts, 0);
    assert.equal(lockedRes.transaction.pinAttempts, MAX_PIN_ATTEMPTS);
    assert.equal(lockedRes.transaction.pinLocked, true);
    assert.ok(lockedRes.transaction.pinLockedAt);
    assert.equal(
      lockedRes.transaction.events[lockedRes.transaction.events.length - 1].action,
      'PIN_LOCKED'
    );
    assert.equal(
      verifyAuditChain(lockedRes.transaction.id, lockedRes.transaction.events).valid,
      true
    );

    // Even the exact valid PIN must now be rejected with PIN_LOCKED
    const afterLock = transitionEscrow(lockedRes.transaction, 'RELEASE', {
      pin: lockedRes.transaction.deliveryPin,
    });
    assert.equal(afterLock.ok, false);
    assert.equal(afterLock.code, 'PIN_LOCKED');
    assert.equal(afterLock.transaction.status, 'SHIPPED');

    // Buyer can still escalate a PIN_LOCKED contract to DISPUTE -> Arbiter REFUND
    const disputed = transitionEscrow(afterLock.transaction, 'DISPUTE', {
      reason: 'Buyer locked Delivery PIN after 5 typos and requests arbitration.',
    });
    assert.equal(disputed.ok, true);
    assert.equal(disputed.transaction.status, 'DISPUTED');

    const refunded = transitionEscrow(disputed.transaction, 'REFUND');
    assert.equal(refunded.ok, true);
    assert.equal(refunded.transaction.status, 'REFUNDED');
    assert.equal(
      verifyAuditChain(refunded.transaction.id, refunded.transaction.events).valid,
      true
    );
  });

  it('allows release on the 5th attempt when the previous 4 attempts failed', () => {
    let tx = createShippedEscrow();
    const wrongPin = tx.deliveryPin === '999999' ? '888888' : '999999';

    for (let i = 0; i < MAX_PIN_ATTEMPTS - 1; i += 1) {
      const fail = transitionEscrow(tx, 'RELEASE', { pin: wrongPin });
      assert.equal(fail.ok, false);
      tx = fail.transaction;
    }

    const successOnFifth = transitionEscrow(tx, 'RELEASE', {
      pin: tx.deliveryPin,
    });
    assert.equal(successOnFifth.ok, true);
    assert.equal(successOnFifth.transaction.status, 'RELEASED');
    assert.equal(
      verifyAuditChain(
        successOnFifth.transaction.id,
        successOnFifth.transaction.events
      ).valid,
      true
    );
  });

  it('prevents stale client snapshot replay via server-side PinAttemptGuard and constant-time PIN compare', () => {
    assert.equal(constantTimePinEqual('482916', '482916'), true);
    assert.equal(constantTimePinEqual('482916', '482917'), false);
    assert.equal(constantTimePinEqual('48291', '482916'), false);

    const guard = createPinAttemptGuard();
    const baseTx = createShippedEscrow();
    const wrongPin = baseTx.deliveryPin === '123456' ? '654321' : '123456';

    // Simulate 5 API calls where a malicious client keeps sending the stale baseTx (pinAttempts: undefined)
    let latest = baseTx;
    for (let i = 1; i <= MAX_PIN_ATTEMPTS; i += 1) {
      const hydrated = guard.hydrateTransaction(baseTx);
      const res = transitionEscrow(hydrated, 'RELEASE', { pin: wrongPin });
      guard.syncFromTransaction(res.transaction);
      latest = res.transaction;
      if (i < MAX_PIN_ATTEMPTS) {
        assert.equal(res.code, 'PIN_INVALID');
        assert.equal(res.remainingAttempts, MAX_PIN_ATTEMPTS - i);
      } else {
        assert.equal(res.code, 'PIN_LOCKED');
      }
    }

    // Even if client sends stale baseTx with correct PIN, guard enforces PIN_LOCKED
    const replayAttempt = transitionEscrow(
      guard.hydrateTransaction(baseTx),
      'RELEASE',
      { pin: baseTx.deliveryPin }
    );
    assert.equal(replayAttempt.ok, false);
    assert.equal(replayAttempt.code, 'PIN_LOCKED');
    assert.equal(latest.pinLocked, true);
  });

  it('wires Idempotency-Key guard, PinAttemptGuard, and 423 PIN_LOCKED status into app/api/escrow/route.ts', () => {
    const routeSource = readFileSync(
      join(__dirname, '..', 'app', 'api', 'escrow', 'route.ts'),
      'utf8'
    );
    assert.match(routeSource, /executeIdempotentOperation/);
    assert.match(routeSource, /IDEMPOTENCY_HEADER/);
    assert.match(routeSource, /escrowPinAttemptGuard/);
    assert.match(routeSource, /PIN_LOCKED/);
    assert.match(routeSource, /423/);
  });
});
