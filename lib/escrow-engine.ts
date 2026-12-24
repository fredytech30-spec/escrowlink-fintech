import {
  GENESIS_PREV_HASH,
  createChainedAuditEvent,
  isValidSha256Prefixed,
  sha256Hex,
} from './crypto.ts';
import { MAX_PIN_ATTEMPTS, constantTimePinEqual } from './idempotency.ts';
import {
  DEFAULT_FEE_BPS,
  LedgerInvariantError,
  allocateMilestoneAmountsMinor,
  computeFeeSplitMinor,
  computeTrialBalance,
  formatMinorMoney,
  fromMinorUnits,
  getTransactionLedgerEntries,
  postFundingEntry,
  postRefundEntry,
  postReleaseEntry,
  postSplitSettlementEntry,
  resolveTransactionAmountsMinor,
  toMinorUnits,
  verifyJournalEntry,
} from './ledger.ts';
import type {
  AuditEvent,
  Currency,
  DisputeCase,
  DisputeEvidence,
  DisputeEvidenceType,
  DisputeMessage,
  DisputeParty,
  DisputeResolutionType,
  EscrowMilestone,
  EscrowMilestoneInput,
  EscrowMode,
  EscrowStatus,
  EscrowTransaction,
  JournalEntry,
  PaymentRail,
  PinGuardErrorCode,
  SplitSettlementBreakdown,
  WalletSummary,
} from './types';

export const ESCROW_FEE_RATE = DEFAULT_FEE_BPS / 10_000;
export const MIN_MILESTONES = 2;
export const MAX_MILESTONES = 10;
export const DEFAULT_SLA_HOURS = 72;
export const MAX_SLA_HOURS = 720;

export function normalizeSlaHours(rawSlaHours?: number): number {
  if (
    typeof rawSlaHours === 'number' &&
    Number.isFinite(rawSlaHours) &&
    rawSlaHours > 0
  ) {
    return Math.min(MAX_SLA_HOURS, Math.round(rawSlaHours * 100) / 100);
  }
  return DEFAULT_SLA_HOURS;
}

export function computeSlaExpiresAt(
  startedAtIso: string,
  slaHours: number = DEFAULT_SLA_HOURS
): string {
  const startMs = Date.parse(startedAtIso);
  const safeStartMs = Number.isFinite(startMs) ? startMs : Date.now();
  const safeHours = normalizeSlaHours(slaHours);
  return new Date(safeStartMs + safeHours * 60 * 60 * 1000).toISOString();
}

function resolveTransitionTimestamp(rawTimestamp?: string): string {
  if (typeof rawTimestamp === 'string' && rawTimestamp.trim()) {
    const ms = Date.parse(rawTimestamp);
    if (Number.isFinite(ms)) {
      return new Date(ms).toISOString();
    }
  }
  return new Date().toISOString();
}

export const DEFAULT_MILESTONE_PRESET: readonly EscrowMilestoneInput[] = [
  { title: 'Acompte & Démarrage', percentage: 30 },
  { title: 'Livraison Intermédiaire', percentage: 40 },
  { title: 'Recette Finale', percentage: 30 },
];

export type EscrowAction =
  | 'FUND'
  | 'SHIP'
  | 'RELEASE'
  | 'DISPUTE'
  | 'REFUND'
  | 'RESOLVE_SELLER'
  | 'SPLIT_SETTLEMENT';

export type CreateEscrowInput = {
  title: string;
  category: string;
  buyerName: string;
  sellerName: string;
  amount: number;
  currency: Currency;
  paymentRail: PaymentRail;
  escrowMode?: EscrowMode;
  milestones?: EscrowMilestoneInput[];
  slaHours?: number;
};

export type TransitionPayload = {
  pin?: string;
  reason?: string;
  actorName?: string;
  milestoneId?: string;
  timestamp?: string;
  auditAction?: 'BUYER_REFUNDED' | 'SLA_EXPIRED_AUTO_REFUND';
  /** Integer seller share percentage (0..100) for arbiter SPLIT_SETTLEMENT. */
  sellerSharePct?: number;
};

export type TransitionCode =
  | PinGuardErrorCode
  | 'ALREADY_IN_STATE'
  | 'INVALID_TRANSITION'
  | 'DISPUTE_REASON_REQUIRED'
  | 'MILESTONE_NOT_FOUND'
  | 'INVALID_SPLIT_PERCENTAGE'
  | 'DISPUTE_NOT_OPEN'
  | 'DISPUTE_INPUT_INVALID';

export type TransitionResult = {
  ok: boolean;
  error?: string;
  code?: TransitionCode;
  remainingAttempts?: number;
  milestoneId?: string;
  transaction: EscrowTransaction;
};

export type MilestoneProgressSummary = {
  isMilestone: boolean;
  totalCount: number;
  releasedCount: number;
  shippedCount: number;
  refundedCount: number;
  disputedCount: number;
  remainingCount: number;
  releasedGrossMinor: number;
  remainingGrossMinor: number;
  releasedNetMinor: number;
  remainingNetMinor: number;
  releasedFeeMinor: number;
  remainingFeeMinor: number;
  completionPercentage: number;
};

/**
 * Derives a deterministic 32-bit unsigned integer from a SHA-256 digest
 * for reproducible contract IDs, references, and 6-digit delivery PINs.
 */
function sha256Uint32(seed: string): number {
  return parseInt(sha256Hex(seed).slice(0, 8), 16) >>> 0;
}

function buildDeterministicPin(seed: string): string {
  const raw = sha256Uint32(`pin:${seed}`) % 900000;
  return String(raw + 100000);
}

function buildUniqueMilestonePin(seed: string, usedPins: Set<string>): string {
  let salt = 0;
  while (true) {
    const candidate = buildDeterministicPin(
      salt === 0 ? seed : `${seed}:salt:${salt}`
    );
    if (!usedPins.has(candidate)) {
      usedPins.add(candidate);
      return candidate;
    }
    salt += 1;
  }
}

export function validateMilestoneInputs(
  milestones: readonly EscrowMilestoneInput[]
):
  | { ok: true; normalized: EscrowMilestoneInput[] }
  | { ok: false; error: string } {
  if (!Array.isArray(milestones) || milestones.length < MIN_MILESTONES) {
    return {
      ok: false,
      error: `Multi-milestone escrow requires at least ${MIN_MILESTONES} milestones.`,
    };
  }
  if (milestones.length > MAX_MILESTONES) {
    return {
      ok: false,
      error: `Multi-milestone escrow supports at most ${MAX_MILESTONES} milestones.`,
    };
  }

  const normalized: EscrowMilestoneInput[] = [];
  let sum = 0;

  for (let i = 0; i < milestones.length; i += 1) {
    const item = milestones[i];
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    if (title.length < 2) {
      return {
        ok: false,
        error: `Milestone #${i + 1} title must be at least 2 characters.`,
      };
    }

    const percentage = Number(item?.percentage);
    if (!Number.isSafeInteger(percentage) || percentage < 1 || percentage > 100) {
      return {
        ok: false,
        error: `Milestone #${i + 1} (${title}) percentage must be an integer between 1 and 100.`,
      };
    }

    normalized.push({ title, percentage });
    sum += percentage;
  }

  if (sum !== 100) {
    return {
      ok: false,
      error: `Milestone percentages must sum to 100% (currently ${sum}%).`,
    };
  }

  return { ok: true, normalized };
}

export function isMilestoneEscrow(
  tx: Pick<EscrowTransaction, 'escrowMode' | 'milestones'>
): boolean {
  return Boolean(Array.isArray(tx.milestones) && tx.milestones.length > 0);
}

export function getActiveMilestone(
  tx: Pick<EscrowTransaction, 'escrowMode' | 'milestones'>
): EscrowMilestone | null {
  if (!isMilestoneEscrow(tx) || !tx.milestones) return null;
  return (
    tx.milestones.find((m) => m.status === 'SHIPPED') ??
    tx.milestones.find((m) => m.status === 'DISPUTED') ??
    tx.milestones.find((m) => m.status === 'FUNDED') ??
    tx.milestones.find((m) => m.status === 'PENDING') ??
    null
  );
}

export function getRemainingVaultMinor(tx: EscrowTransaction): number {
  if (tx.status === 'CREATED' || tx.status === 'RELEASED' || tx.status === 'REFUNDED') {
    return 0;
  }
  const entries = getTransactionLedgerEntries(tx);
  const tb = computeTrialBalance(entries, tx.currency);
  return tb.accounts.ESCROW_VAULT.normalBalanceMinor;
}

export function getMilestoneProgress(
  tx: EscrowTransaction
): MilestoneProgressSummary {
  if (!isMilestoneEscrow(tx) || !tx.milestones) {
    const { grossMinor, feeMinor, netMinor } = resolveTransactionAmountsMinor(tx);
    const isReleased = tx.status === 'RELEASED';
    const isClosed = isReleased || tx.status === 'REFUNDED';
    return {
      isMilestone: false,
      totalCount: 1,
      releasedCount: isReleased ? 1 : 0,
      shippedCount: tx.status === 'SHIPPED' ? 1 : 0,
      refundedCount: tx.status === 'REFUNDED' ? 1 : 0,
      disputedCount: tx.status === 'DISPUTED' ? 1 : 0,
      remainingCount: isClosed ? 0 : 1,
      releasedGrossMinor: isReleased ? grossMinor : 0,
      remainingGrossMinor: isClosed ? 0 : grossMinor,
      releasedNetMinor: isReleased ? netMinor : 0,
      remainingNetMinor: isClosed ? 0 : netMinor,
      releasedFeeMinor: isReleased ? feeMinor : 0,
      remainingFeeMinor: isClosed ? 0 : feeMinor,
      completionPercentage: isReleased ? 100 : 0,
    };
  }

  let releasedCount = 0;
  let shippedCount = 0;
  let refundedCount = 0;
  let disputedCount = 0;
  let remainingCount = 0;
  let releasedGrossMinor = 0;
  let remainingGrossMinor = 0;
  let releasedNetMinor = 0;
  let remainingNetMinor = 0;
  let releasedFeeMinor = 0;
  let remainingFeeMinor = 0;
  let completionPercentage = 0;

  for (const m of tx.milestones) {
    if (m.status === 'RELEASED') {
      releasedCount += 1;
      releasedGrossMinor += m.amountMinor;
      releasedNetMinor += m.netMinor;
      releasedFeeMinor += m.feeMinor;
      completionPercentage += m.percentage;
    } else if (m.status === 'REFUNDED') {
      refundedCount += 1;
    } else {
      remainingCount += 1;
      remainingGrossMinor += m.amountMinor;
      remainingNetMinor += m.netMinor;
      remainingFeeMinor += m.feeMinor;
      if (m.status === 'SHIPPED') shippedCount += 1;
      if (m.status === 'DISPUTED') disputedCount += 1;
    }
  }

  return {
    isMilestone: true,
    totalCount: tx.milestones.length,
    releasedCount,
    shippedCount,
    refundedCount,
    disputedCount,
    remainingCount,
    releasedGrossMinor,
    remainingGrossMinor,
    releasedNetMinor,
    remainingNetMinor,
    releasedFeeMinor,
    remainingFeeMinor,
    completionPercentage,
  };
}

