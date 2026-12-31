import {
  GENESIS_PREV_HASH,
  buildReceiptChecksum,
  shortHash,
  verifyAuditChain,
  type AuditChainVerificationResult,
} from './crypto.ts';
import {
  formatMoney,
  getMilestoneProgress,
  getRemainingVaultMinor,
  isMilestoneEscrow,
  type MilestoneProgressSummary,
} from './escrow-engine.ts';
import {
  CHART_OF_ACCOUNTS,
  computeTrialBalance,
  formatMinorMoney,
  getTransactionLedgerEntries,
  resolveTransactionAmountsMinor,
} from './ledger.ts';
import {
  buildPaymentLinkModel,
  type QrCodeMatrix,
} from './payment-link.ts';
import type {
  AccountCode,
  Currency,
  EscrowStatus,
  EscrowTransaction,
  JournalEntryType,
  Lang,
  MilestoneStatus,
  PaymentRail,
  PostingDirection,
  TrialBalance,
} from './types';

export type ReceiptJournalPostingRow = {
  id: string;
  entryId: string;
  entryType: JournalEntryType;
  timestamp: string;
  account: AccountCode;
  accountLabel: string;
  direction: PostingDirection;
  amountMinor: number;
  debitFormatted: string;
  creditFormatted: string;
};

export type ReceiptMilestoneRow = {
  id: string;
  index: number;
  title: string;
  percentage: number;
  grossFormatted: string;
  feeFormatted: string;
  netFormatted: string;
  status: MilestoneStatus;
  statusLabel: string;
};

export type ReceiptAuditEventRow = {
  id: string;
  seq: number;
  timestamp: string;
  actor: string;
  action: string;
  detail: string;
  prevHash: string;
  prevHashShort: string;
  eventHash: string;
  eventHashShort: string;
};

export type CryptographicReceiptModel = {
  receiptId: string;
  receiptChecksum: string;
  receiptChecksumShort: string;
  generatedAtIso: string;
  transactionId: string;
  reference: string;
  title: string;
  category: string;
  buyerName: string;
  sellerName: string;
  currency: Currency;
  paymentRail: PaymentRail;
  paymentRailLabel: string;
  status: EscrowStatus;
  statusLabel: string;
  isMilestone: boolean;
  milestoneProgress: MilestoneProgressSummary;
  milestones: ReceiptMilestoneRow[];
  grossFormatted: string;
  feeFormatted: string;
  netFormatted: string;
  remainingVaultMinor: number;
  remainingVaultFormatted: string;
  chainStatus: AuditChainVerificationResult;
  genesisHash: string;
  headHash: string;
  trialBalance: TrialBalance;
  totalDebitFormatted: string;
  totalCreditFormatted: string;
  journalRows: ReceiptJournalPostingRow[];
  auditRows: ReceiptAuditEventRow[];
  verificationUrl: string;
  qr: QrCodeMatrix;
  disputeSummary: {
    present: boolean;
    reason?: string;
    evidenceCount: number;
    messageCount: number;
    splitSummary?: string;
  };
};

const STATUS_LABELS: Record<EscrowStatus, { fr: string; en: string }> = {
  CREATED: { fr: 'Créé · En attente de dépôt', en: 'Created · Awaiting Deposit' },
  FUNDED: { fr: 'Fonds bloqués en séquestre', en: 'Funds Locked in Vault' },
  SHIPPED: { fr: 'Livré · Attente PIN', en: 'Delivered · Awaiting PIN' },
  PARTIALLY_RELEASED: {
    fr: 'Libéré partiellement · Jalons',
    en: 'Partially Released · Staged',
  },
  RELEASED: { fr: 'Libéré au vendeur', en: 'Released to Seller' },
  DISPUTED: { fr: 'Litige ouvert · Fonds gelés', en: 'Disputed · Funds Frozen' },
  REFUNDED: { fr: 'Remboursé à l’acheteur', en: 'Refunded to Buyer' },
};

const MILESTONE_STATUS_LABELS: Record<MilestoneStatus, { fr: string; en: string }> = {
  PENDING: { fr: 'Planifié', en: 'Scheduled' },
  FUNDED: { fr: 'Bloqué', en: 'Locked' },
  SHIPPED: { fr: 'Livré · PIN', en: 'Delivered · PIN' },
  RELEASED: { fr: 'Libéré', en: 'Released' },
  DISPUTED: { fr: 'Litige', en: 'Disputed' },
  REFUNDED: { fr: 'Remboursé', en: 'Refunded' },
};

const RAIL_LABELS: Record<PaymentRail, { fr: string; en: string }> = {
  mtn_momo: { fr: 'MTN Mobile Money', en: 'MTN Mobile Money' },
  orange_money: { fr: 'Orange Money', en: 'Orange Money' },
  card_stripe: { fr: 'Carte / Stripe', en: 'Card / Stripe' },
};

/**
 * Formats an ISO-8601 timestamp deterministically for A4 cryptographic receipts.
 */
export function formatReceiptTimestamp(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short',
  }).format(date);
}

/**
 * Builds a complete, PIN-redacted, double-entry & SHA-256 verified view model
 * for the A4 `CryptographicReceipt` printable certificate.
 */
