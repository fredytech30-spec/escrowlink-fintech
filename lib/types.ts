export type Lang = 'fr' | 'en';

export type Currency = 'XAF' | 'EUR' | 'USD';

export type ActorView = 'buyer' | 'seller' | 'arbiter';

export type EscrowStatus =
  | 'CREATED'
  | 'FUNDED'
  | 'SHIPPED'
  | 'RELEASED'
  | 'DISPUTED'
  | 'REFUNDED';

export type PaymentRail = 'mtn_momo' | 'orange_money' | 'card_stripe';

export type AccountCode =
  | 'BUYER_CLEARING'
  | 'ESCROW_VAULT'
  | 'SELLER_AVAILABLE'
  | 'PLATFORM_FEES'
  | 'PAYOUT_SETTLEMENT'
  | 'REFUND_CLEARING';

export type PostingDirection = 'DEBIT' | 'CREDIT';

export type AccountCategory = 'ASSET' | 'LIABILITY' | 'REVENUE';

export type AccountDefinition = {
  code: AccountCode;
  label: string;
  category: AccountCategory;
  normalSide: PostingDirection;
  description: string;
};

export type JournalPosting = {
  id: string;
  account: AccountCode;
  direction: PostingDirection;
  /** Positive integer in minor units (cents for EUR/USD, whole units for XAF). */
  amountMinor: number;
  currency: Currency;
};

export type JournalEntryType =
  | 'ESCROW_FUNDING'
  | 'ESCROW_RELEASE'
  | 'ESCROW_REFUND'
  | 'SELLER_PAYOUT'
  | 'SPLIT_SETTLEMENT';

export type JournalEntry = {
  id: string;
  transactionId: string;
  reference: string;
  entryType: JournalEntryType;
  timestamp: string;
  currency: Currency;
  description: string;
  postings: JournalPosting[];
  totalDebitMinor: number;
  totalCreditMinor: number;
  balanced: boolean;
};

export type AccountBalanceRow = {
  account: AccountCode;
  currency: Currency;
  debitTotalMinor: number;
  creditTotalMinor: number;
  /** Signed balance in minor units: debitTotalMinor - creditTotalMinor. */
  netMinor: number;
  /** Balance oriented along the account's normal accounting side. */
  normalBalanceMinor: number;
};

export type TrialBalance = {
  currency: Currency;
  totalDebitMinor: number;
  totalCreditMinor: number;
  /** Always totalDebitMinor - totalCreditMinor; invariant requires deltaMinor === 0. */
  deltaMinor: number;
  isBalanced: boolean;
  entryCount: number;
  accounts: Record<AccountCode, AccountBalanceRow>;
};

export type PinGuardErrorCode = 'PIN_REQUIRED' | 'PIN_INVALID' | 'PIN_LOCKED';

export type AuditEvent = {
  id: string;
  seq: number;
  timestamp: string;
  actor: string;
  action: string;
  detail: string;
  prevHash: string;
  eventHash: string;
  /** Canonical alias of eventHash for backward compatibility. */
  txHash: string;
};

export type EscrowTransaction = {
  id: string;
  reference: string;
  title: string;
  category: string;
  buyerName: string;
  sellerName: string;
  amount: number;
  feeAmount: number;
  netSellerAmount: number;
  currency: Currency;
  paymentRail: PaymentRail;
  status: EscrowStatus;
  deliveryPin: string;
  pinAttempts?: number;
  pinLocked?: boolean;
  pinLockedAt?: string;
  createdAt: string;
  disputeReason?: string;
  events: AuditEvent[];
  ledgerEntries?: JournalEntry[];
};

export type WalletSummary = {
  availableBalance: number;
  pendingEscrowBalance: number;
  totalReleased: number;
  currency: Currency;
  availableMinor: number;
  pendingEscrowMinor: number;
  totalReleasedMinor: number;
  vaultGrossMinor: number;
  platformFeesMinor: number;
  refundedMinor: number;
  trialBalanceDeltaMinor: number;
  ledgerBalanced: boolean;
};
