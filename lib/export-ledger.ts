/**
 * Double-entry accounting aggregator and RFC 4180 CSV / JSON exporter.
 * Pure TypeScript with zero React or DOM dependencies for deterministic testing.
 */

import {
  ACCOUNT_CODES,
  CHART_OF_ACCOUNTS,
  computeTrialBalance,
  formatMinorMoney,
  fromMinorUnits,
  getTransactionLedgerEntries,
} from './ledger.ts';
import type {
  AccountCategory,
  AccountCode,
  Currency,
  EscrowTransaction,
  JournalEntry,
  JournalEntryType,
  PostingDirection,
  TrialBalance,
} from './types';

export type LedgerPostingExportRow = {
  entryId: string;
  postingId: string;
  timestamp: string;
  reference: string;
  entryType: JournalEntryType;
  account: AccountCode;
  accountLabel: string;
  accountCategory: AccountCategory;
  direction: PostingDirection;
  debitMinor: number;
  creditMinor: number;
  amountMinor: number;
  amountMajor: number;
  amountFormatted: string;
  currency: Currency;
  description: string;
  entryBalanced: boolean;
};

export type AggregatedCurrencyLedger = {
  currency: Currency;
  entries: JournalEntry[];
  rows: LedgerPostingExportRow[];
  trialBalance: TrialBalance;
};

export type LedgerExportOptions = {
  additionalEntries?: readonly JournalEntry[];
  exportedAt?: string;
  includeBom?: boolean;
  sortOrder?: 'asc' | 'desc';
};

const FORMULA_INJECTION_RE = /^[=+\-@\t\r]/;
const PURE_SIGNED_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

/**
 * Escapes a single CSV cell per RFC 4180 and neutralizes spreadsheet formula injection.
 */
