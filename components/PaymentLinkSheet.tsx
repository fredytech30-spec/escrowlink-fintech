'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Lock,
  MessageCircle,
  QrCode,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import { useToast } from '@/components/ToastProvider';
import { formatMoney } from '@/lib/escrow-engine';
import {
  buildPaymentLinkModel,
  buildQrCodeSvgMarkup,
  buildQrSvgFilename,
  buildWhatsAppShareMessage,
  buildWhatsAppShareUrl,
  downloadQrSvgFile,
  sanitizeWhatsAppPhone,
  type PaymentLinkMode,
} from '@/lib/payment-link';
import type { EscrowTransaction, Lang } from '@/lib/types';

type PaymentLinkSheetProps = {
  lang: Lang;
  transaction: EscrowTransaction;
  onClose: () => void;
};

const COPY = {
  fr: {
    badge: 'Lien de paiement & QR Code',
    title: 'Partager le contrat séquestre',
    subtitle:
      'QR Code ISO-18004 généré localement sans traceur tiers, lien court vérifié et message WhatsApp bilingue.',
    closeLabel: 'Fermer la fenêtre de partage',
    qrTitle: 'QR Code de règlement',
    qrScanHint: 'Scannable par caméra iOS / Android pour ouvrir le séquestre.',
    qrMetaPrefix: 'QR v',
    qrEccLabel: 'ECC M',
    downloadSvg: 'Télécharger .SVG',
    shortLinkLabel: 'Lien court de paiement',
    modeShort: 'Lien court',
    modeWorkspace: 'Lien local',
    copyLink: 'Copier le lien',
    copied: 'Copié',
    pinGuardNote:
      'Sécurité FinTech : le code PIN de livraison à 6 chiffres n’est jamais inclus dans le lien ni dans le QR Code.',
    waTitle: 'Partage WhatsApp FR / EN',
    waLangLabel: 'Langue du message',
    waPhoneLabel: 'Numéro WhatsApp destinataire (optionnel)',
    waPhonePlaceholder: '+237 670 00 00 00',
    waPhoneValidHint: 'Ciblage direct E.164 actif :',
    waPhoneDefaultHint: 'Laissez vide pour choisir le contact dans WhatsApp.',
    waPreviewLabel: 'Aperçu du message WhatsApp',
    waCopyBtn: 'Copier le message',
    waSendBtn: 'Envoyer via WhatsApp',
    toastLinkTitle: 'Lien court copié',
    toastSvgTitle: 'QR Code SVG téléchargé',
    toastWaCopyTitle: 'Message WhatsApp copié',
    toastWaOpenTitle: 'Ouverture de WhatsApp',
    toastCopyBlocked: 'Copie bloquée par le navigateur',
    toastCopyBlockedDesc: 'Sélectionnez le texte manuellement pour le copier.',
    anchorLabel: 'Empreinte chaîne',
  },
  en: {
    badge: 'Payment Link & QR Code',
    title: 'Share Protected Escrow Contract',
    subtitle:
      'Zero-dependency ISO-18004 SVG QR Code, verified short payment link, and bilingual WhatsApp share card.',
    closeLabel: 'Close payment link sheet',
    qrTitle: 'Escrow Payment QR Code',
    qrScanHint: 'Scan with any iOS / Android camera to open the escrow checkout.',
    qrMetaPrefix: 'QR v',
    qrEccLabel: 'ECC M',
    downloadSvg: 'Download .SVG',
    shortLinkLabel: 'Short Payment Link',
    modeShort: 'Short link',
    modeWorkspace: 'Local link',
    copyLink: 'Copy Link',
    copied: 'Copied',
    pinGuardNote:
      'FinTech Guard: the buyer’s private 6-digit Delivery PIN is never embedded in the link or QR Code.',
    waTitle: 'WhatsApp Share (FR / EN)',
    waLangLabel: 'Message language',
    waPhoneLabel: 'Recipient WhatsApp number (optional)',
    waPhonePlaceholder: '+237 670 00 00 00',
    waPhoneValidHint: 'Direct E.164 target active:',
    waPhoneDefaultHint: 'Leave blank to pick a recipient inside WhatsApp.',
    waPreviewLabel: 'WhatsApp Message Preview',
    waCopyBtn: 'Copy Message',
    waSendBtn: 'Share on WhatsApp',
    toastLinkTitle: 'Short link copied',
    toastSvgTitle: 'QR Code SVG downloaded',
    toastWaCopyTitle: 'WhatsApp message copied',
    toastWaOpenTitle: 'Opening WhatsApp',
    toastCopyBlocked: 'Clipboard blocked by browser',
    toastCopyBlockedDesc: 'Select the text manually to copy it.',
    anchorLabel: 'Ledger anchor',
  },
} as const;

