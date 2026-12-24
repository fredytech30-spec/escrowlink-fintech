import type {
  AccountBalanceRow,
  AccountCode,
  AccountDefinition,
  Currency,
  EscrowTransaction,
  JournalEntry,
  JournalEntryType,
  JournalPosting,
  PostingDirection,
  TrialBalance,
} from './types';

/**
 * Minor-unit scale per supported ISO 4217 currency.
 * XAF has 0 decimal places (1 unit = 1 minor unit); EUR & USD use 2 decimals (cents).
 */
export const CURRENCY_DECIMALS: Readonly<Record<Currency, number>> = {
  XAF: 0,
  EUR: 2,
  USD: 2,
};

export const CURRENCY_SCALE: Readonly<Record<Currency, number>> = {
  XAF: 1,
  EUR: 100,
  USD: 100,
};

export const DEFAULT_FEE_BPS = 250; // 2.50%

export const ACCOUNT_CODES: readonly AccountCode[] = [
  'BUYER_CLEARING',
  'ESCROW_VAULT',
  'SELLER_AVAILABLE',
  'PLATFORM_FEES',
  'PAYOUT_SETTLEMENT',
  'REFUND_CLEARING',
] as const;

export const CHART_OF_ACCOUNTS: Readonly<Record<AccountCode, AccountDefinition>> = {
  BUYER_CLEARING: {
    code: 'BUYER_CLEARING',
    label: 'Buyer Clearing',
    category: 'ASSET',
    normalSide: 'DEBIT',
    description: 'Inbound buyer funds captured from Mobile Money or card rails.',
  },
  ESCROW_VAULT: {
    code: 'ESCROW_VAULT',
    label: 'Segregated Escrow Vault',
    category: 'LIABILITY',
    normalSide: 'CREDIT',
    description: 'Ring-fenced fiduciary funds locked pending delivery verification.',
  },
  SELLER_AVAILABLE: {
    code: 'SELLER_AVAILABLE',
    label: 'Seller Available Wallet',
    category: 'LIABILITY',
    normalSide: 'CREDIT',
    description: 'Vested net seller proceeds eligible for instant withdrawal.',
  },
  PLATFORM_FEES: {
    code: 'PLATFORM_FEES',
    label: 'Platform Fee Revenue',
    category: 'REVENUE',
    normalSide: 'CREDIT',
    description: 'EscrowLink commission revenue recognized upon settlement release.',
  },
  PAYOUT_SETTLEMENT: {
    code: 'PAYOUT_SETTLEMENT',
    label: 'Payout Settlement Rail',
    category: 'LIABILITY',
    normalSide: 'CREDIT',
    description: 'Outbound disbursements settled to MTN MoMo, Orange Money, or SEPA.',
  },
  REFUND_CLEARING: {
    code: 'REFUND_CLEARING',
    label: 'Refund Clearing Rail',
    category: 'LIABILITY',
    normalSide: 'CREDIT',
    description: 'Outbound buyer refunds returned upon cancellation, SLA expiry, or dispute.',
  },
};

export class LedgerInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LedgerInvariantError';
  }
}

/**
 * Validates that a minor-unit amount is a finite, non-negative safe integer.
 */
export function assertMinorAmount(
  amountMinor: number,
  label = 'amountMinor',
  { allowZero = false }: { allowZero?: boolean } = {}
): number {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new LedgerInvariantError(
      `${label} must be a safe integer in minor units; received ${String(amountMinor)}.`
    );
  }
  if (allowZero ? amountMinor < 0 : amountMinor <= 0) {
    throw new LedgerInvariantError(
      `${label} must be ${allowZero ? 'non-negative' : 'strictly positive'}; received ${amountMinor}.`
    );
  }
  return amountMinor;
}

/**
 * Converts a major-unit monetary value (e.g. 1800.50 EUR) into integer minor units (180050).
 * Only intended at external input boundaries; internal ledger arithmetic never uses floats.
 */