type SeedEventInput = {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  detail: string;
};

function buildSeedAuditChain(
  transactionId: string,
  seeds: readonly SeedEventInput[]
): AuditEvent[] {
  const chain: AuditEvent[] = [];
  let prevHash = GENESIS_PREV_HASH;

  for (let i = 0; i < seeds.length; i += 1) {
    const seed = seeds[i];
    const chained = createChainedAuditEvent({
      transactionId,
      eventId: seed.id,
      seq: i + 1,
      timestamp: seed.timestamp,
      actor: seed.actor,
      action: seed.action,
      detail: seed.detail,
      prevHash,
    });
    chain.push(chained);
    prevHash = chained.eventHash;
  }

  return chain;
}

export function formatMoney(amount: number, currency: Currency): string {
  if (!Number.isFinite(amount)) {
    return formatMinorMoney(0, currency);
  }
  const isNegative = amount < 0;
  const absMinor = toMinorUnits(Math.abs(amount), currency);
  return formatMinorMoney(isNegative ? -absMinor : absMinor, currency);
}

let sequenceCounter = 1004;

export function createEscrowTransaction(
  input: CreateEscrowInput
): EscrowTransaction {
  sequenceCounter += 1;
  const grossMinor = toMinorUnits(Math.max(0, input.amount), input.currency);
  const { feeMinor, netMinor } = computeFeeSplitMinor(
    grossMinor,
    DEFAULT_FEE_BPS
  );
  const normalizedAmount = fromMinorUnits(grossMinor, input.currency);
  const feeAmount = fromMinorUnits(feeMinor, input.currency);
  const netSellerAmount = fromMinorUnits(netMinor, input.currency);

  const nowIso = new Date().toISOString();
  const seed = `${input.title}|${input.buyerName}|${input.sellerName}|${normalizedAmount}|${input.currency}|${sequenceCounter}`;
  const refNum = String((sha256Uint32(`ref:${seed}`) % 9000) + 1000);
  const reference = `ESC-2026-${refNum}`;
  const id = `esc_${sha256Hex(`id:${seed}`).slice(0, 12)}`;

  const wantsMilestone =
    input.escrowMode === 'MILESTONE' ||
    (Array.isArray(input.milestones) && input.milestones.length > 0);

  let milestones: EscrowMilestone[] | undefined;
  if (wantsMilestone) {
    const validation = validateMilestoneInputs(input.milestones ?? []);
    if (!validation.ok) {
      throw new LedgerInvariantError(validation.error);
    }
    const allocations = allocateMilestoneAmountsMinor(
      grossMinor,
      validation.normalized.map((m) => m.percentage),
      DEFAULT_FEE_BPS
    );
    const usedPins = new Set<string>();
    milestones = validation.normalized.map((m, idx) => {
      const alloc = allocations[idx];
      return {
        id: `ms_${id}_${idx + 1}`,
        index: idx + 1,
        title: m.title,
        percentage: m.percentage,
        amountMinor: alloc.grossMinor,
        feeMinor: alloc.feeMinor,
        netMinor: alloc.netMinor,
        amount: fromMinorUnits(alloc.grossMinor, input.currency),
        feeAmount: fromMinorUnits(alloc.feeMinor, input.currency),
        netSellerAmount: fromMinorUnits(alloc.netMinor, input.currency),
        status: 'PENDING',
        deliveryPin: buildUniqueMilestonePin(
          `${seed}:milestone:${idx + 1}`,
          usedPins
        ),
        pinAttempts: 0,
        pinLocked: false,
      };
    });
  }

  const deliveryPin = milestones
    ? milestones[0].deliveryPin
    : buildDeterministicPin(seed);

  const stageSummary = milestones
    ? ` Staged across ${milestones.length} milestones (${milestones
        .map((m) => `${m.percentage}%`)
        .join('/')}).`
    : '';

  const initialEvent = createChainedAuditEvent({
    transactionId: id,
    eventId: `evt_${id}_1`,
    seq: 1,
    timestamp: nowIso,
    actor: input.sellerName.trim() || 'Seller',
    action: 'ESCROW_CREATED',
    detail: `Escrow contract ${reference} initialized for ${formatMinorMoney(
      grossMinor,
      input.currency
    )} (2.5% fee: ${formatMinorMoney(feeMinor, input.currency)}).${stageSummary}`,
    prevHash: GENESIS_PREV_HASH,
  });

  return {
    id,
    reference,
    title: input.title.trim(),
    category: input.category.trim(),
    buyerName: input.buyerName.trim(),
    sellerName: input.sellerName.trim(),
    amount: normalizedAmount,
    feeAmount,
    netSellerAmount,
    currency: input.currency,
    paymentRail: input.paymentRail,
    status: 'CREATED',
    escrowMode: milestones ? 'MILESTONE' : 'SINGLE',
    ...(milestones ? { milestones } : {}),
    deliveryPin,
    pinAttempts: 0,
    pinLocked: false,
    createdAt: nowIso,
    slaHours: normalizeSlaHours(input.slaHours),
    events: [initialEvent],
    ledgerEntries: [],
  };
}

const VALID_TRANSITIONS: Record<EscrowAction, EscrowStatus[]> = {
  FUND: ['CREATED'],
  SHIP: ['FUNDED', 'PARTIALLY_RELEASED'],
  RELEASE: ['SHIPPED'],
  DISPUTE: ['FUNDED', 'SHIPPED', 'PARTIALLY_RELEASED'],
  REFUND: ['DISPUTED', 'FUNDED', 'PARTIALLY_RELEASED'],
  RESOLVE_SELLER: ['DISPUTED'],
  SPLIT_SETTLEMENT: ['DISPUTED'],
};

const TARGET_STATUS: Record<EscrowAction, EscrowStatus> = {
  FUND: 'FUNDED',
  SHIP: 'SHIPPED',
  RELEASE: 'RELEASED',
  DISPUTE: 'DISPUTED',
  REFUND: 'REFUNDED',
  RESOLVE_SELLER: 'RELEASED',
  SPLIT_SETTLEMENT: 'RELEASED',
};

const VALID_DISPUTE_PARTIES: ReadonlySet<string> = new Set([
  'buyer',
  'seller',
  'arbiter',
]);
const VALID_EVIDENCE_TYPES: ReadonlySet<string> = new Set([
  'document',
  'photo',
  'tracking',
  'chat_log',
  'inspection_report',
]);

export type SplitSettlementCalculation = {
  sellerSharePct: number;
  buyerSharePct: number;
  grossVaultMinor: number;
  sellerGrossMinor: number;
  feeMinor: number;
  sellerNetMinor: number;
  buyerRefundMinor: number;
};

/**
 * Computes exact minor-unit Arbiter split settlement allocations using BigInt arithmetic.
 * Platform fees are assessed proportionally on the seller's awarded gross share, ensuring
 * `sellerNetMinor + feeMinor + buyerRefundMinor === grossVaultMinor` with zero float drift.
 */
export function computeSplitSettlementAmountsMinor(
  grossVaultMinor: number,
  sellerSharePct: number,
  feeBps: number = DEFAULT_FEE_BPS
): SplitSettlementCalculation {
  if (!Number.isSafeInteger(grossVaultMinor) || grossVaultMinor <= 0) {
    throw new LedgerInvariantError(
      `Split settlement requires positive minor vault balance; received ${String(grossVaultMinor)}.`
    );
  }
  if (
    !Number.isSafeInteger(sellerSharePct) ||
    sellerSharePct < 0 ||
    sellerSharePct > 100
  ) {
    throw new LedgerInvariantError(
      `sellerSharePct must be an integer between 0 and 100; received ${String(sellerSharePct)}.`
    );
  }

  const grossBig = BigInt(grossVaultMinor);
  const pctBig = BigInt(sellerSharePct);
  const rawSellerGross = Number((grossBig * pctBig + BigInt(50)) / BigInt(100));
  const sellerGrossMinor = Math.max(0, Math.min(grossVaultMinor, rawSellerGross));
  const buyerRefundMinor = grossVaultMinor - sellerGrossMinor;

  const { feeMinor, netMinor: sellerNetMinor } = computeFeeSplitMinor(
    sellerGrossMinor,
    feeBps
  );

  return {
    sellerSharePct,
    buyerSharePct: 100 - sellerSharePct,
    grossVaultMinor,
    sellerGrossMinor,
    feeMinor,
    sellerNetMinor,
    buyerRefundMinor,
  };
}

/**
 * Produces a canonical `0x...` SHA-256 integrity digest over a dispute evidence submission.
 */
export function computeDisputeEvidenceHash(params: {
  transactionId: string;
  submittedBy: DisputeParty;
  type: DisputeEvidenceType;
  title: string;
  description: string;
  fileName?: string;
  fileSizeBytes?: number;
  contentDigest?: string;
  submittedAt: string;
}): string {
  const fields = [
    params.transactionId,
    params.submittedBy,
    params.type,
    params.title.trim(),
    params.description.trim(),
    params.fileName?.trim() ?? '',
    params.fileSizeBytes !== undefined ? String(params.fileSizeBytes) : '',
    params.contentDigest?.trim() ?? '',
    params.submittedAt,
  ];
  const canonical = fields
    .map((value, idx) => `${idx}:${value.length}:${value}`)
    .join('|');
  return `0x${sha256Hex(`evidence:${canonical}`)}`;
}

