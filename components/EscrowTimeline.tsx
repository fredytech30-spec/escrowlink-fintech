'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  FastForward,
  Lock,
  ShieldAlert,
  Timer,
  Undo2,
} from 'lucide-react';
import { formatMoney } from '@/lib/escrow-engine';
import {
  buildEscrowTimelineModel,
  type SlaTone,
  type TimelineStepState,
} from '@/lib/escrow-timeline';
import type { EscrowTransaction, Lang, MilestoneStatus } from '@/lib/types';

type EscrowTimelineProps = {
  lang: Lang;
  transaction: EscrowTransaction;
  onSimulateSla?: () => void;
};

const STEP_STYLE: Record<
  TimelineStepState,
  {
    card: string;
    circle: string;
    label: string;
  }
> = {
  completed: {
    card: 'border-released/30 bg-released-soft/60',
    circle: 'bg-released text-surface',
    label: 'text-released',
  },
  active: {
    card: 'border-trust/45 bg-trust-soft/75 ring-1 ring-trust/20',
    circle: 'bg-trust text-surface shadow-sm',
    label: 'text-trust',
  },
  disputed: {
    card: 'border-dispute/40 bg-dispute-soft/75 ring-1 ring-dispute/20',
    circle: 'bg-dispute text-surface',
    label: 'text-dispute',
  },
  refunded: {
    card: 'border-border-strong bg-canvas',
    circle: 'bg-ink-muted text-surface',
    label: 'text-ink',
  },
  pending: {
    card: 'border-border-hairline bg-canvas',
    circle: 'border border-border-strong bg-surface text-ink-muted',
    label: 'text-ink-muted',
  },
};

const SLA_TONE_META: Record<
  SlaTone,
  {
    panel: string;
    badge: string;
    clock: string;
    bar: string;
    icon: string;
  }
> = {
  neutral: {
    panel: 'border-border-hairline bg-canvas',
    badge: 'border-border-hairline bg-surface text-ink-muted',
    clock: 'text-ink-muted',
    bar: 'bg-ink-subtle',
    icon: 'text-ink-muted',
  },
  trust: {
    panel: 'border-trust/25 bg-trust-soft/50',
    badge: 'border-trust/30 bg-surface text-trust',
    clock: 'text-trust',
    bar: 'bg-trust',
    icon: 'text-trust',
  },
  warning: {
    panel: 'border-held/40 bg-held-soft',
    badge: 'border-held/35 bg-surface text-held-ink',
    clock: 'text-held-ink',
    bar: 'bg-held',
    icon: 'text-held-ink',
  },
  danger: {
    panel: 'border-dispute/35 bg-dispute-soft',
    badge: 'border-dispute/35 bg-surface text-dispute',
    clock: 'text-dispute',
    bar: 'bg-dispute',
    icon: 'text-dispute',
  },
  settled: {
    panel: 'border-released/30 bg-released-soft/65',
    badge: 'border-released/30 bg-surface text-released',
    clock: 'text-released',
    bar: 'bg-released',
    icon: 'text-released',
  },
};

const MILESTONE_STATUS_META: Record<
  MilestoneStatus,
  { fr: string; en: string; badge: string; dot: string }
> = {
  PENDING: {
    fr: 'Planifié',
    en: 'Scheduled',
    badge: 'border-border-hairline bg-surface text-ink-muted',
    dot: 'bg-border-strong',
  },
  FUNDED: {
    fr: 'Cantonné',
    en: 'Funded',
    badge: 'border-held/35 bg-held-soft text-held-ink',
    dot: 'bg-held',
  },
  SHIPPED: {
    fr: 'Livré · PIN',
    en: 'Delivered · PIN',
    badge: 'border-trust/35 bg-trust-soft text-trust',
    dot: 'bg-trust',
  },
  RELEASED: {
    fr: 'Libéré',
    en: 'Released',
    badge: 'border-released/30 bg-released-soft text-released',
    dot: 'bg-released',
  },
  DISPUTED: {
    fr: 'Litige',
    en: 'Disputed',
    badge: 'border-dispute/35 bg-dispute-soft text-dispute',
    dot: 'bg-dispute',
  },
  REFUNDED: {
    fr: 'Remboursé',
    en: 'Refunded',
    badge: 'border-border-strong bg-surface text-ink-muted',
    dot: 'bg-ink-subtle',
  },
};

function formatTimelineDate(iso: string | null, lang: Lang): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-US', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(parsed);
}