export function toMinorUnits(majorAmount: number, currency: Currency): number {
  if (!Number.isFinite(majorAmount)) {
    throw new LedgerInvariantError(`Invalid monetary amount: ${String(majorAmount)}.`);
  }
  const scale = CURRENCY_SCALE[currency];
  const minor = Math.round(majorAmount * scale);
  return assertMinorAmount(minor, 'toMinorUnits', { allowZero: true });
}

/**
 * Converts integer minor units back to major units for external display/interop.
 */
export function fromMinorUnits(amountMinor: number, currency: Currency): number {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new LedgerInvariantError(
      `fromMinorUnits requires a safe integer; received ${String(amountMinor)}.`
    );
  }
  return amountMinor / CURRENCY_SCALE[currency];
}

/**
 * Formats integer minor units without floating-point rounding drift.
 */
export function formatMinorMoney(amountMinor: number, currency: Currency): string {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new LedgerInvariantError(
      `formatMinorMoney requires a safe integer; received ${String(amountMinor)}.`
    );
  }

  const isNegative = amountMinor < 0;
  const abs = Math.abs(amountMinor);
  const sign = isNegative ? '-' : '';

  if (currency === 'XAF') {
    const grouped = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return `${sign}${grouped} XAF`;
  }

  const majorInt = Math.trunc(abs / 100);
  const minorPart = String(abs % 100).padStart(2, '0');
  const groupedInt = majorInt.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  if (currency === 'EUR') {
    return `${sign}€${groupedInt}.${minorPart}`;
  }
  return `${sign}$${groupedInt}.${minorPart}`;
}

/**
 * Computes platform fee and net seller proceeds using exact integer BigInt arithmetic
 * so that `feeMinor + netMinor === grossMinor` holds unconditionally.
 */
export function computeFeeSplitMinor(
  grossMinor: number,
  feeBps: number = DEFAULT_FEE_BPS
): { grossMinor: number; feeMinor: number; netMinor: number } {
  assertMinorAmount(grossMinor, 'grossMinor', { allowZero: true });
  if (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps > 10_000) {
    throw new LedgerInvariantError(
      `feeBps must be an integer between 0 and 10000; received ${String(feeBps)}.`
    );
  }

  const feeBig = (BigInt(grossMinor) * BigInt(feeBps) + BigInt(5000)) / BigInt(10000);
  const feeMinor = Number(feeBig);
  const netMinor = grossMinor - feeMinor;

  return { grossMinor, feeMinor, netMinor };
}

export type MilestoneAllocationMinor = {
  percentage: number;
  grossMinor: number;
  feeMinor: number;
  netMinor: number;
};

function distributeByLargestRemainder(
  totalMinor: number,
  weights: readonly number[],
  weightSum: number
): number[] {
  if (weights.length === 0) return [];
  if (totalMinor === 0 || weightSum <= 0) {
    return weights.map(() => 0);
  }

  const totalBig = BigInt(totalMinor);
  const weightSumBig = BigInt(weightSum);
  const alloc = new Array<number>(weights.length);
  const remainders: { index: number; remainder: bigint }[] = [];
  let allocated = 0;

  for (let i = 0; i < weights.length; i += 1) {
    const raw = totalBig * BigInt(weights[i]);
    const quotient = Number(raw / weightSumBig);
    alloc[i] = quotient;
    allocated += quotient;
    remainders.push({ index: i, remainder: raw % weightSumBig });
  }

  const leftover = totalMinor - allocated;
  if (leftover > 0) {
    remainders.sort((a, b) => {
      if (a.remainder > b.remainder) return -1;
      if (a.remainder < b.remainder) return 1;
      return a.index - b.index;
    });
    for (let k = 0; k < leftover; k += 1) {
      alloc[remainders[k].index] += 1;
    }
  }

  return alloc;
}