/**
 * Verifies that a stored DisputeEvidence record carries an authentic SHA-256 digest.
 */
export function verifyDisputeEvidenceHash(
  transactionId: string,
  evidence: DisputeEvidence
): boolean {
  if (!isValidSha256Prefixed(evidence.sha256Hash)) return false;
  const expected = computeDisputeEvidenceHash({
    transactionId,
    submittedBy: evidence.submittedBy,
    type: evidence.type,
    title: evidence.title,
    description: evidence.description,
    fileName: evidence.fileName,
    fileSizeBytes: evidence.fileSizeBytes,
    contentDigest: evidence.contentDigest,
    submittedAt: evidence.submittedAt,
  });
  return evidence.sha256Hash.toLowerCase() === expected.toLowerCase();
}

function ensureDisputeCase(
  tx: EscrowTransaction,
  fallback: {
    openedBy?: DisputeParty;
    openedByName?: string;
    openedAt: string;
    reason?: string;
    milestoneId?: string;
  }
): DisputeCase {
  if (tx.dispute) {
    return tx.dispute;
  }
  const openEvent = tx.events.find((ev) => ev.action === 'DISPUTE_OPENED');
  const reason =
    fallback.reason?.trim() ||
    tx.disputeReason?.trim() ||
    'Disputed contract escalated to EscrowLink Arbiter';
  return {
    id: `dsp_${tx.id}_${tx.events.length + 1}`,
    openedBy: fallback.openedBy ?? 'buyer',
    openedByName:
      fallback.openedByName?.trim() || openEvent?.actor || tx.buyerName,
    openedAt: openEvent?.timestamp || fallback.openedAt,
    reason,
    ...(fallback.milestoneId ? { milestoneId: fallback.milestoneId } : {}),
    evidence: [],
    messages: [],
  };
}

function appendVerifiedLedgerEntry(
  tx: EscrowTransaction,
  priorEntries: JournalEntry[],
  newEntry: JournalEntry | null
): JournalEntry[] {
  let nextEntries = priorEntries;
  if (newEntry) {
    const check = verifyJournalEntry(newEntry);
    if (!check.ok) {
      throw new LedgerInvariantError(
        check.error ?? `Unbalanced journal entry generated for ${tx.reference}.`
      );
    }
    nextEntries = [...priorEntries, newEntry];
  }

  const tb = computeTrialBalance(nextEntries, tx.currency);
  if (!tb.isBalanced || tb.deltaMinor !== 0) {
    throw new LedgerInvariantError(
      `Trial balance invariant violated on ${tx.reference}: Δ=${tb.deltaMinor}.`
    );
  }
  return nextEntries;
}

function buildSplitSettlementEntryAndBreakdown(params: {
  tx: EscrowTransaction;
  entryContext: {
    id: string;
    transactionId: string;
    reference: string;
    currency: Currency;
    timestamp: string;
  };
  grossVaultMinor: number;
  sellerSharePct: number;
  settledBy: string;
  rationale?: string;
  milestoneId?: string;
}): {
  entry: JournalEntry;
  breakdown: SplitSettlementBreakdown;
  resolutionType: DisputeResolutionType;
  auditDetail: string;
} {
  const calc = computeSplitSettlementAmountsMinor(
    params.grossVaultMinor,
    params.sellerSharePct
  );
  const breakdown: SplitSettlementBreakdown = {
    ...calc,
    currency: params.tx.currency,
    ...(params.rationale ? { rationale: params.rationale } : {}),
    settledBy: params.settledBy,
    settledAt: params.entryContext.timestamp,
    ...(params.milestoneId ? { milestoneId: params.milestoneId } : {}),
  };

  let entry: JournalEntry;
  let resolutionType: DisputeResolutionType;

  if (calc.sellerSharePct === 0) {
    resolutionType = 'BUYER_REFUND';
    entry = postRefundEntry(
      params.entryContext,
      calc.grossVaultMinor,
      params.rationale || 'Arbiter split settlement (0% seller / 100% buyer refund)'
    );
  } else if (calc.sellerSharePct === 100) {
    resolutionType = 'SELLER_RELEASE';
    entry = postReleaseEntry(
      params.entryContext,
      calc.grossVaultMinor,
      calc.sellerNetMinor,
      calc.feeMinor,
      params.rationale || 'Arbiter split settlement (100% seller / 0% buyer refund)'
    );
  } else {
    resolutionType = 'SPLIT_SETTLEMENT';
    entry = postSplitSettlementEntry(params.entryContext, {
      grossMinor: calc.grossVaultMinor,
      sellerNetMinor: calc.sellerNetMinor,
      feeMinor: calc.feeMinor,
      buyerRefundMinor: calc.buyerRefundMinor,
    });
  }

  const scopePrefix = params.milestoneId
    ? `[Milestone Split ${calc.sellerSharePct}/${calc.buyerSharePct}] `
    : `[Split ${calc.sellerSharePct}/${calc.buyerSharePct}] `;
  const auditDetail =
    `${scopePrefix}Arbiter settled ${formatMinorMoney(calc.grossVaultMinor, params.tx.currency)}: ` +
    `${formatMinorMoney(calc.sellerNetMinor, params.tx.currency)} net to ${params.tx.sellerName} ` +
    `(fee: ${formatMinorMoney(calc.feeMinor, params.tx.currency)}), ` +
    `${formatMinorMoney(calc.buyerRefundMinor, params.tx.currency)} refunded to ${params.tx.buyerName}.` +
    (params.rationale ? ` Rationale: "${params.rationale}"` : '');

  return { entry, breakdown, resolutionType, auditDetail };
}

export type AddDisputeEvidenceInput = {
  submittedBy: DisputeParty;
  actorName?: string;
  type: DisputeEvidenceType;
  title: string;
  description: string;
  fileName?: string;
  fileSizeBytes?: number;
  contentDigest?: string;
  timestamp?: string;
};

export type AddDisputeMessageInput = {
  senderRole: DisputeParty;
  senderName?: string;
  body: string;
  evidenceId?: string;
  timestamp?: string;
};

export function addDisputeEvidence(
  tx: EscrowTransaction,
  input: AddDisputeEvidenceInput
):
  | { ok: true; evidence: DisputeEvidence; transaction: EscrowTransaction }
  | { ok: false; code: TransitionCode; error: string; transaction: EscrowTransaction } {
  if (tx.status !== 'DISPUTED') {
    return {
      ok: false,
      code: 'DISPUTE_NOT_OPEN',
      error: `Cannot attach dispute evidence while contract status is ${tx.status}.`,
      transaction: tx,
    };
  }

  if (!VALID_DISPUTE_PARTIES.has(input.submittedBy)) {
    return {
      ok: false,
      code: 'DISPUTE_INPUT_INVALID',
      error: 'submittedBy must be buyer, seller, or arbiter.',
      transaction: tx,
    };
  }
  if (!VALID_EVIDENCE_TYPES.has(input.type)) {
    return {
      ok: false,
      code: 'DISPUTE_INPUT_INVALID',
      error: 'Invalid dispute evidence type.',
      transaction: tx,
    };
  }

  const title = input.title.trim();
  const description = input.description.trim();
  if (title.length < 3) {
    return {
      ok: false,
      code: 'DISPUTE_INPUT_INVALID',
      error: 'Evidence title must be at least 3 characters.',
      transaction: tx,
    };
  }
  if (description.length < 4) {
    return {
      ok: false,
      code: 'DISPUTE_INPUT_INVALID',
      error: 'Evidence description must be at least 4 characters.',
      transaction: tx,
    };
  }

  const nowIso = resolveTransitionTimestamp(input.timestamp);
  const defaultActor =
    input.submittedBy === 'buyer'
      ? tx.buyerName
      : input.submittedBy === 'seller'
        ? tx.sellerName
        : 'EscrowLink Arbiter';
  const actorName = input.actorName?.trim() || defaultActor;
  const fileName = input.fileName?.trim() || undefined;
  const fileSizeBytes =
    typeof input.fileSizeBytes === 'number' &&
    Number.isFinite(input.fileSizeBytes) &&
    input.fileSizeBytes >= 0
      ? Math.floor(input.fileSizeBytes)
      : undefined;
  const contentDigest = input.contentDigest?.trim() || undefined;

  const baseCase = ensureDisputeCase(tx, { openedAt: nowIso });
  const sha256Hash = computeDisputeEvidenceHash({
    transactionId: tx.id,
    submittedBy: input.submittedBy,
    type: input.type,
    title,
    description,
    fileName,
    fileSizeBytes,
    contentDigest,
    submittedAt: nowIso,
  });

  const evidence: DisputeEvidence = {
    id: `evd_${tx.id}_${baseCase.evidence.length + 1}`,
    submittedBy: input.submittedBy,
    actorName,
    type: input.type,
    title,
    description,
    ...(fileName ? { fileName } : {}),
    ...(fileSizeBytes !== undefined ? { fileSizeBytes } : {}),
    ...(contentDigest ? { contentDigest } : {}),
    sha256Hash,
    submittedAt: nowIso,
  };

  const nextEvent = appendChainedAuditEvent(tx, {
    timestamp: nowIso,
    actor: actorName,
    action: 'DISPUTE_EVIDENCE_ADDED',
    detail: `Attached ${input.type} evidence "${title}" (SHA-256: ${sha256Hash.slice(0, 14)}...).`,
  });

  const updatedDispute: DisputeCase = {
    ...baseCase,
    evidence: [...baseCase.evidence, evidence],
  };

  return {
    ok: true,
    evidence,
    transaction: {
      ...tx,
      dispute: updatedDispute,
      events: [...tx.events, nextEvent],
    },
  };
}

