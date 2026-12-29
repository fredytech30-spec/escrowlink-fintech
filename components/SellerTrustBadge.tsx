'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  Building2,
  CheckCircle2,
  ChevronDown,
  Lock,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { formatMoney } from '@/lib/escrow-engine';
import { fromMinorUnits } from '@/lib/ledger';
import type {
  KycKybLevel,
  SellerTrustReport,
  TrustRiskFlag,
  TrustTier,
} from '@/lib/trust-score';
import type { Lang } from '@/lib/types';

type SellerTrustBadgeProps = {
  lang: Lang;
  report: SellerTrustReport;
  variant?: 'compact' | 'card';
  /** Set true only when NOT nested inside another <button> element. */
  interactive?: boolean;
};

const TIER_STYLES: Record<
  TrustTier,
  {
    badgeClass: string;
    barClass: string;
    labelFr: string;
    labelEn: string;
  }
> = {
  PLATINUM: {
    badgeClass: 'border-trust/30 bg-trust-soft text-trust',
    barClass: 'bg-trust',
    labelFr: 'Trust Platinum',
    labelEn: 'Platinum Trust',
  },
  VERIFIED: {
    badgeClass: 'border-released/30 bg-released-soft text-released',
    barClass: 'bg-released',
    labelFr: 'Vendeur Vérifié',
    labelEn: 'Verified Seller',
  },
  STANDARD: {
    badgeClass: 'border-held/40 bg-held-soft text-amber-800',
    barClass: 'bg-amber-700',
    labelFr: 'Surveillance Standard',
    labelEn: 'Standard Watch',
  },
  WATCHLIST: {
    badgeClass: 'border-dispute/30 bg-dispute-soft text-dispute',
    barClass: 'bg-dispute',
    labelFr: 'Risque Élevé',
    labelEn: 'Watchlist Risk',
  },
};

const KYC_LABELS: Record<KycKybLevel, { fr: string; en: string; short: string }> = {
  ENTERPRISE_ESCROW: {
    fr: 'KYB Entreprise',
    en: 'Enterprise KYB',
    short: 'KYB+',
  },
  KYB_VERIFIED: {
    fr: 'KYB Vérifié',
    en: 'KYB Verified',
    short: 'KYB',
  },
  KYC_BASIC: {
    fr: 'KYC Identité',
    en: 'KYC Verified',
    short: 'KYC',
  },
  UNVERIFIED: {
    fr: 'Non vérifié',
    en: 'Unverified',
    short: 'Non-KYC',
  },
};

const RISK_FLAG_COPY: Record<
  TrustRiskFlag,
  { fr: string; en: string; severity: 'critical' | 'warn' | 'info' }
> = {
  AUDIT_CHAIN_OR_LEDGER_ANOMALY: {
    fr: 'Anomalie chaîne SHA-256 ou équilibre comptable',
    en: 'SHA-256 audit chain or double-entry ledger anomaly',
    severity: 'critical',
  },
  ACTIVE_DISPUTE: {
    fr: 'Litige actif en cours d’arbitrage',
    en: 'Active dispute pending arbitration',
    severity: 'warn',
  },
  SLA_AUTO_REFUND_HISTORY: {
    fr: 'Historique d’expiration SLA (72h)',
    en: 'Prior 72h SLA auto-refund expiration',
    severity: 'warn',
  },
  PIN_LOCKOUT_INCIDENT: {
    fr: 'Verrouillage PIN anti-bruteforce détecté',
    en: 'Anti-bruteforce PIN lockout recorded',
    severity: 'warn',
  },
  UNVERIFIED_IDENTITY: {
    fr: 'Identité KYC/KYB non encore vérifiée',
    en: 'KYC/KYB identity verification pending',
    severity: 'warn',
  },
  NO_SETTLED_HISTORY: {
    fr: 'Aucun contrat entièrement libéré à ce jour',
    en: 'No fully released contracts settled yet',
    severity: 'info',
  },
};

function TierIcon({ tier }: { tier: TrustTier }) {
  if (tier === 'PLATINUM') return <BadgeCheck className="h-3.5 w-3.5 shrink-0" />;
  if (tier === 'VERIFIED') return <ShieldCheck className="h-3.5 w-3.5 shrink-0" />;
  if (tier === 'STANDARD') return <AlertTriangle className="h-3.5 w-3.5 shrink-0" />;
  return <ShieldAlert className="h-3.5 w-3.5 shrink-0" />;
}