/**
 * Allocates `grossMinor` and contract `feeMinor` proportionally across integer milestone
 * percentages (summing to 100%) using BigInt Hamilton largest-remainder arithmetic so that:
 * - sum(grossMinor) === contract grossMinor
 * - sum(feeMinor) === contract feeMinor
 * - sum(netMinor) === contract netMinor
 * - feeMinor + netMinor === grossMinor for every milestone
 */
export function allocateMilestoneAmountsMinor(
  grossMinor: number,
  percentages: readonly number[],
  feeBps: number = DEFAULT_FEE_BPS
): MilestoneAllocationMinor[] {
  assertMinorAmount(grossMinor, 'grossMinor');
  if (!Array.isArray(percentages) || percentages.length === 0) {
    throw new LedgerInvariantError('At least one milestone percentage is required.');
  }

  let pctSum = 0;
  for (let i = 0; i < percentages.length; i += 1) {
    const pct = percentages[i];
    if (!Number.isSafeInteger(pct) || pct <= 0 || pct > 100) {
      throw new LedgerInvariantError(
        `Milestone ${i + 1} percentage must be an integer between 1 and 100; received ${String(pct)}.`
      );
    }
    pctSum += pct;
  }
  if (pctSum !== 100) {
    throw new LedgerInvariantError(
      `Milestone percentages must sum to 100%; received ${pctSum}%.`
    );
  }

  const { feeMinor: totalFeeMinor } = computeFeeSplitMinor(grossMinor, feeBps);
  const grossAlloc = distributeByLargestRemainder(grossMinor, percentages, 100);
  const feeAlloc = distributeByLargestRemainder(totalFeeMinor, grossAlloc, grossMinor);

  return percentages.map((pct, idx) => {
    const mGross = grossAlloc[idx];
    const mFee = Math.min(mGross, feeAlloc[idx]);
    return {
      percentage: pct,
      grossMinor: mGross,
      feeMinor: mFee,
      netMinor: mGross - mFee,
    };
  });
}

export type PostingInput = {
  account: AccountCode;
  direction: PostingDirection;
  amountMinor: number;
};

export type CreateJournalEntryInput = {
  id?: string;
  transactionId: string;
  reference: string;
  entryType: JournalEntryType;
  timestamp?: string;
  currency: Currency;
  description: string;
  postings: PostingInput[];
};

function isValidAccountCode(code: string): code is AccountCode {
  return Object.prototype.hasOwnProperty.call(CHART_OF_ACCOUNTS, code);
}

/**
 * Builds and validates an immutable double-entry JournalEntry.
 * Rejects empty postings, non-integer/non-positive amounts, unknown accounts,
 * or any imbalance where `sum(DEBIT) !== sum(CREDIT)`.
 */