export function addDisputeMessage(
  tx: EscrowTransaction,
  input: AddDisputeMessageInput
):
  | { ok: true; message: DisputeMessage; transaction: EscrowTransaction }
  | { ok: false; code: TransitionCode; error: string; transaction: EscrowTransaction } {
  if (tx.status !== 'DISPUTED') {
    return {
      ok: false,
      code: 'DISPUTE_NOT_OPEN',
      error: `Cannot post dispute message while contract status is ${tx.status}.`,
      transaction: tx,
    };
  }

  if (!VALID_DISPUTE_PARTIES.has(input.senderRole)) {
    return {
      ok: false,
      code: 'DISPUTE_INPUT_INVALID',
      error: 'senderRole must be buyer, seller, or arbiter.',
      transaction: tx,
    };
  }

  const body = input.body.trim();
  if (body.length < 2) {
    return {
      ok: false,
      code: 'DISPUTE_INPUT_INVALID',
      error: 'Dispute message body must be at least 2 characters.',
      transaction: tx,
    };
  }

  const nowIso = resolveTransitionTimestamp(input.timestamp);
  const defaultSender =
    input.senderRole === 'buyer'
      ? tx.buyerName
      : input.senderRole === 'seller'
        ? tx.sellerName
        : 'EscrowLink Arbiter';
  const senderName = input.senderName?.trim() || defaultSender;
  const baseCase = ensureDisputeCase(tx, { openedAt: nowIso });
  const evidenceId = input.evidenceId?.trim() || undefined;

  const message: DisputeMessage = {
    id: `msg_${tx.id}_${baseCase.messages.length + 1}`,
    senderRole: input.senderRole,
    senderName,
    body,
    sentAt: nowIso,
    ...(evidenceId ? { evidenceId } : {}),
  };

  const nextEvent = appendChainedAuditEvent(tx, {
    timestamp: nowIso,
    actor: senderName,
    action: 'DISPUTE_MESSAGE_POSTED',
    detail: `Dispute thread note (${input.senderRole}): "${body.slice(0, 120)}${body.length > 120 ? '...' : ''}"`,
  });

  const updatedDispute: DisputeCase = {
    ...baseCase,
    messages: [...baseCase.messages, message],
  };

  return {
    ok: true,
    message,
    transaction: {
      ...tx,
      dispute: updatedDispute,
      events: [...tx.events, nextEvent],
    },
  };
}

function appendChainedAuditEvent(
  tx: EscrowTransaction,
  params: {
    timestamp: string;
    actor: string;
    action: string;
    detail: string;
  }
): AuditEvent {
  const nextSeq = tx.events.length + 1;
  const lastEvent = tx.events[tx.events.length - 1];
  const candidatePrev = lastEvent?.eventHash || lastEvent?.txHash || '';
  const prevHash = isValidSha256Prefixed(candidatePrev)
    ? candidatePrev
    : GENESIS_PREV_HASH;

  return createChainedAuditEvent({
    transactionId: tx.id,
    eventId: `evt_${tx.id}_${nextSeq}`,
    seq: nextSeq,
    timestamp: params.timestamp,
    actor: params.actor,
    action: params.action,
    detail: params.detail,
    prevHash,
  });
}

function resolveTargetMilestoneForAction(
  tx: EscrowTransaction,
  milestones: EscrowMilestone[],
  action: EscrowAction,
  milestoneId?: string
):
  | { ok: true; milestone: EscrowMilestone; index: number }
  | { ok: false; code: TransitionCode; error: string } {
  if (milestoneId) {
    const idx = milestones.findIndex((m) => m.id === milestoneId);
    if (idx === -1) {
      return {
        ok: false,
        code: 'MILESTONE_NOT_FOUND',
        error: `Milestone "${milestoneId}" does not exist on contract ${tx.reference}.`,
      };
    }
    return { ok: true, milestone: milestones[idx], index: idx };
  }

  let idx = -1;
  if (action === 'SHIP') {
    idx = milestones.findIndex((m) => m.status === 'FUNDED');
  } else if (action === 'RELEASE') {
    idx = milestones.findIndex((m) => m.status === 'SHIPPED');
  } else if (action === 'DISPUTE') {
    idx = milestones.findIndex((m) => m.status === 'SHIPPED');
    if (idx === -1) idx = milestones.findIndex((m) => m.status === 'FUNDED');
  } else if (action === 'RESOLVE_SELLER' || action === 'SPLIT_SETTLEMENT') {
    idx = milestones.findIndex((m) => m.status === 'DISPUTED');
  }

  if (idx === -1) {
    return {
      ok: false,
      code: 'INVALID_TRANSITION',
      error: `No eligible milestone available for action ${action} while status is ${tx.status}.`,
    };
  }
  return { ok: true, milestone: milestones[idx], index: idx };
}

