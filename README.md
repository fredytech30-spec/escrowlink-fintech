# EscrowLink

**Atomic Multi-Currency & Mobile Money Escrow Platform (`XAF / EUR / USD`)** — built with **Next.js 15, TypeScript, Tailwind CSS v4**. Features an atomic escrow state machine (`CREATED → FUNDED → SHIPPED → RELEASED / DISPUTED / REFUNDED`), 6-digit buyer delivery PIN verification, live 3-role switcher (**Buyer / Seller / Arbiter**), seller wallet conservation-of-funds ledger, and immutable audit trail.

## Stack
- **Frontend & API**: Next.js 15 (App Router), React 19, TypeScript (strict), Tailwind CSS v4, Lucide Icons
- **FinTech Engine**: Idempotent Escrow State Machine, 2.5% fee engine, MTN MoMo / Orange Money / Card rails, Conservation-of-Funds ledger

## Quick Start
```bash
npm install
npm run dev
# Open http://localhost:3003
```