export function createJournalEntry(input: CreateJournalEntryInput): JournalEntry {
  if (!input.transactionId.trim()) {
    throw new LedgerInvariantError('JournalEntry requires a non-empty transactionId.');
  }
  if (!input.reference.trim()) {
    throw new LedgerInvariantError('JournalEntry requires a non-empty reference.');
  }
  if (!Array.isArray(input.postings) || input.postings.length < 2) {
    throw new LedgerInvariantError(
      'Double-entry accounting requires at least 2 postings per JournalEntry.'
    );
  }

  const timestamp = input.timestamp ?? new Date().toISOString();
  const entryId =
    input.id?.trim() ||
    `je_${input.transactionId}_${input.entryType.toLowerCase()}_${timestamp}`;

  let totalDebitMinor = 0;
  let totalCreditMinor = 0;

  const postings: JournalPosting[] = input.postings.map((p, index) => {
    if (!isValidAccountCode(p.account)) {
      throw new LedgerInvariantError(`Unknown account code: ${String(p.account)}.`);
    }
    if (p.direction !== 'DEBIT' && p.direction !== 'CREDIT') {
      throw new LedgerInvariantError(`Invalid posting direction: ${String(p.direction)}.`);
    }

    const amountMinor = assertMinorAmount(
      p.amountMinor,
      `postings[${index}].amountMinor (${p.account})`
    );

    if (p.direction === 'DEBIT') {
      totalDebitMinor += amountMinor;
    } else {
      totalCreditMinor += amountMinor;
    }

    if (!Number.isSafeInteger(totalDebitMinor) || !Number.isSafeInteger(totalCreditMinor)) {
      throw new LedgerInvariantError('Ledger total exceeded Number.MAX_SAFE_INTEGER.');
    }

    return {
      id: `${entryId}_p${index + 1}`,
      account: p.account,
      direction: p.direction,
      amountMinor,
      currency: input.currency,
    };
  });

  if (totalDebitMinor !== totalCreditMinor) {
    throw new LedgerInvariantError(
      `Unbalanced JournalEntry (${input.entryType} for ${input.reference}): ` +
        `debit=${totalDebitMinor} !== credit=${totalCreditMinor} ` +
        `(Δ=${totalDebitMinor - totalCreditMinor}).`
    );
  }

  return {
    id: entryId,
    transactionId: input.transactionId,
    reference: input.reference,
    entryType: input.entryType,
    timestamp,
    currency: input.currency,
    description: input.description,
    postings,
    totalDebitMinor,
    totalCreditMinor,
    balanced: true,
  };
}

/**
 * Verifies an existing JournalEntry's structural and double-entry invariants.
 */
export function verifyJournalEntry(entry: JournalEntry): {
  ok: boolean;
  deltaMinor: number;
  error?: string;
} {
  if (!Array.isArray(entry.postings) || entry.postings.length < 2) {
    return {
      ok: false,
      deltaMinor: 0,
      error: `Entry ${entry.id} has fewer than 2 postings.`,
    };
  }

  let debitSum = 0;
  let creditSum = 0;

  for (const posting of entry.postings) {
    if (!isValidAccountCode(posting.account)) {
      return {
        ok: false,
        deltaMinor: 0,
        error: `Entry ${entry.id} references unknown account ${String(posting.account)}.`,
      };
    }
    if (posting.currency !== entry.currency) {
      return {
        ok: false,
        deltaMinor: 0,
        error: `Entry ${entry.id} mixes currencies (${posting.currency} vs ${entry.currency}).`,
      };
    }
    if (!Number.isSafeInteger(posting.amountMinor) || posting.amountMinor <= 0) {
      return {
        ok: false,
        deltaMinor: 0,
        error: `Entry ${entry.id} contains non-positive or non-integer amount ${String(posting.amountMinor)}.`,
      };
    }
    if (posting.direction === 'DEBIT') {
      debitSum += posting.amountMinor;
    } else if (posting.direction === 'CREDIT') {
      creditSum += posting.amountMinor;
    } else {
      return {
        ok: false,
        deltaMinor: 0,
        error: `Entry ${entry.id} has invalid posting direction ${String(posting.direction)}.`,
      };
    }
  }

  const deltaMinor = debitSum - creditSum;
  if (
    deltaMinor !== 0 ||
    debitSum !== entry.totalDebitMinor ||
    creditSum !== entry.totalCreditMinor ||
    !entry.balanced
  ) {
    return {
      ok: false,
      deltaMinor,
      error: `Entry ${entry.id} fails double-entry invariant (debit=${debitSum}, credit=${creditSum}, Δ=${deltaMinor}).`,
    };
  }

  return { ok: true, deltaMinor: 0 };
}

export type LifecycleEntryContext = {
  id?: string;
  transactionId: string;
  reference: string;
  currency: Currency;
  timestamp?: string;
};

/**
 * Buyer locks `grossMinor` into the segregated Escrow Vault.
 * DEBIT BUYER_CLEARING / CREDIT ESCROW_VAULT.
 */
