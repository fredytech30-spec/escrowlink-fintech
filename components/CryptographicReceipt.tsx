'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  FileCheck2,
  Lock,
  Printer,
  Scale,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useToast } from '@/components/ToastProvider';
import {
  buildCryptographicReceiptModel,
  formatReceiptTimestamp,
} from '@/lib/cryptographic-receipt';
import type { EscrowStatus, EscrowTransaction, Lang } from '@/lib/types';

type CryptographicReceiptProps = {
  lang: Lang;
  transaction: EscrowTransaction;
};

type CryptographicReceiptModalProps = {
  lang: Lang;
  transaction: EscrowTransaction;
  onClose: () => void;
  onPrint: () => void;
};

const STATUS_BADGE_STYLE: Record<EscrowStatus, string> = {
  CREATED: 'border-border-strong bg-canvas text-ink-muted',
  FUNDED: 'border-held/40 bg-held-soft text-held-ink',
  SHIPPED: 'border-trust/35 bg-trust-soft text-trust',
  PARTIALLY_RELEASED: 'border-trust/35 bg-trust-soft text-trust',
  RELEASED: 'border-released/35 bg-released-soft text-released',
  DISPUTED: 'border-dispute/35 bg-dispute-soft text-dispute-ink',
  REFUNDED: 'border-border-strong bg-canvas text-ink-muted',
};

