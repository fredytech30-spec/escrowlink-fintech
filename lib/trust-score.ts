import { verifyAuditChain } from './crypto.ts';
import { convertMinorBetweenCurrencies } from './fx-engine.ts';
import {
  computeTrialBalance,
  getTransactionLedgerEntries,
  resolveTransactionAmountsMinor,
} from './ledger.ts';
import type { Currency, EscrowTransaction } from './types';

export type KycKybLevel =
  | 'UNVERIFIED'
  | 'KYC_BASIC'
  | 'KYB_VERIFIED'
  | 'ENTERPRISE_ESCROW';

export type TrustTier = 'PLATINUM' | 'VERIFIED' | 'STANDARD' | 'WATCHLIST';

export type TrustRiskFlag =
  | 'UNVERIFIED_IDENTITY'
  | 'ACTIVE_DISPUTE'
  | 'SLA_AUTO_REFUND_HISTORY'
  | 'PIN_LOCKOUT_INCIDENT'
  | 'AUDIT_CHAIN_OR_LEDGER_ANOMALY'
  | 'NO_SETTLED_HISTORY';

export type SellerVerificationProfile = {
  sellerKey: string;
  displayName: string;
  kycLevel: KycKybLevel;
  registrationNumber?: string;
  taxIdVerified: boolean;
  bankOrMomoVerified: boolean;
  jurisdiction?: string;
  verifiedSince?: string;
};

export type TrustPillarBreakdown = {
  /** Max 30 points: KYC/KYB tier + tax + payout rail verification. */
  verificationPoints: number;
  /** Max 30 points: Release ratio across settled & active milestones/contracts. */
  completionPoints: number;
  /** Max 20 points: Clean SLA dispatch record, zero disputes, zero PIN lockouts. */
  slaAndDisputePoints: number;
  /** Max 10 points: SHA-256 audit chain integrity + Double-Entry Δ=0 proof. */
  integrityPoints: number;
  /** Max 10 points: Consolidated EUR minor-unit volume & contract track record. */
  volumePoints: number;
};

export type SellerTrustMetrics = {
  totalContracts: number;
  releasedContracts: number;
  activeContracts: number;
  disputedContracts: number;
  refundedContracts: number;
  slaExpiredCount: number;
  pinLockoutCount: number;
  /** Integer basis points 0..10000 (10000 = 100.00%). */
  completionRateBps: number;
  /** Total non-refunded escrow volume converted to EUR cents via BEAC/triangulated mid-rate. */
  consolidatedVolumeEurMinor: number;
  auditChainsVerified: boolean;
  ledgerBalanced: boolean;
};

export type SellerTrustReport = {
  sellerName: string;
  sellerKey: string;
  /** Composite Trust Score clamped to integer 0..100. */
  score: number;
  tier: TrustTier;
  verification: SellerVerificationProfile;
  breakdown: TrustPillarBreakdown;
  metrics: SellerTrustMetrics;
  riskFlags: TrustRiskFlag[];
};

export function normalizeSellerName(sellerName: string): string {
  return sellerName.trim().toLowerCase().replace(/\s+/g, ' ');
}

const KNOWN_SELLER_PROFILES: Record<
  string,
  Omit<SellerVerificationProfile, 'sellerKey'>
> = {
  'douala tech vault sarl': {
    displayName: 'Douala Tech Vault SARL',
    kycLevel: 'KYB_VERIFIED',
    registrationNumber: 'RC/DLA/2023/B/1842',
    taxIdVerified: true,
    bankOrMomoVerified: true,
    jurisdiction: 'CM',
    verifiedSince: '2025-04-12T00:00:00.000Z',
  },
  'amina kouyaté (product designer)': {
    displayName: 'Amina Kouyaté (Product Designer)',
    kycLevel: 'KYC_BASIC',
    registrationNumber: 'SIRET-914-882-019',
    taxIdVerified: true,
    bankOrMomoVerified: true,
    jurisdiction: 'FR',
    verifiedSince: '2025-09-01T00:00:00.000Z',
  },
  'shenzhen voltgrid export ltd.': {
    displayName: 'Shenzhen VoltGrid Export Ltd.',
    kycLevel: 'ENTERPRISE_ESCROW',
    registrationNumber: 'HK-CR-3184920',
    taxIdVerified: true,
    bankOrMomoVerified: true,
    jurisdiction: 'HK',
    verifiedSince: '2024-11-18T00:00:00.000Z',
  },
};

