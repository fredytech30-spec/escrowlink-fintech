'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
  XCircle,
} from 'lucide-react';
import {
  dismissToast as removeToastFromQueue,
  enqueueToast,
  type EnqueueToastInput,
  type ToastItem,
  type ToastVariant,
} from '@/lib/toast-queue';
import type { Lang } from '@/lib/types';

type ToastContextValue = {
  toasts: readonly ToastItem[];
  pushToast: (input: EnqueueToastInput) => string | null;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
};

const ToastContext = createContext<ToastContextValue | null>(null);

const VARIANT_STYLES: Record<
  ToastVariant,
  {
    border: string;
    accent: string;
    iconColor: string;
    Icon: typeof CheckCircle2;
  }
> = {
  success: {
    border: 'border-released/30',
    accent: 'bg-released',
    iconColor: 'text-released',
    Icon: CheckCircle2,
  },
  info: {
    border: 'border-trust/30',
    accent: 'bg-trust',
    iconColor: 'text-trust',
    Icon: Info,
  },
  warning: {
    border: 'border-held/35',
    accent: 'bg-held',
    iconColor: 'text-held-ink',
    Icon: AlertTriangle,
  },
  error: {
    border: 'border-dispute/30',
    accent: 'bg-dispute',
    iconColor: 'text-dispute',
    Icon: XCircle,
  },
};

type ToastCardProps = {
  toast: ToastItem;
  lang: Lang;
  onDismiss: (id: string) => void;
};

function ToastCard({ toast, lang, onDismiss }: ToastCardProps) {
  const [paused, setPaused] = useState(false);
  const style = VARIANT_STYLES[toast.variant];
  const Icon = style.Icon;
  const dismissLabel =
    lang === 'fr' ? 'Fermer la notification' : 'Dismiss notification';

  useEffect(() => {
    if (paused || toast.durationMs === 0) return;
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, toast.durationMs);
    return () => window.clearTimeout(timer);
  }, [paused, toast.durationMs, toast.id, onDismiss]);

  return (
    <div
      role="status"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`animate-toast-enter pointer-events-auto relative flex w-full max-w-sm items-start gap-3 overflow-hidden rounded-xl border ${style.border} bg-surface p-3.5 shadow-lg`}
    >
      <span
        aria-hidden="true"
        className={`absolute inset-y-0 left-0 w-1 ${style.accent}`}
      />
      <Icon
        aria-hidden="true"
        className={`mt-0.5 ml-1 h-4 w-4 shrink-0 ${style.iconColor}`}
      />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-xs font-semibold text-ink tabular-nums">
          {toast.title}
        </p>
        {toast.description && (
          <p className="text-xs leading-relaxed text-ink-muted">
            {toast.description}
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label={dismissLabel}
        className="shrink-0 rounded-md p-1 text-ink-subtle transition-colors duration-150 hover:bg-canvas hover:text-ink motion-reduce:transition-none"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

type ToastProviderProps = {
  lang: Lang;
  children: ReactNode;
};

export function ToastProvider({ lang, children }: ToastProviderProps) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((input: EnqueueToastInput): string | null => {
    let insertedId: string | null = null;
    setToasts((prev) => {
      const res = enqueueToast(prev, input);
      insertedId = res.addedId;
      return res.queue;
    });
    return insertedId;
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => removeToastFromQueue(prev, id));
  }, []);

  const clearToasts = useCallback(() => {
    setToasts([]);
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({ toasts, pushToast, dismissToast, clearToasts }),
    [toasts, pushToast, dismissToast, clearToasts]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        role="region"
        aria-live="polite"
        aria-atomic="false"
        aria-label={lang === 'fr' ? 'Notifications EscrowLink' : 'EscrowLink notifications'}
        className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2.5 sm:right-6 sm:bottom-6"
      >
        {toasts.map((toast) => (
          <ToastCard
            key={toast.id}
            toast={toast}
            lang={lang}
            onDismiss={dismissToast}
          />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within a ToastProvider.');
  }
  return ctx;
}

/**
 * Zero-CLS hydration skeleton matching the exact dimensions of the 4 KPI cards
 * and filterable transaction list on the dashboard.
 */
export function DashboardHydrationSkeleton({ lang }: { lang: Lang }) {
  const label =
    lang === 'fr'
      ? 'Chargement du registre séquestre...'
      : 'Loading escrow ledger...';

  return (
    <div aria-busy="true" aria-label={label} className="space-y-6">
      <span className="sr-only">{label}</span>

      {/* KPI Summary Row Skeleton (matches 4-card grid height) */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="rounded-xl border border-border-hairline bg-surface p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="h-4 w-28 animate-pulse rounded bg-border-hairline/80 motion-reduce:animate-none" />
              <div className="h-5 w-12 animate-pulse rounded bg-border-hairline/60 motion-reduce:animate-none" />
            </div>
            <div className="mt-2.5 h-7 w-36 animate-pulse rounded bg-border-hairline motion-reduce:animate-none" />
            <div className="mt-2 h-4 w-40 animate-pulse rounded bg-border-hairline/60 motion-reduce:animate-none" />
          </div>
        ))}
      </section>

      {/* Filterable List Skeleton (matches filter bar + 4 rows) */}
      <section className="overflow-hidden rounded-xl border border-border-hairline bg-surface">
        <div className="flex flex-col justify-between gap-3 border-b border-border-hairline px-5 py-4 md:flex-row md:items-center">
          <div className="flex flex-wrap items-center gap-1.5">
            {[72, 84, 80, 92].map((w, idx) => (
              <div
                key={idx}
                style={{ width: `${w}px` }}
                className="h-8 animate-pulse rounded-lg bg-border-hairline/75 motion-reduce:animate-none"
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            <div className="h-8 w-56 animate-pulse rounded-lg bg-border-hairline/70 motion-reduce:animate-none" />
            <div className="h-8 w-16 animate-pulse rounded-lg bg-border-hairline/70 motion-reduce:animate-none" />
          </div>
        </div>

        <div className="divide-y divide-border-hairline">
          {[0, 1, 2, 3].map((rowIdx) => (
            <div
              key={rowIdx}
              className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="h-5 w-24 animate-pulse rounded bg-border-hairline/80 motion-reduce:animate-none" />
                  <div className="h-5 w-28 animate-pulse rounded-full bg-border-hairline/70 motion-reduce:animate-none" />
                  <div className="h-5 w-20 animate-pulse rounded bg-border-hairline/60 motion-reduce:animate-none" />
                </div>
                <div className="h-5 w-64 max-w-full animate-pulse rounded bg-border-hairline motion-reduce:animate-none" />
                <div className="h-4 w-52 max-w-full animate-pulse rounded bg-border-hairline/60 motion-reduce:animate-none" />
              </div>

              <div className="flex shrink-0 items-center justify-between gap-4 sm:justify-end">
                <div className="space-y-1.5 sm:text-right">
                  <div className="h-6 w-28 animate-pulse rounded bg-border-hairline motion-reduce:animate-none sm:ml-auto" />
                  <div className="h-4 w-32 animate-pulse rounded bg-border-hairline/60 motion-reduce:animate-none sm:ml-auto" />
                </div>
                <div className="h-4 w-4 animate-pulse rounded bg-border-hairline/60 motion-reduce:animate-none" />
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
