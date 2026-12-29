import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  SAMPLE_TRANSACTIONS,
  createEscrowTransaction,
  transitionEscrow,
} from '../lib/escrow-engine.ts';
import {
  ACCOUNT_CODES,
  postPayoutEntry,
  toMinorUnits,
} from '../lib/ledger.ts';
import {
  aggregateCurrencyLedger,
  buildAccountingFilename,
  escapeCsvCell,
  formatLedgerCsv,
  formatLedgerJson,
  formatTrialBalanceCsv,
} from '../lib/export-ledger.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

test('aggregateCurrencyLedger collects double-entry postings, payout entries, and preserves TrialBalance delta === 0', () => {
  const payoutEntry = postPayoutEntry(
    {
      id: 'je_payout_test_1',
      transactionId: 'pay_test_1',
      reference: 'PAY-2026-0001',
      currency: 'XAF',
      timestamp: '2026-12-28T12:00:00.000Z',
    },
    toMinorUnits(250_000, 'XAF'),
    'MTN MoMo'
  );

  const ledgerXaf = aggregateCurrencyLedger(SAMPLE_TRANSACTIONS, 'XAF', {
    additionalEntries: [payoutEntry],
    sortOrder: 'asc',
  });

  assert.equal(ledgerXaf.currency, 'XAF');
  assert.ok(ledgerXaf.entries.length >= 2);
  assert.equal(ledgerXaf.trialBalance.isBalanced, true);
  assert.equal(ledgerXaf.trialBalance.deltaMinor, 0);
  assert.equal(
    ledgerXaf.trialBalance.totalDebitMinor,
    ledgerXaf.trialBalance.totalCreditMinor
  );
  assert.equal(
    ledgerXaf.trialBalance.accounts.PAYOUT_SETTLEMENT.creditTotalMinor,
    250_000
  );

  // Sum of Debit/Credit columns across flat rows must equal TrialBalance totals
  const rowDebitSum = ledgerXaf.rows.reduce((acc, r) => acc + r.debitMinor, 0);
  const rowCreditSum = ledgerXaf.rows.reduce((acc, r) => acc + r.creditMinor, 0);
  assert.equal(rowDebitSum, ledgerXaf.trialBalance.totalDebitMinor);
  assert.equal(rowCreditSum, ledgerXaf.trialBalance.totalCreditMinor);
});