function transitionMilestoneEscrow(
  tx: EscrowTransaction,
  action: EscrowAction,
  payload?: TransitionPayload
): TransitionResult {
  const milestones = tx.milestones ?? [];
  const nextStatus = TARGET_STATUS[action];

  if (action === 'FUND') {
    const nowIso = resolveTransitionTimestamp(payload?.timestamp);
    const slaHours = normalizeSlaHours(tx.slaHours);
    const expiresAt = computeSlaExpiresAt(nowIso, slaHours);
    const { grossMinor } = resolveTransactionAmountsMinor(tx);
    const priorLedgerEntries = getTransactionLedgerEntries(tx);
    const fundingEntry = postFundingEntry(
      {
        id: `je_${tx.id}_${priorLedgerEntries.length + 1}`,
        transactionId: tx.id,
        reference: tx.reference,
        currency: tx.currency,
        timestamp: nowIso,
      },
      grossMinor,
      tx.paymentRail
    );

    const nextLedgerEntries = [...priorLedgerEntries, fundingEntry];
    const tb = computeTrialBalance(nextLedgerEntries, tx.currency);
    if (!tb.isBalanced || tb.deltaMinor !== 0) {
      throw new LedgerInvariantError(
        `Trial balance invariant violated on ${tx.reference}: Δ=${tb.deltaMinor}.`
      );
    }

    const updatedMilestones: EscrowMilestone[] = milestones.map((m) => ({
      ...m,
      status: 'FUNDED',
    }));
    const actor = payload?.actorName?.trim() || tx.buyerName;
    const nextEvent = appendChainedAuditEvent(tx, {
      timestamp: nowIso,
      actor,
      action: 'ESCROW_FUNDED',
      detail: `Buyer locked ${formatMinorMoney(
        grossMinor,
        tx.currency
      )} across ${updatedMilestones.length} staged milestones via ${tx.paymentRail}.`,
    });

    return {
      ok: true,
      transaction: {
        ...tx,
        status: 'FUNDED',
        slaHours,
        fundedAt: nowIso,
        expiresAt,
        deliveryPin: updatedMilestones[0]?.deliveryPin ?? tx.deliveryPin,
        milestones: updatedMilestones,
        events: [...tx.events, nextEvent],
        ledgerEntries: nextLedgerEntries,
      },
    };
  }

  if (action === 'DISPUTE') {
    const reason = (payload?.reason ?? '').trim();
    if (reason.length < 4) {
      return {
        ok: false,
        code: 'DISPUTE_REASON_REQUIRED',
        error: 'A concise dispute reason is required to freeze settlement.',
        transaction: tx,
      };
    }

    const targetRes = resolveTargetMilestoneForAction(
      tx,
      milestones,
      'DISPUTE',
      payload?.milestoneId
    );
    if (!targetRes.ok) {
      return { ok: false, code: targetRes.code, error: targetRes.error, transaction: tx };
    }
    const { milestone: target, index: targetIdx } = targetRes;
    if (target.status !== 'FUNDED' && target.status !== 'SHIPPED') {
      return {
        ok: false,
        code: 'INVALID_TRANSITION',
        error: `Cannot dispute Milestone ${target.index} while status is ${target.status}.`,
        transaction: tx,
      };
    }

    const nowIso = resolveTransitionTimestamp(payload?.timestamp);
    const updatedMilestones = milestones.map((m, idx) =>
      idx === targetIdx
        ? { ...m, status: 'DISPUTED' as const, disputeReason: reason }
        : m
    );
    const actor = payload?.actorName?.trim() || tx.buyerName;
    const dispute = ensureDisputeCase(tx, {
      openedBy: 'buyer',
      openedByName: actor,
      openedAt: nowIso,
      reason,
      milestoneId: target.id,
    });
    const nextEvent = appendChainedAuditEvent(tx, {
      timestamp: nowIso,
      actor,
      action: 'DISPUTE_OPENED',
      detail: `[Milestone ${target.index}/${milestones.length} · ${target.percentage}%] Settlement frozen and escalated to EscrowLink Arbiter. Reason: "${reason}"`,
    });

    return {
      ok: true,
      milestoneId: target.id,
      transaction: {
        ...tx,
        status: 'DISPUTED',
        disputeReason: reason,
        dispute: { ...dispute, reason, milestoneId: target.id },
        milestones: updatedMilestones,
        events: [...tx.events, nextEvent],
      },
    };
  }

  if (action === 'REFUND') {
    const nowIso = resolveTransitionTimestamp(payload?.timestamp);
    const priorLedgerEntries = getTransactionLedgerEntries(tx);
    const priorTb = computeTrialBalance(priorLedgerEntries, tx.currency);
    const refundMinor = priorTb.accounts.ESCROW_VAULT.normalBalanceMinor;
    if (refundMinor <= 0) {
      return {
        ok: false,
        code: 'INVALID_TRANSITION',
        error: `No remaining vault balance to refund on ${tx.reference}.`,
        transaction: tx,
      };
    }

    const isSlaAutoRefund = payload?.auditAction === 'SLA_EXPIRED_AUTO_REFUND';
    const reason =
      payload?.reason?.trim() ||
      (isSlaAutoRefund
        ? `SLA dispatch window (${normalizeSlaHours(tx.slaHours)}h) expired without shipment`
        : 'Remaining milestone escrow refunded to buyer');
    const refundEntry = postRefundEntry(
      {
        id: `je_${tx.id}_${priorLedgerEntries.length + 1}`,
        transactionId: tx.id,
        reference: tx.reference,
        currency: tx.currency,
        timestamp: nowIso,
      },
      refundMinor,
      reason
    );

    const nextLedgerEntries = [...priorLedgerEntries, refundEntry];
    const tb = computeTrialBalance(nextLedgerEntries, tx.currency);
    if (!tb.isBalanced || tb.deltaMinor !== 0 || tb.accounts.ESCROW_VAULT.normalBalanceMinor !== 0) {
      throw new LedgerInvariantError(
        `Trial balance / vault zeroing invariant violated on refund for ${tx.reference}.`
      );
    }

    const updatedMilestones = milestones.map((m) =>
      m.status === 'RELEASED'
        ? m
        : { ...m, status: 'REFUNDED' as const, refundedAt: nowIso }
    );
    const actor =
      payload?.actorName?.trim() ||
      (isSlaAutoRefund ? 'EscrowLink SLA Watchdog' : 'EscrowLink Arbiter');
    const auditAction = isSlaAutoRefund
      ? 'SLA_EXPIRED_AUTO_REFUND'
      : 'BUYER_REFUNDED';
    const nextEvent = appendChainedAuditEvent(tx, {
      timestamp: nowIso,
      actor,
      action: auditAction,
      detail: isSlaAutoRefund
        ? `SLA ${normalizeSlaHours(tx.slaHours)}h expired without shipment. Atomic auto-refund of ${formatMinorMoney(
            refundMinor,
            tx.currency
          )} returned to ${tx.buyerName}.`
        : `Arbiter refunded remaining vault balance of ${formatMinorMoney(
            refundMinor,
            tx.currency
          )} to ${tx.buyerName}.`,
    });

    return {
      ok: true,
      transaction: {
        ...tx,
        status: 'REFUNDED',
        ...(isSlaAutoRefund ? { expiredAutoRefundedAt: nowIso } : {}),
        ...(tx.dispute
          ? {
              dispute: {
                ...tx.dispute,
                resolvedAt: nowIso,
                resolutionType: 'BUYER_REFUND' as const,
              },
            }
          : {}),
        milestones: updatedMilestones,
        events: [...tx.events, nextEvent],
        ledgerEntries: nextLedgerEntries,
      },
    };
  }

  // SHIP, RELEASE, RESOLVE_SELLER, or SPLIT_SETTLEMENT target a specific milestone
  const targetRes = resolveTargetMilestoneForAction(
    tx,
    milestones,
    action,
    payload?.milestoneId
  );
  if (!targetRes.ok) {
    return {
      ok: false,
      code: targetRes.code,
      error: targetRes.error,
      transaction: tx,
    };
  }

  const { milestone: target, index: targetIdx } = targetRes;

  if (action === 'SHIP') {
    if (target.status === 'SHIPPED') {
      return {
        ok: false,
        code: 'ALREADY_IN_STATE',
        error: `Milestone ${target.index} is already marked delivered.`,
        milestoneId: target.id,
        transaction: tx,
      };
    }
    if (target.status !== 'FUNDED') {
      return {
        ok: false,
        code: 'INVALID_TRANSITION',
        error: `Cannot ship Milestone ${target.index} while its status is ${target.status}.`,
        milestoneId: target.id,
        transaction: tx,
      };
    }
    const firstFundedIdx = milestones.findIndex((m) => m.status === 'FUNDED');
    if (firstFundedIdx !== -1 && targetIdx > firstFundedIdx) {
      return {
        ok: false,
        code: 'INVALID_TRANSITION',
        error: `Sequential milestone guard: Milestone ${milestones[firstFundedIdx].index} must be settled before Milestone ${target.index}.`,
        milestoneId: target.id,
        transaction: tx,
      };
    }

    const nowIso = resolveTransitionTimestamp(payload?.timestamp);
    const updatedMilestones = milestones.map((m, idx) =>
      idx === targetIdx ? { ...m, status: 'SHIPPED' as const, shippedAt: nowIso } : m
    );
    const actor = payload?.actorName?.trim() || tx.sellerName;
    const nextEvent = appendChainedAuditEvent(tx, {
      timestamp: nowIso,
      actor,
      action: 'DELIVERY_DISPATCHED',
      detail: `[Milestone ${target.index}/${milestones.length}: ${target.title} · ${target.percentage}%] Seller confirmed delivery (${formatMinorMoney(
        target.amountMinor,
        tx.currency
      )}). Awaiting buyer 6-digit Milestone PIN verification.`,
    });

    return {
      ok: true,
      milestoneId: target.id,
      transaction: {
        ...tx,
        status: 'SHIPPED',
        deliveryPin: target.deliveryPin,
        pinAttempts: target.pinAttempts,
        pinLocked: target.pinLocked,
        pinLockedAt: target.pinLockedAt,
        milestones: updatedMilestones,
        events: [...tx.events, nextEvent],
      },
    };
  }

  if (action === 'RELEASE') {
    if (target.status !== 'SHIPPED') {
      return {
        ok: false,
        code: 'INVALID_TRANSITION',
        error: `Milestone ${target.index} must be SHIPPED before release (currently ${target.status}).`,
        milestoneId: target.id,
        transaction: tx,
      };
    }

    const currentAttempts = Math.max(0, target.pinAttempts ?? 0);
    const alreadyLocked =
      Boolean(target.pinLocked) || currentAttempts >= MAX_PIN_ATTEMPTS;

    if (alreadyLocked) {
      const normalizedMilestones = milestones.map((m, idx) =>
        idx === targetIdx
          ? {
              ...m,
              pinAttempts: Math.max(currentAttempts, MAX_PIN_ATTEMPTS),
              pinLocked: true,
            }
          : m
      );
      return {
        ok: false,
        code: 'PIN_LOCKED',
        remainingAttempts: 0,
        milestoneId: target.id,
        error: `PIN_LOCKED: Milestone ${target.index} Delivery PIN locked after 5 failed attempts. Escalate to Dispute for Arbiter resolution.`,
        transaction: {
          ...tx,
          pinAttempts: Math.max(currentAttempts, MAX_PIN_ATTEMPTS),
          pinLocked: true,
          milestones: normalizedMilestones,
        },
      };
    }

    const providedPin = (payload?.pin ?? '').trim();
    if (!providedPin) {
      return {
        ok: false,
        code: 'PIN_REQUIRED',
        remainingAttempts: Math.max(0, MAX_PIN_ATTEMPTS - currentAttempts),
        milestoneId: target.id,
        error: `Milestone ${target.index} Delivery PIN is required to release partial funds.`,
        transaction: tx,
      };
    }

    if (!constantTimePinEqual(providedPin, target.deliveryPin)) {
      const nextAttempts = currentAttempts + 1;
      const isNowLocked = nextAttempts >= MAX_PIN_ATTEMPTS;
      const remainingAttempts = Math.max(0, MAX_PIN_ATTEMPTS - nextAttempts);
      const nowIso = resolveTransitionTimestamp(payload?.timestamp);
      const actor = payload?.actorName?.trim() || tx.buyerName;

      const securityEvent = appendChainedAuditEvent(tx, {
        timestamp: nowIso,
        actor,
        action: isNowLocked ? 'PIN_LOCKED' : 'PIN_ATTEMPT_FAILED',
        detail: isNowLocked
          ? `[Milestone ${target.index}/${milestones.length}] Anti-bruteforce guard triggered: Delivery PIN locked after ${nextAttempts}/${MAX_PIN_ATTEMPTS} failed attempts (PIN_LOCKED).`
          : `[Milestone ${target.index}/${milestones.length}] Invalid Delivery PIN attempt (${nextAttempts}/${MAX_PIN_ATTEMPTS}). ${remainingAttempts} attempt(s) remaining before lockout.`,
      });

      const updatedMilestones = milestones.map((m, idx) =>
        idx === targetIdx
          ? {
              ...m,
              pinAttempts: nextAttempts,
              pinLocked: isNowLocked,
              pinLockedAt: isNowLocked ? nowIso : m.pinLockedAt,
            }
          : m
      );

      return {
        ok: false,
        code: isNowLocked ? 'PIN_LOCKED' : 'PIN_INVALID',
        remainingAttempts,
        milestoneId: target.id,
        error: isNowLocked
          ? `PIN_LOCKED: Maximum 5 attempts exceeded for Milestone ${target.index}. Open a dispute for Arbiter resolution.`
          : `Invalid 6-digit PIN for Milestone ${target.index} (${remainingAttempts} of ${MAX_PIN_ATTEMPTS} attempts remaining).`,
        transaction: {
          ...tx,
          pinAttempts: nextAttempts,
          pinLocked: isNowLocked,
          pinLockedAt: isNowLocked ? nowIso : tx.pinLockedAt,
          milestones: updatedMilestones,
          events: [...tx.events, securityEvent],
        },
      };
    }
  }

  // Valid RELEASE, RESOLVE_SELLER, or SPLIT_SETTLEMENT on `target` milestone
  if (
    (action === 'RESOLVE_SELLER' || action === 'SPLIT_SETTLEMENT') &&
    target.status !== 'DISPUTED'
  ) {
    return {
      ok: false,
      code: 'INVALID_TRANSITION',
      error: `Milestone ${target.index} is not in DISPUTED state.`,
      milestoneId: target.id,
      transaction: tx,
    };
  }

  if (action === 'SPLIT_SETTLEMENT') {
    const sharePct = payload?.sellerSharePct;
    if (
      typeof sharePct !== 'number' ||
      !Number.isSafeInteger(sharePct) ||
      sharePct < 0 ||
      sharePct > 100
    ) {
      return {
        ok: false,
        code: 'INVALID_SPLIT_PERCENTAGE',
        error: 'sellerSharePct must be an integer between 0 and 100.',
        milestoneId: target.id,
        transaction: tx,
      };
    }

    const nowIso = resolveTransitionTimestamp(payload?.timestamp);
    const priorLedgerEntries = getTransactionLedgerEntries(tx);
    const entryContext = {
      id: `je_${tx.id}_${priorLedgerEntries.length + 1}`,
      transactionId: tx.id,
      reference: tx.reference,
      currency: tx.currency,
      timestamp: nowIso,
    };
    const actor = payload?.actorName?.trim() || 'EscrowLink Arbiter';
    const { entry, breakdown, resolutionType, auditDetail } =
      buildSplitSettlementEntryAndBreakdown({
        tx,
        entryContext,
        grossVaultMinor: target.amountMinor,
        sellerSharePct: sharePct,
        settledBy: actor,
        rationale: payload?.reason?.trim(),
        milestoneId: target.id,
      });

    const nextLedgerEntries = appendVerifiedLedgerEntry(
      tx,
      priorLedgerEntries,
      entry
    );

    const terminalMilestoneStatus: 'RELEASED' | 'REFUNDED' =
      sharePct === 0 ? 'REFUNDED' : 'RELEASED';
    const updatedMilestones = milestones.map((m, idx) =>
      idx === targetIdx
        ? {
            ...m,
            status: terminalMilestoneStatus,
            ...(terminalMilestoneStatus === 'RELEASED'
              ? { releasedAt: nowIso }
              : { refundedAt: nowIso }),
            pinAttempts: 0,
            pinLocked: false,
            pinLockedAt: undefined,
            disputeReason: undefined,
          }
        : m
    );

    const nextFunded = updatedMilestones.find((m) => m.status === 'FUNDED');
    const allTerminal = updatedMilestones.every(
      (m) => m.status === 'RELEASED' || m.status === 'REFUNDED'
    );
    const allRefunded = updatedMilestones.every((m) => m.status === 'REFUNDED');
    const resolvedContractStatus: EscrowStatus = !allTerminal
      ? 'PARTIALLY_RELEASED'
      : allRefunded
        ? 'REFUNDED'
        : 'RELEASED';
    const nextSlaExpiresAt = allTerminal
      ? tx.expiresAt
      : computeSlaExpiresAt(nowIso, normalizeSlaHours(tx.slaHours));

    const baseDispute = ensureDisputeCase(tx, {
      openedAt: nowIso,
      milestoneId: target.id,
    });
    const nextEvent = appendChainedAuditEvent(tx, {
      timestamp: nowIso,
      actor,
      action: 'ARBITER_SPLIT_SETTLEMENT',
      detail: auditDetail,
    });

    return {
      ok: true,
      milestoneId: target.id,
      transaction: {
        ...tx,
        status: resolvedContractStatus,
        expiresAt: nextSlaExpiresAt,
        disputeReason: undefined,
        dispute: {
          ...baseDispute,
          resolvedAt: nowIso,
          resolutionType,
          splitSettlement: breakdown,
        },
        deliveryPin: nextFunded?.deliveryPin ?? target.deliveryPin,
        pinAttempts: 0,
        pinLocked: false,
        pinLockedAt: undefined,
        milestones: updatedMilestones,
        events: [...tx.events, nextEvent],
        ledgerEntries: nextLedgerEntries,
      },
    };
  }

  const nowIso = resolveTransitionTimestamp(payload?.timestamp);
  const priorLedgerEntries = getTransactionLedgerEntries(tx);
  const entryContext = {
    id: `je_${tx.id}_${priorLedgerEntries.length + 1}`,
    transactionId: tx.id,
    reference: tx.reference,
    currency: tx.currency,
    timestamp: nowIso,
  };
  const milestoneLabel = `Milestone ${target.index}/${milestones.length} (${target.percentage}%)`;
  const releaseEntry = postReleaseEntry(
    entryContext,
    target.amountMinor,
    target.netMinor,
    target.feeMinor,
    milestoneLabel
  );
  const check = verifyJournalEntry(releaseEntry);
  if (!check.ok) {
    throw new LedgerInvariantError(
      check.error ?? `Unbalanced milestone journal entry for ${tx.reference}.`
    );
  }

  const nextLedgerEntries = [...priorLedgerEntries, releaseEntry];
  const tb = computeTrialBalance(nextLedgerEntries, tx.currency);
  if (!tb.isBalanced || tb.deltaMinor !== 0) {
    throw new LedgerInvariantError(
      `Trial balance invariant violated on ${tx.reference}: Δ=${tb.deltaMinor}.`
    );
  }

  const updatedMilestones = milestones.map((m, idx) =>
    idx === targetIdx
      ? {
          ...m,
          status: 'RELEASED' as const,
          releasedAt: nowIso,
          pinAttempts: 0,
          pinLocked: false,
          pinLockedAt: undefined,
          disputeReason: undefined,
        }
      : m
  );

  const nextFunded = updatedMilestones.find((m) => m.status === 'FUNDED');
  const allReleased = updatedMilestones.every((m) => m.status === 'RELEASED');
  const resolvedContractStatus: EscrowStatus = allReleased
    ? nextStatus
    : 'PARTIALLY_RELEASED';
  const nextSlaExpiresAt = allReleased
    ? tx.expiresAt
    : computeSlaExpiresAt(nowIso, normalizeSlaHours(tx.slaHours));

  const actor =
    payload?.actorName?.trim() ||
    (action === 'RESOLVE_SELLER' ? 'EscrowLink Arbiter' : tx.buyerName);
  const auditAction =
    action === 'RESOLVE_SELLER' ? 'ARBITER_RELEASED_SELLER' : 'FUNDS_RELEASED';
  const detail =
    action === 'RESOLVE_SELLER'
      ? `[${milestoneLabel}: ${target.title}] Arbiter released ${formatMinorMoney(
          target.netMinor,
          tx.currency
        )} to ${tx.sellerName} (fee: ${formatMinorMoney(
          target.feeMinor,
          tx.currency
        )}).`
      : `[${milestoneLabel}: ${target.title}] Milestone PIN verified. Partial payout of ${formatMinorMoney(
          target.netMinor,
          tx.currency
        )} settled to ${tx.sellerName} (fee: ${formatMinorMoney(
          target.feeMinor,
          tx.currency
        )}).`;

  const nextEvent = appendChainedAuditEvent(tx, {
    timestamp: nowIso,
    actor,
    action: auditAction,
    detail,
  });

  return {
    ok: true,
    milestoneId: target.id,
    transaction: {
      ...tx,
      status: resolvedContractStatus,
      expiresAt: nextSlaExpiresAt,
      disputeReason:
        action === 'RESOLVE_SELLER' ? undefined : tx.disputeReason,
      ...(action === 'RESOLVE_SELLER' && tx.dispute
        ? {
            dispute: {
              ...tx.dispute,
              resolvedAt: nowIso,
              resolutionType: 'SELLER_RELEASE' as const,
            },
          }
        : {}),
      deliveryPin: nextFunded?.deliveryPin ?? target.deliveryPin,
      pinAttempts: 0,
      pinLocked: false,
      pinLockedAt: undefined,
      milestones: updatedMilestones,
      events: [...tx.events, nextEvent],
      ledgerEntries: nextLedgerEntries,
    },
  };
}

