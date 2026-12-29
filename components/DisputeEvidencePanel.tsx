'use client';

import { useId, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileCheck2,
  FileText,
  Lock,
  MessageSquare,
  Paperclip,
  Scale,
  Send,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import { shortHash } from '@/lib/crypto';
import {
  DISPUTE_SPLIT_PRESETS,
  EVIDENCE_TYPE_OPTIONS,
  buildDisputeResolutionSteps,
  computeLiveSplitPreview,
  evaluateEvidenceIntegrity,
  formatFileSizeBytes,
  resolveDisputeVaultMinor,
} from '@/lib/dispute-panel';
import type {
  AddDisputeEvidenceInput,
  AddDisputeMessageInput,
  EscrowAction,
  TransitionPayload,
} from '@/lib/escrow-engine';
import { formatMinorMoney } from '@/lib/ledger';
import type {
  ActorView,
  DisputeEvidenceType,
  DisputeParty,
  EscrowTransaction,
  Lang,
} from '@/lib/types';

type DisputeEvidencePanelProps = {
  lang: Lang;
  transaction: EscrowTransaction;
  actorView: ActorView;
  onAddEvidence: (
    input: AddDisputeEvidenceInput
  ) => { ok: boolean; error?: string };
  onAddMessage: (
    input: AddDisputeMessageInput
  ) => { ok: boolean; error?: string };
  onTransition: (
    action: EscrowAction,
    payload?: TransitionPayload
  ) => { ok: boolean; error?: string };
};

const PARTY_META: Record<
  DisputeParty,
  { fr: string; en: string; badgeClass: string; cardClass: string }
> = {
  buyer: {
    fr: 'Acheteur',
    en: 'Buyer',
    badgeClass: 'border-trust/30 bg-trust-soft text-trust',
    cardClass: 'border-trust/25 bg-trust-soft/35',
  },
  seller: {
    fr: 'Vendeur',
    en: 'Seller',
    badgeClass: 'border-held/40 bg-held-soft text-held-ink',
    cardClass: 'border-held/30 bg-held-soft/40',
  },
  arbiter: {
    fr: 'Arbitre',
    en: 'Arbiter',
    badgeClass: 'border-border-strong bg-canvas text-ink',
    cardClass: 'border-border-strong bg-canvas',
  },
};

function formatDisputeTime(iso: string, lang: Lang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-US', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

async function computeFileSha256(file: File): Promise<string | undefined> {
  if (
    typeof window === 'undefined' ||
    !window.crypto ||
    !window.crypto.subtle ||
    typeof file.arrayBuffer !== 'function'
  ) {
    return undefined;
  }
  try {
    const buffer = await file.arrayBuffer();
    const digest = await window.crypto.subtle.digest('SHA-256', buffer);
    const bytes = Array.from(new Uint8Array(digest));
    return `0x${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return undefined;
  }
}

export function DisputeEvidencePanel({
  lang,
  transaction,
  actorView,
  onAddEvidence,
  onAddMessage,
  onTransition,
}: DisputeEvidencePanelProps) {
  const isFr = lang === 'fr';
  const isDisputed = transaction.status === 'DISPUTED';
  const dispute = transaction.dispute;

  const evidenceTitleId = useId();
  const evidenceTypeId = useId();
  const evidenceDescId = useId();
  const evidenceFileId = useId();
  const messageInputId = useId();
  const messageEvidenceId = useId();
  const splitSliderId = useId();
  const splitRationaleId = useId();

  const [showEvidenceForm, setShowEvidenceForm] = useState(false);
  const [evidenceType, setEvidenceType] =
    useState<DisputeEvidenceType>('inspection_report');
  const [evidenceTitle, setEvidenceTitle] = useState('');
  const [evidenceDesc, setEvidenceDesc] = useState('');
  const [fileName, setFileName] = useState('');
  const [fileSizeBytes, setFileSizeBytes] = useState<number | undefined>(
    undefined
  );
  const [contentDigest, setContentDigest] = useState<string | undefined>(
    undefined
  );

  const [messageBody, setMessageBody] = useState('');
  const [linkedEvidenceId, setLinkedEvidenceId] = useState('');

  const [sellerSharePct, setSellerSharePct] = useState<number>(60);
  const [splitRationale, setSplitRationale] = useState('');

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);

  const steps = useMemo(
    () => buildDisputeResolutionSteps(transaction, lang),
    [transaction, lang]
  );
  const integrity = useMemo(
    () => evaluateEvidenceIntegrity(transaction),
    [transaction]
  );
  const vaultScope = useMemo(
    () => resolveDisputeVaultMinor(transaction),
    [transaction]
  );
  const splitPreview = useMemo(
    () =>
      computeLiveSplitPreview(
        vaultScope.grossVaultMinor,
        sellerSharePct,
        transaction.currency
      ),
    [vaultScope.grossVaultMinor, sellerSharePct, transaction.currency]
  );

  const evidenceList = dispute?.evidence ?? [];
  const messageList = dispute?.messages ?? [];
  const resolvedSplit = dispute?.splitSettlement;

  const actorPartyLabel = PARTY_META[actorView][lang];

  async function handleFileSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setFileSizeBytes(file.size);
    const digest = await computeFileSha256(file);
    setContentDigest(digest);
  }

  function handleSubmitEvidence(e: FormEvent) {
    e.preventDefault();
    setPanelError(null);
    setPanelNotice(null);

    const res = onAddEvidence({
      submittedBy: actorView,
      type: evidenceType,
      title: evidenceTitle,
      description: evidenceDesc,
      ...(fileName.trim() ? { fileName: fileName.trim() } : {}),
      ...(fileSizeBytes !== undefined ? { fileSizeBytes } : {}),
      ...(contentDigest ? { contentDigest } : {}),
    });

    if (!res.ok) {
      setPanelError(
        res.error ||
          (isFr
            ? 'Impossible d’enregistrer la pièce justificative.'
            : 'Unable to attach dispute evidence.')
      );
      return;
    }

    setEvidenceTitle('');
    setEvidenceDesc('');
    setFileName('');
    setFileSizeBytes(undefined);
    setContentDigest(undefined);
    setShowEvidenceForm(false);
    setPanelNotice(
      isFr
        ? 'Pièce justificative horodatée et scellée SHA-256 dans le dossier.'
        : 'Evidence record timestamped and SHA-256 sealed in the dispute dossier.'
    );
  }

  function handleSubmitMessage(e: FormEvent) {
    e.preventDefault();
    setPanelError(null);
    setPanelNotice(null);

    const res = onAddMessage({
      senderRole: actorView,
      body: messageBody,
      ...(linkedEvidenceId ? { evidenceId: linkedEvidenceId } : {}),
    });

    if (!res.ok) {
      setPanelError(
        res.error ||
          (isFr
            ? 'Impossible d’envoyer le message.'
            : 'Unable to post dispute message.')
      );
      return;
    }

    setMessageBody('');
    setLinkedEvidenceId('');
    setPanelNotice(
      isFr
        ? 'Message ajouté au fil contradictoire et chaîné au journal.'
        : 'Message posted to dispute thread and chained to the audit log.'
    );
  }

  function handleExecuteSplit() {
    setPanelError(null);
    setPanelNotice(null);

    const res = onTransition('SPLIT_SETTLEMENT', {
      sellerSharePct: splitPreview.sellerSharePct,
      reason: splitRationale.trim() || undefined,
      ...(vaultScope.milestoneId ? { milestoneId: vaultScope.milestoneId } : {}),
    });

    if (!res.ok) {
      setPanelError(
        res.error ||
          (isFr
            ? 'Échec du règlement partagé.'
            : 'Failed to execute split settlement.')
      );
      return;
    }

    setSplitRationale('');
    setPanelNotice(
      isFr
        ? `Arbitrage exécuté (${splitPreview.sellerSharePct}% vendeur / ${splitPreview.buyerSharePct}% acheteur) avec écritures doubles équilibrées.`
        : `Split settlement executed (${splitPreview.sellerSharePct}% seller / ${splitPreview.buyerSharePct}% buyer) with balanced double-entry postings.`
    );
  }

  async function handleCopyDigest(id: string, hash: string) {
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  }

  const splitCtaLabel = (() => {
    if (splitPreview.sellerSharePct === 0) {
      return isFr
        ? `Rembourser 100% Acheteur (${splitPreview.buyerRefundFormatted})`
        : `Refund 100% to Buyer (${splitPreview.buyerRefundFormatted})`;
    }
    if (splitPreview.sellerSharePct === 100) {
      return isFr
        ? `Libérer 100% Vendeur (${splitPreview.sellerNetFormatted} net)`
        : `Release 100% to Seller (${splitPreview.sellerNetFormatted} net)`;
    }
    return isFr
      ? `Exécuter le partage ${splitPreview.sellerSharePct}% / ${splitPreview.buyerSharePct}%`
      : `Execute ${splitPreview.sellerSharePct}% / ${splitPreview.buyerSharePct}% Split`;
  })();

  return (
    <section
      aria-labelledby="dispute-panel-heading"
      className="print:hidden overflow-hidden rounded-xl border border-border-hairline bg-surface"
    >
      {/* Header & Case Tracking */}
      <div className="border-b border-border-hairline bg-canvas px-5 py-4">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex items-start gap-2.5">
            <span
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                isDisputed
                  ? 'border-dispute/30 bg-dispute-soft text-dispute'
                  : 'border-released/30 bg-released-soft text-released'
              }`}
            >
              {isDisputed ? (
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Scale className="h-4 w-4" aria-hidden="true" />
              )}
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="dispute-panel-heading"
                  className="text-sm font-semibold text-ink"
                >
                  {isFr
                    ? 'Dossier de Litige & Arbitrage EscrowLink'
                    : 'Dispute Evidence & Arbitration Dossier'}
                </h2>
                {dispute && (
                  <span className="rounded border border-border-hairline bg-surface px-2 py-0.5 font-mono text-xs text-ink-muted tabular-nums">
                    {dispute.id}
                  </span>
                )}
                {vaultScope.milestoneLabel && (
                  <span className="rounded-full border border-trust/30 bg-trust-soft px-2.5 py-0.5 text-xs font-semibold text-trust tabular-nums">
                    {vaultScope.milestoneLabel}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-ink-muted">
                {isFr
                  ? `Montant arbitré : ${splitPreview.grossVaultFormatted} · Pièces scellées SHA-256 & fil contradictoire`
                  : `Disputed vault: ${splitPreview.grossVaultFormatted} · SHA-256 sealed dossier & party thread`}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 self-start rounded-full border px-2.5 py-1 text-xs font-semibold tabular-nums sm:self-auto ${
              integrity.allVerified
                ? 'border-released/30 bg-released-soft text-released'
                : 'border-dispute/30 bg-dispute-soft text-dispute'
            }`}
          >
            {integrity.allVerified ? (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {integrity.verifiedCount}/{integrity.totalCount}{' '}
              {isFr ? 'SHA-256 vérifiées' : 'SHA-256 verified'}
            </span>
          </span>
        </div>

        {/* 4-Stage Dispute Tracking Stepper */}
        <ol className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-4">
          {steps.map((step, idx) => (
            <li
              key={step.id}
              className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors duration-150 motion-reduce:transition-none ${
                step.state === 'done'
                  ? 'border-released/30 bg-surface'
                  : step.state === 'active'
                    ? 'border-held/40 bg-held-soft'
                    : 'border-border-hairline bg-surface/70'
              }`}
            >
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums ${
                  step.state === 'done'
                    ? 'bg-released text-white'
                    : step.state === 'active'
                      ? 'bg-held text-white'
                      : 'border border-border-strong bg-canvas text-ink-muted'
                }`}
              >
                {step.state === 'done' ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  idx + 1
                )}
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-ink">
                  {step.label}
                </p>
                <p className="truncate text-xs text-ink-muted tabular-nums">
                  {step.detail}
                </p>
              </div>
            </li>
          ))}
        </ol>

        {/* Dispute Reason or Resolved Ruling Banner */}
        {resolvedSplit ? (
          <div className="mt-4 rounded-lg border border-released/30 bg-released-soft p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-released">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {isFr
                    ? `Décision d’arbitrage scellée (${resolvedSplit.sellerSharePct}% vendeur / ${resolvedSplit.buyerSharePct}% acheteur)`
                    : `Arbiter Ruling Sealed (${resolvedSplit.sellerSharePct}% seller / ${resolvedSplit.buyerSharePct}% buyer)`}
                </span>
              </div>
              <span className="font-mono text-xs text-ink-muted tabular-nums">
                {formatDisputeTime(resolvedSplit.settledAt, lang)}
              </span>
            </div>
            <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="rounded-md border border-border-hairline bg-surface px-3 py-2">
                <span className="text-xs text-ink-muted">
                  {isFr ? 'Net Vendeur' : 'Seller Net'}
                </span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-released tabular-nums">
                  {formatMinorMoney(
                    resolvedSplit.sellerNetMinor,
                    resolvedSplit.currency
                  )}
                </p>
              </div>
              <div className="rounded-md border border-border-hairline bg-surface px-3 py-2">
                <span className="text-xs text-ink-muted">
                  {isFr ? 'Remboursement Acheteur' : 'Buyer Refund'}
                </span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-trust tabular-nums">
                  {formatMinorMoney(
                    resolvedSplit.buyerRefundMinor,
                    resolvedSplit.currency
                  )}
                </p>
              </div>
              <div className="rounded-md border border-border-hairline bg-surface px-3 py-2">
                <span className="text-xs text-ink-muted">
                  {isFr ? 'Frais Escrow (2,5%)' : 'Escrow Fee (2.5%)'}
                </span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-ink tabular-nums">
                  {formatMinorMoney(
                    resolvedSplit.feeMinor,
                    resolvedSplit.currency
                  )}
                </p>
              </div>
            </div>
            {resolvedSplit.rationale && (
              <p className="mt-2 text-xs text-ink">
                <span className="font-semibold">
                  {isFr ? 'Motivation :' : 'Rationale:'}
                </span>{' '}
                {resolvedSplit.rationale}
              </p>
            )}
          </div>
        ) : (
          (dispute?.reason || transaction.disputeReason) && (
            <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-dispute/30 bg-dispute-soft p-3 text-xs">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-dispute"
                aria-hidden="true"
              />
              <div>
                <span className="font-semibold text-dispute">
                  {isFr ? 'Motif initial du litige :' : 'Opening Dispute Claim:'}
                </span>{' '}
                <span className="text-ink">
                  {dispute?.reason ?? transaction.disputeReason}
                </span>
              </div>
            </div>
          )
        )}
      </div>

      {/* Feedback Region */}
      {(panelError || panelNotice) && (
        <div className="border-b border-border-hairline px-5 py-3">
          {panelError && (
            <div
              role="alert"
              className="rounded-lg border border-dispute/30 bg-dispute-soft px-3.5 py-2 text-xs font-medium text-dispute"
            >
              {panelError}
            </div>
          )}
          {panelNotice && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-lg border border-released/30 bg-released-soft px-3.5 py-2 text-xs font-medium text-released"
            >
              {panelNotice}
            </div>
          )}
        </div>
      )}

      {/* Main Content: Evidence Dossier (Left) + Contradictory Message Thread (Right) */}
      <div className="grid grid-cols-1 divide-y divide-border-hairline lg:grid-cols-12 lg:divide-x lg:divide-y-0">
        {/* Left: SHA-256 Evidence Dossier */}
        <div className="space-y-4 p-5 lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileCheck2 className="h-4 w-4 text-trust" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-ink">
                {isFr ? 'Pièces justificatives SHA-256' : 'SHA-256 Evidence Dossier'}
              </h3>
              <span className="rounded-full border border-border-hairline bg-canvas px-2 py-0.5 text-xs font-semibold text-ink-muted tabular-nums">
                {evidenceList.length}
              </span>
            </div>

            {isDisputed && (
              <button
                type="button"
                onClick={() => {
                  setPanelError(null);
                  setShowEvidenceForm((prev) => !prev);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-trust/30 bg-trust-soft px-3 py-1.5 text-xs font-semibold text-trust transition-colors duration-150 hover:bg-trust/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {showEvidenceForm
                    ? isFr
                      ? 'Fermer le formulaire'
                      : 'Close Form'
                    : isFr
                      ? `Joindre (${actorPartyLabel})`
                      : `Attach (${actorPartyLabel})`}
                </span>
              </button>
            )}
          </div>

          {/* Attach Evidence Form */}
          {isDisputed && showEvidenceForm && (
            <form
              onSubmit={handleSubmitEvidence}
              className="space-y-3 rounded-lg border border-border-strong bg-canvas p-4"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-ink">
                  {isFr
                    ? `Nouvelle pièce scellée · ${actorPartyLabel}`
                    : `New Sealed Evidence · ${actorPartyLabel}`}
                </span>
                <span className="font-mono text-xs text-trust">SHA-256</span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor={evidenceTypeId}
                    className="block text-xs font-medium text-ink"
                  >
                    {isFr ? 'Catégorie' : 'Evidence Type'}
                  </label>
                  <select
                    id={evidenceTypeId}
                    value={evidenceType}
                    onChange={(e) =>
                      setEvidenceType(e.target.value as DisputeEvidenceType)
                    }
                    className="mt-1 w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-xs text-ink focus:border-trust focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                  >
                    {EVIDENCE_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {isFr ? opt.labelFr : opt.labelEn}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor={evidenceFileId}
                    className="block text-xs font-medium text-ink"
                  >
                    {isFr ? 'Fichier (empreinte locale)' : 'File (local SHA-256)'}
                  </label>
                  <label
                    htmlFor={evidenceFileId}
                    className="mt-1 flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border-strong bg-surface px-3 py-2 text-xs text-ink-muted transition-colors duration-150 hover:border-trust hover:text-ink motion-reduce:transition-none"
                  >
                    <Paperclip className="h-3.5 w-3.5 shrink-0 text-trust" aria-hidden="true" />
                    <span className="truncate">
                      {fileName || (isFr ? 'Choisir un document...' : 'Select file...')}
                    </span>
                    <input
                      id={evidenceFileId}
                      type="file"
                      onChange={handleFileSelect}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>

              <div>
                <label
                  htmlFor={evidenceTitleId}
                  className="block text-xs font-medium text-ink"
                >
                  {isFr ? 'Titre de la pièce' : 'Evidence Title'}
                </label>
                <input
                  id={evidenceTitleId}
                  type="text"
                  required
                  minLength={3}
                  value={evidenceTitle}
                  onChange={(e) => setEvidenceTitle(e.target.value)}
                  placeholder={
                    isFr
                      ? 'Ex: Procès-verbal huissier / Bon de livraison signé'
                      : 'e.g., Signed carrier receipt / Port inspection log'
                  }
                  className="mt-1 w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-xs text-ink placeholder:text-ink-subtle focus:border-trust focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                />
              </div>

              <div>
                <label
                  htmlFor={evidenceDescId}
                  className="block text-xs font-medium text-ink"
                >
                  {isFr ? 'Description factuelle' : 'Factual Description'}
                </label>
                <textarea
                  id={evidenceDescId}
                  rows={2}
                  required
                  minLength={4}
                  value={evidenceDesc}
                  onChange={(e) => setEvidenceDesc(e.target.value)}
                  placeholder={
                    isFr
                      ? 'Précisez les faits vérifiables constatés sur la pièce...'
                      : 'Summarize verifiable facts shown in this evidence...'
                  }
                  className="mt-1 w-full rounded-lg border border-border-strong bg-surface p-2.5 text-xs text-ink placeholder:text-ink-subtle focus:border-trust focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                />
              </div>

              {contentDigest && (
                <p className="truncate font-mono text-xs text-trust tabular-nums">
                  {isFr ? 'Empreinte fichier :' : 'File digest:'} {shortHash(contentDigest, 12, 8)}
                </p>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowEvidenceForm(false)}
                  className="rounded-lg border border-border-hairline bg-surface px-3 py-1.5 text-xs font-medium text-ink-muted transition-colors duration-150 hover:text-ink motion-reduce:transition-none"
                >
                  {isFr ? 'Annuler' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-trust px-3.5 py-1.5 text-xs font-semibold text-white transition-colors duration-150 hover:bg-trust-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none"
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{isFr ? 'Sceller la preuve' : 'Seal Evidence'}</span>
                </button>
              </div>
            </form>
          )}

          {/* Evidence List */}
          {evidenceList.length === 0 ? (
            <div className="rounded-lg border border-border-hairline bg-canvas px-4 py-8 text-center">
              <FileText
                className="mx-auto h-5 w-5 text-ink-subtle"
                aria-hidden="true"
              />
              <p className="mt-2 text-xs font-medium text-ink">
                {isFr
                  ? 'Aucune pièce justificative déposée pour le moment.'
                  : 'No evidence submitted to the dispute dossier yet.'}
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                {isFr
                  ? 'Acheteur, vendeur et arbitre peuvent joindre des documents scellés SHA-256.'
                  : 'Buyer, seller, and arbiter can attach SHA-256 sealed records.'}
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {evidenceList.map((ev) => {
                const partyMeta = PARTY_META[ev.submittedBy];
                const typeLabel =
                  EVIDENCE_TYPE_OPTIONS.find((opt) => opt.id === ev.type)?.[
                    isFr ? 'labelFr' : 'labelEn'
                  ] ?? ev.type;
                const hashValid = integrity.verifiedById[ev.id] ?? false;
                const sizeLabel = formatFileSizeBytes(ev.fileSizeBytes);

                return (
                  <li
                    key={ev.id}
                    className="rounded-lg border border-border-hairline bg-canvas p-3.5 transition-colors duration-150 hover:border-border-strong motion-reduce:transition-none"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${partyMeta.badgeClass}`}
                        >
                          {partyMeta[lang]}
                        </span>
                        <span className="rounded border border-border-hairline bg-surface px-2 py-0.5 text-xs font-medium text-ink-muted">
                          {typeLabel}
                        </span>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${
                          hashValid
                            ? 'border-released/30 bg-released-soft text-released'
                            : 'border-dispute/30 bg-dispute-soft text-dispute'
                        }`}
                      >
                        {hashValid ? (
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>
                          {hashValid
                            ? isFr
                              ? 'Intégrité OK'
                              : 'Hash Verified'
                            : isFr
                              ? 'Altéré'
                              : 'Tampered'}
                        </span>
                      </span>
                    </div>

                    <p className="mt-2 text-xs font-semibold text-ink">
                      {ev.title}
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                      {ev.description}
                    </p>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border-hairline pt-2 text-xs text-ink-muted">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-ink">
                          {ev.actorName}
                        </span>
                        {ev.fileName && (
                          <span className="inline-flex items-center gap-1 font-mono text-xs text-ink-muted tabular-nums">
                            <Paperclip className="h-3 w-3" aria-hidden="true" />
                            <span>{ev.fileName}</span>
                            {sizeLabel && <span>({sizeLabel})</span>}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="tabular-nums">
                          {formatDisputeTime(ev.submittedAt, lang)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyDigest(ev.id, ev.sha256Hash)}
                          title={ev.sha256Hash}
                          className="inline-flex items-center gap-1 rounded border border-border-hairline bg-surface px-2 py-0.5 font-mono text-xs text-ink-muted tabular-nums transition-colors duration-150 hover:border-trust hover:text-trust focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none"
                        >
                          {copiedId === ev.id ? (
                            <>
                              <Check className="h-3 w-3 text-released" aria-hidden="true" />
                              <span className="text-released">
                                {isFr ? 'Copié' : 'Copied'}
                              </span>
                            </>
                          ) : (
                            <>
                              <span>{shortHash(ev.sha256Hash, 8, 6)}</span>
                              <Copy className="h-3 w-3 text-ink-subtle" aria-hidden="true" />
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Right: Contradictory Message Thread */}
        <div className="flex flex-col justify-between space-y-4 p-5 lg:col-span-6">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-trust" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-ink">
                  {isFr ? 'Fil de discussion contradictoire' : 'Dispute Party Thread'}
                </h3>
                <span className="rounded-full border border-border-hairline bg-canvas px-2 py-0.5 text-xs font-semibold text-ink-muted tabular-nums">
                  {messageList.length}
                </span>
              </div>
              <span className="rounded border border-border-hairline bg-canvas px-2 py-0.5 text-xs font-medium text-ink-muted">
                {actorPartyLabel}
              </span>
            </div>

            {messageList.length === 0 ? (
              <div className="rounded-lg border border-border-hairline bg-canvas px-4 py-8 text-center">
                <MessageSquare
                  className="mx-auto h-5 w-5 text-ink-subtle"
                  aria-hidden="true"
                />
                <p className="mt-2 text-xs font-medium text-ink">
                  {isFr
                    ? 'Aucun échange enregistré dans ce litige.'
                    : 'No messages posted in this dispute thread yet.'}
                </p>
              </div>
            ) : (
              <ol className="max-h-80 space-y-2.5 overflow-y-auto pr-1">
                {messageList.map((msg) => {
                  const partyMeta = PARTY_META[msg.senderRole];
                  const citedEvidence = msg.evidenceId
                    ? evidenceList.find((ev) => ev.id === msg.evidenceId)
                    : undefined;

                  return (
                    <li
                      key={msg.id}
                      className={`rounded-lg border p-3 ${partyMeta.cardClass}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${partyMeta.badgeClass}`}
                          >
                            {partyMeta[lang]}
                          </span>
                          <span className="text-xs font-semibold text-ink">
                            {msg.senderName}
                          </span>
                        </div>
                        <span className="text-xs text-ink-muted tabular-nums">
                          {formatDisputeTime(msg.sentAt, lang)}
                        </span>
                      </div>

                      <p className="mt-1.5 text-xs leading-relaxed text-ink">
                        {msg.body}
                      </p>

                      {citedEvidence && (
                        <div className="mt-2 inline-flex items-center gap-1.5 rounded border border-border-hairline bg-surface px-2 py-0.5 text-xs text-ink-muted">
                          <Paperclip className="h-3 w-3 text-trust" aria-hidden="true" />
                          <span className="truncate font-medium text-ink">
                            {citedEvidence.title}
                          </span>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          {/* Message Composer */}
          {isDisputed && (
            <form
              onSubmit={handleSubmitMessage}
              className="space-y-2.5 rounded-lg border border-border-hairline bg-canvas p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor={messageInputId}
                  className="text-xs font-semibold text-ink"
                >
                  {isFr
                    ? `Répondre en tant que ${actorPartyLabel}`
                    : `Post as ${actorPartyLabel}`}
                </label>

                {evidenceList.length > 0 && (
                  <div className="flex items-center gap-1.5">
                    <label
                      htmlFor={messageEvidenceId}
                      className="text-xs text-ink-muted"
                    >
                      {isFr ? 'Citer :' : 'Cite:'}
                    </label>
                    <select
                      id={messageEvidenceId}
                      value={linkedEvidenceId}
                      onChange={(e) => setLinkedEvidenceId(e.target.value)}
                      className="max-w-44 rounded border border-border-strong bg-surface px-2 py-1 text-xs text-ink focus:border-trust focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                    >
                      <option value="">
                        {isFr ? 'Aucune pièce' : 'No attachment'}
                      </option>
                      {evidenceList.map((ev) => (
                        <option key={ev.id} value={ev.id}>
                          {ev.title}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2 sm:flex-row">
                <textarea
                  id={messageInputId}
                  rows={2}
                  required
                  minLength={2}
                  value={messageBody}
                  onChange={(e) => setMessageBody(e.target.value)}
                  placeholder={
                    isFr
                      ? 'Ex: Nous proposons un partage 60/40 après vérification des scellés...'
                      : 'e.g., Proposing a 60/40 split after verifying container seals...'
                  }
                  className="flex-1 rounded-lg border border-border-strong bg-surface p-2.5 text-xs text-ink placeholder:text-ink-subtle focus:border-trust focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                />
                <button
                  type="submit"
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 self-end rounded-lg bg-ink px-3.5 py-2 text-xs font-semibold text-white transition-colors duration-150 hover:bg-ink/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{isFr ? 'Envoyer' : 'Send'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Arbiter Split Settlement Slider Section */}
      {isDisputed && (
        <div className="border-t border-border-hairline bg-canvas px-5 py-5">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5">
              <SlidersHorizontal
                className="mt-0.5 h-4 w-4 shrink-0 text-trust"
                aria-hidden="true"
              />
              <div>
                <h3 className="text-sm font-semibold text-ink">
                  {isFr
                    ? 'Curseur de Partage Arbitre (Split Settlement)'
                    : 'Arbiter Split Settlement Calibration'}
                </h3>
                <p className="mt-0.5 text-xs text-ink-muted">
                  {isFr
                    ? 'Répartissez le séquestre au centime près avec écritures doubles atomiques (Δ = 0).'
                    : 'Allocate the frozen vault to the exact minor unit with balanced double-entry ledger settlement (Δ = 0).'}
                </p>
              </div>
            </div>

            <span className="inline-flex items-center gap-1.5 self-start rounded-full border border-border-hairline bg-surface px-2.5 py-1 font-mono text-xs font-semibold text-ink tabular-nums sm:self-auto">
              <span>{splitPreview.sellerSharePct}%</span>
              <span className="text-ink-subtle">/</span>
              <span>{splitPreview.buyerSharePct}%</span>
            </span>
          </div>

          {actorView !== 'arbiter' ? (
            <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-held/40 bg-held-soft p-3.5 text-xs text-held-ink">
              <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">
                  {isFr
                    ? 'Contrôle réservé à la Vue Arbitre'
                    : 'Restricted to Arbiter View'}
                </p>
                <p className="mt-0.5 text-ink">
                  {isFr
                    ? 'Basculez sur « Arbitre » dans la barre supérieure pour calibrer le curseur de partage et exécuter le règlement définitif.'
                    : 'Switch the top navigation role selector to "Arbiter" to calibrate the split slider and execute final settlement.'}
                </p>
              </div>
            </div>
          ) : (
            <div className="mt-4 space-y-4 rounded-xl border border-border-strong bg-surface p-4">
              {/* Quick Split Presets */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">
                  {isFr ? 'Préréglages rapides :' : 'Quick presets:'}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {DISPUTE_SPLIT_PRESETS.map((pct) => {
                    const active = splitPreview.sellerSharePct === pct;
                    return (
                      <button
                        key={pct}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSellerSharePct(pct)}
                        className={`rounded-md border px-2.5 py-1 font-mono text-xs font-semibold tabular-nums transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none ${
                          active
                            ? 'border-ink bg-ink text-white'
                            : 'border-border-hairline bg-canvas text-ink-muted hover:border-border-strong hover:text-ink'
                        }`}
                      >
                        {pct}/{100 - pct}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Range Slider + Proportional Allocation Bar */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <label htmlFor={splitSliderId} className="text-released tabular-nums">
                    {isFr ? 'Part Vendeur :' : 'Seller Share:'}{' '}
                    {splitPreview.sellerSharePct}%
                  </label>
                  <span className="text-trust tabular-nums">
                    {isFr ? 'Remboursement Acheteur :' : 'Buyer Refund:'}{' '}
                    {splitPreview.buyerSharePct}%
                  </span>
                </div>

                <input
                  id={splitSliderId}
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={splitPreview.sellerSharePct}
                  onChange={(e) => setSellerSharePct(Number(e.target.value))}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={splitPreview.sellerSharePct}
                  aria-valuetext={`${splitPreview.sellerSharePct}% seller, ${splitPreview.buyerSharePct}% buyer`}
                  className="h-2 w-full cursor-pointer accent-trust focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                />

                {/* Dual-Segment Visual Bar */}
                <div
                  aria-hidden="true"
                  className="flex h-2.5 w-full overflow-hidden rounded-full bg-canvas"
                >
                  <div
                    className="h-full bg-released transition-[width] duration-150 motion-reduce:transition-none"
                    style={{ width: `${splitPreview.sellerSharePct}%` }}
                  />
                  <div
                    className="h-full bg-trust transition-[width] duration-150 motion-reduce:transition-none"
                    style={{ width: `${splitPreview.buyerSharePct}%` }}
                  />
                </div>
              </div>

              {/* Live Minor-Unit Exact Ledger Breakdown */}
              <div
                aria-live="polite"
                className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
              >
                <div className="rounded-lg border border-released/30 bg-released-soft p-3">
                  <span className="text-xs font-medium text-released">
                    {isFr ? 'Net crédité au Vendeur' : 'Net Seller Payout'}
                  </span>
                  <p className="mt-1 font-mono text-base font-bold text-ink tabular-nums">
                    {splitPreview.sellerNetFormatted}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                    {isFr ? 'Brut' : 'Gross'}: {splitPreview.sellerGrossFormatted}
                  </p>
                </div>

                <div className="rounded-lg border border-trust/30 bg-trust-soft p-3">
                  <span className="text-xs font-medium text-trust">
                    {isFr ? 'Remboursé à l’Acheteur' : 'Buyer Refund'}
                  </span>
                  <p className="mt-1 font-mono text-base font-bold text-ink tabular-nums">
                    {splitPreview.buyerRefundFormatted}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                    {splitPreview.buyerSharePct}% {isFr ? 'du séquestre' : 'of vault'}
                  </p>
                </div>

                <div className="rounded-lg border border-border-hairline bg-canvas p-3">
                  <span className="text-xs font-medium text-ink-muted">
                    {isFr ? 'Frais Plateforme (2,5%)' : 'Platform Fee (2.5%)'}
                  </span>
                  <p className="mt-1 font-mono text-base font-bold text-ink tabular-nums">
                    {splitPreview.feeFormatted}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-released tabular-nums">
                    {splitPreview.conserved
                      ? '∑ = Vault · Δ = 0'
                      : 'Invariant mismatch'}
                  </p>
                </div>
              </div>

              {/* Rationale + Execute Split Button */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <label
                    htmlFor={splitRationaleId}
                    className="block text-xs font-medium text-ink"
                  >
                    {isFr
                      ? 'Motivation de l’Arbitre (inscrite au journal SHA-256)'
                      : 'Arbiter Rationale (sealed in SHA-256 audit trail)'}
                  </label>
                  <input
                    id={splitRationaleId}
                    type="text"
                    value={splitRationale}
                    onChange={(e) => setSplitRationale(e.target.value)}
                    placeholder={
                      isFr
                        ? 'Ex: 10/12 unités conformes ; 40% remboursés pour 2 caisses endommagées.'
                        : 'e.g., 10/12 crates verified intact; 40% refunded for 2 damaged crates.'
                    }
                    className="mt-1 w-full rounded-lg border border-border-strong bg-canvas px-3 py-2 text-xs text-ink placeholder:text-ink-subtle focus:border-trust focus:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                  />
                </div>

                <button
                  type="button"
                  onClick={handleExecuteSplit}
                  className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-trust px-4 py-2.5 text-xs font-semibold text-white transition-colors duration-150 hover:bg-trust-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none"
                >
                  <Scale className="h-4 w-4" aria-hidden="true" />
                  <span>{splitCtaLabel}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