test('escapeCsvCell and formatLedgerCsv enforce RFC 4180 CRLF quoting and neutralize CSV formula injection', () => {
  assert.equal(escapeCsvCell('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
  assert.equal(escapeCsvCell('+1+1'), "'+1+1");
  assert.equal(escapeCsvCell('-cmd|calc'), "'-cmd|calc");
  assert.equal(escapeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");
  assert.equal(escapeCsvCell('ACME, "SARL"\nDouala'), '"ACME, ""SARL""\nDouala"');
  assert.equal(escapeCsvCell(185000), '185000');

  let tx = createEscrowTransaction({
    title: 'Injection Audit',
    category: 'SaaS',
    buyerName: '=HYPERLINK("http://evil.example")',
    sellerName: 'Trusted Vendor',
    amount: 1200,
    currency: 'EUR',
    paymentRail: 'card_stripe',
    escrowMode: 'MILESTONE',
    milestones: [
      { title: 'Phase 1', percentage: 30 },
      { title: 'Phase 2', percentage: 40 },
      { title: 'Phase 3', percentage: 30 },
    ],
  });
  let res = transitionEscrow(tx, 'FUND', { timestamp: '2026-12-28T09:00:00.000Z' });
  assert.equal(res.ok, true);
  tx = res.transaction;

  res = transitionEscrow(tx, 'SHIP', {
    milestoneId: tx.milestones[0].id,
    timestamp: '2026-12-28T10:00:00.000Z',
  });
  assert.equal(res.ok, true);
  tx = res.transaction;

  res = transitionEscrow(tx, 'RELEASE', {
    milestoneId: tx.milestones[0].id,
    pin: tx.milestones[0].deliveryPin,
    timestamp: '2026-12-28T11:00:00.000Z',
  });
  assert.equal(res.ok, true);
  tx = res.transaction;

  // Include a synthetic entry with a dangerous description to verify CSV injection neutralization
  const maliciousDescEntry = postPayoutEntry(
    {
      id: 'je_csv_inj',
      transactionId: tx.id,
      reference: '=EVIL_REF',
      currency: 'EUR',
      timestamp: '2026-12-28T12:00:00.000Z',
    },
    10_000,
    '@formula'
  );

  const csvWithBom = formatLedgerCsv([tx], 'EUR', {
    additionalEntries: [maliciousDescEntry],
    includeBom: true,
  });

  assert.equal(csvWithBom.startsWith('\uFEFF'), true);
  assert.equal(csvWithBom.endsWith('\r\n'), true);
  const lines = csvWithBom.slice(1, -2).split('\r\n');
  assert.equal(
    lines[0],
    'entry_id,timestamp,transaction_ref,entry_type,account_code,account_label,account_category,direction,debit_minor,credit_minor,amount_major,currency,description,entry_balanced'
  );
  assert.ok(lines.length >= 6);
  assert.ok(csvWithBom.includes("'=EVIL_REF"));

  const csvNoBom = formatLedgerCsv([tx], 'EUR', { includeBom: false });
  assert.equal(csvNoBom.startsWith('entry_id,'), true);
});

test('formatTrialBalanceCsv and formatLedgerJson output all 6 accounts with verified TrialBalance', () => {
  const tbCsv = formatTrialBalanceCsv(SAMPLE_TRANSACTIONS, 'EUR', {
    includeBom: false,
  });
  const lines = tbCsv.trim().split('\r\n');
  // Header + 6 accounts + 1 TRIAL_BALANCE_TOTAL row = 8 lines
  assert.equal(lines.length, 8);
  for (const code of ACCOUNT_CODES) {
    assert.ok(lines.some((line) => line.startsWith(`${code},`)));
  }
  assert.ok(lines[7].startsWith('TRIAL_BALANCE_TOTAL,'));

  const jsonStr = formatLedgerJson(SAMPLE_TRANSACTIONS, 'EUR', {
    exportedAt: '2026-12-29T06:40:00.000Z',
  });
  const parsed = JSON.parse(jsonStr);
  assert.equal(parsed.schemaVersion, '1.0');
  assert.equal(parsed.exportedAt, '2026-12-29T06:40:00.000Z');
  assert.equal(parsed.currency, 'EUR');
  assert.equal(parsed.trialBalance.isBalanced, true);
  assert.equal(parsed.trialBalance.deltaMinor, 0);
  assert.equal(parsed.trialBalance.accounts.length, 6);
  assert.equal(parsed.entries.length, 1);

  const payoutEntry = postPayoutEntry(
    {
      id: 'je_payout_json_1',
      transactionId: 'pay_json_1',
      reference: 'PAY-2026-0099',
      currency: 'EUR',
      timestamp: '2026-12-29T06:35:00.000Z',
    },
    50_000,
    'SEPA Instant'
  );
  const multiParsed = JSON.parse(
    formatLedgerJson(SAMPLE_TRANSACTIONS, 'EUR', {
      additionalEntries: [payoutEntry],
      exportedAt: '2026-12-29T06:40:00.000Z',
    })
  );
  assert.equal(multiParsed.entries.length, 2);
  assert.equal(multiParsed.trialBalance.isBalanced, true);
  assert.equal(multiParsed.trialBalance.deltaMinor, 0);
});

test('buildAccountingFilename produces deterministic lowercase filenames', () => {
  assert.equal(
    buildAccountingFilename('XAF', 'journal', 'csv', '2026-12-29T06:40:00.000Z'),
    'escrowlink_journal_xaf_2026-12-29.csv'
  );
  assert.equal(
    buildAccountingFilename('EUR', 'trial-balance', 'csv', '2026-12-29T06:40:00.000Z'),
    'escrowlink_trial-balance_eur_2026-12-29.csv'
  );
  assert.equal(
    buildAccountingFilename('USD', 'journal', 'json', 'invalid'),
    'escrowlink_journal_usd_export.json'
  );
});

test('WalletLedgerView enforces zero hardcoded hex, >=12px text, tabular-nums, and wires Double-Entry & exports', () => {
  const src = fs.readFileSync(
    path.join(ROOT, 'components/WalletLedgerView.tsx'),
    'utf8'
  );

  const hexMatches = src.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  assert.deepEqual(hexMatches, [], `Unexpected hardcoded hex: ${hexMatches.join(', ')}`);

  const sub12Matches = src.match(/\btext-\[(?:[1-9]|10|11)px\]/g) ?? [];
  assert.deepEqual(sub12Matches, [], `Unexpected sub-12px text: ${sub12Matches.join(', ')}`);

  assert.equal(src.includes('amber-'), false, 'Use semantic held tokens instead of Tailwind amber-*');
  assert.equal(src.includes('slate-'), false, 'Use semantic canvas/ink tokens instead of Tailwind slate-*');
  assert.match(src, /text-held-ink/);
  assert.match(src, /tabular-nums/);
  assert.match(src, /role="tablist"/);
  assert.match(src, /role="tab"/);
  assert.match(src, /aria-live="polite"/);
  assert.match(src, /formatLedgerCsv/);
  assert.match(src, /formatTrialBalanceCsv/);
  assert.match(src, /formatLedgerJson/);
  assert.match(src, /aggregateCurrencyLedger/);
  assert.match(src, /postPayoutEntry/);
  assert.match(src, /Trial Balance Δ =/);
});
