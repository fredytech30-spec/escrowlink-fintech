import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEscrowTransaction } from '../lib/escrow-engine.ts';
import {
  QR_QUIET_ZONE,
  buildPaymentLinkModel,
  buildQrCodeSvgMarkup,
  buildQrSvgFilename,
  buildShortPaymentCode,
  buildWhatsAppShareMessage,
  buildWhatsAppShareUrl,
  encodeQrCodeMatrix,
  sanitizeWhatsAppPhone,
} from '../lib/payment-link.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function read(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

function assertFinderPattern(modules, topRow, leftCol) {
  for (let dr = 0; dr < 7; dr += 1) {
    for (let dc = 0; dc < 7; dc += 1) {
      const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      const expected = isBorder || isCenter;
      assert.equal(
        modules[topRow + dr][leftCol + dc],
        expected,
        `Finder mismatch at (${topRow + dr}, ${leftCol + dc})`
      );
    }
  }
}

describe('Zero-Dependency QR Code & PaymentLinkSheet Engine (lib/payment-link.ts)', () => {
  it('encodes valid ISO/IEC 18004 QR matrices with finder, timing, dark module, and run-length SVG path', () => {
    const url = 'https://escrowlink.app/p/ESC-2026-8841';
    const qr = encodeQrCodeMatrix(url);

    assert.equal(qr.ecLevel, 'M');
    assert.ok(qr.version >= 2 && qr.version <= 10);
    assert.equal(qr.size, 17 + 4 * qr.version);
    assert.equal(qr.viewBoxSize, qr.size + QR_QUIET_ZONE * 2);
    assert.equal(qr.modules.length, qr.size);

    // 3 Finder patterns
    assertFinderPattern(qr.modules, 0, 0);
    assertFinderPattern(qr.modules, 0, qr.size - 7);
    assertFinderPattern(qr.modules, qr.size - 7, 0);

    // Timing patterns (row 6 and col 6 between separators)
    for (let i = 8; i < qr.size - 8; i += 1) {
      assert.equal(qr.modules[6][i], i % 2 === 0);
      assert.equal(qr.modules[i][6], i % 2 === 0);
    }

    // Mandatory dark module
    assert.equal(qr.modules[qr.size - 8][8], true);

    // Deterministic encoding + horizontal run-length SVG path + XML escaping
    const qrAgain = encodeQrCodeMatrix(url);
    assert.equal(qr.pathData, qrAgain.pathData);
    assert.ok(qr.pathData.includes('h7v1h-7z'));

    const svg = buildQrCodeSvgMarkup(qr, { title: 'Escrow <"Test">' });
    assert.ok(svg.startsWith('<svg '));
    assert.ok(svg.includes(`viewBox="0 0 ${qr.viewBoxSize} ${qr.viewBoxSize}"`));
    assert.ok(svg.includes('shape-rendering="crispEdges"'));
    assert.ok(svg.includes('Escrow &lt;&quot;Test&quot;&gt;'));

    // Scales cleanly up to Version 10 and throws RangeError beyond 213 bytes
    const v10 = encodeQrCodeMatrix('https://escrowlink.app/p/' + 'A'.repeat(170));
    assert.equal(v10.version, 10);
    assert.throws(
      () => encodeQrCodeMatrix('X'.repeat(220)),
      RangeError
    );
  });

  it('builds canonical short links, workspace deep-links, and safe SVG filenames', () => {
    const tx = createEscrowTransaction({
      title: 'Equipment Supply',
      category: 'B2B Hardware',
      buyerName: 'Douala Imports',
      sellerName: 'Yaounde Industrial',
      amount: 450_000,
      currency: 'XAF',
      paymentRail: 'mtn_momo',
    });

    const code = buildShortPaymentCode(tx);
    assert.equal(code, tx.reference.toUpperCase());

    const shortModel = buildPaymentLinkModel(tx, {
      origin: 'https://demo.escrowlink.app/',
      linkMode: 'short',
    });
    assert.equal(shortModel.canonicalShortUrl, `https://escrowlink.app/p/${code}`);
    assert.equal(
      shortModel.workspaceDeepLink,
      `https://demo.escrowlink.app/?escrow=${encodeURIComponent(code)}`
    );
    assert.equal(shortModel.activeUrl, shortModel.canonicalShortUrl);
    assert.ok(shortModel.verificationTag.includes('…'));

    const localModel = buildPaymentLinkModel(tx, {
      origin: 'https://demo.escrowlink.app/',
      linkMode: 'workspace',
    });
    assert.equal(localModel.activeUrl, localModel.workspaceDeepLink);
    assert.equal(
      buildQrSvgFilename(tx.reference),
      `escrowlink-qr-${tx.reference.toLowerCase()}.svg`
    );
  });

  it('generates FR/EN WhatsApp share messages and URLs without ever leaking Delivery PINs', () => {
    const singleTx = createEscrowTransaction({
      title: 'Solar Pump Lot',
      category: 'AgriTech',
      buyerName: 'Garoua Farms',
      sellerName: 'Bafoussam Pumps',
      amount: 320_000,
      currency: 'XAF',
      paymentRail: 'orange_money',
    });

    const milestoneTx = createEscrowTransaction({
      title: 'ERP Integration',
      category: 'Software',
      buyerName: 'Kribi Logistics',
      sellerName: 'Akwa Studio',
      amount: 1_000,
      currency: 'EUR',
      paymentRail: 'card_stripe',
      milestones: [
        { title: 'Setup', percentage: 30 },
        { title: 'Go-Live', percentage: 70 },
      ],
    });

    const url = 'https://escrowlink.app/p/' + singleTx.reference;
    const msgFr = buildWhatsAppShareMessage(singleTx, url, 'fr');
    const msgEn = buildWhatsAppShareMessage(milestoneTx, url, 'en');

    assert.ok(msgFr.includes(singleTx.reference));
    assert.ok(msgFr.includes(url));
    assert.ok(!msgFr.includes(singleTx.deliveryPin));

    assert.ok(msgEn.includes('2 staged milestones'));
    assert.ok(!msgEn.includes(milestoneTx.deliveryPin));
    for (const ms of milestoneTx.milestones ?? []) {
      assert.ok(!msgEn.includes(ms.deliveryPin));
    }

    assert.equal(sanitizeWhatsAppPhone('+237 670 12 34 56'), '237670123456');
    assert.equal(sanitizeWhatsAppPhone('0033 6 12 34 56 78'), '33612345678');
    assert.equal(sanitizeWhatsAppPhone('12345'), '');

    const targetedUrl = buildWhatsAppShareUrl(msgFr, '+237 670 12 34 56');
    assert.ok(targetedUrl.startsWith('https://wa.me/237670123456?text='));
    const genericUrl = buildWhatsAppShareUrl(msgEn);
    assert.ok(genericUrl.startsWith('https://wa.me/?text='));
  });

  it('wires PaymentLinkSheet cleanly with zero hardcoded hex, modal a11y, and ?escrow= deep-linking', () => {
    const sheetSrc = read('components/PaymentLinkSheet.tsx');
    const detailSrc = read('components/EscrowDetailView.tsx');
    const pageSrc = read('app/page.tsx');

    // No hardcoded hex colors in UI sheet
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(sheetSrc), false);

    // Modal accessibility, focus trap, Escape handling, tabular-nums, reduced motion, and toasts
    assert.ok(sheetSrc.includes('role="dialog"'));
    assert.ok(sheetSrc.includes('aria-modal="true"'));
    assert.ok(sheetSrc.includes("e.key === 'Escape'"));
    assert.ok(sheetSrc.includes("e.key === 'Tab'"));
    assert.ok(sheetSrc.includes('tabular-nums'));
    assert.ok(sheetSrc.includes('motion-reduce:'));
    assert.ok(sheetSrc.includes('useToast'));

    // Single clean wiring in EscrowDetailView and ?escrow= deep-linking in app/page.tsx
    assert.ok(detailSrc.includes("import { PaymentLinkSheet } from '@/components/PaymentLinkSheet'"));
    assert.equal(detailSrc.includes('showPaymentLinkSheet'), false);
    assert.ok(pageSrc.includes("params.get('escrow')"));
  });
});
