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

export type AuditEvent = {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  detail: string;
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
  createdAt: string;
  disputeReason?: string;
  events: AuditEvent[];
};

export type WalletSummary = {
  availableBalance: number;
  pendingEscrowBalance: number;
  totalReleased: number;
  currency: Currency;
};
