'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  KeyRound,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Webhook,
} from 'lucide-react';
import { shortHash } from '@/lib/crypto';
import {
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  WEBHOOK_RETRY_DELAYS_SECONDS,
  WEBHOOK_SIGNATURE_HEADER,
  computeWebhookRetrySchedule,
  verifyWebhookSignature,
  type EscrowWebhookEventType,
  type WebhookVerificationResult,
} from '@/lib/webhooks';
import {
  DEFAULT_ROTATION_SECRET,
  DEFAULT_WEBHOOK_ENDPOINT,
  DEFAULT_WEBHOOK_SECRET,
  WEBHOOK_EVENT_CATALOG,
  buildFormattedWebhookEvent,
  buildGeneratedWebhookSecret,
  buildWebhookCurlCommand,
  corruptSignatureHeader,
  formatDurationSeconds,
  signWebhookSimulation,
  simulateWebhookDelivery,
  tamperWebhookPayload,
  type WebhookDeliveryScenario,
  type WebhookDeliverySimulation,
} from '@/lib/webhook-simulator';
import type { EscrowTransaction, Lang } from '@/lib/types';

type WebhookSimulatorPanelProps = {
  lang: Lang;
  transactions: EscrowTransaction[];
  selectedTransactionId?: string | null;
  onInspectTransaction?: (txId: string) => void;
};

type VerificationOrigin = 'api' | 'local';

type VerificationDisplayState = {
  result: WebhookVerificationResult;
  httpStatus: number;
  origin: VerificationOrigin;
  scenarioLabel: string;
  checkedAtUnix: number;
};

