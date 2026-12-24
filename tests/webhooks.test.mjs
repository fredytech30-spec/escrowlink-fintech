import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  WEBHOOK_API_VERSION,
  WEBHOOK_RETRY_DELAYS_SECONDS,
  WEBHOOK_SIGNATURE_HEADER,
  buildEscrowWebhookEvent,
  computeWebhookRetrySchedule,
  computeWebhookSignature,
  constantTimeEqual,
  formatWebhookSignatureHeader,
  hmacSha256Hex,
  parseWebhookSignatureHeader,
  resolveWebhookEventType,
  signWebhookPayload,
  verifyWebhookSignature,
} from '../lib/webhooks.ts';
import {
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('HMAC-SHA256 Signed Webhooks Engine (lib/webhooks.ts & app/api/webhooks/verify)', () => {
  it('matches RFC 4231 test vectors and node:crypto createHmac across short, Unicode, and >64B keys', () => {
    // RFC 4231 Test Case 1: 20-byte 0x0b key + "Hi There"
    const rfcCase1Key = new Uint8Array(20).fill(0x0b);
    assert.equal(
      hmacSha256Hex(rfcCase1Key, 'Hi There'),
      'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7'
    );

    // RFC 4231 Test Case 2: "Jefe" + "what do ya want for nothing?"
    assert.equal(
      hmacSha256Hex('Jefe', 'what do ya want for nothing?'),
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'
    );

    // RFC 4231 Test Case 6: 131-byte 0xaa key (> 64-byte SHA-256 block size)
    const rfcCase6Key = new Uint8Array(131).fill(0xaa);
    assert.equal(
      hmacSha256Hex(rfcCase6Key, 'Test Using Larger Than Block-Size Key - Hash Key First'),
      '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54'
    );

    // Cross-verify against node:crypto across varied secret lengths and UTF-8 payloads
    const cases = [
      {
        secret: 'whsec_test_short',
        payload: '{"id":"evt_1","amountMinor":250000}',
      },
      {
        secret: 'whsec_' + 'x'.repeat(96),
        payload: 'Douala → Yaoundé — 655 957 XAF — Méthode sécurisée 🔐',
      },
      {
        secret: '',
        payload: 'empty-key-edge-case',
      },
    ];

    for (const c of cases) {
      const expected = createHmac('sha256', c.secret)
        .update(c.payload, 'utf8')
        .digest('hex');
      assert.equal(hmacSha256Hex(c.secret, c.payload), expected);
    }
  });

  it('signs and verifies t=...,v1=... headers with constant-time comparison', () => {
    const secret = 'whsec_escrowlink_live_9f8a7b6c5d4e3f2a';
    const ts = 1_766_563_200;
    const payload = JSON.stringify({
      id: 'evt_wh_esc1',
      type: 'escrow.funded',
      amountMinor: 500000,
    });

    const signed = signWebhookPayload({
      payload,
      secret,
      timestampSeconds: ts,
    });

    assert.equal(signed.headerName, WEBHOOK_SIGNATURE_HEADER);
    assert.equal(signed.timestampSeconds, ts);
    assert.equal(signed.signedPayload, `${ts}.${payload}`);
    assert.equal(signed.signatures.length, 1);
    assert.match(signed.signatureHeader, /^t=1766563200,v1=[0-9a-f]{64}$/);

    const verified = verifyWebhookSignature({
      payload,
      signatureHeader: signed.signatureHeader,
      secret,
      nowSeconds: ts + 45,
    });

    assert.equal(verified.valid, true);
    assert.equal(verified.code, 'VALID');
    assert.equal(verified.timestampSeconds, ts);
    assert.equal(verified.ageSeconds, 45);
    assert.equal(verified.matchedSignature, signed.signatures[0]);

    // Case-insensitive v1 hex in incoming header still verifies cleanly
    const uppercaseHeader = `t=${ts},v1=${signed.signatures[0].toUpperCase()}`;
    const verifiedUpper = verifyWebhookSignature({
      payload,
      signatureHeader: uppercaseHeader,
      secret,
      nowSeconds: ts + 10,
    });
    assert.equal(verifiedUpper.valid, true);

    assert.equal(constantTimeEqual('abc123', 'abc123'), true);
    assert.equal(constantTimeEqual('abc123', 'abc124'), false);
    assert.equal(constantTimeEqual('abc12', 'abc123'), false);
  });

  it('supports dual v1 signatures for zero-downtime secret rotation', () => {
    const oldSecret = 'whsec_old_key_2026';
    const newSecret = 'whsec_new_key_2027';
    const ts = 1_766_563_500;
    const payload = '{"event":"escrow.released","reference":"ESC-2026-009"}';

    const signed = signWebhookPayload({
      payload,
      secret: newSecret,
      rotationSecrets: [oldSecret],
      timestampSeconds: ts,
    });

    assert.equal(signed.signatures.length, 2);
    const parsed = parseWebhookSignatureHeader(signed.signatureHeader);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.signatures.length, 2);
    }

    const withNew = verifyWebhookSignature({
      payload,
      signatureHeader: signed.signatureHeader,
      secret: newSecret,
      nowSeconds: ts + 5,
    });
    const withOld = verifyWebhookSignature({
      payload,
      signatureHeader: signed.signatureHeader,
      secret: oldSecret,
      nowSeconds: ts + 5,
    });
    const withWrong = verifyWebhookSignature({
      payload,
      signatureHeader: signed.signatureHeader,
      secret: 'whsec_unrelated',
      nowSeconds: ts + 5,
    });

    assert.equal(withNew.valid, true);
    assert.equal(withOld.valid, true);
    assert.equal(withWrong.valid, false);
    assert.equal(withWrong.code, 'SIGNATURE_MISMATCH');
  });

  it('rejects tampered payloads, wrong secrets, malformed headers, and replay timestamps outside tolerance', () => {
    const secret = 'whsec_escrowlink_guard_key';
    const ts = 1_766_564_000;
    const payload = '{"id":"evt_1","amountMinor":100000}';
    const signed = signWebhookPayload({
      payload,
      secret,
      timestampSeconds: ts,
    });

    // Payload tampering
    const tampered = verifyWebhookSignature({
      payload: '{"id":"evt_1","amountMinor":999999}',
      signatureHeader: signed.signatureHeader,
      secret,
      nowSeconds: ts + 10,
    });
    assert.equal(tampered.valid, false);
    assert.equal(tampered.code, 'SIGNATURE_MISMATCH');

    // Timestamp expired beyond default 300s tolerance
    const expired = verifyWebhookSignature({
      payload,
      signatureHeader: signed.signatureHeader,
      secret,
      nowSeconds: ts + DEFAULT_WEBHOOK_TOLERANCE_SECONDS + 1,
    });
    assert.equal(expired.valid, false);
    assert.equal(expired.code, 'TIMESTAMP_EXPIRED');

    // Timestamp right at tolerance boundary succeeds
    const atBoundary = verifyWebhookSignature({
      payload,
      signatureHeader: signed.signatureHeader,
      secret,
      nowSeconds: ts + DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
    });
    assert.equal(atBoundary.valid, true);

    // Future clock skew beyond tolerance
    const future = verifyWebhookSignature({
      payload,
      signatureHeader: signed.signatureHeader,
      secret,
      toleranceSeconds: 60,
      nowSeconds: ts - 61,
    });
    assert.equal(future.valid, false);
    assert.equal(future.code, 'TIMESTAMP_IN_FUTURE');

    // Header format errors
    assert.equal(parseWebhookSignatureHeader('').ok, false);
    assert.equal(parseWebhookSignatureHeader('v1=' + 'a'.repeat(64)).ok, false);
    assert.equal(parseWebhookSignatureHeader(`t=${ts}`).ok, false);
    assert.equal(parseWebhookSignatureHeader(`t=abc,v1=${'a'.repeat(64)}`).ok, false);
    assert.equal(parseWebhookSignatureHeader(`t=${ts},v1=not-hex`).ok, false);
    assert.equal(
      parseWebhookSignatureHeader(`t=${ts},t=${ts + 1},v1=${'a'.repeat(64)}`).ok,
      false
    );

    // Format helper validation
    assert.throws(() =>
      formatWebhookSignatureHeader({ timestampSeconds: -1, signatures: ['a'.repeat(64)] })
    );
    assert.throws(() =>
      computeWebhookSignature({ payload, secret: '', timestampSeconds: ts })
    );
  });

  it('builds audit-anchored EscrowWebhookEvent payloads and retry backoff schedules', () => {
    const created = createEscrowTransaction({
      title: 'Cameroon Cocoa Export Lot #14',
      category: 'Commodities',
      buyerName: 'EuroBean Trading GmbH',
      sellerName: 'Douala Agro Coop',
      amount: 12500,
      currency: 'EUR',
      paymentRail: 'card_stripe',
    });
    assert.equal(resolveWebhookEventType(created), 'escrow.created');

    const funded = transitionEscrow(created, 'FUND');
    assert.equal(funded.ok, true);
    assert.equal(resolveWebhookEventType(funded.transaction), 'escrow.funded');

    const event = buildEscrowWebhookEvent(funded.transaction);
    assert.equal(event.apiVersion, WEBHOOK_API_VERSION);
    assert.equal(event.type, 'escrow.funded');
    assert.equal(event.data.transactionId, funded.transaction.id);
    assert.equal(event.data.reference, funded.transaction.reference);
    assert.equal(event.data.amountMinor, 1_250_000);
    assert.match(event.data.auditHeadHash, /^0x[0-9a-f]{64}$/);
    assert.match(event.data.receiptChecksum, /^0x[0-9a-f]{64}$/);

    // Sign serialized webhook event and verify round-trip
    const secret = 'whsec_coop_secret';
    const ts = 1_766_565_000;
    const signed = signWebhookPayload({
      payload: event,
      secret,
      timestampSeconds: ts,
    });
    const verified = verifyWebhookSignature({
      payload: signed.rawBody,
      signatureHeader: signed.signatureHeader,
      secret,
      nowSeconds: ts + 2,
    });
    assert.equal(verified.valid, true);

    const schedule = computeWebhookRetrySchedule();
    assert.equal(schedule.length, WEBHOOK_RETRY_DELAYS_SECONDS.length);
    assert.deepEqual(
      schedule.map((s) => s.delaySeconds),
      [5, 30, 120, 600, 3600]
    );
    assert.equal(schedule[schedule.length - 1].cumulativeSeconds, 4355);
  });

  it('exposes POST /api/webhooks/verify route wired to verifyWebhookSignature and signWebhookPayload', () => {
    const routeSource = readFileSync(
      join(__dirname, '..', 'app', 'api', 'webhooks', 'verify', 'route.ts'),
      'utf8'
    );
    assert.match(routeSource, /export async function POST/);
    assert.match(routeSource, /verifyWebhookSignature/);
    assert.match(routeSource, /signWebhookPayload/);
    assert.match(routeSource, /WEBHOOK_SIGNATURE_HEADER/);
    assert.match(routeSource, /no-store/);
    assert.match(routeSource, /status:\s*401/);
  });
});