export function postFundingEntry(
  ctx: LifecycleEntryContext,
  grossMinor: number,
  paymentRailLabel?: string
): JournalEntry {
  assertMinorAmount(grossMinor, 'grossMinor');
  const via = paymentRailLabel ? ` via ${paymentRailLabel}` : '';
  return createJournalEntry({
    ...ctx,
    entryType: 'ESCROW_FUNDING',
    description: `Lock ${formatMinorMoney(grossMinor, ctx.currency)} into ESCROW_VAULT${via}.`,
    postings: [
      { account: 'BUYER_CLEARING', direction: 'DEBIT', amountMinor: grossMinor },
      { account: 'ESCROW_VAULT', direction: 'CREDIT', amountMinor: grossMinor },
    ],
  });
}

/**
 * Releases escrowed funds to Seller Available + Platform Fees.
 * DEBIT ESCROW_VAULT (gross) / CREDIT SELLER_AVAILABLE (net) + CREDIT PLATFORM_FEES (fee).
 */
export function postReleaseEntry(
  ctx: LifecycleEntryContext,
  grossMinor: number,
  netSellerMinor: number,
  feeMinor: number,
  milestoneLabel?: string
): JournalEntry {
  assertMinorAmount(grossMinor, 'grossMinor');
  assertMinorAmount(netSellerMinor, 'netSellerMinor', { allowZero: true });
  assertMinorAmount(feeMinor, 'feeMinor', { allowZero: true });

  if (netSellerMinor + feeMinor !== grossMinor) {
    throw new LedgerInvariantError(
      `Release conservation violated: net(${netSellerMinor}) + fee(${feeMinor}) !== gross(${grossMinor}).`
    );
  }

  const postings: PostingInput[] = [
    { account: 'ESCROW_VAULT', direction: 'DEBIT', amountMinor: grossMinor },
  ];
  if (netSellerMinor > 0) {
    postings.push({
      account: 'SELLER_AVAILABLE',
      direction: 'CREDIT',
      amountMinor: netSellerMinor,
    });
  }
  if (feeMinor > 0) {
    postings.push({
      account: 'PLATFORM_FEES',
      direction: 'CREDIT',
      amountMinor: feeMinor,
    });
  }

  const prefix = milestoneLabel ? `[${milestoneLabel}] ` : '';
  return createJournalEntry({
    ...ctx,
    entryType: 'ESCROW_RELEASE',
    description: `${prefix}Release ${formatMinorMoney(netSellerMinor, ctx.currency)} to seller (fee ${formatMinorMoney(feeMinor, ctx.currency)}).`,
    postings,
  });
}

/**
 * Refunds escrowed funds back to the buyer.
 * DEBIT ESCROW_VAULT / CREDIT REFUND_CLEARING.
 */
export function postRefundEntry(
  ctx: LifecycleEntryContext,
  refundMinor: number,
  reason?: string
): JournalEntry {
  assertMinorAmount(refundMinor, 'refundMinor');
  const suffix = reason ? ` (${reason})` : '';
  return createJournalEntry({
    ...ctx,
    entryType: 'ESCROW_REFUND',
    description: `Refund ${formatMinorMoney(refundMinor, ctx.currency)} to buyer${suffix}.`,
    postings: [
      { account: 'ESCROW_VAULT', direction: 'DEBIT', amountMinor: refundMinor },
      { account: 'REFUND_CLEARING', direction: 'CREDIT', amountMinor: refundMinor },
    ],
  });
}

/**
 * Settles vested seller proceeds to an external payout rail.
 * DEBIT SELLER_AVAILABLE / CREDIT PAYOUT_SETTLEMENT.
 */
export function postPayoutEntry(
  ctx: LifecycleEntryContext,
  payoutMinor: number,
  railLabel?: string
): JournalEntry {
  assertMinorAmount(payoutMinor, 'payoutMinor');
  const via = railLabel ? ` via ${railLabel}` : '';
  return createJournalEntry({
    ...ctx,
    entryType: 'SELLER_PAYOUT',
    description: `Disburse ${formatMinorMoney(payoutMinor, ctx.currency)} to seller${via}.`,
    postings: [
      { account: 'SELLER_AVAILABLE', direction: 'DEBIT', amountMinor: payoutMinor },
      { account: 'PAYOUT_SETTLEMENT', direction: 'CREDIT', amountMinor: payoutMinor },
    ],
  });
}

