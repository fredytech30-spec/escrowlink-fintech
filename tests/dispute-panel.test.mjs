import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SAMPLE_TRANSACTIONS,
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';
import {
  DISPUTE_SPLIT_PRESETS,
  buildDisputeResolutionSteps,
  computeLiveSplitPreview,
  evaluateEvidenceIntegrity,
  formatFileSizeBytes,
  resolveDisputeVaultMinor,
} from '../lib/dispute-panel.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function read(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

describe('DisputeEvidencePanel Helpers & UI Integration', () => {
  it('evaluateEvidenceIntegrity verifies authentic SHA-256 digests and flags tampered evidence', () => {
    const sampleDisputed = SAMPLE_TRANSACTIONS.find(
      (tx) => tx.id === 'esc_demo_logi_03'
    );
    assert.ok(sampleDisputed?.dispute);

    const okSummary = evaluateEvidenceIntegrity(sampleDisputed);
    assert.equal(okSummary.totalCount, 2);
    assert.equal(okSummary.verifiedCount, 2);
    assert.equal(okSummary.allVerified, true);
    assert.deepEqual(okSummary.tamperedIds, []);

    const tampered = {
      ...sampleDisputed,
      dispute: {
        ...sampleDisputed.dispute,
        evidence: [
          {
            ...sampleDisputed.dispute.evidence[0],
            description: 'Altered description after sealing',
          },
          sampleDisputed.dispute.evidence[1],
        ],
      },
    };
    const badSummary = evaluateEvidenceIntegrity(tampered);
    assert.equal(badSummary.totalCount, 2);
    assert.equal(badSummary.verifiedCount, 1);
    assert.equal(badSummary.allVerified, false);
    assert.deepEqual(badSummary.tamperedIds, [
      sampleDisputed.dispute.evidence[0].id,
    ]);
  });

  it('resolveDisputeVaultMinor targets active vault for single escrows and disputed milestone for staged escrows', () => {
    const sampleDisputed = SAMPLE_TRANSACTIONS.find(
      (tx) => tx.id === 'esc_demo_logi_03'
    );
    assert.ok(sampleDisputed);
    const singleScope = resolveDisputeVaultMinor(sampleDisputed);
    assert.equal(singleScope.grossVaultMinor, 320_000);
    assert.equal(singleScope.milestoneId, undefined);

    let staged = createEscrowTransaction({
      title: 'Staged ERP Contract',
      category: 'Freelance & Digital Services',
      buyerName: 'Camtel',
      sellerName: 'Douala Studio',
      amount: 1000,
      currency: 'EUR',
      paymentRail: 'card_stripe',
      escrowMode: 'MILESTONE',
      milestones: [
        { title: 'Kickoff', percentage: 30 },
        { title: 'Build', percentage: 40 },
        { title: 'Handover', percentage: 30 },
      ],
    });
    staged = transitionEscrow(staged, 'FUND').transaction;
    staged = transitionEscrow(staged, 'SHIP').transaction;
    staged = transitionEscrow(staged, 'RELEASE', {
      pin: staged.milestones[0].deliveryPin,
    }).transaction;
    staged = transitionEscrow(staged, 'SHIP').transaction;
    staged = transitionEscrow(staged, 'DISPUTE', {
      reason: 'Milestone 2 delivery incomplete',
    }).transaction;

    const stagedScope = resolveDisputeVaultMinor(staged);
    assert.equal(stagedScope.grossVaultMinor, 40_000);
    assert.equal(stagedScope.milestoneId, staged.milestones[1].id);
    assert.match(stagedScope.milestoneLabel ?? '', /#2/);
  });

  it('computeLiveSplitPreview preserves exact minor-unit conservation across all presets and odd amounts', () => {
    for (const pct of DISPUTE_SPLIT_PRESETS) {
      const preview = computeLiveSplitPreview(320_000, pct, 'USD');
      assert.equal(preview.conserved, true);
      assert.equal(
        preview.sellerNetMinor + preview.feeMinor + preview.buyerRefundMinor,
        320_000
      );
      assert.equal(preview.sellerSharePct + preview.buyerSharePct, 100);
    }

    const oddXaf = computeLiveSplitPreview(850_001, 37, 'XAF');
    assert.equal(oddXaf.conserved, true);
    assert.equal(
      oddXaf.sellerNetMinor + oddXaf.feeMinor + oddXaf.buyerRefundMinor,
      850_001
    );

    const clamped = computeLiveSplitPreview(10_000, 140, 'EUR');
    assert.equal(clamped.sellerSharePct, 100);
    assert.equal(clamped.buyerSharePct, 0);
    assert.equal(clamped.conserved, true);
  });

  it('buildDisputeResolutionSteps reflects empty dossier, active review, and settled ruling states', () => {
    const emptySteps = buildDisputeResolutionSteps(
      {
        status: 'DISPUTED',
        dispute: {
          id: 'dsp_1',
          openedBy: 'buyer',
          openedByName: 'Buyer',
          openedAt: '2026-12-29T08:00:00.000Z',
          reason: 'Missing crate',
          evidence: [],
          messages: [],
        },
      },
      'fr'
    );
    assert.equal(emptySteps[0].state, 'done');
    assert.equal(emptySteps[1].state, 'active');
    assert.equal(emptySteps[2].state, 'pending');
    assert.equal(emptySteps[3].state, 'pending');

    const sampleDisputed = SAMPLE_TRANSACTIONS.find(
      (tx) => tx.id === 'esc_demo_logi_03'
    );
    assert.ok(sampleDisputed);
    const reviewSteps = buildDisputeResolutionSteps(sampleDisputed, 'en');
    assert.equal(reviewSteps[1].state, 'done');
    assert.equal(reviewSteps[2].state, 'active');
    assert.equal(reviewSteps[3].state, 'pending');

    const settled = transitionEscrow(sampleDisputed, 'SPLIT_SETTLEMENT', {
      sellerSharePct: 60,
      reason: '10/12 intact',
    }).transaction;
    const settledSteps = buildDisputeResolutionSteps(settled, 'en');
    assert.deepEqual(
      settledSteps.map((s) => s.state),
      ['done', 'done', 'done', 'done']
    );
  });

  it('formatFileSizeBytes formats byte, KB, and MB values cleanly', () => {
    assert.equal(formatFileSizeBytes(512), '512 B');
    assert.equal(formatFileSizeBytes(428190), '418.2 KB');
    assert.equal(formatFileSizeBytes(2 * 1024 * 1024), '2.00 MB');
    assert.equal(formatFileSizeBytes(undefined), null);
    assert.equal(formatFileSizeBytes(-10), null);
  });

  it('wires DisputeEvidencePanel cleanly with zero hardcoded hex, WCAG AA tokens, and split slider', () => {
    const panel = read('components/DisputeEvidencePanel.tsx');
    const detailView = read('components/EscrowDetailView.tsx');
    const page = read('app/page.tsx');

    assert.equal(
      /#[0-9a-fA-F]{3,8}\b/.test(panel),
      false,
      'DisputeEvidencePanel.tsx must contain zero hardcoded hex colors'
    );
    assert.match(panel, /type="range"/);
    assert.match(panel, /SPLIT_SETTLEMENT/);
    assert.match(panel, /tabular-nums/);
    assert.match(panel, /motion-reduce:transition-none/);
    assert.match(panel, /aria-live="polite"/);
    assert.match(panel, /role="alert"/);
    assert.match(panel, /computeLiveSplitPreview/);
    assert.match(panel, /evaluateEvidenceIntegrity/);

    assert.match(detailView, /DisputeEvidencePanel/);
    assert.match(detailView, /onAddDisputeEvidence/);
    assert.match(detailView, /onAddDisputeMessage/);

    assert.match(page, /addDisputeEvidence/);
    assert.match(page, /addDisputeMessage/);
  });
});
