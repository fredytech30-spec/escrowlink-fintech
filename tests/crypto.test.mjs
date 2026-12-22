import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  GENESIS_PREV_HASH,
  buildReceiptChecksum,
  createChainedAuditEvent,
  isValidSha256Prefixed,
  sha256Hex,
  sha256Prefixed,
  shortHash,
  verifyAuditChain,
} from '../lib/crypto.ts';
import {
  SAMPLE_TRANSACTIONS,
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('SHA-256 Cryptographic Audit Chaining (lib/crypto.ts & lib/escrow-engine.ts)', () => {
  it('matches NIST FIPS 180-4 test vectors and node:crypto SHA-256 across padding boundaries', () => {
    assert.equal(
      sha256Hex(''),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    assert.equal(
      sha256Hex('abc'),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    assert.equal(
      sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
    );

    const payloads = [
      'a'.repeat(55),
      'a'.repeat(56),
      'a'.repeat(63),
      'a'.repeat(64),
      'a'.repeat(128),
      'Kévin Ndiaye — Akwa, Douala -> Yaoundé Bastos — €1,800.50 — 850 000 XAF',
    ];

    for (const payload of payloads) {
      const expected = createHash('sha256').update(payload, 'utf8').digest('hex');
      assert.equal(sha256Hex(payload), expected);
      assert.equal(sha256Prefixed(payload), `0x${expected}`);
      assert.equal(isValidSha256Prefixed(sha256Prefixed(payload)), true);
    }
  });

  it('builds a valid prevHash -> eventHash chain and detects any field tampering', () => {
    const e1 = createChainedAuditEvent({
      transactionId: 'esc_chain_01',
      eventId: 'evt_1',
      seq: 1,
      timestamp: '2026-12-22T10:00:00.000Z',
      actor: 'Seller SARL',
      action: 'ESCROW_CREATED',
      detail: 'Initialized contract for 500 000 XAF',
      prevHash: GENESIS_PREV_HASH,
    });

    const e2 = createChainedAuditEvent({
      transactionId: 'esc_chain_01',
      eventId: 'evt_2',
      seq: 2,
      timestamp: '2026-12-22T10:05:00.000Z',
      actor: 'Buyer SA',
      action: 'ESCROW_FUNDED',
      detail: 'Locked 500 000 XAF into segregated vault',
      prevHash: e1.eventHash,
    });

    assert.equal(e1.prevHash, GENESIS_PREV_HASH);
    assert.equal(e2.prevHash, e1.eventHash);
    assert.equal(e1.txHash, e1.eventHash);
    assert.equal(e2.txHash, e2.eventHash);

    const validResult = verifyAuditChain('esc_chain_01', [e1, e2]);
    assert.equal(validResult.valid, true);
    assert.equal(validResult.eventCount, 2);
    assert.equal(validResult.headHash, e2.eventHash);

    // Tamper with detail on event 1
    const tamperedDetail = verifyAuditChain('esc_chain_01', [
      { ...e1, detail: 'Initialized contract for 500 001 XAF' },
      e2,
    ]);
    assert.equal(tamperedDetail.valid, false);
    assert.equal(tamperedDetail.brokenAtIndex, 0);

    // Tamper with prevHash link on event 2
    const tamperedLink = verifyAuditChain('esc_chain_01', [
      e1,
      { ...e2, prevHash: GENESIS_PREV_HASH },
    ]);
    assert.equal(tamperedLink.valid, false);
    assert.equal(tamperedLink.brokenAtIndex, 1);

    // Tamper with txHash alias divergence
    const tamperedAlias = verifyAuditChain('esc_chain_01', [
      e1,
      { ...e2, txHash: e1.eventHash },
    ]);
    assert.equal(tamperedAlias.valid, false);
    assert.equal(tamperedAlias.brokenAtIndex, 1);

    // Reorder events
    const reordered = verifyAuditChain('esc_chain_01', [e2, e1]);
    assert.equal(reordered.valid, false);
    assert.equal(reordered.brokenAtIndex, 0);

    // Empty events
    const empty = verifyAuditChain('esc_chain_01', []);
    assert.equal(empty.valid, false);
  });

  it('chains all escrow-engine lifecycle transitions with SHA-256 and zero FNV-1a', () => {
    const created = createEscrowTransaction({
      title: 'Server Rack Delivery — Douala',
      category: 'Hardware',
      buyerName: 'Alpha Tech',
      sellerName: 'Cameroon Infra',
      amount: 1200000,
      currency: 'XAF',
      paymentRail: 'mtn_momo',
    });

    assert.equal(created.events.length, 1);
    assert.equal(created.events[0].prevHash, GENESIS_PREV_HASH);
    assert.equal(isValidSha256Prefixed(created.events[0].eventHash), true);
    assert.match(created.deliveryPin, /^\d{6}$/);

    const funded = transitionEscrow(created, 'FUND');
    assert.equal(funded.ok, true);

    const shipped = transitionEscrow(funded.transaction, 'SHIP');
    assert.equal(shipped.ok, true);

    const released = transitionEscrow(shipped.transaction, 'RELEASE', {
      pin: created.deliveryPin,
    });
    assert.equal(released.ok, true);
    assert.equal(released.transaction.events.length, 4);

    const verification = verifyAuditChain(
      released.transaction.id,
      released.transaction.events
    );
    assert.equal(verification.valid, true);
    assert.equal(verification.eventCount, 4);
    assert.equal(
      verification.headHash,
      released.transaction.events[3].eventHash
    );

    // Receipt checksum binds status & headHash
    const checksumBefore = buildReceiptChecksum({
      transactionId: shipped.transaction.id,
      reference: shipped.transaction.reference,
      amount: shipped.transaction.amount,
      currency: shipped.transaction.currency,
      status: shipped.transaction.status,
      headHash: shipped.transaction.events[2].eventHash,
    });
    const checksumAfter = buildReceiptChecksum({
      transactionId: released.transaction.id,
      reference: released.transaction.reference,
      amount: released.transaction.amount,
      currency: released.transaction.currency,
      status: released.transaction.status,
      headHash: released.transaction.events[3].eventHash,
    });
    assert.equal(isValidSha256Prefixed(checksumAfter), true);
    assert.notEqual(checksumBefore, checksumAfter);
    assert.equal(shortHash(checksumAfter).includes('…'), true);
  });

  it('ships valid SHA-256 chains on all SAMPLE_TRANSACTIONS and removes FNV-1a', () => {
    assert.equal(SAMPLE_TRANSACTIONS.length, 3);
    for (const tx of SAMPLE_TRANSACTIONS) {
      const check = verifyAuditChain(tx.id, tx.events);
      assert.equal(
        check.valid,
        true,
        `Sample ${tx.reference} failed SHA-256 chain verification: ${check.reason}`
      );
    }

    const engineSource = readFileSync(
      join(__dirname, '..', 'lib', 'escrow-engine.ts'),
      'utf8'
    );
    assert.equal(/fnv1a/i.test(engineSource), false);
  });
});