const COPY = {
  fr: {
    badge: 'DevTools · Webhooks HMAC-SHA256',
    title: 'Simulateur & Inspecteur de Webhooks Signés',
    subtitle:
      'Générez des événements EscrowLink ancrés au journal SHA-256, testez la rotation de secrets et la vérification HMAC-SHA256 contre POST /api/webhooks/verify, puis simulez le retry backoff exponentiel.',
    contractLabel: 'Contrat Escrow source',
    eventTypeLabel: 'Type d’événement',
    autoEventOption: 'Auto (selon statut actuel)',
    inspectContract: 'Ouvrir le contrat',
    signingSectionTitle: '1. Payload JSON & Signature X-EscrowLink-Signature',
    signingSecretLabel: 'Secret de signature actif',
    rotateSecretBtn: 'Nouveau secret',
    enableRotationLabel: 'Inclure un secret de rotation (double signature v1=)',
    rotationSecretLabel: 'Secret précédent (rotation sans coupure)',
    timestampLabel: 'Horodatage Unix (t=)',
    refreshTimestampBtn: 'Maintenant',
    signedHeaderLabel: `En-tête ${WEBHOOK_SIGNATURE_HEADER}`,
    rawPayloadLabel: 'Corps brut JSON envoyé (rawBody)',
    resetPayloadBtn: 'Réinitialiser le payload',
    copyPayload: 'Copier JSON',
    copyHeader: 'Copier Header',
    copyCurl: 'Copier cURL',
    copied: 'Copié',
    curlTitle: 'Commande cURL prête pour terminal',
    verifySectionTitle: '2. Test de vérification HMAC-SHA256 & Anti-Replay',
    verifySecretLabel: 'Secret utilisé côté serveur récepteur',
    usePrimarySecret: 'Secret actif',
    useRotationSecret: 'Secret rotation',
    useWrongSecret: 'Mauvais secret',
    toleranceLabel: 'Tolérance anti-replay (secondes)',
    runVerifyAuthentic: 'Vérifier via API (200 OK)',
    runTamperPayload: 'Altérer le payload',
    runCorruptSig: 'Corrompre signature v1',
    runReplayExpired: 'Simuler replay (+345s)',
    verifying: 'Vérification...',
    verifyPlaceholder:
      'Lancez un test ci-dessus pour auditer la réponse HTTP et le code de vérification HMAC-SHA256.',
    statusValid: 'SIGNATURE VALIDE · CONSTANT-TIME',
    statusInvalid: 'REJETÉ · CONTRÔLE SÉCURITÉ',
    codeLabel: 'Code retour',
    httpLabel: 'Statut HTTP',
    ageLabel: 'Âge du timestamp',
    matchedSigLabel: 'Empreinte v1 validée',
    sourceApiLabel: 'Vérifié via POST /api/webhooks/verify',
    sourceLocalLabel: 'Vérifié localement (moteur HMAC)',
    retrySectionTitle: '3. Planificateur Retry Backoff Exponentiel & DLQ',
    endpointLabel: 'URL de destination webhook',
    scenarioLabel: 'Scénario de livraison réseau',
    scenarios: {
      healthy_200: 'Nominal (200 OK immédiat)',
      transient_502_then_200: 'Panne transitoire (502 → 504 → 200 OK)',
      permanent_500_dlq: 'Panne persistante (500 × 5 → DLQ)',
    },
    runDeliveryBtn: 'Simuler la livraison',
    backoffSummary: 'Paliers de backoff configurés',
    attemptCol: 'Tentative',
    httpCol: 'HTTP',
    delayCol: 'Délai avant essai',
    cumulativeCol: 'Temps cumulé',
    latencyCol: 'Latence',
    outcomeCol: 'Issue',
    outcomes: {
      DELIVERED: 'Livré',
      RETRY_SCHEDULED: 'Retry planifié',
      FAILED_DLQ: 'Basculé DLQ',
    },
    finalDelivered: 'Livraison confirmée',
    finalDlq: 'Épuisement des retries · Dead-Letter Queue',
    totalElapsed: 'Durée cumulée',
    attemptsCount: 'Tentatives',
    noTransactions: 'Aucun contrat disponible pour générer un événement webhook.',
  },
  en: {
    badge: 'DevTools · HMAC-SHA256 Webhooks',
    title: 'Signed Webhook Simulator & Inspector',
    subtitle:
      'Generate audit-anchored EscrowLink payloads, test dual-secret rotation and constant-time HMAC-SHA256 verification against POST /api/webhooks/verify, and inspect exponential retry backoff.',
    contractLabel: 'Source Escrow Contract',
    eventTypeLabel: 'Webhook Event Type',
    autoEventOption: 'Auto (match current status)',
    inspectContract: 'Inspect Contract',
    signingSectionTitle: '1. Signed Payload & X-EscrowLink-Signature Header',
    signingSecretLabel: 'Active signing secret',
    rotateSecretBtn: 'Generate key',
    enableRotationLabel: 'Include rotation secret (dual v1= signatures)',
    rotationSecretLabel: 'Previous secret (zero-downtime rotation)',
    timestampLabel: 'Unix timestamp (t=)',
    refreshTimestampBtn: 'Now',
    signedHeaderLabel: `${WEBHOOK_SIGNATURE_HEADER} header`,
    rawPayloadLabel: 'Raw JSON request body',
    resetPayloadBtn: 'Reset payload',
    copyPayload: 'Copy JSON',
    copyHeader: 'Copy Header',
    copyCurl: 'Copy cURL',
    copied: 'Copied',
    curlTitle: 'Ready-to-run terminal cURL command',
    verifySectionTitle: '2. HMAC-SHA256 Verification & Anti-Replay Lab',
    verifySecretLabel: 'Receiver verification secret',
    usePrimarySecret: 'Active secret',
    useRotationSecret: 'Rotation secret',
    useWrongSecret: 'Wrong secret',
    toleranceLabel: 'Anti-replay tolerance (seconds)',
    runVerifyAuthentic: 'Verify via API (200 OK)',
    runTamperPayload: 'Tamper payload',
    runCorruptSig: 'Corrupt v1 signature',
    runReplayExpired: 'Simulate replay (+345s)',
    verifying: 'Verifying...',
    verifyPlaceholder:
      'Run a verification test above to inspect the HTTP status and HMAC-SHA256 verification code.',
    statusValid: 'SIGNATURE VALID · CONSTANT-TIME',
    statusInvalid: 'REJECTED · SECURITY GUARD',
    codeLabel: 'Result code',
    httpLabel: 'HTTP status',
    ageLabel: 'Timestamp age',
    matchedSigLabel: 'Matched v1 digest',
    sourceApiLabel: 'Verified via POST /api/webhooks/verify',
    sourceLocalLabel: 'Verified locally (HMAC engine)',
    retrySectionTitle: '3. Exponential Retry Backoff & DLQ Simulator',
    endpointLabel: 'Target webhook endpoint URL',
    scenarioLabel: 'Network delivery scenario',
    scenarios: {
      healthy_200: 'Healthy endpoint (immediate 200 OK)',
      transient_502_then_200: 'Transient outage (502 → 504 → 200 OK)',
      permanent_500_dlq: 'Persistent failure (500 × 5 → DLQ)',
    },
    runDeliveryBtn: 'Run delivery simulation',
    backoffSummary: 'Configured exponential backoff schedule',
    attemptCol: 'Attempt',
    httpCol: 'HTTP',
    delayCol: 'Wait before attempt',
    cumulativeCol: 'Cumulative elapsed',
    latencyCol: 'Latency',
    outcomeCol: 'Outcome',
    outcomes: {
      DELIVERED: 'Delivered',
      RETRY_SCHEDULED: 'Retry scheduled',
      FAILED_DLQ: 'Routed to DLQ',
    },
    finalDelivered: 'Delivery acknowledged',
    finalDlq: 'Retry budget exhausted · Dead-Letter Queue',
    totalElapsed: 'Total elapsed',
    attemptsCount: 'Attempts',
    noTransactions: 'No escrow contracts available to build a webhook payload.',
  },
} as const;

