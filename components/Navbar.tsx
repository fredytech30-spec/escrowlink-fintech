'use client';

import {
  FileText,
  Plus,
  Scale,
  ShieldCheck,
  ShoppingBag,
  Store,
  Wallet,
  Webhook,
} from 'lucide-react';
import type { ActorView, Lang } from '@/lib/types';

export type NavTab = 'escrows' | 'wallet' | 'webhooks';

type NavbarProps = {
  lang: Lang;
  onLangChange: (l: Lang) => void;
  actorView: ActorView;
  onActorViewChange: (v: ActorView) => void;
  activeTab: NavTab;
  onTabChange: (t: NavTab) => void;
  onOpenCreate: () => void;
};

const ROLE_OPTIONS: {
  value: ActorView;
  labelFr: string;
  labelEn: string;
  icon: typeof ShoppingBag;
}[] = [
  { value: 'buyer', labelFr: 'Acheteur', labelEn: 'Buyer', icon: ShoppingBag },
  { value: 'seller', labelFr: 'Vendeur', labelEn: 'Seller', icon: Store },
  { value: 'arbiter', labelFr: 'Arbitre', labelEn: 'Arbiter', icon: Scale },
];

export function Navbar({
  lang,
  onLangChange,
  actorView,
  onActorViewChange,
  activeTab,
  onTabChange,
  onOpenCreate,
}: NavbarProps) {
  const isFr = lang === 'fr';

  return (
    <header className="print:hidden sticky top-0 z-40 border-b border-border-hairline bg-surface/95 backdrop-blur-sm">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="flex min-h-16 flex-wrap items-center justify-between gap-3 py-2.5">
          {/* Brand + Primary Navigation */}
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => onTabChange('escrows')}
              className="group flex items-center gap-2.5 text-left"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-trust text-surface shadow-xs transition-colors duration-150 group-hover:bg-trust-hover motion-reduce:transition-none">
                <ShieldCheck className="h-4.5 w-4.5" strokeWidth={2.2} />
              </span>
              <span className="flex items-baseline gap-1.5">
                <span className="text-[17px] font-semibold tracking-tight text-ink">
                  EscrowLink
                </span>
                <span className="hidden rounded border border-border-hairline bg-canvas px-1.5 py-0.5 font-mono text-xs font-medium tracking-wider text-ink-muted uppercase sm:inline-block">
                  Vault
                </span>
              </span>
            </button>

            <nav
              aria-label={isFr ? 'Navigation principale' : 'Primary navigation'}
              className="flex items-center gap-1"
            >
              <button
                type="button"
                aria-current={activeTab === 'escrows' ? 'page' : undefined}
                onClick={() => onTabChange('escrows')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors duration-150 motion-reduce:transition-none ${
                  activeTab === 'escrows'
                    ? 'bg-canvas text-ink ring-1 ring-border-hairline'
                    : 'text-ink-muted hover:bg-canvas hover:text-ink'
                }`}
              >
                <FileText className="h-4 w-4" aria-hidden="true" />
                <span>Escrows</span>
              </button>
              <button
                type="button"
                aria-current={activeTab === 'wallet' ? 'page' : undefined}
                onClick={() => onTabChange('wallet')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors duration-150 motion-reduce:transition-none ${
                  activeTab === 'wallet'
                    ? 'bg-canvas text-ink ring-1 ring-border-hairline'
                    : 'text-ink-muted hover:bg-canvas hover:text-ink'
                }`}
              >
                <Wallet className="h-4 w-4" aria-hidden="true" />
                <span>{isFr ? 'Portefeuille' : 'Wallet'}</span>
              </button>
              <button
                type="button"
                aria-current={activeTab === 'webhooks' ? 'page' : undefined}
                onClick={() => onTabChange('webhooks')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors duration-150 motion-reduce:transition-none ${
                  activeTab === 'webhooks'
                    ? 'bg-canvas text-ink ring-1 ring-border-hairline'
                    : 'text-ink-muted hover:bg-canvas hover:text-ink'
                }`}
              >
                <Webhook className="h-4 w-4" aria-hidden="true" />
                <span>Webhooks</span>
              </button>
            </nav>
          </div>

          {/* Role Switcher + Lang Toggle + Create CTA */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Live 3-Role Switcher */}
            <div
              role="group"
              aria-label={isFr ? 'Vue acteur' : 'Actor role view'}
              className="flex items-center rounded-lg border border-border-hairline bg-canvas p-0.5"
            >
              {ROLE_OPTIONS.map((role) => {
                const Icon = role.icon;
                const active = actorView === role.value;
                return (
                  <button
                    key={role.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onActorViewChange(role.value)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none ${
                      active
                        ? 'bg-surface text-ink shadow-xs ring-1 ring-border-hairline'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    <Icon
                      aria-hidden="true"
                      className={`h-3.5 w-3.5 ${
                        active
                          ? role.value === 'arbiter'
                            ? 'text-dispute'
                            : 'text-trust'
                          : 'text-ink-subtle'
                      }`}
                    />
                    <span>{isFr ? role.labelFr : role.labelEn}</span>
                  </button>
                );
              })}
            </div>

            {/* FR / EN Toggle */}
            <div
              role="group"
              aria-label={isFr ? 'Langue' : 'Language'}
              className="flex items-center rounded-lg border border-border-hairline bg-canvas p-0.5 text-xs font-medium"
            >
              <button
                type="button"
                aria-pressed={lang === 'fr'}
                onClick={() => onLangChange('fr')}
                className={`rounded-md px-2 py-1 transition-colors duration-150 motion-reduce:transition-none ${
                  lang === 'fr'
                    ? 'bg-surface text-ink shadow-xs ring-1 ring-border-hairline'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                FR
              </button>
              <button
                type="button"
                aria-pressed={lang === 'en'}
                onClick={() => onLangChange('en')}
                className={`rounded-md px-2 py-1 transition-colors duration-150 motion-reduce:transition-none ${
                  lang === 'en'
                    ? 'bg-surface text-ink shadow-xs ring-1 ring-border-hairline'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                EN
              </button>
            </div>

            {/* Primary CTA */}
            <button
              type="button"
              onClick={onOpenCreate}
              className="inline-flex items-center gap-1.5 rounded-lg bg-trust px-3.5 py-2 text-xs font-semibold text-surface shadow-xs transition-colors duration-150 hover:bg-trust-hover motion-reduce:transition-none"
            >
              <Plus className="h-4 w-4" strokeWidth={2.4} aria-hidden="true" />
              <span>{isFr ? 'Nouvel Escrow' : 'New Escrow'}</span>
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
