import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TOAST_DURATION_MS,
  MAX_VISIBLE_TOASTS,
  buildEscrowTransitionToastContent,
  dismissToast,
  enqueueToast,
} from '../lib/toast-queue.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('Toast Queue & Hydration Skeleton Integration (lib/toast-queue.ts & components/ToastProvider.tsx)', () => {
  it('enqueues toasts, enforces MAX_VISIBLE_TOASTS cap, ignores blank titles, and deduplicates rapid repeats', () => {
    let queue = [];

    const blank = enqueueToast(queue, { title: '   ', nowMs: 1_000 });
    assert.equal(blank.addedId, null);
    assert.equal(blank.queue.length, 0);

    const first = enqueueToast(queue, {
      id: 't1',
      variant: 'success',
      title: 'Funds locked',
      description: 'ESC-01',
      nowMs: 1_000,
    });
    queue = first.queue;
    assert.equal(first.addedId, 't1');
    assert.equal(queue.length, 1);
    assert.equal(queue[0].durationMs, DEFAULT_TOAST_DURATION_MS);

    // Rapid duplicate within 600ms refreshes timestamp instead of adding a duplicate card
    const dup = enqueueToast(queue, {
      id: 't2',
      variant: 'success',
      title: 'Funds locked',
      description: 'ESC-01',
      nowMs: 1_300,
    });
    queue = dup.queue;
    assert.equal(queue.length, 1);
    assert.equal(queue[0].id, 't1');
    assert.equal(queue[0].createdAtMs, 1_300);

    // Fill beyond MAX_VISIBLE_TOASTS -> oldest evicted
    for (let i = 2; i <= MAX_VISIBLE_TOASTS + 2; i += 1) {
      queue = enqueueToast(queue, {
        id: `t_${i}`,
        variant: 'info',
        title: `Event ${i}`,
        nowMs: 2_000 + i * 1_000,
      }).queue;
    }
    assert.equal(queue.length, MAX_VISIBLE_TOASTS);
    assert.equal(queue[0].id, 't_3');
    assert.equal(queue[queue.length - 1].id, `t_${MAX_VISIBLE_TOASTS + 2}`);

    const afterDismiss = dismissToast(queue, 't_3');
    assert.equal(afterDismiss.length, MAX_VISIBLE_TOASTS - 1);
    assert.ok(afterDismiss.every((item) => item.id !== 't_3'));
  });

  it('builds bilingual toast notifications for all Escrow lifecycle transitions and failures', () => {
    const actions = [
      'FUND',
      'SHIP',
      'RELEASE',
      'DISPUTE',
      'RESOLVE_SELLER',
      'SPLIT_SETTLEMENT',
      'REFUND',
    ];

    for (const action of actions) {
      const fr = buildEscrowTransitionToastContent({
        action,
        reference: 'ESC-2026-01',
        ok: true,
        resultingStatus: action === 'RELEASE' ? 'RELEASED' : undefined,
        lang: 'fr',
      });
      const en = buildEscrowTransitionToastContent({
        action,
        reference: 'ESC-2026-01',
        ok: true,
        resultingStatus: action === 'RELEASE' ? 'RELEASED' : undefined,
        lang: 'en',
      });

      assert.ok(fr.title.includes('ESC-2026-01'));
      assert.ok(en.title.includes('ESC-2026-01'));
      assert.ok(fr.description && fr.description.length > 0);
      assert.ok(en.description && en.description.length > 0);
    }

    const partial = buildEscrowTransitionToastContent({
      action: 'RELEASE',
      reference: 'ESC-MS-02',
      ok: true,
      resultingStatus: 'PARTIALLY_RELEASED',
      lang: 'en',
    });
    assert.equal(partial.variant, 'success');
    assert.ok(partial.title.includes('Milestone released'));

    const rejected = buildEscrowTransitionToastContent({
      action: 'RELEASE',
      reference: 'ESC-PIN-03',
      ok: false,
      error: 'PIN_LOCKED after 5 attempts',
      lang: 'fr',
    });
    assert.equal(rejected.variant, 'error');
    assert.ok(rejected.title.includes('Action bloquée'));
    assert.equal(rejected.description, 'PIN_LOCKED after 5 attempts');
  });

  it('enforces zero hardcoded hex, aria-live="polite", reduced-motion, and page wiring in ToastProvider', () => {
    const providerSrc = readFileSync(
      join(__dirname, '..', 'components', 'ToastProvider.tsx'),
      'utf8'
    );
    const pageSrc = readFileSync(
      join(__dirname, '..', 'app', 'page.tsx'),
      'utf8'
    );

    assert.equal(/#[0-9a-fA-F]{3,8}/.test(providerSrc), false);
    assert.ok(providerSrc.includes('aria-live="polite"'));
    assert.ok(providerSrc.includes('aria-busy="true"'));
    assert.ok(providerSrc.includes('motion-reduce:'));
    assert.ok(providerSrc.includes('tabular-nums'));
    assert.ok(pageSrc.includes('<ToastProvider'));
    assert.ok(pageSrc.includes('<DashboardHydrationSkeleton'));
  });
});