export function transitionEscrow(
  tx: EscrowTransaction,
  action: EscrowAction,
  payload?: TransitionPayload
): TransitionResult {
  const allowedFrom = VALID_TRANSITIONS[action];
  const nextStatus = TARGET_STATUS[action];

  if (tx.status === nextStatus && action !== 'RESOLVE_SELLER' && !isMilestoneEscrow(tx)) {
    return {
      ok: false,
      code: 'ALREADY_IN_STATE',
      error: `Idempotent guard: transaction ${tx.reference} is already in status ${tx.status}.`,
      transaction: tx,
    };
  }

  if (!allowedFrom.includes(tx.status)) {
    if (tx.status === nextStatus && action !== 'RESOLVE_SELLER') {
      return {
        ok: false,
        code: 'ALREADY_IN_STATE',
        error: `Idempotent guard: transaction ${tx.reference} is already in status ${tx.status}.`,
        transaction: tx,
      };
    }
    return {
      ok: false,
      code: 'INVALID_TRANSITION',
      error: `Invalid state transition: cannot execute ${action} while status is ${tx.status}.`,
      transaction: tx,
    };
  }

  if (isMilestoneEscrow(tx)) {
    return transitionMilestoneEscrow(tx, action, payload);
  }

  if (action === 'RELEASE') {
    const currentAttempts = Math.max(0, tx.pinAttempts ?? 0);
    const alreadyLocked =
      Boolean(tx.pinLocked) || currentAttempts >= MAX_PIN_ATTEMPTS;

    if (alreadyLocked) {
      const normalizedTx = tx.pinLocked
        ? tx
        : {
            ...tx,
            pinAttempts: Math.max(currentAttempts, MAX_PIN_ATTEMPTS),
            pinLocked: true,
          };
      return {
        ok: false,
        code: 'PIN_LOCKED',
        remainingAttempts: 0,
        error:
          'PIN_LOCKED: Delivery PIN locked after 5 failed attempts. Escalate to Dispute for Arbiter resolution.',
        transaction: normalizedTx,
      };
    }

    const providedPin = (payload?.pin ?? '').trim();
    if (!providedPin) {
      return {
        ok: false,
        code: 'PIN_REQUIRED',
        remainingAttempts: Math.max(0, MAX_PIN_ATTEMPTS - currentAttempts),
        error: 'Delivery PIN is required to release escrowed funds.',
        transaction: tx,
      };
    }

    if (!constantTimePinEqual(providedPin, tx.deliveryPin)) {
      const nextAttempts = currentAttempts + 1;
      const isNowLocked = nextAttempts >= MAX_PIN_ATTEMPTS;
      const remainingAttempts = Math.max(0, MAX_PIN_ATTEMPTS - nextAttempts);
      const nowIso = resolveTransitionTimestamp(payload?.timestamp);
      const actor = payload?.actorName?.trim() || tx.buyerName;

      const securityEvent = appendChainedAuditEvent(tx, {
        timestamp: nowIso,
        actor,
        action: isNowLocked ? 'PIN_LOCKED' : 'PIN_ATTEMPT_FAILED',
        detail: isNowLocked
          ? `Anti-bruteforce guard triggered: Delivery PIN locked after ${nextAttempts}/${MAX_PIN_ATTEMPTS} failed attempts (PIN_LOCKED).`
          : `Invalid Delivery PIN attempt (${nextAttempts}/${MAX_PIN_ATTEMPTS}). ${remainingAttempts} attempt(s) remaining before lockout.`,
      });

      const updatedOnFail: EscrowTransaction = {
        ...tx,
        pinAttempts: nextAttempts,
        pinLocked: isNowLocked,
        pinLockedAt: isNowLocked ? nowIso : tx.pinLockedAt,
        events: [...tx.events, securityEvent],
      };

      return {
        ok: false,
        code: isNowLocked ? 'PIN_LOCKED' : 'PIN_INVALID',
        remainingAttempts,
        error: isNowLocked
          ? 'PIN_LOCKED: Maximum 5 Delivery PIN attempts exceeded. Release is locked; open a dispute for Arbiter resolution.'
          : `Invalid 6-digit Delivery PIN (${remainingAttempts} of ${MAX_PIN_ATTEMPTS} attempts remaining).`,
        transaction: updatedOnFail,
      };
    }
  }

  if (action === 'DISPUTE') {
    const reason = (payload?.reason ?? '').trim();
    if (reason.length < 4) {
      return {
        ok: false,
        code: 'DISPUTE_REASON_REQUIRED',
        error: 'A concise dispute reason is required to freeze settlement.',
        transaction: tx,
      };
    }
  }

  if (action === 'SPLIT_SETTLEMENT') {
    const sharePct = payload?.sellerSharePct;
    if (
      typeof sharePct !== 'number' ||
      !Number.isSafeInteger(sharePct) ||
      sharePct < 0 ||
      sharePct > 100
    ) {
      return {
        ok: false,
        code: 'INVALID_SPLIT_PERCENTAGE',
        error: 'sellerSharePct must be an integer between 0 and 100.',
        transaction: tx,
      };
    }
  }

  const nowIso = resolveTransitionTimestamp(payload?.timestamp);
  const { grossMinor, feeMinor, netMinor } = resolveTransactionAmountsMinor(tx);
  const priorLedgerEntries = getTransactionLedgerEntries(tx);
  const entryContext = {
    id: `je_${tx.id}_${priorLedgerEntries.length + 1}`,
    transactionId: tx.id,
    reference: tx.reference,
    currency: tx.currency,
    timestamp: nowIso,
  };

  let actor = payload?.actorName?.trim() || '';
  let auditAction = '';
  let detail = '';
  let newLedgerEntry: JournalEntry | null = null;
  let resolvedStatus: EscrowStatus = nextStatus;
  let nextDispute: DisputeCase | undefined = tx.dispute;
  const slaHours = normalizeSlaHours(tx.slaHours);
  const isSlaAutoRefund =
    action === 'REFUND' && payload?.auditAction === 'SLA_EXPIRED_AUTO_REFUND';

  switch (action) {
    case 'FUND':
      actor = actor || tx.buyerName;
      auditAction = 'ESCROW_FUNDED';
      detail = `Buyer locked ${formatMinorMoney(
        grossMinor,
        tx.currency
      )} into segregated vault via ${tx.paymentRail}.`;
      newLedgerEntry = postFundingEntry(entryContext, grossMinor, tx.paymentRail);
      break;
    case 'SHIP':
      actor = actor || tx.sellerName;
      auditAction = 'DELIVERY_DISPATCHED';
      detail = `Seller confirmed shipment/deliverable. Awaiting buyer 6-digit Delivery PIN verification.`;
      break;
    case 'RELEASE':
      actor = actor || tx.buyerName;
      auditAction = 'FUNDS_RELEASED';
      detail = `Delivery PIN verified. Atomic payout of ${formatMinorMoney(
        netMinor,
        tx.currency
      )} settled to ${tx.sellerName} (platform fee: ${formatMinorMoney(
        feeMinor,
        tx.currency
      )}).`;
      newLedgerEntry = postReleaseEntry(
        entryContext,
        grossMinor,
        netMinor,
        feeMinor
      );
      break;
    case 'DISPUTE': {
      const reason = (payload?.reason ?? '').trim();
      actor = actor || tx.buyerName;
      auditAction = 'DISPUTE_OPENED';
      detail = `Settlement frozen and escalated to EscrowLink Arbiter. Reason: "${reason}"`;
      const baseDispute = ensureDisputeCase(tx, {
        openedBy: 'buyer',
        openedByName: actor,
        openedAt: nowIso,
        reason,
      });
      nextDispute = { ...baseDispute, reason };
      break;
    }
    case 'REFUND':
      actor =
        actor ||
        (isSlaAutoRefund ? 'EscrowLink SLA Watchdog' : 'EscrowLink Arbiter');
      auditAction = isSlaAutoRefund
        ? 'SLA_EXPIRED_AUTO_REFUND'
        : 'BUYER_REFUNDED';
      detail = isSlaAutoRefund
        ? `SLA ${slaHours}h expired without shipment. Atomic auto-refund of ${formatMinorMoney(
            grossMinor,
            tx.currency
          )} returned to ${tx.buyerName}.`
        : `Arbiter ruled in favor of buyer. Full refund of ${formatMinorMoney(
            grossMinor,
            tx.currency
          )} returned to ${tx.buyerName}.`;
      newLedgerEntry = postRefundEntry(
        entryContext,
        grossMinor,
        payload?.reason?.trim() ||
          (isSlaAutoRefund
            ? `SLA dispatch window (${slaHours}h) expired without shipment`
            : 'Escrow refunded to buyer')
      );
      if (tx.dispute) {
        nextDispute = {
          ...tx.dispute,
          resolvedAt: nowIso,
          resolutionType: 'BUYER_REFUND',
        };
      }
      break;
    case 'RESOLVE_SELLER':
      actor = actor || 'EscrowLink Arbiter';
      auditAction = 'ARBITER_RELEASED_SELLER';
      detail = `Arbiter override: dispute resolved in favor of seller. Net payout of ${formatMinorMoney(
        netMinor,
        tx.currency
      )} released to ${tx.sellerName}.`;
      newLedgerEntry = postReleaseEntry(
        entryContext,
        grossMinor,
        netMinor,
        feeMinor
      );
      if (tx.dispute) {
        nextDispute = {
          ...tx.dispute,
          resolvedAt: nowIso,
          resolutionType: 'SELLER_RELEASE',
        };
      }
      break;
    case 'SPLIT_SETTLEMENT': {
      const priorTb = computeTrialBalance(priorLedgerEntries, tx.currency);
      const vaultMinor =
        priorTb.accounts.ESCROW_VAULT.normalBalanceMinor || grossMinor;
      const sharePct = payload!.sellerSharePct!;
      actor = actor || 'EscrowLink Arbiter';
      const splitRes = buildSplitSettlementEntryAndBreakdown({
        tx,
        entryContext,
        grossVaultMinor: vaultMinor,
        sellerSharePct: sharePct,
        settledBy: actor,
        rationale: payload?.reason?.trim(),
      });
      newLedgerEntry = splitRes.entry;
      auditAction = 'ARBITER_SPLIT_SETTLEMENT';
      detail = splitRes.auditDetail;
      resolvedStatus = sharePct === 0 ? 'REFUNDED' : 'RELEASED';
      const baseDispute = ensureDisputeCase(tx, { openedAt: nowIso });
      nextDispute = {
        ...baseDispute,
        resolvedAt: nowIso,
        resolutionType: splitRes.resolutionType,
        splitSettlement: splitRes.breakdown,
      };
      break;
    }
  }

  const nextLedgerEntries = appendVerifiedLedgerEntry(
    tx,
    priorLedgerEntries,
    newLedgerEntry
  );

  const nextEvent = appendChainedAuditEvent(tx, {
    timestamp: nowIso,
    actor,
    action: auditAction,
    detail,
  });

  const updated: EscrowTransaction = {
    ...tx,
    status: resolvedStatus,
    ...(action === 'FUND'
      ? {
          slaHours,
          fundedAt: nowIso,
          expiresAt: computeSlaExpiresAt(nowIso, slaHours),
        }
      : {}),
    ...(isSlaAutoRefund ? { expiredAutoRefundedAt: nowIso } : {}),
    disputeReason:
      action === 'DISPUTE'
        ? (payload?.reason ?? '').trim()
        : action === 'SPLIT_SETTLEMENT' || action === 'RESOLVE_SELLER'
          ? undefined
          : tx.disputeReason,
    ...(nextDispute ? { dispute: nextDispute } : {}),
    pinAttempts: action === 'RELEASE' ? 0 : tx.pinAttempts,
    pinLocked: action === 'RELEASE' ? false : tx.pinLocked,
    pinLockedAt: action === 'RELEASE' ? undefined : tx.pinLockedAt,
    events: [...tx.events, nextEvent],
    ledgerEntries: nextLedgerEntries,
  };

  return {
    ok: true,
    transaction: updated,
  };
}

