import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SAMPLE_TRANSACTIONS,
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';
import {
  buildCryptographicReceiptModel,
  formatReceiptTimestamp,
} from '../lib/cryptographic-receipt.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function read(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

describe('CryptographicReceipt A4, Mercury Table & WCAG 2.1 AA Audit', () => {
  it('builds a SHA-256 verified, double-entry balanced receipt model without leaking private Delivery PINs', () => {
    const created = createEscrowTransaction({
      title: 'Solar Microgrid Equipment',
      category: 'Industrial Hardware',
      buyerName: 'Kribi Energy SARL',
      sellerName: 'Douala Power Systems',
      amount: 1_250_000,
      currency: 'XAF',
      paymentRail: 'mtn_momo',
      milestones: [
        { title: 'Mobilization', percentage: 30 },
        { title: 'Delivery & Commissioning', percentage: 70 },
      ],
    });

    const funded = transitionEscrow(created, 'FUND').transaction;
    const shipped = transitionEscrow(funded, 'SHIP').transaction;
    const firstPin = shipped.milestones[0].deliveryPin;
    const secondPin = shipped.milestones[1].deliveryPin;
    const partial = transitionEscrow(shipped, 'RELEASE', {
      pin: firstPin,
      milestoneId: shipped.milestones[0].id,
    }).transaction;

    const receipt = buildCryptographicReceiptModel(partial, 'fr', {
      origin: 'https://escrowlink.app',
    });

    assert.ok(receipt.receiptId.startsWith(`RCT-${partial.reference}-`));
    assert.match(receipt.receiptChecksum, /^0x[0-9a-f]{64}$/);
    assert.equal(receipt.chainStatus.valid, true);
    assert.equal(receipt.trialBalance.isBalanced, true);
    assert.equal(receipt.trialBalance.deltaMinor, 0);
    assert.ok(receipt.journalRows.length >= 4);
    assert.equal(receipt.isMilestone, true);
    assert.equal(receipt.milestones.length, 2);
    assert.ok(receipt.qr.pathData.length > 20);
    assert.equal(
      receipt.verificationUrl,
      `https://escrowlink.app/p/${partial.reference.toUpperCase()}`
    );

    // Privacy/Security invariant: private Delivery PINs must NEVER leak into the receipt model
    const serialized = JSON.stringify(receipt);
    assert.ok(!serialized.includes(partial.deliveryPin));
    assert.ok(!serialized.includes(firstPin));
    assert.ok(!serialized.includes(secondPin));

    // Also verifies SAMPLE_TRANSACTIONS including DISPUTED sample
    const disputed = SAMPLE_TRANSACTIONS.find((tx) => tx.status === 'DISPUTED');
    assert.ok(disputed);
    const disputeReceipt = buildCryptographicReceiptModel(disputed, 'en');
    assert.equal(disputeReceipt.disputeSummary.present, true);
    assert.equal(disputeReceipt.chainStatus.valid, true);
    assert.equal(disputeReceipt.trialBalance.isBalanced, true);
    assert.ok(formatReceiptTimestamp(disputeReceipt.generatedAtIso, 'en').includes('UTC'));
  });

  it('enforces @media print A4 layout, WCAG 2.1 AA tokens, and prefers-reduced-motion in globals.css', () => {
    const css = read('app/globals.css');

    assert.match(css, /@page\s*\{[\s\S]*size:\s*A4\s+portrait;[\s\S]*margin:\s*14mm\s+16mm;/);
    assert.match(css, /@media\s+print\s*\{/);
    assert.match(css, /print-color-adjust:\s*exact;/);
    assert.match(css, /break-inside:\s*avoid;/);
    assert.match(css, /\.print-receipt-sheet/);
    assert.match(css, /:focus-visible\s*\{/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    assert.match(css, /--color-held:\s*#B45309;/);
    assert.match(css, /--color-held-ink:\s*#92400E;/);
    assert.match(css, /--color-dispute-ink:\s*#B91C1C;/);
  });

  it('enforces zero hardcoded hex and >= 12px typography across all TSX files in app/ and components/', () => {
    const tsxFiles = [];
    for (const dir of ['app', 'components']) {
      for (const name of readdirSync(join(ROOT, dir))) {
        if (name.endsWith('.tsx')) {
          tsxFiles.push(join(dir, name));
        }
      }
    }

    assert.ok(tsxFiles.includes(join('components', 'CryptographicReceipt.tsx')));
    assert.ok(tsxFiles.includes(join('app', 'page.tsx')));

    for (const relPath of tsxFiles) {
      const src = read(relPath);
      assert.equal(
        /#[0-9a-fA-F]{3,8}/.test(src),
        false,
        `${relPath} must not contain hardcoded hex colors`
      );
      assert.equal(
        /text-\[(?:[0-9]|1[01])px\]/.test(src),
        false,
        `${relPath} must not use font sizes smaller than 12px`
      );
    }
  });

  it('wires responsive Mercury table in app/page.tsx and A4 CryptographicReceipt in EscrowDetailView.tsx', () => {
    const pageSrc = read('app/page.tsx');
    const detailSrc = read('components/EscrowDetailView.tsx');
    const receiptSrc = read('components/CryptographicReceipt.tsx');
    const navbarSrc = read('components/Navbar.tsx');

    // Mercury responsive table + mobile cards + html lang sync
    assert.ok(pageSrc.includes('hidden overflow-x-auto md:block'));
    assert.ok(pageSrc.includes('<table'));
    assert.ok(pageSrc.includes('scope="col"'));
    assert.ok(pageSrc.includes('md:hidden'));
    assert.ok(pageSrc.includes('document.documentElement.lang = lang'));
    assert.ok(pageSrc.includes('tabular-nums'));
    assert.ok(navbarSrc.includes('print:hidden'));

    // Detail view wires both A4 print sheet and accessible modal preview
    assert.ok(detailSrc.includes('CryptographicReceipt'));
    assert.ok(detailSrc.includes('CryptographicReceiptModal'));
    assert.ok(detailSrc.includes('hidden print:block'));
    assert.ok(detailSrc.includes('aria-live="polite"'));

    // Receipt modal implements Escape, Tab focus trap, scroll lock, and A4 print classes
    assert.ok(receiptSrc.includes('role="dialog"'));
    assert.ok(receiptSrc.includes('aria-modal="true"'));
    assert.ok(receiptSrc.includes("event.key === 'Escape'"));
    assert.ok(receiptSrc.includes("event.key === 'Tab'"));
    assert.ok(receiptSrc.includes('print-receipt-sheet'));
    assert.ok(receiptSrc.includes('print-avoid-break'));
  });
});
