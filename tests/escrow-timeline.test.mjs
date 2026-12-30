import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';
import { simulateSlaTimeAdvance } from '../lib/expiry-engine.ts';
import {
  buildEscrowTimelineModel,
  computeSlaCountdownSnapshot,
} from '../lib/escrow-timeline.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function read(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

function makeContract(overrides = {}) {
  return createEscrowTransaction({
    title: 'Solar Inverter Supply',
    category: 'B2B Equipment',
    buyerName: 'Douala Power SARL',
    sellerName: 'Yaounde Tech Labs',
    amount: 600_000,
    currency: 'XAF',
    paymentRail: 'mtn_momo',
    ...overrides,
  });
}

describe('EscrowTimeline Model & UI Integration (lib/escrow-timeline.ts & components/EscrowTimeline.tsx)', () => {
  it('computes accurate step states, timestamps, and progressPct across single-escrow lifecycle', () => {
    const tCreated = '2026-12-01T08:00:00.000Z';
    const tFunded = '2026-12-01T09:00:00.000Z';
    const tShipped = '2026-12-02T10:30:00.000Z';
    const tReleased = '2026-12-02T14:15:00.000Z';

    const created = { ...makeContract(), createdAt: tCreated };
    const mCreated = buildEscrowTimelineModel(created, tCreated);
    assert.equal(mCreated.overallProgressPct, 0);
    assert.equal(mCreated.slaEligible, false);
    assert.deepEqual(
      mCreated.steps.map((s) => s.state),
      ['active', 'pending', 'pending', 'pending']
    );

    const funded = transitionEscrow(created, 'FUND', {
      timestamp: tFunded,
    }).transaction;
    const mFunded = buildEscrowTimelineModel(funded, '2026-12-01T15:00:00.000Z');
    assert.equal(mFunded.overallProgressPct, 33);
    assert.equal(mFunded.slaEligible, true);
    assert.deepEqual(
      mFunded.steps.map((s) => s.state),
      ['completed', 'active', 'pending', 'pending']
    );
    assert.equal(mFunded.steps[1].timestamp, tFunded);

    const shipped = transitionEscrow(funded, 'SHIP', {
      timestamp: tShipped,
    }).transaction;
    const mShipped = buildEscrowTimelineModel(shipped, '2026-12-02T11:00:00.000Z');
    assert.equal(mShipped.overallProgressPct, 66);
    assert.equal(mShipped.slaEligible, false);
    assert.deepEqual(
      mShipped.steps.map((s) => s.state),
      ['completed', 'completed', 'active', 'pending']
    );
    assert.equal(mShipped.steps[2].timestamp, tShipped);

    const released = transitionEscrow(shipped, 'RELEASE', {
      pin: shipped.deliveryPin,
      timestamp: tReleased,
    }).transaction;
    const mReleased = buildEscrowTimelineModel(released, tReleased);
    assert.equal(mReleased.overallProgressPct, 100);
    assert.deepEqual(
      mReleased.steps.map((s) => s.state),
      ['completed', 'completed', 'completed', 'completed']
    );
    assert.equal(mReleased.steps[3].timestamp, tReleased);
    assert.equal(mReleased.banner, null);
  });

  it('computes live HH:MM:SS SLA countdown snapshots through STANDBY -> TRUST -> WARNING -> EXPIRED -> AUTO_REFUNDED', () => {
    const t0 = '2026-12-01T10:00:00.000Z';
    const created = makeContract();

    const standby = computeSlaCountdownSnapshot(created, t0);
    assert.equal(standby.formattedClock, '72:00:00');
    assert.equal(standby.tone, 'neutral');
    assert.equal(standby.isLiveTicking, false);

    const funded = transitionEscrow(created, 'FUND', { timestamp: t0 }).transaction;

    // 24h00m15s elapsed -> 47h 59m 45s remaining
    const trustSnap = computeSlaCountdownSnapshot(
      funded,
      '2026-12-02T10:00:15.000Z'
    );
    assert.equal(trustSnap.formattedClock, '47:59:45');
    assert.equal(trustSnap.tone, 'trust');
    assert.equal(trustSnap.isLiveTicking, true);
    assert.equal(trustSnap.isOverdue, false);

    // 65h elapsed -> 7h remaining (< 12h warning threshold)
    const warnSnap = computeSlaCountdownSnapshot(
      funded,
      '2026-12-04T03:00:00.000Z'
    );
    assert.equal(warnSnap.formattedClock, '07:00:00');
    assert.equal(warnSnap.tone, 'warning');
    assert.equal(warnSnap.progressPct, 90);

    // 72h 15m 05s elapsed -> overdue +00:15:05
    const expiredSnap = computeSlaCountdownSnapshot(
      funded,
      '2026-12-04T10:15:05.000Z'
    );
    assert.equal(expiredSnap.formattedClock, '+00:15:05');
    assert.equal(expiredSnap.tone, 'danger');
    assert.equal(expiredSnap.isOverdue, true);
    assert.equal(expiredSnap.progressPct, 100);

    // Trigger +72h simulation -> auto-refunded terminal state
    const sim = simulateSlaTimeAdvance([funded], {
      hours: 72,
      baseNow: '2026-12-01T10:05:00.000Z',
    });
    assert.equal(sim.expiredCount, 1);
    const refundedModel = buildEscrowTimelineModel(
      sim.expiredTransactions[0],
      sim.simulatedAt
    );
    assert.equal(refundedModel.slaEligible, false);
    assert.equal(refundedModel.sla.formattedClock, '--:--:--');
    assert.equal(refundedModel.sla.tone, 'danger');
    assert.equal(refundedModel.banner?.variant, 'auto_refunded');
    assert.equal(refundedModel.steps[3].state, 'refunded');
  });

  it('tracks staged milestone progress, active milestone highlighting, and dispute banners', () => {
    const t0 = '2026-12-10T08:00:00.000Z';
    let staged = makeContract({
      amount: 1000,
      currency: 'EUR',
      paymentRail: 'card_stripe',
      escrowMode: 'MILESTONE',
      milestones: [
        { title: 'Phase 1', percentage: 30 },
        { title: 'Phase 2', percentage: 40 },
        { title: 'Phase 3', percentage: 30 },
      ],
    });

    staged = transitionEscrow(staged, 'FUND', { timestamp: t0 }).transaction;
    staged = transitionEscrow(staged, 'SHIP', {
      milestoneId: staged.milestones[0].id,
      timestamp: '2026-12-10T10:00:00.000Z',
    }).transaction;
    staged = transitionEscrow(staged, 'RELEASE', {
      milestoneId: staged.milestones[0].id,
      pin: staged.milestones[0].deliveryPin,
      timestamp: '2026-12-10T12:00:00.000Z',
    }).transaction;

    const partialModel = buildEscrowTimelineModel(
      staged,
      '2026-12-10T13:00:00.000Z'
    );
    assert.equal(partialModel.isMilestone, true);
    assert.equal(partialModel.milestoneProgress.completionPercentage, 30);
    assert.equal(partialModel.milestones.length, 3);
    assert.equal(partialModel.milestones[0].status, 'RELEASED');
    assert.equal(partialModel.milestones[1].isCurrent, true);
    assert.ok(
      partialModel.overallProgressPct > 33 && partialModel.overallProgressPct < 66
    );
    assert.equal(partialModel.slaEligible, true);

    const disputed = transitionEscrow(staged, 'DISPUTE', {
      milestoneId: staged.milestones[1].id,
      reason: 'Missing technical documentation on Phase 2.',
      timestamp: '2026-12-10T15:00:00.000Z',
    }).transaction;
    const disputedModel = buildEscrowTimelineModel(
      disputed,
      '2026-12-10T16:00:00.000Z'
    );
    assert.equal(disputedModel.steps[2].state, 'disputed');
    assert.equal(disputedModel.slaEligible, false);
    assert.equal(disputedModel.sla.tone, 'danger');
    assert.equal(disputedModel.banner?.variant, 'disputed');
  });

  it('enforces zero hardcoded hex, WCAG AA tokens, GPU animations, reduced-motion, and EscrowDetailView wiring', () => {
    const timelineSrc = read('components/EscrowTimeline.tsx');
    const detailViewSrc = read('components/EscrowDetailView.tsx');

    assert.equal(
      /#[0-9a-fA-F]{3,8}\b/.test(timelineSrc),
      false,
      'EscrowTimeline.tsx must contain zero hardcoded hex colors'
    );
    assert.equal(
      /#D97706/i.test(detailViewSrc),
      false,
      'EscrowDetailView.tsx must not use non-WCAG-AA #D97706 amber'
    );
    assert.equal(
      /text-\[11px\]/.test(timelineSrc) || /text-\[11px\]/.test(detailViewSrc),
      false,
      'EscrowTimeline and EscrowDetailView must keep typography >= 12px'
    );

    assert.match(timelineSrc, /tabular-nums/);
    assert.match(timelineSrc, /motion-reduce:transition-none/);
    assert.match(timelineSrc, /transition-transform duration-200/);
    assert.match(timelineSrc, /role="progressbar"/);
    assert.match(timelineSrc, /aria-current/);
    assert.match(timelineSrc, /aria-live="off"/);
    assert.match(timelineSrc, /Simuler \+72h/);
    assert.match(timelineSrc, /Simulate \+72h/);

    assert.match(detailViewSrc, /<EscrowTimeline/);
    assert.match(detailViewSrc, /handleSimulateSla/);
  });
});
