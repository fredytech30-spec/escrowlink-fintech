'use client';

import {
  Plus,
  Scale,
  ShieldCheck,
  ShoppingBag,
  Store,
  Wallet,
  FileText,
} from 'lucide-react';
import type { ActorView, Lang } from '@/lib/types';

type NavbarProps = {
  lang: Lang;
  onLangChange: (l: Lang) => void;
  actorView: ActorView;
  onActorViewChange: (v: ActorView) => void;
  activeTab: 'escrows' | 'wallet';
  onTabChange: (t: 'escrows' | 'wallet') => void;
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
    <header className="sticky top-0 z-40 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-sm">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="flex min-h-16 flex-wrap items-center justify-between gap-3 py-2.5">
          {/* Brand + Primary Navigation */}
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => onTabChange('escrows')}
              className="group flex items-center gap-2.5 text-left focus:outline-none"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F766E] text-white shadow-xs transition-colors group-hover:bg-[#115E59]">
                <ShieldCheck className="h-4.5 w-4.5" strokeWidth={2.2} />
              </span>
              <span className="flex items-baseline gap-1.5">
                <span className="text-[17px] font-semibold tracking-tight text-[#0B1220]">
                  EscrowLink
                </span>
                <span className="hidden rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 font-mono text-[10px] font-medium tracking-wider text-[#64748B] uppercase sm:inline-block">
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
                onClick={() => onTabChange('escrows')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                  activeTab === 'escrows'
                    ? 'bg-[#F1F5F9] text-[#0B1220]'
                    : 'text-[#64748B] hover:bg-[#F8FAFC] hover:text-[#0B1220]'
                }`}
              >
                <FileText className="h-4 w-4" />
                <span>{isFr ? 'Escrows' : 'Escrows'}</span>
              </button>
              <button
                type="button"
                onClick={() => onTabChange('wallet')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                  activeTab === 'wallet'
                    ? 'bg-[#F1F5F9] text-[#0B1220]'
                    : 'text-[#64748B] hover:bg-[#F8FAFC] hover:text-[#0B1220]'
                }`}
              >
                <Wallet className="h-4 w-4" />
                <span>{isFr ? 'Portefeuille' : 'Wallet'}</span>
              </button>
            </nav>
          </div>

          {/* Role Switcher + Lang Toggle + Create CTA */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Live 3-Role Switcher */}
            <div
              role="group"
              aria-label={isFr ? 'Vue acteur' : 'Actor role view'}
              className="flex items-center rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-0.5"
            >
              {ROLE_OPTIONS.map((role) => {
                const Icon = role.icon;
                const active = actorView === role.value;
                return (
                  <button
                    key={role.value}
                    type="button"
                    onClick={() => onActorViewChange(role.value)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                      active
                        ? 'bg-white text-[#0B1220] shadow-xs ring-1 ring-[#E2E8F0]'
                        : 'text-[#64748B] hover:text-[#0B1220]'
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 ${
                        active
                          ? role.value === 'arbiter'
                            ? 'text-[#DC2626]'
                            : 'text-[#0F766E]'
                          : 'text-[#94A3B8]'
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
              className="flex items-center rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-0.5 text-xs font-medium"
            >
              <button
                type="button"
                onClick={() => onLangChange('fr')}
                className={`rounded-md px-2 py-1 transition-colors ${
                  lang === 'fr'
                    ? 'bg-white text-[#0B1220] shadow-xs ring-1 ring-[#E2E8F0]'
                    : 'text-[#64748B] hover:text-[#0B1220]'
                }`}
              >
                FR
              </button>
              <button
                type="button"
                onClick={() => onLangChange('en')}
                className={`rounded-md px-2 py-1 transition-colors ${
                  lang === 'en'
                    ? 'bg-white text-[#0B1220] shadow-xs ring-1 ring-[#E2E8F0]'
                    : 'text-[#64748B] hover:text-[#0B1220]'
                }`}
              >
                EN
              </button>
            </div>

            {/* Primary CTA */}
            <button
              type="button"
              onClick={onOpenCreate}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#115E59] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/30"
            >
              <Plus className="h-4 w-4" strokeWidth={2.4} />
              <span>{isFr ? 'Nouvel Escrow' : 'New Escrow'}</span>
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
