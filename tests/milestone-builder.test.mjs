import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEscrowTransaction } from '../lib/escrow-engine.ts';
import {
  MILESTONE_PRESETS,
  computeEscrowPreviewBreakdown,
  createEmptyMilestoneDraft,
  createMilestoneDraftsFromPreset,
  evaluateMilestoneDrafts,
  rebalanceMilestonePercentages,
} from '../lib/milestone-builder.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function read(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

describe('Milestone Builder & CreateEscrowModal Integration', () => {
  it('validates all FR/EN milestone presets including 30/40/30 totaling 100%', () => {
    for (const preset of MILESTONE_PRESETS) {
      for (const lang of ['fr', 'en']) {
        const drafts = createMilestoneDraftsFromPreset(preset.id, lang);
        const result = evaluateMilestoneDrafts(drafts, lang);
        assert.equal(result.isValid, true, `${preset.id} (${lang}) should be valid`);
        assert.equal(result.isSumValid, true);
        assert.equal(result.totalPercentage, 100);
        assert.equal(result.remainingPercentage, 0);
        assert.equal(result.summaryError, null);
        assert.ok(result.normalizedInputs);
        assert.equal(result.normalizedInputs.length, drafts.length);
      }
    }

    const standard = createMilestoneDraftsFromPreset('standard_30_40_30', 'fr');
    assert.deepEqual(
      standard.map((d) => Number(d.percentageRaw)),
      [30, 40, 30]
    );
  });

  it('enforces sum === 100%, integer percentages, min/max count, and title length', () => {
    const under = [
      { id: '1', title: 'Acompte', percentageRaw: '30' },
      { id: '2', title: 'Solde', percentageRaw: '60' },
    ];
    const underEval = evaluateMilestoneDrafts(under, 'fr');
    assert.equal(underEval.isValid, false);
    assert.equal(underEval.isSumValid, false);
    assert.equal(underEval.totalPercentage, 90);
    assert.equal(underEval.remainingPercentage, 10);
    assert.match(underEval.summaryError ?? '', /100 %/);

    const over = [
      { id: '1', title: 'Deposit', percentageRaw: '60' },
      { id: '2', title: 'Final', percentageRaw: '55' },
    ];
    const overEval = evaluateMilestoneDrafts(over, 'en');
    assert.equal(overEval.isValid, false);
    assert.equal(overEval.totalPercentage, 115);
    assert.equal(overEval.remainingPercentage, -15);
    assert.match(overEval.summaryError ?? '', /100%/);

    const decimal = [
      { id: '1', title: 'Phase 1', percentageRaw: '50.5' },
      { id: '2', title: 'Phase 2', percentageRaw: '49.5' },
    ];
    const decimalEval = evaluateMilestoneDrafts(decimal, 'en');
    assert.equal(decimalEval.isValid, false);
    assert.equal(decimalEval.rows[0].percentageValid, false);

    const single = [{ id: '1', title: 'Only One', percentageRaw: '100' }];
    const singleEval = evaluateMilestoneDrafts(single, 'fr');
    assert.equal(singleEval.isValid, false);
    assert.equal(singleEval.countValid, false);

    const shortTitle = [
      { id: '1', title: 'A', percentageRaw: '50' },
      { id: '2', title: 'Valid Milestone', percentageRaw: '50' },
    ];
    const shortEval = evaluateMilestoneDrafts(shortTitle, 'en');
    assert.equal(shortEval.isValid, false);
    assert.equal(shortEval.rows[0].titleValid, false);
    assert.equal(shortEval.rows[1].titleValid, true);
  });

  it('rebalanceMilestonePercentages distributes 100% evenly as integers across 2..10 milestones', () => {
    for (let count = 2; count <= 10; count += 1) {
      const drafts = Array.from({ length: count }, (_, idx) =>
        createEmptyMilestoneDraft(idx + 1, 'fr', 12)
      );
      const balanced = rebalanceMilestonePercentages(drafts);
      const evalRes = evaluateMilestoneDrafts(balanced, 'fr');
      assert.equal(evalRes.isValid, true, `count=${count} should rebalance to 100%`);
      assert.equal(evalRes.totalPercentage, 100);
    }
  });

  it('computes minor-unit exact previews matching createEscrowTransaction across XAF and odd-cent EUR', () => {
    const draftsEur = createMilestoneDraftsFromPreset('standard_30_40_30', 'en');
    const validatedEur = evaluateMilestoneDrafts(draftsEur, 'en');
    assert.ok(validatedEur.normalizedInputs);

    const previewEur = computeEscrowPreviewBreakdown(
      100.01,
      'EUR',
      'MILESTONE',
      validatedEur.normalizedInputs
    );
    const txEur = createEscrowTransaction({
      title: 'Audit API & Frontend',
      category: 'Freelance & Digital Services',
      buyerName: 'Studio Lumière',
      sellerName: 'Amina Kouyaté',
      amount: 100.01,
      currency: 'EUR',
      paymentRail: 'card_stripe',
      escrowMode: 'MILESTONE',
      milestones: validatedEur.normalizedInputs,
    });

    assert.equal(previewEur.gross, txEur.amount);
    assert.equal(previewEur.fee, txEur.feeAmount);
    assert.equal(previewEur.net, txEur.netSellerAmount);
    assert.equal(previewEur.milestones.length, 3);
    for (let i = 0; i < 3; i += 1) {
      assert.equal(previewEur.milestones[i].gross, txEur.milestones[i].amount);
      assert.equal(previewEur.milestones[i].fee, txEur.milestones[i].feeAmount);
      assert.equal(
        previewEur.milestones[i].net,
        txEur.milestones[i].netSellerAmount
      );
    }

    const previewXaf = computeEscrowPreviewBreakdown(
      250000,
      'XAF',
      'SINGLE',
      null
    );
    assert.equal(previewXaf.gross, 250000);
    assert.equal(previewXaf.fee, 6250);
    assert.equal(previewXaf.net, 243750);
    assert.equal(previewXaf.milestones.length, 0);
  });

  it('wires CreateEscrowModal with SINGLE/MILESTONE selector, zero hardcoded hex, and WCAG AA tokens', () => {
    const modal = read('components/CreateEscrowModal.tsx');
    const css = read('app/globals.css');

    assert.equal(
      /#[0-9a-fA-F]{3,8}\b/.test(modal),
      false,
      'CreateEscrowModal.tsx must contain zero hardcoded hex colors'
    );
    assert.match(modal, /role="radiogroup"/);
    assert.match(modal, /role="radio"/);
    assert.match(modal, /evaluateMilestoneDrafts/);
    assert.match(modal, /computeEscrowPreviewBreakdown/);
    assert.match(modal, /escrowMode/);
    assert.match(modal, /milestones:/);
    assert.match(modal, /tabular-nums/);
    assert.match(modal, /motion-reduce:transition-none/);

    assert.match(css, /--color-held:\s*#B45309;/);
    assert.match(css, /--color-held-ink:\s*#92400E;/);
    assert.equal(css.includes('#D97706'), false);
    assert.match(css, /:focus-visible/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });
});