const COPY = {
  fr: {
    issuerLabel: 'EscrowLink Vault · Infrastructure de Séquestre Atomique',
    docTitle: 'Certificat de Séquestre & Reçu Cryptographique',
    receiptIdLabel: 'N° Certificat',
    contractRefLabel: 'Référence Contrat',
    issuedAtLabel: 'Horodatage Registre',
    statusLabel: 'Statut Actuel',
    partiesTitle: 'Parties & Rail de Règlement',
    buyerLabel: 'Acheteur (Donneur d’ordre)',
    sellerLabel: 'Vendeur (Bénéficiaire)',
    titleLabel: 'Objet du Contrat',
    categoryLabel: 'Catégorie',
    railLabel: 'Rail de Règlement',
    modeLabel: 'Structure de Libération',
    modeMilestone: 'Séquestre par Jalons',
    modeSingle: 'Paiement Unique',
    financialTitle: 'Synthèse Financière & Conservation',
    grossLabel: 'Montant Brut Séquestré',
    feeLabel: 'Commission EscrowLink (2,5 %)',
    netLabel: 'Net Vendeur Garanti',
    remainingVaultLabel: 'Solde Actif en Coffre',
    milestonesTitle: 'Échéancier des Jalons Contractuels (PIN masqué)',
    msIndexCol: '#',
    msTitleCol: 'Jalon',
    msShareCol: 'Part',
    msGrossCol: 'Brut',
    msNetCol: 'Net Vendeur',
    msStatusCol: 'Statut',
    ledgerTitle: 'Journal Comptable en Partie Double (Unités Mineures)',
    ledgerAccountCol: 'Compte',
    ledgerTypeCol: 'Écriture',
    ledgerDebitCol: 'Débit',
    ledgerCreditCol: 'Crédit',
    ledgerEmpty: 'Aucune écriture comptable générée avant le dépôt initial.',
    trialTotalLabel: 'Total Contrôle Balance',
    trialBalancedLabel: 'Équilibre vérifié · Δ = 0',
    trialUnbalancedLabel: 'Déséquilibre détecté',
    disputeTitle: 'Synthèse du Dossier d’Arbitrage',
    disputeReasonLabel: 'Motif déclaré',
    disputeMetaLabel: 'Preuves & Messages',
    cryptoTitle: 'Scellement Cryptographique SHA-256 (FIPS 180-4)',
    checksumLabel: 'Empreinte Reçu SHA-256',
    headHashLabel: 'Tête de Chaîne Audit',
    genesisLabel: 'Ancre Genèse',
    chainValid: 'Chaîne SHA-256 intègre',
    chainInvalid: 'Altération détectée',
    eventsLabel: 'événements scellés',
    qrTitle: 'Vérification QR',
    qrHint: 'Lien vérifié · PIN exclu',
    auditTitle: 'Extrait du Journal d’Audit Immuable',
    auditSeqCol: 'Seq',
    auditTimeCol: 'Date (UTC)',
    auditEventCol: 'Événement',
    auditActorCol: 'Acteur',
    auditHashCol: 'SHA-256 (eventHash)',
    securityFooter:
      'Document officiel généré par EscrowLink Vault · Code PIN de livraison 6 chiffres strictement exclu · Invariant ∑ Débit = ∑ Crédit.',
    modalBadge: 'Aperçu Certificat A4',
    modalTitle: 'Reçu Cryptographique Imprimable',
    modalSub: 'Mise en page A4 portrait optimisée (@media print) avec écritures Débit/Crédit et chaîne SHA-256.',
    copyChecksumBtn: 'Copier Empreinte SHA-256',
    copiedBtn: 'Empreinte copiée',
    printA4Btn: 'Imprimer / Enregistrer PDF A4',
    closeModalLabel: 'Fermer l’aperçu du reçu A4',
    toastCopiedTitle: 'Empreinte SHA-256 copiée',
    toastCopyFailed: 'Copie bloquée par le navigateur',
  },
  en: {
    issuerLabel: 'EscrowLink Vault · Atomic Escrow Infrastructure',
    docTitle: 'Escrow Settlement Certificate & Cryptographic Receipt',
    receiptIdLabel: 'Certificate ID',
    contractRefLabel: 'Contract Ref',
    issuedAtLabel: 'Ledger Timestamp',
    statusLabel: 'Current Status',
    partiesTitle: 'Counterparties & Settlement Rail',
    buyerLabel: 'Buyer (Depositor)',
    sellerLabel: 'Seller (Beneficiary)',
    titleLabel: 'Contract Scope',
    categoryLabel: 'Category',
    railLabel: 'Payment Rail',
    modeLabel: 'Release Structure',
    modeMilestone: 'Staged Milestones',
    modeSingle: 'Single Settlement',
    financialTitle: 'Financial Summary & Custody',
    grossLabel: 'Gross Escrowed Amount',
    feeLabel: 'Protection Fee (2.5%)',
    netLabel: 'Guaranteed Net Seller Payout',
    remainingVaultLabel: 'Remaining Vault Balance',
    milestonesTitle: 'Staged Milestone Schedule (PIN Redacted)',
    msIndexCol: '#',
    msTitleCol: 'Milestone',
    msShareCol: 'Weight',
    msGrossCol: 'Gross',
    msNetCol: 'Seller Net',
    msStatusCol: 'Status',
    ledgerTitle: 'Double-Entry Accounting Journal (Minor-Unit Exact)',
    ledgerAccountCol: 'Account',
    ledgerTypeCol: 'Entry Type',
    ledgerDebitCol: 'Debit',
    ledgerCreditCol: 'Credit',
    ledgerEmpty: 'No double-entry postings recorded prior to initial vault funding.',
    trialTotalLabel: 'Trial Balance Control',
    trialBalancedLabel: 'Balanced · Δ = 0',
    trialUnbalancedLabel: 'Imbalance detected',
    disputeTitle: 'Arbitration Dossier Summary',
    disputeReasonLabel: 'Dispute Statement',
    disputeMetaLabel: 'Evidence & Thread',
    cryptoTitle: 'SHA-256 Cryptographic Sealing (FIPS 180-4)',
    checksumLabel: 'Receipt SHA-256 Checksum',
    headHashLabel: 'Audit Chain Head',
    genesisLabel: 'Genesis Anchor',
    chainValid: 'SHA-256 Chain Verified',
    chainInvalid: 'Chain Tampered',
    eventsLabel: 'sealed events',
    qrTitle: 'QR Verification',
    qrHint: 'Verified link · PIN redacted',
    auditTitle: 'Immutable Audit Trail Extract',
    auditSeqCol: 'Seq',
    auditTimeCol: 'Date (UTC)',
    auditEventCol: 'Event',
    auditActorCol: 'Actor',
    auditHashCol: 'SHA-256 (eventHash)',
    securityFooter:
      'Official statement generated by EscrowLink Vault · Private 6-digit Delivery PIN strictly redacted · Invariant ∑ Debit = ∑ Credit.',
    modalBadge: 'A4 Certificate Preview',
    modalTitle: 'Printable Cryptographic Receipt',
    modalSub: 'A4 portrait layout (@media print) including Double-Entry postings and SHA-256 chain proof.',
    copyChecksumBtn: 'Copy SHA-256 Checksum',
    copiedBtn: 'Checksum copied',
    printA4Btn: 'Print / Save A4 PDF',
    closeModalLabel: 'Close A4 receipt preview',
    toastCopiedTitle: 'SHA-256 checksum copied',
    toastCopyFailed: 'Clipboard access blocked',
  },
} as const;