export function escapeCsvCell(value: string | number | boolean): string {
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  let safe = value;
  if (FORMULA_INJECTION_RE.test(safe) && !PURE_SIGNED_NUMBER_RE.test(safe)) {
    safe = `'${safe}`;
  }

  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Aggregates and verifies all double-entry JournalEntries for a currency,
 * returning chronological/reverse entries, flat Debit/Credit rows, and TrialBalance (Δ = 0).
 */
export function aggregateCurrencyLedger(
  transactions: readonly EscrowTransaction[],
  currency: Currency,
  options: Pick<LedgerExportOptions, 'additionalEntries' | 'sortOrder'> = {}
): AggregatedCurrencyLedger {
  const { additionalEntries = [], sortOrder = 'asc' } = options;

  const collected: JournalEntry[] = [];
  for (const tx of transactions) {
    if (tx.currency !== currency) continue;
    collected.push(...getTransactionLedgerEntries(tx));
  }

  for (const extra of additionalEntries) {
    if (extra.currency === currency) {
      collected.push(extra);
    }
  }

  const trialBalance = computeTrialBalance(collected, currency);

  const sortedEntries = [...collected].sort((a, b) => {
    const cmp = a.timestamp.localeCompare(b.timestamp);
    if (cmp !== 0) return sortOrder === 'desc' ? -cmp : cmp;
    const idCmp = a.id.localeCompare(b.id);
    return sortOrder === 'desc' ? -idCmp : idCmp;
  });

  const rows: LedgerPostingExportRow[] = [];
  for (const entry of sortedEntries) {
    for (const posting of entry.postings) {
      const def = CHART_OF_ACCOUNTS[posting.account];
      const debitMinor = posting.direction === 'DEBIT' ? posting.amountMinor : 0;
      const creditMinor = posting.direction === 'CREDIT' ? posting.amountMinor : 0;

      rows.push({
        entryId: entry.id,
        postingId: posting.id,
        timestamp: entry.timestamp,
        reference: entry.reference,
        entryType: entry.entryType,
        account: posting.account,
        accountLabel: def.label,
        accountCategory: def.category,
        direction: posting.direction,
        debitMinor,
        creditMinor,
        amountMinor: posting.amountMinor,
        amountMajor: fromMinorUnits(posting.amountMinor, currency),
        amountFormatted: formatMinorMoney(posting.amountMinor, currency),
        currency,
        description: entry.description,
        entryBalanced: entry.balanced,
      });
    }
  }

  return {
    currency,
    entries: sortedEntries,
    rows,
    trialBalance,
  };
}

/**
 * Exports all double-entry journal postings for a currency as strict RFC 4180 CSV (CRLF).
 */
export function formatLedgerCsv(
  transactions: readonly EscrowTransaction[],
  currency: Currency,
  options: LedgerExportOptions = {}
): string {
  const { includeBom = true, additionalEntries = [], sortOrder = 'asc' } = options;
  const ledger = aggregateCurrencyLedger(transactions, currency, {
    additionalEntries,
    sortOrder,
  });

  const header = [
    'entry_id',
    'timestamp',
    'transaction_ref',
    'entry_type',
    'account_code',
    'account_label',
    'account_category',
    'direction',
    'debit_minor',
    'credit_minor',
    'amount_major',
    'currency',
    'description',
    'entry_balanced',
  ];

  const lines: string[] = [header.join(',')];

  for (const row of ledger.rows) {
    lines.push(
      [
        escapeCsvCell(row.entryId),
        escapeCsvCell(row.timestamp),
        escapeCsvCell(row.reference),
        escapeCsvCell(row.entryType),
        escapeCsvCell(row.account),
        escapeCsvCell(row.accountLabel),
        escapeCsvCell(row.accountCategory),
        escapeCsvCell(row.direction),
        escapeCsvCell(row.debitMinor),
        escapeCsvCell(row.creditMinor),
        escapeCsvCell(row.amountMajor),
        escapeCsvCell(row.currency),
        escapeCsvCell(row.description),
        escapeCsvCell(row.entryBalanced),
      ].join(',')
    );
  }

  const csvBody = `${lines.join('\r\n')}\r\n`;
  return includeBom ? `\uFEFF${csvBody}` : csvBody;
}

/**
 * Exports the 6-account Trial Balance summary for a currency as strict RFC 4180 CSV (CRLF).
 */
export function formatTrialBalanceCsv(
  transactions: readonly EscrowTransaction[],
  currency: Currency,
  options: LedgerExportOptions = {}
): string {
  const { includeBom = true, additionalEntries = [] } = options;
  const ledger = aggregateCurrencyLedger(transactions, currency, {
    additionalEntries,
  });

  const header = [
    'account_code',
    'account_label',
    'account_category',
    'normal_side',
    'debit_total_minor',
    'credit_total_minor',
    'normal_balance_minor',
    'currency',
  ];

  const lines: string[] = [header.join(',')];

  for (const code of ACCOUNT_CODES) {
    const def = CHART_OF_ACCOUNTS[code];
    const row = ledger.trialBalance.accounts[code];
    lines.push(
      [
        escapeCsvCell(code),
        escapeCsvCell(def.label),
        escapeCsvCell(def.category),
        escapeCsvCell(def.normalSide),
        escapeCsvCell(row.debitTotalMinor),
        escapeCsvCell(row.creditTotalMinor),
        escapeCsvCell(row.normalBalanceMinor),
        escapeCsvCell(currency),
      ].join(',')
    );
  }

  lines.push(
    [
      escapeCsvCell('TRIAL_BALANCE_TOTAL'),
      escapeCsvCell(
        ledger.trialBalance.isBalanced
          ? 'Balanced Double-Entry Invariant (Delta = 0)'
          : 'Imbalance Detected'
      ),
      escapeCsvCell('CHECK'),
      escapeCsvCell('BALANCED'),
      escapeCsvCell(ledger.trialBalance.totalDebitMinor),
      escapeCsvCell(ledger.trialBalance.totalCreditMinor),
      escapeCsvCell(ledger.trialBalance.deltaMinor),
      escapeCsvCell(currency),
    ].join(',')
  );

  const csvBody = `${lines.join('\r\n')}\r\n`;
  return includeBom ? `\uFEFF${csvBody}` : csvBody;
}

/**
 * Exports the verified double-entry journal and Trial Balance as structured schema-versioned JSON.
 */
export function formatLedgerJson(
  transactions: readonly EscrowTransaction[],
  currency: Currency,
  options: LedgerExportOptions = {}
): string {
  const {
    additionalEntries = [],
    exportedAt = new Date().toISOString(),
    sortOrder = 'asc',
  } = options;
  const ledger = aggregateCurrencyLedger(transactions, currency, {
    additionalEntries,
    sortOrder,
  });

  const payload = {
    schemaVersion: '1.0',
    exportedAt,
    currency,
    trialBalance: {
      totalDebitMinor: ledger.trialBalance.totalDebitMinor,
      totalCreditMinor: ledger.trialBalance.totalCreditMinor,
      deltaMinor: ledger.trialBalance.deltaMinor,
      isBalanced: ledger.trialBalance.isBalanced,
      entryCount: ledger.trialBalance.entryCount,
      totalDebitFormatted: formatMinorMoney(
        ledger.trialBalance.totalDebitMinor,
        currency
      ),
      totalCreditFormatted: formatMinorMoney(
        ledger.trialBalance.totalCreditMinor,
        currency
      ),
      accounts: ACCOUNT_CODES.map((code) => {
        const def = CHART_OF_ACCOUNTS[code];
        const row = ledger.trialBalance.accounts[code];
        return {
          account: code,
          label: def.label,
          category: def.category,
          normalSide: def.normalSide,
          debitTotalMinor: row.debitTotalMinor,
          creditTotalMinor: row.creditTotalMinor,
          netMinor: row.netMinor,
          normalBalanceMinor: row.normalBalanceMinor,
          normalBalanceFormatted: formatMinorMoney(
            row.normalBalanceMinor,
            currency
          ),
        };
      }),
    },
    entries: ledger.entries,
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Builds a deterministic, filesystem-safe accounting export filename.
 */
export function buildAccountingFilename(
  currency: Currency,
  kind: 'journal' | 'trial-balance',
  ext: 'csv' | 'json',
  exportedAt?: string
): string {
  const parsed = exportedAt ? new Date(exportedAt) : new Date();
  const datePart = Number.isNaN(parsed.getTime())
    ? 'export'
    : parsed.toISOString().slice(0, 10);
  return `escrowlink_${kind}_${currency.toLowerCase()}_${datePart}.${ext}`;
}

/**
 * Triggers a client-side Blob download for CSV or JSON accounting exports.
 */
export function downloadAccountingFile(
  content: string,
  filename: string,
  mimeType: string
): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