/**
 * Arbiter Split Settlement dividing escrowed funds between seller, platform fee, and buyer refund.
 * DEBIT ESCROW_VAULT (gross) / CREDIT SELLER_AVAILABLE + CREDIT PLATFORM_FEES + CREDIT REFUND_CLEARING.
 */
export function postSplitSettlementEntry(
  ctx: LifecycleEntryContext,
  params: {
    grossMinor: number;
    sellerNetMinor: number;
    feeMinor: number;
    buyerRefundMinor: number;
  }
): JournalEntry {
  const { grossMinor, sellerNetMinor, feeMinor, buyerRefundMinor } = params;
  assertMinorAmount(grossMinor, 'grossMinor');
  assertMinorAmount(sellerNetMinor, 'sellerNetMinor', { allowZero: true });
  assertMinorAmount(feeMinor, 'feeMinor', { allowZero: true });
  assertMinorAmount(buyerRefundMinor, 'buyerRefundMinor', { allowZero: true });

  if (sellerNetMinor + feeMinor + buyerRefundMinor !== grossMinor) {
    throw new LedgerInvariantError(
      `Split settlement conservation violated: ` +
        `${sellerNetMinor} + ${feeMinor} + ${buyerRefundMinor} !== ${grossMinor}.`
    );
  }

  const postings: PostingInput[] = [
    { account: 'ESCROW_VAULT', direction: 'DEBIT', amountMinor: grossMinor },
  ];
  if (sellerNetMinor > 0) {
    postings.push({
      account: 'SELLER_AVAILABLE',
      direction: 'CREDIT',
      amountMinor: sellerNetMinor,
    });
  }
  if (feeMinor > 0) {
    postings.push({
      account: 'PLATFORM_FEES',
      direction: 'CREDIT',
      amountMinor: feeMinor,
    });
  }
  if (buyerRefundMinor > 0) {
    postings.push({
      account: 'REFUND_CLEARING',
      direction: 'CREDIT',
      amountMinor: buyerRefundMinor,
    });
  }

  return createJournalEntry({
    ...ctx,
    entryType: 'SPLIT_SETTLEMENT',
    description:
      `Arbiter split settlement: seller ${formatMinorMoney(sellerNetMinor, ctx.currency)}, ` +
      `fee ${formatMinorMoney(feeMinor, ctx.currency)}, buyer refund ${formatMinorMoney(buyerRefundMinor, ctx.currency)}.`,
    postings,
  });
}

function createEmptyAccountRow(
  account: AccountCode,
  currency: Currency
): AccountBalanceRow {
  return {
    account,
    currency,
    debitTotalMinor: 0,
    creditTotalMinor: 0,
    netMinor: 0,
    normalBalanceMinor: 0,
  };
}

/**
 * Computes a complete per-currency Trial Balance across all 6 chart-of-accounts buckets
 * and enforces the continuous double-entry invariant `deltaMinor === 0`.
 */