export function buildCryptographicReceiptModel(
  tx: EscrowTransaction,
  lang: Lang,
  options: { generatedAtIso?: string; origin?: string } = {}
): CryptographicReceiptModel {
  const chainStatus = verifyAuditChain(tx.id, tx.events);
  const receiptChecksum = buildReceiptChecksum({
    transactionId: tx.id,
    reference: tx.reference,
    amount: tx.amount,
    currency: tx.currency,
    status: tx.status,
    headHash: chainStatus.headHash,
  });

  const digestTag = receiptChecksum.slice(2, 10).toUpperCase();
  const receiptId = `RCT-${tx.reference}-${digestTag}`;

  const lastEventTimestamp =
    tx.events.length > 0
      ? tx.events[tx.events.length - 1].timestamp
      : tx.createdAt;
  const generatedAtIso = options.generatedAtIso ?? lastEventTimestamp;

  const { grossMinor, feeMinor, netMinor } = resolveTransactionAmountsMinor(tx);
  const remainingVaultMinor = getRemainingVaultMinor(tx);

  let entries = [] as ReturnType<typeof getTransactionLedgerEntries>;
  try {
    entries = getTransactionLedgerEntries(tx);
  } catch {
    entries = [];
  }
  const trialBalance = computeTrialBalance(entries, tx.currency);

  const journalRows: ReceiptJournalPostingRow[] = [];
  for (const entry of entries) {
    for (const posting of entry.postings) {
      const formatted = formatMinorMoney(posting.amountMinor, tx.currency);
      journalRows.push({
        id: posting.id,
        entryId: entry.id,
        entryType: entry.entryType,
        timestamp: entry.timestamp,
        account: posting.account,
        accountLabel: CHART_OF_ACCOUNTS[posting.account].label,
        direction: posting.direction,
        amountMinor: posting.amountMinor,
        debitFormatted: posting.direction === 'DEBIT' ? formatted : '—',
        creditFormatted: posting.direction === 'CREDIT' ? formatted : '—',
      });
    }
  }

  const isMilestone = isMilestoneEscrow(tx);
  const milestoneProgress = getMilestoneProgress(tx);
  const milestones: ReceiptMilestoneRow[] = (tx.milestones ?? []).map((ms) => ({
    id: ms.id,
    index: ms.index,
    title: ms.title,
    percentage: ms.percentage,
    grossFormatted: formatMinorMoney(ms.amountMinor, tx.currency),
    feeFormatted: formatMinorMoney(ms.feeMinor, tx.currency),
    netFormatted: formatMinorMoney(ms.netMinor, tx.currency),
    status: ms.status,
    statusLabel: MILESTONE_STATUS_LABELS[ms.status][lang],
  }));

  const auditRows: ReceiptAuditEventRow[] = tx.events.map((ev) => ({
    id: ev.id,
    seq: ev.seq,
    timestamp: ev.timestamp,
    actor: ev.actor,
    action: ev.action,
    detail: ev.detail,
    prevHash: ev.prevHash,
    prevHashShort:
      ev.prevHash === GENESIS_PREV_HASH
        ? lang === 'fr'
          ? 'Genèse (0x00…00)'
          : 'Genesis (0x00…00)'
        : shortHash(ev.prevHash, 8, 6),
    eventHash: ev.eventHash,
    eventHashShort: shortHash(ev.eventHash, 10, 8),
  }));

  const paymentLink = buildPaymentLinkModel(tx, {
    origin: options.origin,
    linkMode: 'short',
  });

  const split = tx.dispute?.splitSettlement;
  const disputeSummary = {
    present: Boolean(tx.dispute || tx.status === 'DISPUTED'),
    reason: tx.dispute?.reason ?? tx.disputeReason,
    evidenceCount: tx.dispute?.evidence.length ?? 0,
    messageCount: tx.dispute?.messages.length ?? 0,
    splitSummary: split
      ? lang === 'fr'
        ? `Partage Arbitre ${split.sellerSharePct}% vendeur / ${split.buyerSharePct}% acheteur`
        : `Arbiter Split ${split.sellerSharePct}% seller / ${split.buyerSharePct}% buyer`
      : undefined,
  };

  return {
    receiptId,
    receiptChecksum,
    receiptChecksumShort: shortHash(receiptChecksum, 12, 8),
    generatedAtIso,
    transactionId: tx.id,
    reference: tx.reference,
    title: tx.title,
    category: tx.category,
    buyerName: tx.buyerName,
    sellerName: tx.sellerName,
    currency: tx.currency,
    paymentRail: tx.paymentRail,
    paymentRailLabel: RAIL_LABELS[tx.paymentRail][lang],
    status: tx.status,
    statusLabel: STATUS_LABELS[tx.status][lang],
    isMilestone,
    milestoneProgress,
    milestones,
    grossFormatted: formatMinorMoney(grossMinor, tx.currency),
    feeFormatted: formatMinorMoney(feeMinor, tx.currency),
    netFormatted: formatMinorMoney(netMinor, tx.currency),
    remainingVaultMinor,
    remainingVaultFormatted: formatMoney(
      remainingVaultMinor === 0 ? 0 : remainingVaultMinor / (tx.currency === 'XAF' ? 1 : 100),
      tx.currency
    ),
    chainStatus,
    genesisHash: GENESIS_PREV_HASH,
    headHash: chainStatus.headHash,
    trialBalance,
    totalDebitFormatted: formatMinorMoney(
      trialBalance.totalDebitMinor,
      tx.currency
    ),
    totalCreditFormatted: formatMinorMoney(
      trialBalance.totalCreditMinor,
      tx.currency
    ),
    journalRows,
    auditRows,
    verificationUrl: paymentLink.canonicalShortUrl,
    qr: paymentLink.qr,
    disputeSummary,
  };
}
