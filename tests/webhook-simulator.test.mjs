import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLE_TRANSACTIONS } from '../lib/escrow-engine.ts';
import {
  WEBHOOK_SIGNATURE_HEADER,
  parseWebhookSignatureHeader,
  verifyWebhookSignature,
} from '../lib/webhooks.ts';
import {
  DEFAULT_ROTATION_SECRET,
  DEFAULT_WEBHOOK_ENDPOINT,
  DEFAULT_WEBHOOK_SECRET,
  WEBHOOK_EVENT_CATALOG,
  buildFormattedWebhookEvent,
  buildGeneratedWebhookSecret,
  buildWebhookCurlCommand,
  corruptSignatureHeader,
  formatDurationSeconds,
  signWebhookSimulation,
  simulateWebhookDelivery,
  tamperWebhookPayload,
} from '../lib/webhook-simulator.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('WebhookSimulatorPanel Engine & UI Integration (lib/webhook-simulator.ts)', () => {
  it('builds formatted audit-anchored events and signs with optional dual-secret rotation', () => {
    const tx = SAMPLE_TRANSACTIONS[0];
    const ts = 1_767_100_000;

    const formatted = buildFormattedWebhookEvent(tx, { eventType: 'auto' });
    assert.equal(formatted.event.data.transactionId, tx.id);
    assert.equal(formatted.event.data.reference, tx.reference);
    assert.equal(formatted.event.type, formatted.resolvedType);
    assert.equal(WEBHOOK_EVENT_CATALOG.length, 9);

    const signed = signWebhookSimulation({
      rawPayload: formatted.rawJson,
      secret: DEFAULT_WEBHOOK_SECRET,
      rotationSecret: DEFAULT_ROTATION_SECRET,
      enableRotation: true,
      timestampSeconds: ts,
    });

    assert.equal(signed.headerName, WEBHOOK_SIGNATURE_HEADER);
    assert.equal(signed.signatures.length, 2);

    const parsed = parseWebhookSignatureHeader(signed.signatureHeader);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.timestampSeconds, ts);
      assert.equal(parsed.signatures.length, 2);
    }

    const checkPrimary = verifyWebhookSignature({
      payload: formatted.rawJson,
      signatureHeader: signed.signatureHeader,
      secret: DEFAULT_WEBHOOK_SECRET,
      nowSeconds: ts + 5,
    });
    const checkRotation = verifyWebhookSignature({
      payload: formatted.rawJson,
      signatureHeader: signed.signatureHeader,
      secret: DEFAULT_ROTATION_SECRET,
      nowSeconds: ts + 5,
    });
    assert.equal(checkPrimary.valid, true);
    assert.equal(checkRotation.valid, true);
  });

  it('tamperWebhookPayload and corruptSignatureHeader trigger SIGNATURE_MISMATCH cleanly', () => {
    const tx = SAMPLE_TRANSACTIONS[1];
    const ts = 1_767_100_100;
    const formatted = buildFormattedWebhookEvent(tx, {
      eventType: 'escrow.released',
    });
    const signed = signWebhookSimulation({
      rawPayload: formatted.rawJson,
      secret: DEFAULT_WEBHOOK_SECRET,
      timestampSeconds: ts,
    });

    const tamperedBody = tamperWebhookPayload(formatted.rawJson);
    assert.notEqual(tamperedBody, formatted.rawJson);
    const tamperCheck = verifyWebhookSignature({
      payload: tamperedBody,
      signatureHeader: signed.signatureHeader,
      secret: DEFAULT_WEBHOOK_SECRET,
      nowSeconds: ts + 2,
    });
    assert.equal(tamperCheck.valid, false);
    assert.equal(tamperCheck.code, 'SIGNATURE_MISMATCH');

    const corruptedHeader = corruptSignatureHeader(signed.signatureHeader);
    assert.notEqual(corruptedHeader, signed.signatureHeader);
    const parsedCorrupted = parseWebhookSignatureHeader(corruptedHeader);
    assert.equal(parsedCorrupted.ok, true);

    const corruptCheck = verifyWebhookSignature({
      payload: formatted.rawJson,
      signatureHeader: corruptedHeader,
      secret: DEFAULT_WEBHOOK_SECRET,
      nowSeconds: ts + 2,
    });
    assert.equal(corruptCheck.valid, false);
    assert.equal(corruptCheck.code, 'SIGNATURE_MISMATCH');
  });

  it('simulates healthy 200, transient 502->504->200 backoff recovery, and 500x5 DLQ exhaustion', () => {
    const baseTs = 1_767_100_200;

    const healthy = simulateWebhookDelivery({
      endpointUrl: DEFAULT_WEBHOOK_ENDPOINT,
      scenario: 'healthy_200',
      baseTimestampSeconds: baseTs,
    });
    assert.equal(healthy.finalStatus, 'DELIVERED');
    assert.equal(healthy.totalAttempts, 1);
    assert.equal(healthy.totalElapsedSeconds, 0);
    assert.equal(healthy.attempts[0].httpStatus, 200);

    const transient = simulateWebhookDelivery({
      endpointUrl: DEFAULT_WEBHOOK_ENDPOINT,
      scenario: 'transient_502_then_200',
      baseTimestampSeconds: baseTs,
    });
    assert.equal(transient.finalStatus, 'DELIVERED');
    assert.equal(transient.totalAttempts, 3);
    assert.equal(transient.totalElapsedSeconds, 35);
    assert.deepEqual(
      transient.attempts.map((a) => a.httpStatus),
      [502, 504, 200]
    );
    assert.equal(transient.attempts[0].outcome, 'RETRY_SCHEDULED');
    assert.equal(transient.attempts[2].outcome, 'DELIVERED');

    const dlq = simulateWebhookDelivery({
      endpointUrl: DEFAULT_WEBHOOK_ENDPOINT,
      scenario: 'permanent_500_dlq',
      baseTimestampSeconds: baseTs,
    });
    assert.equal(dlq.finalStatus, 'DLQ_EXHAUSTED');
    assert.equal(dlq.totalAttempts, 5);
    // Cumulative delays before attempts 1..5: 0 + 5 + 30 + 120 + 600 = 755s
    assert.equal(dlq.totalElapsedSeconds, 755);
    assert.equal(dlq.attempts[4].outcome, 'FAILED_DLQ');
  });

  it('formats durations, curl verification commands, and rotation secrets safely', () => {
    assert.equal(formatDurationSeconds(0, 'fr'), '0 s');
    assert.equal(formatDurationSeconds(0, 'en'), '0s');
    assert.equal(formatDurationSeconds(120, 'fr'), '2 min');
    assert.equal(formatDurationSeconds(120, 'en'), '2m');
    assert.equal(formatDurationSeconds(4355, 'en'), '1h 12m 35s');

    const curl = buildWebhookCurlCommand({
      origin: 'http://localhost:3003',
      rawPayload: '{"ok":true}',
      signatureHeader: `t=1767100000,v1=${'a'.repeat(64)}`,
      secret: "whsec_test'quoted",
    });
    assert.ok(curl.includes('/api/webhooks/verify'));
    assert.ok(curl.includes(WEBHOOK_SIGNATURE_HEADER));
    assert.ok(curl.includes("'\\''"));

    const generated = buildGeneratedWebhookSecret(7);
    assert.match(generated, /^whsec_rot_[0-9a-f]+_escrowlink$/);
  });

  it('enforces zero hardcoded hex, WCAG AA / A11y tokens, and Navbar/page wiring', () => {
    const panelSource = readFileSync(
      join(__dirname, '..', 'components', 'WebhookSimulatorPanel.tsx'),
      'utf8'
    );
    const navbarSource = readFileSync(
      join(__dirname, '..', 'components', 'Navbar.tsx'),
      'utf8'
    );
    const pageSource = readFileSync(
      join(__dirname, '..', 'app', 'page.tsx'),
      'utf8'
    );

    assert.equal(/#[0-9a-fA-F]{3,8}/.test(panelSource), false);
    assert.match(panelSource, /aria-live="polite"/);
    assert.match(panelSource, /tabular-nums/);
    assert.match(panelSource, /motion-reduce:transition-none/);
    assert.match(panelSource, /\/api\/webhooks\/verify/);

    assert.match(navbarSource, /'webhooks'/);
    assert.match(navbarSource, /Webhooks/);
    assert.match(pageSource, /WebhookSimulatorPanel/);
    assert.match(pageSource, /activeTab === 'webhooks'/);
  });
});