export function resolveSellerVerificationProfile(
  sellerName: string,
  override?: Partial<SellerVerificationProfile>
): SellerVerificationProfile {
  const cleanName = sellerName.trim() || 'Unknown Seller';
  const sellerKey = normalizeSellerName(cleanName);
  const seeded = KNOWN_SELLER_PROFILES[sellerKey];

  const base: SellerVerificationProfile = seeded
    ? { sellerKey, ...seeded }
    : {
        sellerKey,
        displayName: cleanName,
        kycLevel: 'UNVERIFIED',
        taxIdVerified: false,
        bankOrMomoVerified: false,
      };

  if (!override) return base;

  return {
    ...base,
    ...override,
    sellerKey,
    displayName: override.displayName?.trim() || base.displayName,
  };
}

function scoreVerificationPillar(profile: SellerVerificationProfile): number {
  let pts = 4;
  switch (profile.kycLevel) {
    case 'ENTERPRISE_ESCROW':
      pts = 27;
      break;
    case 'KYB_VERIFIED':
      pts = 23;
      break;
    case 'KYC_BASIC':
      pts = 15;
      break;
    case 'UNVERIFIED':
      pts = 4;
      break;
  }

  if (profile.taxIdVerified) pts += 1;
  if (profile.bankOrMomoVerified) pts += 2;
  return Math.min(30, pts);
}

function scoreVolumePillar(
  totalContracts: number,
  activeOrReleasedCount: number,
  consolidatedVolumeEurMinor: number
): number {
  if (totalContracts === 0 || activeOrReleasedCount === 0) return 0;

  // Thresholds in EUR cents: 500 EUR = 50_000, 2_000 EUR = 200_000, 10_000 EUR = 1_000_000
  let pts = 2;
  if (consolidatedVolumeEurMinor >= 50_000) pts += 2;
  if (consolidatedVolumeEurMinor >= 200_000) pts += 2;
  if (consolidatedVolumeEurMinor >= 1_000_000) pts += 2;
  if (activeOrReleasedCount >= 2) pts += 1;
  if (activeOrReleasedCount >= 5) pts += 1;
  return Math.min(10, pts);
}

function toEurMinorSafe(amountMinor: number, currency: Currency): number {
  if (amountMinor <= 0) return 0;
  if (currency === 'EUR') return amountMinor;
  return convertMinorBetweenCurrencies(amountMinor, currency, 'EUR', 0);
}