export function CryptographicReceipt({
  lang,
  transaction,
}: CryptographicReceiptProps) {
  const t = COPY[lang];
  const model = useMemo(
    () => buildCryptographicReceiptModel(transaction, lang),
    [transaction, lang]
  );

  return (
    <article
      aria-label={t.docTitle}
      className="print-receipt-sheet mx-auto w-full max-w-4xl rounded-xl border border-border-hairline bg-surface p-6 text-ink shadow-xs sm:p-8"
    >
      {/* Document Header */}
      <header className="print-avoid-break flex flex-col justify-between gap-4 border-b-2 border-ink pb-5 sm:flex-row sm:items-start">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-trust uppercase">
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t.issuerLabel}</span>
          </div>
          <h1 className="text-xl font-bold tracking-tight text-ink">
            {t.docTitle}
          </h1>
          <p className="font-mono text-xs text-ink-muted tabular-nums">
            {t.receiptIdLabel}: <strong className="text-ink">{model.receiptId}</strong>
          </p>
        </div>

        <div className="flex flex-col items-start gap-1.5 sm:items-end">
          <span
            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE_STYLE[model.status]}`}
          >
            {model.statusLabel}
          </span>
          <p className="font-mono text-xs text-ink-muted tabular-nums">
            {t.contractRefLabel}: <strong className="text-ink">{model.reference}</strong>
          </p>
          <p className="text-xs text-ink-muted tabular-nums">
            {t.issuedAtLabel}: {formatReceiptTimestamp(model.generatedAtIso, lang)}
          </p>
        </div>
      </header>

      {/* Parties + Financial Grid */}
      <div className="print-avoid-break mt-5 grid grid-cols-1 gap-4 md:grid-cols-12">
        <section className="rounded-lg border border-border-hairline bg-canvas p-4 md:col-span-7">
          <h2 className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
            {t.partiesTitle}
          </h2>
          <dl className="mt-3 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-ink-subtle">{t.buyerLabel}</dt>
              <dd className="mt-0.5 font-semibold text-ink">{model.buyerName}</dd>
            </div>
            <div>
              <dt className="text-ink-subtle">{t.sellerLabel}</dt>
              <dd className="mt-0.5 font-semibold text-ink">{model.sellerName}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-ink-subtle">{t.titleLabel}</dt>
              <dd className="mt-0.5 font-semibold text-ink">{model.title}</dd>
            </div>
            <div>
              <dt className="text-ink-subtle">{t.categoryLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">{model.category}</dd>
            </div>
            <div>
              <dt className="text-ink-subtle">{t.railLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">
                {model.paymentRailLabel} · {model.currency}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-ink-subtle">{t.modeLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink tabular-nums">
                {model.isMilestone
                  ? `${t.modeMilestone} (${model.milestoneProgress.releasedCount}/${model.milestoneProgress.totalCount})`
                  : t.modeSingle}
              </dd>
            </div>
          </dl>
        </section>

        <section className="rounded-lg border border-border-hairline bg-canvas p-4 md:col-span-5">
          <h2 className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
            {t.financialTitle}
          </h2>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-ink-muted">{t.grossLabel}</dt>
              <dd className="font-semibold text-ink tabular-nums">
                {model.grossFormatted}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-ink-muted">{t.feeLabel}</dt>
              <dd className="font-semibold text-held-ink tabular-nums">
                -{model.feeFormatted}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-border-hairline pt-2 text-sm">
              <dt className="font-semibold text-ink">{t.netLabel}</dt>
              <dd className="font-bold text-released tabular-nums">
                {model.netFormatted}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-border-hairline pt-2">
              <dt className="flex items-center gap-1 text-ink-muted">
                <Lock className="h-3.5 w-3.5 text-trust" aria-hidden="true" />
                {t.remainingVaultLabel}
              </dt>
              <dd className="font-semibold text-ink tabular-nums">
                {model.remainingVaultFormatted}
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Milestone Breakdown (if Staged Escrow) */}
      {model.isMilestone && model.milestones.length > 0 && (
        <section className="print-avoid-break mt-5 overflow-hidden rounded-lg border border-border-hairline">
          <div className="border-b border-border-hairline bg-canvas px-4 py-2.5">
            <h2 className="text-xs font-semibold tracking-wide text-ink uppercase">
              {t.milestonesTitle}
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border-hairline bg-surface text-xs font-semibold text-ink-muted">
                  <th scope="col" className="px-4 py-2">{t.msIndexCol}</th>
                  <th scope="col" className="px-4 py-2">{t.msTitleCol}</th>
                  <th scope="col" className="px-4 py-2 text-right">{t.msShareCol}</th>
                  <th scope="col" className="px-4 py-2 text-right">{t.msGrossCol}</th>
                  <th scope="col" className="px-4 py-2 text-right">{t.msNetCol}</th>
                  <th scope="col" className="px-4 py-2 text-right">{t.msStatusCol}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-hairline">
                {model.milestones.map((ms) => (
                  <tr key={ms.id}>
                    <td className="px-4 py-2 font-mono text-ink-muted tabular-nums">
                      {ms.index}
                    </td>
                    <td className="px-4 py-2 font-medium text-ink">{ms.title}</td>
                    <td className="px-4 py-2 text-right font-mono text-ink-muted tabular-nums">
                      {ms.percentage}%
                    </td>
                    <td className="px-4 py-2 text-right font-medium text-ink tabular-nums">
                      {ms.grossFormatted}
                    </td>
                    <td className="px-4 py-2 text-right font-semibold text-released tabular-nums">
                      {ms.netFormatted}
                    </td>
                    <td className="px-4 py-2 text-right font-semibold text-ink-muted">
                      {ms.statusLabel}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Dispute Summary if present */}
      {model.disputeSummary.present && (
        <section className="print-avoid-break mt-5 rounded-lg border border-dispute/30 bg-dispute-soft p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-1.5 font-semibold text-dispute-ink">
              <Scale className="h-4 w-4" aria-hidden="true" />
              {t.disputeTitle}
            </h2>
            <span className="font-mono font-semibold text-dispute-ink tabular-nums">
              {t.disputeMetaLabel}: {model.disputeSummary.evidenceCount} /{' '}
              {model.disputeSummary.messageCount}
            </span>
          </div>
          {model.disputeSummary.reason && (
            <p className="mt-1.5 text-ink">
              <strong className="text-dispute-ink">{t.disputeReasonLabel}:</strong>{' '}
              {model.disputeSummary.reason}
            </p>
          )}
          {model.disputeSummary.splitSummary && (
            <p className="mt-1 font-semibold text-ink tabular-nums">
              {model.disputeSummary.splitSummary}
            </p>
          )}
        </section>
      )}

      {/* Double-Entry Journal & Trial Balance */}
      <section className="print-avoid-break mt-5 overflow-hidden rounded-lg border border-border-hairline">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-hairline bg-canvas px-4 py-2.5">
          <h2 className="text-xs font-semibold tracking-wide text-ink uppercase">
            {t.ledgerTitle}
          </h2>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
              model.trialBalance.isBalanced
                ? 'border-released/30 bg-released-soft text-released'
                : 'border-dispute/30 bg-dispute-soft text-dispute-ink'
            }`}
          >
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            {model.trialBalance.isBalanced
              ? t.trialBalancedLabel
              : t.trialUnbalancedLabel}
          </span>
        </div>

        {model.journalRows.length === 0 ? (
          <p className="px-4 py-4 text-xs text-ink-muted">{t.ledgerEmpty}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border-hairline bg-surface font-semibold text-ink-muted">
                  <th scope="col" className="px-4 py-2">{t.ledgerAccountCol}</th>
                  <th scope="col" className="px-4 py-2">{t.ledgerTypeCol}</th>
                  <th scope="col" className="px-4 py-2 text-right">{t.ledgerDebitCol}</th>
                  <th scope="col" className="px-4 py-2 text-right">{t.ledgerCreditCol}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-hairline">
                {model.journalRows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-4 py-2">
                      <span className="font-mono font-semibold text-ink">
                        {row.account}
                      </span>
                      <span className="ml-2 text-ink-muted">{row.accountLabel}</span>
                    </td>
                    <td className="px-4 py-2 font-mono text-ink-muted">
                      {row.entryType}
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-medium text-ink tabular-nums">
                      {row.debitFormatted}
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-medium text-ink tabular-nums">
                      {row.creditFormatted}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-border-strong bg-canvas font-semibold text-ink">
                  <td colSpan={2} className="px-4 py-2">
                    {t.trialTotalLabel} ({model.trialBalance.entryCount})
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums">
                    {model.totalDebitFormatted}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums">
                    {model.totalCreditFormatted}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      {/* Cryptographic Seal + QR Verification */}
      <section className="print-avoid-break mt-5 grid grid-cols-1 gap-4 rounded-lg border border-border-hairline bg-canvas p-4 sm:grid-cols-12">
        <div className="space-y-2 text-xs sm:col-span-9">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold tracking-wide text-ink uppercase">
              {t.cryptoTitle}
            </h2>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
                model.chainStatus.valid
                  ? 'border-released/30 bg-released-soft text-released'
                  : 'border-dispute/30 bg-dispute-soft text-dispute-ink'
              }`}
            >
              {model.chainStatus.valid ? (
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {model.chainStatus.valid ? t.chainValid : t.chainInvalid} (
              {model.chainStatus.eventCount} {t.eventsLabel})
            </span>
          </div>

          <div className="space-y-1.5 font-mono text-xs">
            <div className="rounded border border-border-hairline bg-surface px-3 py-2">
              <span className="block font-sans text-ink-subtle">{t.checksumLabel}</span>
              <span className="break-all font-semibold text-ink tabular-nums">
                {model.receiptChecksum}
              </span>
            </div>
            <div className="rounded border border-border-hairline bg-surface px-3 py-2">
              <span className="block font-sans text-ink-subtle">{t.headHashLabel}</span>
              <span className="break-all text-ink-muted tabular-nums">
                {model.headHash}
              </span>
            </div>
            <div className="rounded border border-border-hairline bg-surface px-3 py-2">
              <span className="block font-sans text-ink-subtle">{t.genesisLabel}</span>
              <span className="break-all text-ink-muted tabular-nums">
                {model.genesisHash}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-col items-center justify-center rounded-lg border border-border-hairline bg-surface p-3 text-center sm:col-span-3">
          <svg
            role="img"
            aria-label={`${t.qrTitle} ${model.reference}`}
            viewBox={`0 0 ${model.qr.viewBoxSize} ${model.qr.viewBoxSize}`}
            shapeRendering="crispEdges"
            className="h-24 w-24 shrink-0"
          >
            <rect
              width={model.qr.viewBoxSize}
              height={model.qr.viewBoxSize}
              className="fill-surface"
            />
            <path d={model.qr.pathData} className="fill-ink" />
          </svg>
          <p className="mt-2 text-xs font-semibold text-ink">{t.qrTitle}</p>
          <p className="text-xs text-ink-muted">{t.qrHint}</p>
        </div>
      </section>

      {/* Immutable Audit Trail */}
      <section className="print-avoid-break mt-5 overflow-hidden rounded-lg border border-border-hairline">
        <div className="border-b border-border-hairline bg-canvas px-4 py-2.5">
          <h2 className="text-xs font-semibold tracking-wide text-ink uppercase">
            {t.auditTitle}
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border-hairline bg-surface font-semibold text-ink-muted">
                <th scope="col" className="px-3 py-2">{t.auditSeqCol}</th>
                <th scope="col" className="px-3 py-2">{t.auditTimeCol}</th>
                <th scope="col" className="px-3 py-2">{t.auditEventCol}</th>
                <th scope="col" className="px-3 py-2">{t.auditActorCol}</th>
                <th scope="col" className="px-3 py-2 text-right">{t.auditHashCol}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-hairline">
              {model.auditRows.map((ev) => (
                <tr key={ev.id}>
                  <td className="px-3 py-2 font-mono text-ink-muted tabular-nums">
                    #{ev.seq}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-ink-muted tabular-nums">
                    {formatReceiptTimestamp(ev.timestamp, lang)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-ink">
                    {ev.action}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-ink">{ev.actor}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-ink-muted tabular-nums">
                    {ev.eventHashShort}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Security & Compliance Footer */}
      <footer className="print-avoid-break mt-5 border-t border-border-hairline pt-3 text-xs text-ink-muted">
        <p>{t.securityFooter}</p>
      </footer>
    </article>
  );
}

export function CryptographicReceiptModal({
  lang,
  transaction,
  onClose,
  onPrint,
}: CryptographicReceiptModalProps) {
  const t = COPY[lang];
  const { pushToast } = useToast();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [copiedChecksum, setCopiedChecksum] = useState(false);

  const model = useMemo(
    () => buildCryptographicReceiptModel(transaction, lang),
    [transaction, lang]
  );

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }

      if (event.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus?.();
    };
  }, [onClose]);

  const handleCopyChecksum = async () => {
    try {
      await navigator.clipboard.writeText(model.receiptChecksum);
      setCopiedChecksum(true);
      pushToast({
        variant: 'success',
        title: t.toastCopiedTitle,
        description: model.receiptChecksumShort,
      });
      window.setTimeout(() => setCopiedChecksum(false), 1800);
    } catch {
      pushToast({
        variant: 'warning',
        title: t.toastCopyFailed,
      });
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      className="print:hidden fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-ink/45 p-4 backdrop-blur-xs"
    >
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        className="animate-modal-enter flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border-hairline bg-canvas shadow-2xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-hairline bg-surface px-5 py-4">
          <div className="space-y-0.5">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-trust/25 bg-trust-soft px-2.5 py-0.5 text-xs font-semibold text-trust">
              <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.modalBadge}</span>
            </div>
            <h2 id={titleId} className="text-base font-semibold text-ink">
              {t.modalTitle} · {transaction.reference}
            </h2>
            <p className="text-xs text-ink-muted">{t.modalSub}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyChecksum}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas motion-reduce:transition-none"
            >
              {copiedChecksum ? (
                <>
                  <Check className="h-3.5 w-3.5 text-released" aria-hidden="true" />
                  <span className="text-released">{t.copiedBtn}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  <span>{t.copyChecksumBtn}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onPrint}
              className="inline-flex items-center gap-1.5 rounded-lg bg-trust px-3.5 py-1.5 text-xs font-semibold text-surface transition-colors duration-150 hover:bg-trust-hover motion-reduce:transition-none"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.printA4Btn}</span>
            </button>

            <button
              ref={closeButtonRef}
              type="button"
              onClick={onClose}
              aria-label={t.closeModalLabel}
              className="rounded-lg border border-border-hairline bg-surface p-1.5 text-ink-muted transition-colors duration-150 hover:bg-canvas hover:text-ink motion-reduce:transition-none"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <CryptographicReceipt lang={lang} transaction={transaction} />
        </div>
      </div>
    </div>
  );
}