export function PaymentLinkSheet({
  lang,
  transaction,
  onClose,
}: PaymentLinkSheetProps) {
  const t = COPY[lang];
  const { pushToast } = useToast();
  const titleId = useId();
  const descId = useId();
  const phoneInputId = useId();
  const linkInputId = useId();

  const [linkMode, setLinkMode] = useState<PaymentLinkMode>('short');
  const [shareLang, setShareLang] = useState<Lang>(lang);
  const [phoneInput, setPhoneInput] = useState('');
  const [origin, setOrigin] = useState<string | undefined>(undefined);
  const [copiedTarget, setCopiedTarget] = useState<'link' | 'wa' | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);

        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus?.();
    };
  }, [onClose]);

  const linkModel = useMemo(
    () => buildPaymentLinkModel(transaction, { origin, linkMode }),
    [transaction, origin, linkMode]
  );

  const sanitizedPhone = useMemo(
    () => sanitizeWhatsAppPhone(phoneInput),
    [phoneInput]
  );

  const whatsappMessage = useMemo(
    () => buildWhatsAppShareMessage(transaction, linkModel.activeUrl, shareLang),
    [transaction, linkModel.activeUrl, shareLang]
  );

  const whatsappHref = useMemo(
    () => buildWhatsAppShareUrl(whatsappMessage, phoneInput),
    [whatsappMessage, phoneInput]
  );

  const handleCopyText = async (
    value: string,
    target: 'link' | 'wa',
    toastTitle: string
  ) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedTarget(target);
      window.setTimeout(() => {
        setCopiedTarget((prev) => (prev === target ? null : prev));
      }, 1800);
      pushToast({
        variant: 'success',
        title: `${toastTitle} · ${transaction.reference}`,
        description:
          target === 'link'
            ? value
            : shareLang === 'fr'
              ? 'Prêt à coller dans WhatsApp.'
              : 'Ready to paste into WhatsApp.',
      });
    } catch {
      pushToast({
        variant: 'warning',
        title: t.toastCopyBlocked,
        description: t.toastCopyBlockedDesc,
      });
    }
  };

  const handleDownloadSvg = () => {
    const filename = buildQrSvgFilename(transaction.reference);
    const svgMarkup = buildQrCodeSvgMarkup(linkModel.qr, {
      title: `EscrowLink ${transaction.reference}`,
    });
    downloadQrSvgFile(svgMarkup, filename);
    pushToast({
      variant: 'success',
      title: `${t.toastSvgTitle} · ${transaction.reference}`,
      description: filename,
    });
  };

  const handleOpenWhatsApp = () => {
    pushToast({
      variant: 'info',
      title: `${t.toastWaOpenTitle} · ${transaction.reference}`,
      description: sanitizedPhone ? `+${sanitizedPhone}` : shareLang.toUpperCase(),
    });
  };

  return (
    <div
      className="print:hidden fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="animate-modal-enter relative flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border-hairline bg-surface shadow-2xl motion-reduce:animate-none"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-border-hairline bg-canvas px-6 py-4">
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-trust/25 bg-trust-soft px-2.5 py-0.5 text-xs font-semibold text-trust">
              <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
              {t.badge}
            </span>
            <h2
              id={titleId}
              className="text-lg font-semibold tracking-tight text-ink"
            >
              {t.title}
            </h2>
            <p id={descId} className="text-xs leading-relaxed text-ink-muted">
              {t.subtitle}
            </p>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label={t.closeLabel}
            className="rounded-lg border border-border-hairline bg-surface p-2 text-ink-muted transition-colors duration-150 hover:border-border-strong hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="overflow-y-auto px-6 py-5">
          {/* Contract Summary Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-hairline bg-canvas px-4 py-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded border border-border-strong bg-surface px-2 py-0.5 font-mono text-xs font-semibold text-ink tabular-nums">
                  {transaction.reference}
                </span>
                <span className="text-xs font-semibold text-ink">
                  {transaction.title}
                </span>
              </div>
              <p className="text-xs text-ink-muted">
                {transaction.buyerName} → {transaction.sellerName}
              </p>
            </div>

            <div className="text-right">
              <span className="block font-mono text-sm font-bold text-ink tabular-nums">
                {formatMoney(transaction.amount, transaction.currency)}
              </span>
              <span className="font-mono text-xs text-ink-muted tabular-nums">
                {t.anchorLabel}: {linkModel.verificationTag}
              </span>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-12">
            {/* Left Column: Zero-Dependency QR Code SVG Card */}
            <div className="flex flex-col items-center justify-between rounded-xl border border-border-hairline bg-canvas p-4 md:col-span-5">
              <div className="w-full space-y-3 text-center">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-ink">{t.qrTitle}</span>
                  <span className="rounded border border-border-hairline bg-surface px-2 py-0.5 font-mono text-xs font-medium text-ink-muted tabular-nums">
                    {t.qrMetaPrefix}
                    {linkModel.qr.version} · {linkModel.qr.size}×
                    {linkModel.qr.size} · {t.qrEccLabel}
                  </span>
                </div>

                {/* High-contrast SVG QR frame using currentColor (zero hardcoded hex) */}
                <div className="mx-auto flex w-full max-w-[220px] items-center justify-center rounded-xl border border-border-strong bg-surface p-3 text-ink shadow-xs">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox={`0 0 ${linkModel.qr.viewBoxSize} ${linkModel.qr.viewBoxSize}`}
                    shapeRendering="crispEdges"
                    role="img"
                    aria-label={`${t.qrTitle} · ${transaction.reference}`}
                    className="h-44 w-44 text-ink"
                  >
                    <title>{`${t.qrTitle} · ${transaction.reference}`}</title>
                    <path d={linkModel.qr.pathData} fill="currentColor" />
                  </svg>
                </div>

                <p className="text-xs leading-relaxed text-ink-muted">
                  {t.qrScanHint}
                </p>
              </div>

              <button
                type="button"
                onClick={handleDownloadSvg}
                className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-border-strong bg-surface px-3.5 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:border-trust hover:text-trust focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                {t.downloadSvg}
              </button>
            </div>

            {/* Right Column: Short Link + WhatsApp FR/EN Studio */}
            <div className="space-y-4 md:col-span-7">
              {/* Short Payment Link Card */}
              <div className="rounded-xl border border-border-hairline bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor={linkInputId}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink"
                  >
                    <Link2 className="h-3.5 w-3.5 text-trust" aria-hidden="true" />
                    {t.shortLinkLabel}
                  </label>

                  {origin && (
                    <div
                      role="group"
                      aria-label={t.shortLinkLabel}
                      className="inline-flex rounded-lg border border-border-hairline bg-canvas p-0.5 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => setLinkMode('short')}
                        aria-pressed={linkMode === 'short'}
                        className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none ${
                          linkMode === 'short'
                            ? 'bg-surface text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        {t.modeShort}
                      </button>
                      <button
                        type="button"
                        onClick={() => setLinkMode('workspace')}
                        aria-pressed={linkMode === 'workspace'}
                        className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none ${
                          linkMode === 'workspace'
                            ? 'bg-surface text-ink shadow-xs'
                            : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        {t.modeWorkspace}
                      </button>
                    </div>
                  )}
                </div>

                <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                  <input
                    id={linkInputId}
                    type="text"
                    readOnly
                    value={linkModel.activeUrl}
                    onFocus={(e) => e.currentTarget.select()}
                    className="min-w-0 flex-1 rounded-lg border border-border-hairline bg-canvas px-3 py-2 font-mono text-xs text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      handleCopyText(linkModel.activeUrl, 'link', t.toastLinkTitle)
                    }
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-trust px-3.5 py-2 text-xs font-semibold text-white transition-colors duration-150 hover:bg-trust-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none"
                  >
                    {copiedTarget === 'link' ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        {t.copied}
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        {t.copyLink}
                      </>
                    )}
                  </button>
                </div>

                <div className="mt-3 flex items-start gap-2 rounded-lg border border-trust/20 bg-trust-soft px-3 py-2 text-xs text-trust">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t.pinGuardNote}</span>
                </div>
              </div>

              {/* WhatsApp FR / EN Share Studio */}
              <div className="rounded-xl border border-border-hairline bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                    <MessageCircle
                      className="h-3.5 w-3.5 text-released"
                      aria-hidden="true"
                    />
                    {t.waTitle}
                  </div>

                  <div
                    role="group"
                    aria-label={t.waLangLabel}
                    className="inline-flex items-center gap-1 rounded-lg border border-border-hairline bg-canvas p-0.5"
                  >
                    <button
                      type="button"
                      onClick={() => setShareLang('fr')}
                      aria-pressed={shareLang === 'fr'}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none ${
                        shareLang === 'fr'
                          ? 'bg-surface text-ink shadow-xs'
                          : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      FR
                    </button>
                    <button
                      type="button"
                      onClick={() => setShareLang('en')}
                      aria-pressed={shareLang === 'en'}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none ${
                        shareLang === 'en'
                          ? 'bg-surface text-ink shadow-xs'
                          : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      EN
                    </button>
                  </div>
                </div>

                <div className="mt-3 space-y-1.5">
                  <label
                    htmlFor={phoneInputId}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted"
                  >
                    <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                    {t.waPhoneLabel}
                  </label>
                  <input
                    id={phoneInputId}
                    type="tel"
                    inputMode="tel"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder={t.waPhonePlaceholder}
                    className="w-full rounded-lg border border-border-hairline bg-canvas px-3 py-2 font-mono text-xs text-ink tabular-nums placeholder:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust"
                  />
                  <p className="text-xs text-ink-muted tabular-nums">
                    {sanitizedPhone ? (
                      <span className="inline-flex items-center gap-1 font-medium text-released">
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        {t.waPhoneValidHint} +{sanitizedPhone}
                      </span>
                    ) : (
                      t.waPhoneDefaultHint
                    )}
                  </p>
                </div>

                <div className="mt-3 space-y-1.5">
                  <span className="block text-xs font-medium text-ink-muted">
                    {t.waPreviewLabel}
                  </span>
                  <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border-hairline bg-canvas p-3 font-sans text-xs leading-relaxed text-ink">
                    {whatsappMessage}
                  </pre>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      handleCopyText(whatsappMessage, 'wa', t.toastWaCopyTitle)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3.5 py-2 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-trust motion-reduce:transition-none"
                  >
                    {copiedTarget === 'wa' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-released" aria-hidden="true" />
                        {t.copied}
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        {t.waCopyBtn}
                      </>
                    )}
                  </button>

                  <a
                    href={whatsappHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={handleOpenWhatsApp}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-released px-4 py-2 text-xs font-semibold text-white transition-colors duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-released motion-reduce:transition-none"
                  >
                    <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    {t.waSendBtn}
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