export function EscrowTimeline({
  lang,
  transaction,
  onSimulateSla,
}: EscrowTimelineProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const isFr = lang === 'fr';

  const baseModel = useMemo(
    () => buildEscrowTimelineModel(transaction, nowMs),
    [transaction, nowMs]
  );

  useEffect(() => {
    if (!baseModel.sla.isLiveTicking) return;
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [baseModel.sla.isLiveTicking]);

  const trackColorClass =
    transaction.status === 'DISPUTED'
      ? 'bg-dispute'
      : transaction.status === 'REFUNDED'
        ? 'bg-ink-muted'
        : transaction.status === 'RELEASED'
          ? 'bg-released'
          : 'bg-trust';

  const slaTone = SLA_TONE_META[baseModel.sla.tone];
  const expiresLabel = formatTimelineDate(baseModel.sla.sla.expiresAt, lang);
  const scaleFactor = Math.max(0, Math.min(1, baseModel.overallProgressPct / 100));
  const slaScaleFactor = Math.max(0, Math.min(1, baseModel.sla.progressPct / 100));
  const milestoneScaleFactor = Math.max(
    0,
    Math.min(1, baseModel.milestoneProgress.completionPercentage / 100)
  );

  return (
    <div className="space-y-4 pt-5">
      {/* Animated 4-Stage Escrow Lifecycle Stepper */}
      <div className="relative">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-5 right-8 left-8 hidden h-1 overflow-hidden rounded-full bg-border-hairline sm:block"
        >
          <div
            className={`h-full w-full origin-left transition-transform duration-200 ease-out motion-reduce:transition-none ${trackColorClass}`}
            style={{ transform: `scaleX(${scaleFactor})` }}
          />
        </div>

        <ol
          aria-label={
            isFr
              ? 'Chronologie du cycle de séquestre'
              : 'Escrow lifecycle timeline'
          }
          className="relative grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          {baseModel.steps.map((step) => {
            const style = STEP_STYLE[step.state];
            const formattedTs = formatTimelineDate(step.timestamp, lang);
            return (
              <li
                key={step.id}
                aria-current={step.state === 'active' ? 'step' : undefined}
                className={`flex items-start gap-3 rounded-xl border p-3 transition-colors duration-150 motion-reduce:transition-none ${style.card}`}
              >
                <div
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums transition-transform duration-200 ease-out motion-reduce:transition-none ${style.circle}`}
                >
                  {step.state === 'disputed' ? (
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : step.state === 'refunded' ? (
                    <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : step.state === 'completed' ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    step.index
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className={`text-xs font-semibold ${style.label}`}>
                    {step.label[lang]}
                  </p>
                  <p className="text-xs leading-snug text-ink-muted">
                    {step.caption[lang]}
                  </p>
                  {formattedTs && (
                    <p className="pt-0.5 font-mono text-xs text-ink-subtle tabular-nums">
                      {formattedTs}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>

      {/* Integrated Staged Milestone Progress Rail */}
      {baseModel.isMilestone && baseModel.milestones.length > 0 && (
        <div className="rounded-xl border border-border-hairline bg-canvas p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-trust" aria-hidden="true" />
              <h3 className="text-xs font-semibold text-ink">
                {isFr
                  ? 'Échéancier animé des jalons protégés'
                  : 'Staged Milestone Timeline'}
              </h3>
            </div>
            <span className="rounded-full border border-border-hairline bg-surface px-2.5 py-0.5 text-xs font-semibold text-ink tabular-nums">
              {baseModel.milestoneProgress.completionPercentage}%{' '}
              {isFr ? 'libéré' : 'released'} ·{' '}
              {baseModel.milestoneProgress.releasedCount}/
              {baseModel.milestoneProgress.totalCount}
            </span>
          </div>

          <div
            role="progressbar"
            aria-label={
              isFr
                ? 'Progression des jalons libérés'
                : 'Milestone release progress'
            }
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={baseModel.milestoneProgress.completionPercentage}
            className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-border-hairline"
          >
            <div
              className="h-full w-full origin-left bg-released transition-transform duration-200 ease-out motion-reduce:transition-none"
              style={{ transform: `scaleX(${milestoneScaleFactor})` }}
            />
          </div>

          <ol className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-3">
            {baseModel.milestones.map((ms) => {
              const meta = MILESTONE_STATUS_META[ms.status];
              const msTime = formatTimelineDate(ms.timestamp, lang);
              return (
                <li
                  key={ms.id}
                  aria-current={ms.isCurrent ? 'step' : undefined}
                  className={`rounded-lg border p-3 transition-colors duration-150 motion-reduce:transition-none ${
                    ms.isCurrent
                      ? 'border-trust/45 bg-surface ring-1 ring-trust/15'
                      : 'border-border-hairline bg-surface'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-ink-muted tabular-nums">
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 rounded-full ${meta.dot}`}
                      />
                      #{ms.index} · {ms.percentage}%
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${meta.badge}`}
                    >
                      {isFr ? meta.fr : meta.en}
                    </span>
                  </div>

                  <p className="mt-1.5 text-xs font-semibold text-ink">
                    {ms.title}
                  </p>

                  <div className="mt-1.5 flex items-baseline justify-between gap-2">
                    <span className="text-sm font-bold text-ink tabular-nums">
                      {formatMoney(ms.amount, transaction.currency)}
                    </span>
                    <span className="text-xs text-ink-muted tabular-nums">
                      {isFr ? 'Net :' : 'Net:'}{' '}
                      {formatMoney(ms.netSellerAmount, transaction.currency)}
                    </span>
                  </div>

                  {(ms.pinLocked || msTime) && (
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-xs">
                      {msTime ? (
                        <span className="font-mono text-ink-subtle tabular-nums">
                          {msTime}
                        </span>
                      ) : (
                        <span />
                      )}
                      {ms.pinLocked && (
                        <span className="font-mono font-semibold text-dispute">
                          PIN_LOCKED
                        </span>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {/* Live SLA Dispatch Countdown & +72h Simulator */}
      <div
        className={`rounded-xl border p-4 transition-colors duration-150 motion-reduce:transition-none ${slaTone.panel}`}
      >
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-lg border border-border-hairline bg-surface p-2">
              {baseModel.sla.isLiveTicking ? (
                <Timer className={`h-4 w-4 ${slaTone.icon}`} aria-hidden="true" />
              ) : (
                <Clock className={`h-4 w-4 ${slaTone.icon}`} aria-hidden="true" />
              )}
            </div>

            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs font-semibold text-ink">
                  {baseModel.sla.headline[lang]}
                </p>
                {expiresLabel && (
                  <span
                    className={`rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums ${slaTone.badge}`}
                  >
                    {isFr ? 'Échéance :' : 'Deadline:'} {expiresLabel}
                  </span>
                )}
              </div>
              <p className="text-xs text-ink-muted">
                {baseModel.sla.detail[lang]}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 sm:justify-end">
            <div
              aria-live="off"
              className="rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-right"
            >
              <span className="block text-xs font-medium text-ink-subtle">
                {isFr ? 'Compteur SLA' : 'SLA Clock'}
              </span>
              <span
                className={`font-mono text-sm font-bold tracking-tight tabular-nums ${slaTone.clock}`}
              >
                {baseModel.sla.formattedClock}
              </span>
            </div>

            {baseModel.slaEligible && onSimulateSla && (
              <button
                type="button"
                onClick={onSimulateSla}
                className="print:hidden inline-flex items-center gap-1.5 rounded-lg border border-held/45 bg-surface px-3 py-2 text-xs font-semibold text-held-ink shadow-xs transition-colors duration-150 hover:bg-held-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none"
              >
                <FastForward className="h-3.5 w-3.5" aria-hidden="true" />
                {isFr ? 'Simuler +72h' : 'Simulate +72h'}
              </button>
            )}
          </div>
        </div>

        <div
          role="progressbar"
          aria-label={
            isFr
              ? 'Temps écoulé sur la fenêtre SLA 72h'
              : 'Elapsed time on 72h SLA window'
          }
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={baseModel.sla.progressPct}
          className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-surface/80"
        >
          <div
            className={`h-full w-full origin-left transition-transform duration-200 ease-out motion-reduce:transition-none ${slaTone.bar}`}
            style={{ transform: `scaleX(${slaScaleFactor})` }}
          />
        </div>
      </div>

      {/* Outcome / Dispute Banner */}
      {baseModel.banner && (
        <div
          role={baseModel.banner.variant === 'disputed' ? 'alert' : 'status'}
          className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-xs ${
            baseModel.banner.variant === 'disputed'
              ? 'border-dispute/35 bg-dispute-soft text-dispute'
              : baseModel.banner.variant === 'auto_refunded'
                ? 'border-held/40 bg-held-soft text-held-ink'
                : 'border-border-strong bg-canvas text-ink'
          }`}
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">{baseModel.banner.title[lang]}</p>
            <p className="mt-0.5 text-ink">{baseModel.banner.body[lang]}</p>
          </div>
        </div>
      )}
    </div>
  );
}