export function computeTrialBalance(
  entries: readonly JournalEntry[],
  currency: Currency
): TrialBalance {
  const accounts = {} as Record<AccountCode, AccountBalanceRow>;
  for (const code of ACCOUNT_CODES) {
    accounts[code] = createEmptyAccountRow(code, currency);
  }

  let totalDebitMinor = 0;
  let totalCreditMinor = 0;
  let entryCount = 0;

  for (const entry of entries) {
    if (entry.currency !== currency) continue;

    const check = verifyJournalEntry(entry);
    if (!check.ok) {
      throw new LedgerInvariantError(check.error ?? `Corrupted JournalEntry ${entry.id}.`);
    }

    entryCount += 1;
    for (const posting of entry.postings) {
      const row = accounts[posting.account];
      if (posting.direction === 'DEBIT') {
        row.debitTotalMinor += posting.amountMinor;
        totalDebitMinor += posting.amountMinor;
      } else {
        row.creditTotalMinor += posting.amountMinor;
        totalCreditMinor += posting.amountMinor;
      }
    }
  }

  for (const code of ACCOUNT_CODES) {
    const row = accounts[code];
    row.netMinor = row.debitTotalMinor - row.creditTotalMinor;
    row.normalBalanceMinor =
      CHART_OF_ACCOUNTS[code].normalSide === 'DEBIT'
        ? row.debitTotalMinor - row.creditTotalMinor
        : row.creditTotalMinor - row.debitTotalMinor;
  }

  const deltaMinor = totalDebitMinor - totalCreditMinor;

  return {
    currency,
    totalDebitMinor,
    totalCreditMinor,
    deltaMinor,
    isBalanced: deltaMinor === 0,
    entryCount,
    accounts,
  };
}

export type TransactionMinorAmounts = {
  grossMinor: number;
  feeMinor: number;
  netMinor: number;
};

/**
 * Resolves exact minor-unit integer amounts (`grossMinor`, `feeMinor`, `netMinor`)
 * for an EscrowTransaction without floating-point arithmetic, enforcing `feeMinor + netMinor === grossMinor`.
 */
export function resolveTransactionAmountsMinor(
  tx: Pick<EscrowTransaction, 'amount' | 'feeAmount' | 'netSellerAmount' | 'currency'>,
  feeBps: number = DEFAULT_FEE_BPS
): TransactionMinorAmounts {
  const grossMinor = toMinorUnits(Math.max(0, tx.amount), tx.currency);
  const rawFeeMinor = toMinorUnits(Math.max(0, tx.feeAmount), tx.currency);
  const rawNetMinor = toMinorUnits(Math.max(0, tx.netSellerAmount), tx.currency);

  if (rawFeeMinor + rawNetMinor === grossMinor) {
    return {
      grossMinor,
      feeMinor: rawFeeMinor,
      netMinor: rawNetMinor,
    };
  }

  return computeFeeSplitMinor(grossMinor, feeBps);
}

/**
 * Derives canonical double-entry JournalEntries from an EscrowTransaction's current status
 * when explicit `ledgerEntries` are absent (e.g., legacy persisted client snapshots).
 */