export function computeSellerWallet(
  transactions: EscrowTransaction[],
  currency: Currency
): WalletSummary {
  const allEntries: JournalEntry[] = [];
  let pendingEscrowMinor = 0;

  for (const tx of transactions) {
    if (tx.currency !== currency) continue;

    const entries = getTransactionLedgerEntries(tx);
    const txTrialBalance = computeTrialBalance(entries, currency);
    if (!txTrialBalance.isBalanced || txTrialBalance.deltaMinor !== 0) {
      throw new LedgerInvariantError(
        `Transaction ${tx.reference} failed trial balance invariant (Δ=${txTrialBalance.deltaMinor}).`
      );
    }

    allEntries.push(...entries);

    const vaultHeldGrossMinor =
      txTrialBalance.accounts.ESCROW_VAULT.normalBalanceMinor;
    if (vaultHeldGrossMinor > 0) {
      if (isMilestoneEscrow(tx) && tx.milestones) {
        const unreleasedNet = tx.milestones
          .filter((m) => m.status !== 'RELEASED' && m.status !== 'REFUNDED')
          .reduce((acc, m) => acc + m.netMinor, 0);
        pendingEscrowMinor += unreleasedNet;
      } else {
        const { grossMinor, netMinor } = resolveTransactionAmountsMinor(tx);
        if (vaultHeldGrossMinor === grossMinor) {
          pendingEscrowMinor += netMinor;
        } else {
          const stagedSplit = computeFeeSplitMinor(
            vaultHeldGrossMinor,
            DEFAULT_FEE_BPS
          );
          pendingEscrowMinor += stagedSplit.netMinor;
        }
      }
    }
  }

  const globalTrialBalance = computeTrialBalance(allEntries, currency);
  const availableMinor =
    globalTrialBalance.accounts.SELLER_AVAILABLE.normalBalanceMinor;
  const totalReleasedMinor =
    globalTrialBalance.accounts.SELLER_AVAILABLE.creditTotalMinor;
  const vaultGrossMinor =
    globalTrialBalance.accounts.ESCROW_VAULT.normalBalanceMinor;
  const platformFeesMinor =
    globalTrialBalance.accounts.PLATFORM_FEES.normalBalanceMinor;
  const refundedMinor =
    globalTrialBalance.accounts.REFUND_CLEARING.normalBalanceMinor;

  return {
    availableBalance: fromMinorUnits(availableMinor, currency),
    pendingEscrowBalance: fromMinorUnits(pendingEscrowMinor, currency),
    totalReleased: fromMinorUnits(totalReleasedMinor, currency),
    currency,
    availableMinor,
    pendingEscrowMinor,
    totalReleasedMinor,
    vaultGrossMinor,
    platformFeesMinor,
    refundedMinor,
    trialBalanceDeltaMinor: globalTrialBalance.deltaMinor,
    ledgerBalanced: globalTrialBalance.isBalanced,
  };
}

