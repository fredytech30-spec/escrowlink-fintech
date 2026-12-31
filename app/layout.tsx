import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'EscrowLink — Atomic Escrow & Settlement Infrastructure',
  description:
    'Programmable escrow links for social commerce, cross-border freelancing, and B2B trade across XAF, EUR, and USD.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr" className="bg-canvas text-ink">
      <body className="min-h-screen bg-canvas text-ink antialiased selection:bg-trust/15 selection:text-trust">
        {children}
      </body>
    </html>
  );
}
