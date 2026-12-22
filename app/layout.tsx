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
    <html lang="en" className="bg-[#F8FAFC] text-[#0B1220]">
      <body className="min-h-screen bg-[#F8FAFC] text-[#0B1220] antialiased selection:bg-[#0F766E]/15 selection:text-[#0F766E]">
        {children}
      </body>
    </html>
  );
}