export const SAMPLE_TRANSACTIONS: EscrowTransaction[] = [
  {
    id: 'esc_demo_mbp_01',
    reference: 'ESC-2026-4821',
    title: 'MacBook Pro 14" M3 Pro (512GB) — WhatsApp Commerce',
    category: 'Electronics & High-Ticket Social Commerce',
    buyerName: 'Kévin Ndiaye',
    sellerName: 'Douala Tech Vault SARL',
    amount: 850000,
    feeAmount: 21250,
    netSellerAmount: 828750,
    currency: 'XAF',
    paymentRail: 'mtn_momo',
    status: 'SHIPPED',
    deliveryPin: '482916',
    createdAt: '2026-03-14T09:15:00.000Z',
    events: buildSeedAuditChain('esc_demo_mbp_01', [
      {
        id: 'evt_esc_demo_mbp_01_1',
        timestamp: '2026-03-14T09:15:00.000Z',
        actor: 'Douala Tech Vault SARL',
        action: 'ESCROW_CREATED',
        detail:
          'Escrow contract ESC-2026-4821 initialized for 850 000 XAF (2.5% fee: 21 250 XAF).',
      },
      {
        id: 'evt_esc_demo_mbp_01_2',
        timestamp: '2026-03-14T09:28:00.000Z',
        actor: 'Kévin Ndiaye',
        action: 'ESCROW_FUNDED',
        detail:
          'Buyer locked 850 000 XAF into segregated vault via mtn_momo.',
      },
      {
        id: 'evt_esc_demo_mbp_01_3',
        timestamp: '2026-03-14T13:40:00.000Z',
        actor: 'Douala Tech Vault SARL',
        action: 'DELIVERY_DISPATCHED',
        detail:
          'Courier dispatched from Akwa, Douala to Yaoundé Bastos. Awaiting buyer 6-digit Delivery PIN verification.',
      },
    ]),
    ledgerEntries: [
      postFundingEntry(
        {
          id: 'je_esc_demo_mbp_01_1',
          transactionId: 'esc_demo_mbp_01',
          reference: 'ESC-2026-4821',
          currency: 'XAF',
          timestamp: '2026-03-14T09:28:00.000Z',
        },
        850000,
        'mtn_momo'
      ),
    ],
  },
  {
    id: 'esc_demo_uiux_02',
    reference: 'ESC-2026-7394',
    title: 'Fintech Mobile App Design System — Milestone 2',
    category: 'Freelance & Digital Services',
    buyerName: 'Studio Lumière Paris SAS',
    sellerName: 'Amina Kouyaté (Product Designer)',
    amount: 1800,
    feeAmount: 45,
    netSellerAmount: 1755,
    currency: 'EUR',
    paymentRail: 'card_stripe',
    status: 'FUNDED',
    deliveryPin: '739405',
    createdAt: '2026-03-13T14:05:00.000Z',
    events: buildSeedAuditChain('esc_demo_uiux_02', [
      {
        id: 'evt_esc_demo_uiux_02_1',
        timestamp: '2026-03-13T14:05:00.000Z',
        actor: 'Amina Kouyaté (Product Designer)',
        action: 'ESCROW_CREATED',
        detail:
          'Escrow contract ESC-2026-7394 initialized for €1,800.00 (2.5% fee: €45.00).',
      },
      {
        id: 'evt_esc_demo_uiux_02_2',
        timestamp: '2026-03-13T14:22:00.000Z',
        actor: 'Studio Lumière Paris SAS',
        action: 'ESCROW_FUNDED',
        detail:
          'Buyer locked €1,800.00 into segregated vault via card_stripe.',
      },
    ]),
    ledgerEntries: [
      postFundingEntry(
        {
          id: 'je_esc_demo_uiux_02_1',
          transactionId: 'esc_demo_uiux_02',
          reference: 'ESC-2026-7394',
          currency: 'EUR',
          timestamp: '2026-03-13T14:22:00.000Z',
        },
        180000,
        'card_stripe'
      ),
    ],
  },
  {
    id: 'esc_demo_logi_03',
    reference: 'ESC-2026-9108',
    title: 'Solar Inverter Import Batch (12 Units) — Container #CM-409',
    category: 'B2B Cross-Border Logistics',
    buyerName: 'Helios Energy Cameroun',
    sellerName: 'Shenzhen VoltGrid Export Ltd.',
    amount: 3200,
    feeAmount: 80,
    netSellerAmount: 3120,
    currency: 'USD',
    paymentRail: 'card_stripe',
    status: 'DISPUTED',
    deliveryPin: '910842',
    createdAt: '2026-03-10T08:00:00.000Z',
    disputeReason:
      '2 of 12 inverter crates arrived with damaged outer seals at Kribi Port inspection; buyer requests verification before release.',
    dispute: {
      id: 'dsp_esc_demo_logi_03_1',
      openedBy: 'buyer',
      openedByName: 'Helios Energy Cameroun',
      openedAt: '2026-03-12T11:30:00.000Z',
      reason:
        '2 of 12 inverter crates arrived with damaged outer seals at Kribi Port inspection; buyer requests verification before release.',
      evidence: [
        {
          id: 'evd_esc_demo_logi_03_1',
          submittedBy: 'buyer',
          actorName: 'Helios Energy Cameroun',
          type: 'inspection_report',
          title: 'Kribi Port Customs Inspection Photos & Seal Log',
          description:
            'Photographic seal audit confirming outer pallet damage on crates #7 and #11 while 10 units remain factory sealed.',
          fileName: 'kribi-port-inspection-cm409.pdf',
          fileSizeBytes: 428190,
          sha256Hash: computeDisputeEvidenceHash({
            transactionId: 'esc_demo_logi_03',
            submittedBy: 'buyer',
            type: 'inspection_report',
            title: 'Kribi Port Customs Inspection Photos & Seal Log',
            description:
              'Photographic seal audit confirming outer pallet damage on crates #7 and #11 while 10 units remain factory sealed.',
            fileName: 'kribi-port-inspection-cm409.pdf',
            fileSizeBytes: 428190,
            submittedAt: '2026-03-12T11:32:00.000Z',
          }),
          submittedAt: '2026-03-12T11:32:00.000Z',
        },
        {
          id: 'evd_esc_demo_logi_03_2',
          submittedBy: 'seller',
          actorName: 'Shenzhen VoltGrid Export Ltd.',
          type: 'document',
          title: 'Pre-Shipment SGS Packing Certificate & Bill of Lading',
          description:
            'Signed SGS pre-loading inspection and clean Bill of Lading verifying all 12 inverters passed QA before vessel departure.',
          fileName: 'sgs-bol-cm409.pdf',
          fileSizeBytes: 312450,
          sha256Hash: computeDisputeEvidenceHash({
            transactionId: 'esc_demo_logi_03',
            submittedBy: 'seller',
            type: 'document',
            title: 'Pre-Shipment SGS Packing Certificate & Bill of Lading',
            description:
              'Signed SGS pre-loading inspection and clean Bill of Lading verifying all 12 inverters passed QA before vessel departure.',
            fileName: 'sgs-bol-cm409.pdf',
            fileSizeBytes: 312450,
            submittedAt: '2026-03-12T14:10:00.000Z',
          }),
          submittedAt: '2026-03-12T14:10:00.000Z',
        },
      ],
      messages: [
        {
          id: 'msg_esc_demo_logi_03_1',
          senderRole: 'buyer',
          senderName: 'Helios Energy Cameroun',
          body: '10 units tested OK at port customs; 2 crates need partial replacement or 40% credit.',
          sentAt: '2026-03-12T11:35:00.000Z',
          evidenceId: 'evd_esc_demo_logi_03_1',
        },
        {
          id: 'msg_esc_demo_logi_03_2',
          senderRole: 'seller',
          senderName: 'Shenzhen VoltGrid Export Ltd.',
          body: 'SGS report confirms intact shipment at Shenzhen port; open to Arbiter 60/40 or 80/20 settlement after bench test.',
          sentAt: '2026-03-12T14:15:00.000Z',
          evidenceId: 'evd_esc_demo_logi_03_2',
        },
      ],
    },
    events: buildSeedAuditChain('esc_demo_logi_03', [
      {
        id: 'evt_esc_demo_logi_03_1',
        timestamp: '2026-03-10T08:00:00.000Z',
        actor: 'Shenzhen VoltGrid Export Ltd.',
        action: 'ESCROW_CREATED',
        detail:
          'Escrow contract ESC-2026-9108 initialized for $3,200.00 (2.5% fee: $80.00).',
      },
      {
        id: 'evt_esc_demo_logi_03_2',
        timestamp: '2026-03-10T09:12:00.000Z',
        actor: 'Helios Energy Cameroun',
        action: 'ESCROW_FUNDED',
        detail:
          'Buyer locked $3,200.00 into segregated vault via card_stripe.',
      },
      {
        id: 'evt_esc_demo_logi_03_3',
        timestamp: '2026-03-11T16:45:00.000Z',
        actor: 'Shenzhen VoltGrid Export Ltd.',
        action: 'DELIVERY_DISPATCHED',
        detail:
          'Bill of Lading uploaded for Kribi Deep Sea Port arrival. Awaiting buyer 6-digit Delivery PIN verification.',
      },
      {
        id: 'evt_esc_demo_logi_03_4',
        timestamp: '2026-03-12T11:30:00.000Z',
        actor: 'Helios Energy Cameroun',
        action: 'DISPUTE_OPENED',
        detail:
          'Settlement frozen and escalated to EscrowLink Arbiter. Reason: "2 of 12 inverter crates arrived with damaged outer seals at Kribi Port inspection; buyer requests verification before release."',
      },
    ]),
    ledgerEntries: [
      postFundingEntry(
        {
          id: 'je_esc_demo_logi_03_1',
          transactionId: 'esc_demo_logi_03',
          reference: 'ESC-2026-9108',
          currency: 'USD',
          timestamp: '2026-03-10T09:12:00.000Z',
        },
        320000,
        'card_stripe'
      ),
    ],
  },
];
