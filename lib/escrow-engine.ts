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
  computeFeeSplitMinor,
  computeTrialBalance,
  formatMinorMoney,
  fromMinorUnits,
  getTransactionLedgerEntries,
  postFundingEntry,
  postRefundEntry,
  postReleaseEntry,
  resolveTransactionAmountsMinor,
  toMinorUnits,
  verifyJournalEntry,
} from './ledger.ts';
import type {
  AuditEvent,
  Currency,
  EscrowStatus,
  EscrowTransaction,
  JournalEntry,
  PaymentRail,
  PinGuardErrorCode,
  WalletSummary,
} from './types';

export const ESCROW_FEE_RATE = DEFAULT_FEE_BPS / 10_000;

export type EscrowAction =
  | 'FUND'
  | 'SHIP'
  | 'RELEASE'
  | 'DISPUTE'
  | 'REFUND'
  | 'RESOLVE_SELLER';

export type CreateEscrowInput = {
  title: string;
  category: string;
  buyerName: string;
  sellerName: string;
  amount: number;
  currency: Currency;
  paymentRail: PaymentRail;
};

export type TransitionPayload = {
  pin?: string;
  reason?: string;
  actorName?: string;
};

export type TransitionCode =
  | PinGuardErrorCode
  | 'ALREADY_IN_STATE'
  | 'INVALID_TRANSITION'
  | 'DISPUTE_REASON_REQUIRED';

export type TransitionResult = {
  ok: boolean;
  error?: string;
  code?: TransitionCode;
  remainingAttempts?: number;
  transaction: EscrowTransaction;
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
  const deliveryPin = buildDeterministicPin(seed);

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
    )} (2.5% fee: ${formatMinorMoney(feeMinor, input.currency)}).`,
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
    deliveryPin,
    pinAttempts: 0,
    pinLocked: false,
    createdAt: nowIso,
    events: [initialEvent],
    ledgerEntries: [],
  };
}

const VALID_TRANSITIONS: Record<EscrowAction, EscrowStatus[]> = {
  FUND: ['CREATED'],
  SHIP: ['FUNDED'],
  RELEASE: ['SHIPPED'],
  DISPUTE: ['FUNDED', 'SHIPPED'],
  REFUND: ['DISPUTED', 'FUNDED'],
  RESOLVE_SELLER: ['DISPUTED'],
};

const TARGET_STATUS: Record<EscrowAction, EscrowStatus> = {
  FUND: 'FUNDED',
  SHIP: 'SHIPPED',
  RELEASE: 'RELEASED',
  DISPUTE: 'DISPUTED',
  REFUND: 'REFUNDED',
  RESOLVE_SELLER: 'RELEASED',
};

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

export function transitionEscrow(
  tx: EscrowTransaction,
  action: EscrowAction,
  payload?: TransitionPayload
): TransitionResult {
  const allowedFrom = VALID_TRANSITIONS[action];
  const nextStatus = TARGET_STATUS[action];

  if (tx.status === nextStatus && action !== 'RESOLVE_SELLER') {
    return {
      ok: false,
      code: 'ALREADY_IN_STATE',
      error: `Idempotent guard: transaction ${tx.reference} is already in status ${tx.status}.`,
      transaction: tx,
    };
  }

  if (!allowedFrom.includes(tx.status)) {
    return {
      ok: false,
      code: 'INVALID_TRANSITION',
      error: `Invalid state transition: cannot execute ${action} while status is ${tx.status}.`,
      transaction: tx,
    };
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
      const nowIso = new Date().toISOString();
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

  const nowIso = new Date().toISOString();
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
    case 'DISPUTE':
      actor = actor || tx.buyerName;
      auditAction = 'DISPUTE_OPENED';
      detail = `Settlement frozen and escalated to EscrowLink Arbiter. Reason: "${(
        payload?.reason ?? ''
      ).trim()}"`;
      break;
    case 'REFUND':
      actor = actor || 'EscrowLink Arbiter';
      auditAction = 'BUYER_REFUNDED';
      detail = `Arbiter ruled in favor of buyer. Full refund of ${formatMinorMoney(
        grossMinor,
        tx.currency
      )} returned to ${tx.buyerName}.`;
      newLedgerEntry = postRefundEntry(
        entryContext,
        grossMinor,
        payload?.reason?.trim() || 'Escrow refunded to buyer'
      );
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
      break;
  }

  let nextLedgerEntries = priorLedgerEntries;
  if (newLedgerEntry) {
    const check = verifyJournalEntry(newLedgerEntry);
    if (!check.ok) {
      throw new LedgerInvariantError(
        check.error ?? `Unbalanced journal entry generated for ${tx.reference}.`
      );
    }
    nextLedgerEntries = [...priorLedgerEntries, newLedgerEntry];
  }

  const txTrialBalance = computeTrialBalance(nextLedgerEntries, tx.currency);
  if (!txTrialBalance.isBalanced || txTrialBalance.deltaMinor !== 0) {
    throw new LedgerInvariantError(
      `Trial balance invariant violated on ${tx.reference}: Δ=${txTrialBalance.deltaMinor}.`
    );
  }

  const nextEvent = appendChainedAuditEvent(tx, {
    timestamp: nowIso,
    actor,
    action: auditAction,
    detail,
  });

  const updated: EscrowTransaction = {
    ...tx,
    status: nextStatus,
    disputeReason:
      action === 'DISPUTE' ? (payload?.reason ?? '').trim() : tx.disputeReason,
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