export function computeSellerTrustScore(
  sellerName: string,
  transactions: EscrowTransaction[],
  options?: {
    verificationOverride?: Partial<SellerVerificationProfile>;
  }
): SellerTrustReport {
  const verification = resolveSellerVerificationProfile(
    sellerName,
    options?.verificationOverride
  );
  const sellerKey = verification.sellerKey;

  const sellerTxs = transactions.filter(
    (tx) => normalizeSellerName(tx.sellerName) === sellerKey
  );

  let releasedContracts = 0;
  let activeContracts = 0;
  let disputedContracts = 0;
  let refundedContracts = 0;
  let slaExpiredCount = 0;
  let pinLockoutCount = 0;
  let consolidatedVolumeEurMinor = 0;

  let auditChainsVerified = true;
  let ledgerBalanced = true;

  // Weight in hundredths (100 per full contract) for zero-float milestone precision
  let settledNumerator = 0;
  let settledDenominator = 0;

  for (const tx of sellerTxs) {
    const chainCheck = verifyAuditChain(tx.id, tx.events);
    if (!chainCheck.valid) {
      auditChainsVerified = false;
    }

    try {
      const entries = getTransactionLedgerEntries(tx);
      const tb = computeTrialBalance(entries, tx.currency);
      if (!tb.isBalanced || tb.deltaMinor !== 0) {
        ledgerBalanced = false;
      }
    } catch {
      ledgerBalanced = false;
    }

    if (tx.expiredAutoRefundedAt) {
      slaExpiredCount += 1;
    }

    const hasMilestonePinLock =
      Array.isArray(tx.milestones) && tx.milestones.some((m) => m.pinLocked);
    if (tx.pinLocked || hasMilestonePinLock) {
      pinLockoutCount += 1;
    }

    const { grossMinor } = resolveTransactionAmountsMinor(tx);

    if (tx.status === 'RELEASED') {
      releasedContracts += 1;
      settledNumerator += 100;
      settledDenominator += 100;
      consolidatedVolumeEurMinor += toEurMinorSafe(grossMinor, tx.currency);
    } else if (tx.status === 'PARTIALLY_RELEASED') {
      activeContracts += 1;
      if (Array.isArray(tx.milestones) && tx.milestones.length > 0) {
        const releasedPct = tx.milestones
          .filter((m) => m.status === 'RELEASED')
          .reduce((acc, m) => acc + m.percentage, 0);
        settledNumerator += releasedPct;
        settledDenominator += 100;
      }
      consolidatedVolumeEurMinor += toEurMinorSafe(grossMinor, tx.currency);
    } else if (tx.status === 'DISPUTED') {
      disputedContracts += 1;
      settledDenominator += 100;
      consolidatedVolumeEurMinor += toEurMinorSafe(grossMinor, tx.currency);
    } else if (tx.status === 'REFUNDED') {
      refundedContracts += 1;
      settledDenominator += 100;
    } else if (tx.status === 'FUNDED' || tx.status === 'SHIPPED') {
      activeContracts += 1;
      consolidatedVolumeEurMinor += toEurMinorSafe(grossMinor, tx.currency);
    }
  }

  const totalContracts = sellerTxs.length;

  const completionRateBps =
    settledDenominator > 0
      ? Math.min(
          10_000,
          Math.round((settledNumerator * 10_000) / settledDenominator)
        )
      : activeContracts > 0
        ? 10_000
        : 0;

  // 1. Verification pillar (0..30)
  const verificationPoints = scoreVerificationPillar(verification);

  // 2. Completion pillar (0..30)
  let completionPoints = 14; // Neutral baseline when seller has no settled/disputed history
  if (settledDenominator > 0) {
    // 0..30 scaled from completionRateBps, plus small confidence bonus when cleanly released
    completionPoints = Math.round((completionRateBps * 28) / 10_000);
    if (releasedContracts >= 1 && disputedContracts === 0 && refundedContracts === 0) {
      completionPoints = Math.min(30, completionPoints + 2);
    }
  } else if (activeContracts > 0) {
    completionPoints = 18;
  }

  // 3. SLA & Dispute compliance pillar (0..20)
  const penalties =
    disputedContracts * 8 +
    refundedContracts * 6 +
    slaExpiredCount * 6 +
    pinLockoutCount * 4;
  const slaAndDisputePoints = Math.max(0, 20 - penalties);

  // 4. Cryptographic & Ledger integrity pillar (0..10)
  const integrityOk = auditChainsVerified && ledgerBalanced;
  const integrityPoints = !integrityOk ? 0 : totalContracts > 0 ? 10 : 8;

  // 5. Volume & Track record pillar (0..10)
  const volumePoints = scoreVolumePillar(
    totalContracts,
    releasedContracts + activeContracts + disputedContracts,
    consolidatedVolumeEurMinor
  );

  const rawScore =
    verificationPoints +
    completionPoints +
    slaAndDisputePoints +
    integrityPoints +
    volumePoints;

  // Hard security cap: any cryptographic audit or double-entry ledger anomaly caps score at 35 (WATCHLIST)
  const score = Math.max(
    0,
    Math.min(100, integrityOk ? rawScore : Math.min(rawScore, 35))
  );

  const riskFlags: TrustRiskFlag[] = [];
  if (verification.kycLevel === 'UNVERIFIED') {
    riskFlags.push('UNVERIFIED_IDENTITY');
  }
  if (disputedContracts > 0) {
    riskFlags.push('ACTIVE_DISPUTE');
  }
  if (slaExpiredCount > 0) {
    riskFlags.push('SLA_AUTO_REFUND_HISTORY');
  }
  if (pinLockoutCount > 0) {
    riskFlags.push('PIN_LOCKOUT_INCIDENT');
  }
  if (!integrityOk) {
    riskFlags.push('AUDIT_CHAIN_OR_LEDGER_ANOMALY');
  }
  if (releasedContracts === 0) {
    riskFlags.push('NO_SETTLED_HISTORY');
  }

  let tier: TrustTier;
  if (!integrityOk || score < 45) {
    tier = 'WATCHLIST';
  } else if (score >= 85 && verification.kycLevel !== 'UNVERIFIED') {
    tier = 'PLATINUM';
  } else if (score >= 68) {
    tier = 'VERIFIED';
  } else {
    tier = 'STANDARD';
  }

  return {
    sellerName: verification.displayName,
    sellerKey,
    score,
    tier,
    verification,
    breakdown: {
      verificationPoints,
      completionPoints,
      slaAndDisputePoints,
      integrityPoints,
      volumePoints,
    },
    metrics: {
      totalContracts,
      releasedContracts,
      activeContracts,
      disputedContracts,
      refundedContracts,
      slaExpiredCount,
      pinLockoutCount,
      completionRateBps,
      consolidatedVolumeEurMinor,
      auditChainsVerified,
      ledgerBalanced,
    },
    riskFlags,
  };
}

export function computeAllSellerTrustScores(
  transactions: EscrowTransaction[]
): Map<string, SellerTrustReport> {
  const reports = new Map<string, SellerTrustReport>();
  const seenKeys = new Set<string>();

  for (const tx of transactions) {
    const key = normalizeSellerName(tx.sellerName);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    reports.set(key, computeSellerTrustScore(tx.sellerName, transactions));
  }

  return reports;
}