export function WebhookSimulatorPanel({
  lang,
  transactions,
  selectedTransactionId,
  onInspectTransaction,
}: WebhookSimulatorPanelProps) {
  const t = COPY[lang];
  const contractSelectId = useId();
  const eventSelectId = useId();
  const secretInputId = useId();
  const rotationInputId = useId();
  const timestampInputId = useId();
  const verifySecretInputId = useId();
  const toleranceInputId = useId();
  const endpointInputId = useId();
  const scenarioSelectId = useId();

  const initialTxId = useMemo(() => {
    if (
      selectedTransactionId &&
      transactions.some((tx) => tx.id === selectedTransactionId)
    ) {
      return selectedTransactionId;
    }
    return transactions[0]?.id ?? '';
  }, [selectedTransactionId, transactions]);

  const [txId, setTxId] = useState<string>(initialTxId);
  const [eventTypeChoice, setEventTypeChoice] = useState<
    EscrowWebhookEventType | 'auto'
  >('auto');
  const [signingSecret, setSigningSecret] = useState<string>(
    DEFAULT_WEBHOOK_SECRET
  );
  const [enableRotation, setEnableRotation] = useState<boolean>(true);
  const [rotationSecret, setRotationSecret] = useState<string>(
    DEFAULT_ROTATION_SECRET
  );
  const [timestampSeconds, setTimestampSeconds] = useState<number>(() =>
    Math.floor(Date.now() / 1000)
  );
  const [rawPayloadOverride, setRawPayloadOverride] = useState<string | null>(
    null
  );
  const [headerOverride, setHeaderOverride] = useState<string | null>(null);

  const [verifySecret, setVerifySecret] = useState<string>(
    DEFAULT_WEBHOOK_SECRET
  );
  const [toleranceSeconds, setToleranceSeconds] = useState<number>(
    DEFAULT_WEBHOOK_TOLERANCE_SECONDS
  );
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [verificationState, setVerificationState] =
    useState<VerificationDisplayState | null>(null);

  const [endpointUrl, setEndpointUrl] = useState<string>(
    DEFAULT_WEBHOOK_ENDPOINT
  );
  const [deliveryScenario, setDeliveryScenario] =
    useState<WebhookDeliveryScenario>('transient_502_then_200');
  const [deliverySim, setDeliverySim] =
    useState<WebhookDeliverySimulation | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');

  const activeTransaction = useMemo(
    () =>
      transactions.find((item) => item.id === txId) ?? transactions[0] ?? null,
    [transactions, txId]
  );

  // Sync if user picks a transaction before switching to Webhooks tab.
  useEffect(() => {
    if (
      selectedTransactionId &&
      transactions.some((item) => item.id === selectedTransactionId)
    ) {
      setTxId(selectedTransactionId);
      setRawPayloadOverride(null);
      setHeaderOverride(null);
      setVerificationState(null);
    }
  }, [selectedTransactionId, transactions]);

  const generatedEvent = useMemo(() => {
    if (!activeTransaction) return null;
    return buildFormattedWebhookEvent(activeTransaction, {
      eventType: eventTypeChoice,
    });
  }, [activeTransaction, eventTypeChoice]);

  const effectivePayload = rawPayloadOverride ?? generatedEvent?.rawJson ?? '';

  const signedResult = useMemo(() => {
    const safeSecret = signingSecret.trim() || DEFAULT_WEBHOOK_SECRET;
    const safeTimestamp =
      Number.isSafeInteger(timestampSeconds) && timestampSeconds >= 0
        ? timestampSeconds
        : Math.floor(Date.now() / 1000);
    return signWebhookSimulation({
      rawPayload: effectivePayload,
      secret: safeSecret,
      rotationSecret,
      enableRotation,
      timestampSeconds: safeTimestamp,
    });
  }, [
    effectivePayload,
    signingSecret,
    rotationSecret,
    enableRotation,
    timestampSeconds,
  ]);

  const activeSignatureHeader =
    headerOverride ?? signedResult.signatureHeader;

  const curlCommand = useMemo(
    () =>
      buildWebhookCurlCommand({
        origin:
          typeof window !== 'undefined' && window.location?.origin
            ? window.location.origin
            : 'http://localhost:3003',
        rawPayload: effectivePayload,
        signatureHeader: activeSignatureHeader,
        secret: verifySecret.trim() || signingSecret.trim() || DEFAULT_WEBHOOK_SECRET,
        toleranceSeconds,
      }),
    [
      effectivePayload,
      activeSignatureHeader,
      verifySecret,
      signingSecret,
      toleranceSeconds,
    ]
  );

  const retrySchedule = useMemo(() => computeWebhookRetrySchedule(), []);

  useEffect(() => {
    setDeliverySim(
      simulateWebhookDelivery({
        endpointUrl: DEFAULT_WEBHOOK_ENDPOINT,
        scenario: 'transient_502_then_200',
        baseTimestampSeconds: timestampSeconds,
      })
    );
    // Run initial preview once on mount using the initial timestamp.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function announce(message: string) {
    setLiveAnnouncement(message);
  }

  async function handleCopy(key: string, text: string, label: string) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      }
      setCopiedKey(key);
      announce(`${label}: ${t.copied}`);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      announce(label);
    }
  }

  function handleResetSigningState() {
    const nowSec = Math.floor(Date.now() / 1000);
    setTimestampSeconds(nowSec);
    setRawPayloadOverride(null);
    setHeaderOverride(null);
    setVerifySecret(signingSecret.trim() || DEFAULT_WEBHOOK_SECRET);
    setVerificationState(null);
    announce(t.resetPayloadBtn);
  }

  async function executeVerification(params: {
    payloadToCheck: string;
    headerToCheck: string;
    secretToCheck: string;
    nowSecondsOverride?: number;
    scenarioLabel: string;
  }) {
    setIsVerifying(true);
    const nowSeconds =
      params.nowSecondsOverride ?? Math.floor(Date.now() / 1000);

    try {
      const response = await fetch('/api/webhooks/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'verify',
          payload: params.payloadToCheck,
          signatureHeader: params.headerToCheck,
          secret: params.secretToCheck,
          toleranceSeconds,
          nowSeconds,
        }),
      });

      const body = (await response.json()) as WebhookVerificationResult;
      setVerificationState({
        result: body,
        httpStatus: response.status,
        origin: 'api',
        scenarioLabel: params.scenarioLabel,
        checkedAtUnix: nowSeconds,
      });
      announce(
        `${params.scenarioLabel}: HTTP ${response.status} (${body.code})`
      );
    } catch {
      const localResult = verifyWebhookSignature({
        payload: params.payloadToCheck,
        signatureHeader: params.headerToCheck,
        secret: params.secretToCheck,
        toleranceSeconds,
        nowSeconds,
      });
      const fallbackStatus = localResult.valid ? 200 : 401;
      setVerificationState({
        result: localResult,
        httpStatus: fallbackStatus,
        origin: 'local',
        scenarioLabel: params.scenarioLabel,
        checkedAtUnix: nowSeconds,
      });
      announce(
        `${params.scenarioLabel}: HTTP ${fallbackStatus} (${localResult.code})`
      );
    } finally {
      setIsVerifying(false);
    }
  }

  function handleVerifyAuthentic() {
    const cleanPayload = generatedEvent?.rawJson ?? effectivePayload;
    const nowSec = Math.floor(Date.now() / 1000);
    setTimestampSeconds(nowSec);
    setRawPayloadOverride(null);
    setHeaderOverride(null);

    const freshSigned = signWebhookSimulation({
      rawPayload: cleanPayload,
      secret: signingSecret.trim() || DEFAULT_WEBHOOK_SECRET,
      rotationSecret,
      enableRotation,
      timestampSeconds: nowSec,
    });

    void executeVerification({
      payloadToCheck: cleanPayload,
      headerToCheck: freshSigned.signatureHeader,
      secretToCheck: verifySecret.trim() || DEFAULT_WEBHOOK_SECRET,
      nowSecondsOverride: nowSec,
      scenarioLabel: t.runVerifyAuthentic,
    });
  }

  function handleSimulateTamper() {
    const basePayload = generatedEvent?.rawJson ?? effectivePayload;
    const baseSigned = signWebhookSimulation({
      rawPayload: basePayload,
      secret: signingSecret.trim() || DEFAULT_WEBHOOK_SECRET,
      rotationSecret,
      enableRotation,
      timestampSeconds,
    });
    const mutated = tamperWebhookPayload(basePayload);
    setRawPayloadOverride(mutated);
    setHeaderOverride(baseSigned.signatureHeader);

    void executeVerification({
      payloadToCheck: mutated,
      headerToCheck: baseSigned.signatureHeader,
      secretToCheck: verifySecret.trim() || DEFAULT_WEBHOOK_SECRET,
      nowSecondsOverride: timestampSeconds + 5,
      scenarioLabel: t.runTamperPayload,
    });
  }

  function handleSimulateCorruptSignature() {
    const cleanPayload = generatedEvent?.rawJson ?? effectivePayload;
    const baseSigned = signWebhookSimulation({
      rawPayload: cleanPayload,
      secret: signingSecret.trim() || DEFAULT_WEBHOOK_SECRET,
      rotationSecret,
      enableRotation,
      timestampSeconds,
    });
    const corruptedHeader = corruptSignatureHeader(baseSigned.signatureHeader);
    setRawPayloadOverride(null);
    setHeaderOverride(corruptedHeader);

    void executeVerification({
      payloadToCheck: cleanPayload,
      headerToCheck: corruptedHeader,
      secretToCheck: verifySecret.trim() || DEFAULT_WEBHOOK_SECRET,
      nowSecondsOverride: timestampSeconds + 5,
      scenarioLabel: t.runCorruptSig,
    });
  }

  function handleSimulateReplayExpired() {
    const cleanPayload = generatedEvent?.rawJson ?? effectivePayload;
    const baseSigned = signWebhookSimulation({
      rawPayload: cleanPayload,
      secret: signingSecret.trim() || DEFAULT_WEBHOOK_SECRET,
      rotationSecret,
      enableRotation,
      timestampSeconds,
    });
    setRawPayloadOverride(null);
    setHeaderOverride(baseSigned.signatureHeader);

    const expiredNow = timestampSeconds + Math.max(0, toleranceSeconds) + 45;
    void executeVerification({
      payloadToCheck: cleanPayload,
      headerToCheck: baseSigned.signatureHeader,
      secretToCheck: verifySecret.trim() || DEFAULT_WEBHOOK_SECRET,
      nowSecondsOverride: expiredNow,
      scenarioLabel: t.runReplayExpired,
    });
  }

  function handleRunDeliverySimulation() {
    const sim = simulateWebhookDelivery({
      endpointUrl,
      scenario: deliveryScenario,
      baseTimestampSeconds: Math.floor(Date.now() / 1000),
    });
    setDeliverySim(sim);
    announce(
      `${t.scenarios[deliveryScenario]}: ${sim.totalAttempts} ${t.attemptsCount}`
    );
  }

  if (!activeTransaction || !generatedEvent) {
    return (
      <section className="rounded-xl border border-border-hairline bg-surface p-6 text-center">
        <p className="text-sm font-medium text-ink">{t.noTransactions}</p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <div className="sr-only" aria-live="polite">
        {liveAnnouncement}
      </div>

      {/* Header + Contract / Event Selector */}
      <section className="rounded-xl border border-border-hairline bg-surface p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
          <div className="max-w-2xl space-y-2">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-trust/25 bg-trust-soft px-2.5 py-0.5 text-xs font-semibold tracking-wide text-trust uppercase">
              <Webhook className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.badge}</span>
            </div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink">
              {t.title}
            </h1>
            <p className="text-sm leading-relaxed text-ink-muted">
              {t.subtitle}
            </p>
          </div>

          {onInspectTransaction && (
            <button
              type="button"
              onClick={() => onInspectTransaction(activeTransaction.id)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border-hairline bg-surface px-3.5 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
            >
              <ShieldCheck className="h-4 w-4 text-trust" aria-hidden="true" />
              <span>
                {t.inspectContract} · {activeTransaction.reference}
              </span>
            </button>
          )}
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-border-hairline pt-4 md:grid-cols-2">
          <div>
            <label
              htmlFor={contractSelectId}
              className="block text-xs font-semibold text-ink"
            >
              {t.contractLabel}
            </label>
            <select
              id={contractSelectId}
              value={activeTransaction.id}
              onChange={(e) => {
                setTxId(e.target.value);
                setRawPayloadOverride(null);
                setHeaderOverride(null);
                setVerificationState(null);
              }}
              className="mt-1.5 w-full rounded-lg border border-border-hairline bg-canvas px-3 py-2 text-xs font-medium text-ink transition-colors duration-150 focus:border-trust focus:bg-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
            >
              {transactions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.reference} · {item.status} · {item.title}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor={eventSelectId}
              className="block text-xs font-semibold text-ink"
            >
              {t.eventTypeLabel}
            </label>
            <select
              id={eventSelectId}
              value={eventTypeChoice}
              onChange={(e) => {
                setEventTypeChoice(
                  e.target.value as EscrowWebhookEventType | 'auto'
                );
                setRawPayloadOverride(null);
                setHeaderOverride(null);
                setVerificationState(null);
              }}
              className="mt-1.5 w-full rounded-lg border border-border-hairline bg-canvas px-3 py-2 text-xs font-medium text-ink transition-colors duration-150 focus:border-trust focus:bg-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
            >
              <option value="auto">
                {t.autoEventOption} ({generatedEvent.resolvedType})
              </option>
              {WEBHOOK_EVENT_CATALOG.map((evt) => (
                <option key={evt.type} value={evt.type}>
                  {evt.type} — {lang === 'fr' ? evt.labelFr : evt.labelEn}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Section 1 & 2 Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Section 1: Signed Payload & Secrets */}
        <section className="space-y-4 rounded-xl border border-border-hairline bg-surface p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-hairline pb-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
              <KeyRound className="h-4 w-4 text-trust" aria-hidden="true" />
              <span>{t.signingSectionTitle}</span>
            </h2>
            <span className="rounded-full border border-border-hairline bg-canvas px-2.5 py-0.5 font-mono text-xs font-semibold text-ink tabular-nums">
              {generatedEvent.resolvedType}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={secretInputId}
                className="block text-xs font-semibold text-ink"
              >
                {t.signingSecretLabel}
              </label>
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  id={secretInputId}
                  type="text"
                  value={signingSecret}
                  onChange={(e) => {
                    setSigningSecret(e.target.value);
                    setHeaderOverride(null);
                  }}
                  className="w-full rounded-lg border border-border-hairline bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-trust focus:bg-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-trust"
                />
                <button
                  type="button"
                  onClick={() => {
                    const nextSecret = buildGeneratedWebhookSecret(
                      Math.floor(Math.random() * 1000)
                    );
                    setSigningSecret(nextSecret);
                    setVerifySecret(nextSecret);
                    setHeaderOverride(null);
                    announce(`${t.rotateSecretBtn}: ${nextSecret}`);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border-hairline bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-trust" aria-hidden="true" />
                  <span>{t.rotateSecretBtn}</span>
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor={timestampInputId}
                className="block text-xs font-semibold text-ink"
              >
                {t.timestampLabel}
              </label>
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  id={timestampInputId}
                  type="number"
                  min={0}
                  value={timestampSeconds}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (Number.isFinite(val) && val >= 0) {
                      setTimestampSeconds(Math.floor(val));
                      setHeaderOverride(null);
                    }
                  }}
                  className="w-full rounded-lg border border-border-hairline bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-trust focus:bg-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-trust"
                />
                <button
                  type="button"
                  onClick={() => {
                    setTimestampSeconds(Math.floor(Date.now() / 1000));
                    setHeaderOverride(null);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border-hairline bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
                >
                  <Clock className="h-3.5 w-3.5 text-trust" aria-hidden="true" />
                  <span>{t.refreshTimestampBtn}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Dual secret rotation toggle */}
          <div className="rounded-lg border border-border-hairline bg-canvas p-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
              <input
                type="checkbox"
                checked={enableRotation}
                onChange={(e) => {
                  setEnableRotation(e.target.checked);
                  setHeaderOverride(null);
                }}
                className="h-4 w-4 rounded border-border-strong accent-trust"
              />
              <span>{t.enableRotationLabel}</span>
            </label>
            {enableRotation && (
              <div className="mt-2.5">
                <label
                  htmlFor={rotationInputId}
                  className="block text-xs font-medium text-ink-muted"
                >
                  {t.rotationSecretLabel}
                </label>
                <input
                  id={rotationInputId}
                  type="text"
                  value={rotationSecret}
                  onChange={(e) => {
                    setRotationSecret(e.target.value);
                    setHeaderOverride(null);
                  }}
                  className="mt-1 w-full rounded-lg border border-border-hairline bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:border-trust focus:outline-none focus-visible:outline-2 focus-visible:outline-trust"
                />
              </div>
            )}
          </div>

          {/* Signature Header Box */}
          <div className="rounded-lg border border-border-hairline bg-canvas p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">
                {t.signedHeaderLabel}
              </span>
              <button
                type="button"
                onClick={() =>
                  handleCopy('header', activeSignatureHeader, t.signedHeaderLabel)
                }
                className="inline-flex items-center gap-1 rounded-md border border-border-hairline bg-surface px-2 py-1 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
              >
                {copiedKey === 'header' ? (
                  <Check className="h-3.5 w-3.5 text-released" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                )}
                <span>{copiedKey === 'header' ? t.copied : t.copyHeader}</span>
              </button>
            </div>
            <p className="mt-1.5 break-all font-mono text-xs text-ink tabular-nums">
              {activeSignatureHeader}
            </p>
          </div>

          {/* Raw JSON Payload Editor */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">
                {t.rawPayloadLabel}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {rawPayloadOverride !== null || headerOverride !== null ? (
                  <button
                    type="button"
                    onClick={handleResetSigningState}
                    className="inline-flex items-center gap-1 rounded-md border border-border-hairline bg-surface px-2 py-1 text-xs font-semibold text-held-ink transition-colors duration-150 hover:bg-held-soft focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.resetPayloadBtn}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('payload', effectivePayload, t.rawPayloadLabel)
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-border-hairline bg-surface px-2 py-1 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
                >
                  {copiedKey === 'payload' ? (
                    <Check className="h-3.5 w-3.5 text-released" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  )}
                  <span>{copiedKey === 'payload' ? t.copied : t.copyPayload}</span>
                </button>
              </div>
            </div>

            <textarea
              aria-label={t.rawPayloadLabel}
              rows={13}
              value={effectivePayload}
              onChange={(e) => {
                setRawPayloadOverride(e.target.value);
                setHeaderOverride(null);
              }}
              className="mt-1.5 w-full rounded-lg border border-border-hairline bg-canvas p-3 font-mono text-xs leading-relaxed text-ink tabular-nums focus:border-trust focus:bg-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-trust"
            />
          </div>

          {/* cURL snippet */}
          <div className="rounded-lg border border-border-hairline bg-canvas p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Terminal className="h-3.5 w-3.5 text-trust" aria-hidden="true" />
                <span>{t.curlTitle}</span>
              </span>
              <button
                type="button"
                onClick={() => handleCopy('curl', curlCommand, t.curlTitle)}
                className="inline-flex items-center gap-1 rounded-md border border-border-hairline bg-surface px-2 py-1 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
              >
                {copiedKey === 'curl' ? (
                  <Check className="h-3.5 w-3.5 text-released" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                )}
                <span>{copiedKey === 'curl' ? t.copied : t.copyCurl}</span>
              </button>
            </div>
            <pre className="mt-2 overflow-x-auto font-mono text-xs leading-relaxed text-ink-muted">
              {curlCommand}
            </pre>
          </div>
        </section>

        {/* Section 2: Verification & Anti-Replay Lab */}
        <section className="space-y-4 rounded-xl border border-border-hairline bg-surface p-5 lg:col-span-5">
          <div className="flex items-center justify-between gap-2 border-b border-border-hairline pb-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Code2 className="h-4 w-4 text-trust" aria-hidden="true" />
              <span>{t.verifySectionTitle}</span>
            </h2>
          </div>

          <div>
            <label
              htmlFor={verifySecretInputId}
              className="block text-xs font-semibold text-ink"
            >
              {t.verifySecretLabel}
            </label>
            <input
              id={verifySecretInputId}
              type="text"
              value={verifySecret}
              onChange={(e) => setVerifySecret(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-border-hairline bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-trust focus:bg-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-trust"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setVerifySecret(signingSecret.trim() || DEFAULT_WEBHOOK_SECRET)
                }
                className="rounded-md border border-border-hairline bg-canvas px-2 py-1 text-xs font-medium text-ink transition-colors duration-150 hover:bg-surface focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
              >
                {t.usePrimarySecret}
              </button>
              <button
                type="button"
                onClick={() =>
                  setVerifySecret(
                    rotationSecret.trim() || DEFAULT_ROTATION_SECRET
                  )
                }
                className="rounded-md border border-border-hairline bg-canvas px-2 py-1 text-xs font-medium text-ink transition-colors duration-150 hover:bg-surface focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
              >
                {t.useRotationSecret}
              </button>
              <button
                type="button"
                onClick={() => setVerifySecret('whsec_invalid_attacker_key')}
                className="rounded-md border border-dispute/30 bg-dispute-soft px-2 py-1 text-xs font-medium text-dispute transition-colors duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
              >
                {t.useWrongSecret}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor={toleranceInputId}
              className="block text-xs font-semibold text-ink"
            >
              {t.toleranceLabel}
            </label>
            <input
              id={toleranceInputId}
              type="number"
              min={0}
              max={86400}
              value={toleranceSeconds}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed) && parsed >= 0) {
                  setToleranceSeconds(Math.min(86400, Math.floor(parsed)));
                }
              }}
              className="mt-1.5 w-full rounded-lg border border-border-hairline bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-trust focus:bg-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-trust"
            />
          </div>

          {/* 4 Security Test Actions */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              disabled={isVerifying}
              onClick={handleVerifyAuthentic}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-trust px-3 py-2 text-xs font-semibold text-surface transition-colors duration-150 hover:bg-trust-hover disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>{isVerifying ? t.verifying : t.runVerifyAuthentic}</span>
            </button>

            <button
              type="button"
              disabled={isVerifying}
              onClick={handleSimulateTamper}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-dispute/30 bg-dispute-soft px-3 py-2 text-xs font-semibold text-dispute transition-colors duration-150 hover:opacity-90 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
            >
              <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              <span>{t.runTamperPayload}</span>
            </button>

            <button
              type="button"
              disabled={isVerifying}
              onClick={handleSimulateCorruptSignature}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-held/35 bg-held-soft px-3 py-2 text-xs font-semibold text-held-ink transition-colors duration-150 hover:opacity-90 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
            >
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              <span>{t.runCorruptSig}</span>
            </button>

            <button
              type="button"
              disabled={isVerifying}
              onClick={handleSimulateReplayExpired}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border-hairline bg-canvas px-3 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-surface disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
            >
              <Clock className="h-4 w-4 text-held-ink" aria-hidden="true" />
              <span>{t.runReplayExpired}</span>
            </button>
          </div>

          {/* Verification Result Card */}
          <div
            aria-live="polite"
            className={`rounded-xl border p-4 ${
              !verificationState
                ? 'border-border-hairline bg-canvas'
                : verificationState.result.valid
                  ? 'border-released/30 bg-released-soft'
                  : 'border-dispute/30 bg-dispute-soft'
            }`}
          >
            {!verificationState ? (
              <p className="text-xs leading-relaxed text-ink-muted">
                {t.verifyPlaceholder}
              </p>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                      verificationState.result.valid
                        ? 'text-released'
                        : 'text-dispute'
                    }`}
                  >
                    {verificationState.result.valid ? (
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>
                      {verificationState.result.valid
                        ? t.statusValid
                        : t.statusInvalid}
                    </span>
                  </span>
                  <span className="rounded border border-border-hairline bg-surface px-2 py-0.5 font-mono text-xs font-semibold text-ink tabular-nums">
                    HTTP {verificationState.httpStatus}
                  </span>
                </div>

                <dl className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg border border-border-hairline bg-surface px-2.5 py-2">
                    <dt className="text-ink-muted">{t.codeLabel}</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-ink">
                      {verificationState.result.code}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-border-hairline bg-surface px-2.5 py-2">
                    <dt className="text-ink-muted">{t.ageLabel}</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-ink tabular-nums">
                      {verificationState.result.ageSeconds !== undefined
                        ? `${verificationState.result.ageSeconds}s`
                        : '—'}
                    </dd>
                  </div>
                </dl>

                {verificationState.result.matchedSignature && (
                  <div className="rounded-lg border border-border-hairline bg-surface px-2.5 py-2 text-xs">
                    <span className="text-ink-muted">{t.matchedSigLabel}: </span>
                    <span className="font-mono font-semibold text-released">
                      {shortHash(verificationState.result.matchedSignature)}
                    </span>
                  </div>
                )}

                {verificationState.result.error && (
                  <p className="rounded-lg border border-dispute/20 bg-surface px-2.5 py-2 text-xs font-medium text-dispute">
                    {verificationState.result.error}
                  </p>
                )}

                <p className="text-xs text-ink-muted">
                  {verificationState.origin === 'api'
                    ? t.sourceApiLabel
                    : t.sourceLocalLabel}{' '}
                  · {verificationState.scenarioLabel}
                </p>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Section 3: Exponential Retry Backoff & DLQ */}
      <section className="space-y-4 rounded-xl border border-border-hairline bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-hairline pb-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
            <RefreshCw className="h-4 w-4 text-trust" aria-hidden="true" />
            <span>{t.retrySectionTitle}</span>
          </h2>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted tabular-nums">
            <span>{t.backoffSummary}:</span>
            {WEBHOOK_RETRY_DELAYS_SECONDS.map((delay, idx) => (
              <span
                key={delay}
                className="rounded border border-border-hairline bg-canvas px-2 py-0.5 font-mono text-xs font-semibold text-ink"
              >
                #{idx + 1}: {formatDurationSeconds(delay, lang)}
              </span>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-12 md:items-end">
          <div className="md:col-span-5">
            <label
              htmlFor={endpointInputId}
              className="block text-xs font-semibold text-ink"
            >
              {t.endpointLabel}
            </label>
            <input
              id={endpointInputId}
              type="url"
              value={endpointUrl}
              onChange={(e) => setEndpointUrl(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-border-hairline bg-canvas px-3 py-2 font-mono text-xs text-ink focus:border-trust focus:bg-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-trust"
            />
          </div>

          <div className="md:col-span-4">
            <label
              htmlFor={scenarioSelectId}
              className="block text-xs font-semibold text-ink"
            >
              {t.scenarioLabel}
            </label>
            <select
              id={scenarioSelectId}
              value={deliveryScenario}
              onChange={(e) =>
                setDeliveryScenario(e.target.value as WebhookDeliveryScenario)
              }
              className="mt-1.5 w-full rounded-lg border border-border-hairline bg-canvas px-3 py-2 text-xs font-medium text-ink focus:border-trust focus:bg-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-trust"
            >
              <option value="healthy_200">{t.scenarios.healthy_200}</option>
              <option value="transient_502_then_200">
                {t.scenarios.transient_502_then_200}
              </option>
              <option value="permanent_500_dlq">
                {t.scenarios.permanent_500_dlq}
              </option>
            </select>
          </div>

          <div className="md:col-span-3">
            <button
              type="button"
              onClick={handleRunDeliverySimulation}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-trust px-4 py-2 text-xs font-semibold text-surface transition-colors duration-150 hover:bg-trust-hover focus-visible:outline-2 focus-visible:outline-trust motion-reduce:transition-none"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.runDeliveryBtn}</span>
            </button>
          </div>
        </div>

        {deliverySim && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-hairline bg-canvas px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold ${
                    deliverySim.finalStatus === 'DELIVERED'
                      ? 'border-released/30 bg-released-soft text-released'
                      : 'border-dispute/30 bg-dispute-soft text-dispute'
                  }`}
                >
                  {deliverySim.finalStatus === 'DELIVERED' ? (
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {deliverySim.finalStatus === 'DELIVERED'
                      ? t.finalDelivered
                      : t.finalDlq}
                  </span>
                </span>
                <span className="font-mono text-ink-muted">
                  {deliverySim.endpointUrl}
                </span>
              </div>

              <div className="flex items-center gap-4 font-mono text-ink tabular-nums">
                <span>
                  {t.attemptsCount}:{' '}
                  <strong>
                    {deliverySim.totalAttempts}/{retrySchedule.length}
                  </strong>
                </span>
                <span>
                  {t.totalElapsed}:{' '}
                  <strong>
                    {formatDurationSeconds(deliverySim.totalElapsedSeconds, lang)}
                  </strong>
                </span>
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-border-hairline">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-border-hairline bg-canvas text-ink-muted">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">{t.attemptCol}</th>
                    <th className="px-3 py-2.5 font-semibold">{t.httpCol}</th>
                    <th className="px-3 py-2.5 font-semibold">{t.delayCol}</th>
                    <th className="px-3 py-2.5 font-semibold">
                      {t.cumulativeCol}
                    </th>
                    <th className="px-3 py-2.5 font-semibold">{t.latencyCol}</th>
                    <th className="px-3 py-2.5 font-semibold">{t.outcomeCol}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-hairline bg-surface">
                  {deliverySim.attempts.map((row) => (
                    <tr key={row.attempt} className="hover:bg-canvas/70">
                      <td className="px-3 py-2.5 font-mono font-semibold text-ink tabular-nums">
                        #{row.attempt}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums">
                        <span
                          className={`inline-flex rounded border px-2 py-0.5 font-mono font-semibold ${
                            row.httpStatus >= 200 && row.httpStatus < 300
                              ? 'border-released/30 bg-released-soft text-released'
                              : 'border-dispute/30 bg-dispute-soft text-dispute'
                          }`}
                        >
                          {row.httpStatus}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-ink tabular-nums">
                        +{formatDurationSeconds(row.delayBeforeSeconds, lang)}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-ink-muted tabular-nums">
                        {formatDurationSeconds(row.cumulativeSeconds, lang)}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-ink-muted tabular-nums">
                        {row.latencyMs} ms
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-col gap-0.5">
                          <span
                            className={`font-semibold ${
                              row.outcome === 'DELIVERED'
                                ? 'text-released'
                                : row.outcome === 'RETRY_SCHEDULED'
                                  ? 'text-held-ink'
                                  : 'text-dispute'
                            }`}
                          >
                            {t.outcomes[row.outcome]}
                          </span>
                          <span className="text-ink-muted">
                            {lang === 'fr' ? row.noteFr : row.noteEn}
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