function TrustBreakdownBody({
  lang,
  report,
}: {
  lang: Lang;
  report: SellerTrustReport;
}) {
  const isFr = lang === 'fr';
  const tierStyle = TIER_STYLES[report.tier];
  const kycMeta = KYC_LABELS[report.verification.kycLevel];
  const completionPct = (report.metrics.completionRateBps / 100).toFixed(1);
  const volumeEur = fromMinorUnits(report.metrics.consolidatedVolumeEurMinor, 'EUR');

  const pillars = [
    {
      label: isFr ? 'Vérification KYC / KYB' : 'KYC / KYB Verification',
      value: report.breakdown.verificationPoints,
      max: 30,
    },
    {
      label: isFr ? 'Taux de libération' : 'Release Completion',
      value: report.breakdown.completionPoints,
      max: 30,
    },
    {
      label: isFr ? 'Conformité SLA & Litiges' : 'SLA & Dispute Record',
      value: report.breakdown.slaAndDisputePoints,
      max: 20,
    },
    {
      label: isFr ? 'Intégrité SHA-256 & Ledger' : 'SHA-256 & Ledger Integrity',
      value: report.breakdown.integrityPoints,
      max: 10,
    },
    {
      label: isFr ? 'Volume consolidé (EUR)' : 'Consolidated Volume (EUR)',
      value: report.breakdown.volumePoints,
      max: 10,
    },
  ];

  const actionableFlags = report.riskFlags.filter(
    (flag) => flag !== 'NO_SETTLED_HISTORY' || report.metrics.totalContracts === 0
  );

  return (
    <div className="space-y-3.5 text-xs text-ink">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-semibold text-ink">{report.sellerName}</p>
          <p className="mt-0.5 text-ink-muted">
            {isFr ? kycMeta.fr : kycMeta.en}
            {report.verification.registrationNumber
              ? ` · ${report.verification.registrationNumber}`
              : ''}
            {report.verification.jurisdiction
              ? ` (${report.verification.jurisdiction})`
              : ''}
          </p>
        </div>
        <div className="text-right">
          <p className="text-base font-bold tracking-tight text-ink tabular-nums">
            {report.score}
            <span className="text-xs font-medium text-ink-muted">/100</span>
          </p>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${tierStyle.badgeClass}`}
          >
            {isFr ? tierStyle.labelFr : tierStyle.labelEn}
          </span>
        </div>
      </div>

      {/* Verification checks */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border-hairline bg-canvas px-2.5 py-2 text-xs text-ink-muted">
        <span className="inline-flex items-center gap-1">
          <Building2 className="h-3.5 w-3.5 text-trust" />
          <span>{isFr ? kycMeta.fr : kycMeta.en}</span>
        </span>
        <span className="text-border-strong">·</span>
        <span className="inline-flex items-center gap-1">
          <CheckCircle2
            className={`h-3.5 w-3.5 ${
              report.verification.taxIdVerified ? 'text-released' : 'text-ink-subtle'
            }`}
          />
          <span>{isFr ? 'Fiscalité' : 'Tax ID'}</span>
        </span>
        <span className="text-border-strong">·</span>
        <span className="inline-flex items-center gap-1">
          <Lock
            className={`h-3.5 w-3.5 ${
              report.verification.bankOrMomoVerified
                ? 'text-released'
                : 'text-ink-subtle'
            }`}
          />
          <span>{isFr ? 'Rail Payout vérifié' : 'Verified Payout Rail'}</span>
        </span>
      </div>

      {/* 5-pillar breakdown */}
      <div className="space-y-2">
        {pillars.map((pillar) => {
          const pct = Math.round((pillar.value / pillar.max) * 100);
          return (
            <div key={pillar.label} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-ink-muted">{pillar.label}</span>
                <span className="font-semibold text-ink tabular-nums">
                  {pillar.value}/{pillar.max}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={pillar.label}
                aria-valuenow={pillar.value}
                aria-valuemin={0}
                aria-valuemax={pillar.max}
                className="h-1.5 w-full overflow-hidden rounded-full bg-border-hairline"
              >
                <div
                  className={`h-full rounded-full transition-all duration-150 motion-reduce:transition-none ${tierStyle.barClass}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Summary metrics */}
      <div className="grid grid-cols-3 gap-2 border-t border-border-hairline pt-2.5 text-xs">
        <div>
          <p className="text-ink-subtle">{isFr ? 'Contrats' : 'Contracts'}</p>
          <p className="font-semibold text-ink tabular-nums">
            {report.metrics.totalContracts}
          </p>
        </div>
        <div>
          <p className="text-ink-subtle">{isFr ? 'Réussite' : 'Completion'}</p>
          <p className="font-semibold text-ink tabular-nums">{completionPct}%</p>
        </div>
        <div>
          <p className="text-ink-subtle">{isFr ? 'Volume' : 'Volume'}</p>
          <p className="font-semibold text-ink tabular-nums">
            {formatMoney(volumeEur, 'EUR')}
          </p>
        </div>
      </div>

      {/* Risk flags */}
      {actionableFlags.length > 0 && (
        <div className="space-y-1 border-t border-border-hairline pt-2.5">
          {actionableFlags.map((flag) => {
            const meta = RISK_FLAG_COPY[flag];
            const colorClass =
              meta.severity === 'critical'
                ? 'border-dispute/30 bg-dispute-soft text-dispute'
                : meta.severity === 'warn'
                  ? 'border-held/40 bg-held-soft text-amber-800'
                  : 'border-border-hairline bg-canvas text-ink-muted';
            return (
              <div
                key={flag}
                className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium ${colorClass}`}
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{isFr ? meta.fr : meta.en}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function SellerTrustBadge({
  lang,
  report,
  variant = 'compact',
  interactive = false,
}: SellerTrustBadgeProps) {
  const isFr = lang === 'fr';
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const tierStyle = TIER_STYLES[report.tier];
  const kycMeta = KYC_LABELS[report.verification.kycLevel];

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    function handlePointerDown(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handlePointerDown);
    };
  }, [open]);

  if (variant === 'card') {
    return (
      <section
        aria-label={
          isFr
            ? `Score de confiance vendeur ${report.score} sur 100`
            : `Seller trust score ${report.score} out of 100`
        }
        className="rounded-xl border border-border-hairline bg-surface p-4"
      >
        <TrustBreakdownBody lang={lang} report={report} />
      </section>
    );
  }

  const ariaSummary = isFr
    ? `${kycMeta.fr} · Score de confiance ${report.score} sur 100 (${tierStyle.labelFr})`
    : `${kycMeta.en} · Trust Score ${report.score} out of 100 (${tierStyle.labelEn})`;

  if (!interactive) {
    return (
      <span
        aria-label={ariaSummary}
        title={ariaSummary}
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold tabular-nums ${tierStyle.badgeClass}`}
      >
        <TierIcon tier={report.tier} />
        <span>{kycMeta.short}</span>
        <span className="opacity-60">·</span>
        <span>{report.score}/100</span>
      </span>
    );
  }

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={ariaSummary}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold tabular-nums transition-colors duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust focus-visible:ring-offset-2 ${tierStyle.badgeClass}`}
      >
        <TierIcon tier={report.tier} />
        <span>{isFr ? kycMeta.fr : kycMeta.en}</span>
        <span className="opacity-60">·</span>
        <span>{report.score}/100</span>
        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform duration-150 motion-reduce:transition-none ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={
            isFr
              ? 'Détail du score de confiance vendeur'
              : 'Seller trust score breakdown'
          }
          className="absolute left-0 z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border-strong bg-surface p-4 shadow-lg sm:w-96"
        >
          <div className="mb-2 flex items-center justify-between border-b border-border-hairline pb-2">
            <span className="text-xs font-semibold tracking-wide text-ink-subtle uppercase">
              {isFr ? 'Score de confiance & KYC/KYB' : 'Trust Score & KYC/KYB'}
            </span>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
              aria-label={isFr ? 'Fermer le détail' : 'Close breakdown'}
              className="rounded-md p-1 text-ink-muted transition-colors duration-150 hover:bg-canvas hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-trust motion-reduce:transition-none"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <TrustBreakdownBody lang={lang} report={report} />
        </div>
      )}
    </div>
  );
}