export function deriveCanonicalLedgerEntries(
  tx: Pick<
    EscrowTransaction,
    | 'id'
    | 'reference'
    | 'currency'
    | 'paymentRail'
    | 'status'
    | 'amount'
    | 'feeAmount'
    | 'netSellerAmount'
    | 'createdAt'
    | 'disputeReason'
    | 'dispute'
    | 'events'
    | 'milestones'
  >
): JournalEntry[] {
  const { grossMinor, feeMinor, netMinor } = resolveTransactionAmountsMinor(tx);
  if (grossMinor === 0 || tx.status === 'CREATED') {
    return [];
  }

  const events = Array.isArray(tx.events) ? tx.events : [];
  const fundedAt =
    events.find((ev) => ev.action === 'ESCROW_FUNDED')?.timestamp ?? tx.createdAt;

  const entries: JournalEntry[] = [
    postFundingEntry(
      {
        id: `je_${tx.id}_1`,
        transactionId: tx.id,
        reference: tx.reference,
        currency: tx.currency,
        timestamp: fundedAt,
      },
      grossMinor,
      tx.paymentRail
    ),
  ];

  const milestones = Array.isArray(tx.milestones) ? tx.milestones : [];
  if (milestones.length > 0) {
    let releasedGrossTotal = 0;
    for (const ms of milestones) {
      if (ms.status === 'RELEASED') {
        releasedGrossTotal += ms.amountMinor;
        entries.push(
          postReleaseEntry(
            {
              id: `je_${tx.id}_${entries.length + 1}`,
              transactionId: tx.id,
              reference: tx.reference,
              currency: tx.currency,
              timestamp: ms.releasedAt ?? tx.createdAt,
            },
            ms.amountMinor,
            ms.netMinor,
            ms.feeMinor,
            `Milestone ${ms.index}/${milestones.length} (${ms.percentage}%)`
          )
        );
      }
    }

    if (tx.status === 'REFUNDED') {
      const remainingRefundMinor = grossMinor - releasedGrossTotal;
      if (remainingRefundMinor > 0) {
        const refundedAt =
          events.find((ev) => ev.action === 'BUYER_REFUNDED')?.timestamp ??
          tx.createdAt;
        entries.push(
          postRefundEntry(
            {
              id: `je_${tx.id}_${entries.length + 1}`,
              transactionId: tx.id,
              reference: tx.reference,
              currency: tx.currency,
              timestamp: refundedAt,
            },
            remainingRefundMinor,
            tx.disputeReason || 'Escrow refunded to buyer'
          )
        );
      }
    }

    return entries;
  }

  const split = tx.dispute?.splitSettlement;
  if (split && split.grossVaultMinor > 0 && split.sellerSharePct > 0 && split.sellerSharePct < 100) {
    entries.push(
      postSplitSettlementEntry(
        {
          id: `je_${tx.id}_2`,
          transactionId: tx.id,
          reference: tx.reference,
          currency: tx.currency,
          timestamp: split.settledAt,
        },
        {
          grossMinor: split.grossVaultMinor,
          sellerNetMinor: split.sellerNetMinor,
          feeMinor: split.feeMinor,
          buyerRefundMinor: split.buyerRefundMinor,
        }
      )
    );
    return entries;
  }

  if (tx.status === 'RELEASED') {
    const releasedAt =
      events.find(
        (ev) =>
          ev.action === 'FUNDS_RELEASED' || ev.action === 'ARBITER_RELEASED_SELLER'
      )?.timestamp ?? tx.createdAt;

    entries.push(
      postReleaseEntry(
        {
          id: `je_${tx.id}_2`,
          transactionId: tx.id,
          reference: tx.reference,
          currency: tx.currency,
          timestamp: releasedAt,
        },
        grossMinor,
        netMinor,
        feeMinor
      )
    );
  } else if (tx.status === 'REFUNDED') {
    const refundedAt =
      events.find((ev) => ev.action === 'BUYER_REFUNDED')?.timestamp ??
      tx.createdAt;

    entries.push(
      postRefundEntry(
        {
          id: `je_${tx.id}_2`,
          transactionId: tx.id,
          reference: tx.reference,
          currency: tx.currency,
          timestamp: refundedAt,
        },
        grossMinor,
        tx.disputeReason || 'Escrow refunded to buyer'
      )
    );
  }

  return entries;
}

/**
 * Returns verified double-entry JournalEntries for an EscrowTransaction,
 * validating every stored entry or deriving canonical entries for legacy snapshots.
 */
export function getTransactionLedgerEntries(
  tx: EscrowTransaction
): JournalEntry[] {
  if (Array.isArray(tx.ledgerEntries) && tx.ledgerEntries.length > 0) {
    for (const entry of tx.ledgerEntries) {
      if (entry.currency !== tx.currency) {
        throw new LedgerInvariantError(
          `JournalEntry ${entry.id} currency (${entry.currency}) mismatches transaction ${tx.reference} (${tx.currency}).`
        );
      }
      const check = verifyJournalEntry(entry);
      if (!check.ok) {
        throw new LedgerInvariantError(
          check.error ?? `Corrupted JournalEntry ${entry.id} on ${tx.reference}.`
        );
      }
    }
    return [...tx.ledgerEntries];
  }

  return deriveCanonicalLedgerEntries(tx);
}
