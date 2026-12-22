import { NextResponse } from 'next/server';
import {
  createEscrowTransaction,
  transitionEscrow,
  type CreateEscrowInput,
  type EscrowAction,
  type TransitionPayload,
} from '@/lib/escrow-engine';
import type {
  Currency,
  EscrowTransaction,
  PaymentRail,
} from '@/lib/types';

const VALID_CURRENCIES: ReadonlySet<string> = new Set(['XAF', 'EUR', 'USD']);
const VALID_RAILS: ReadonlySet<string> = new Set([
  'mtn_momo',
  'orange_money',
  'card_stripe',
]);
const VALID_ACTIONS: ReadonlySet<string> = new Set([
  'FUND',
  'SHIP',
  'RELEASE',
  'DISPUTE',
  'REFUND',
  'RESOLVE_SELLER',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && VALID_CURRENCIES.has(value);
}

function isPaymentRail(value: unknown): value is PaymentRail {
  return typeof value === 'string' && VALID_RAILS.has(value);
}

function isEscrowAction(value: unknown): value is EscrowAction {
  return typeof value === 'string' && VALID_ACTIONS.has(value);
}

function isEscrowTransaction(value: unknown): value is EscrowTransaction {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.reference === 'string' &&
    typeof value.title === 'string' &&
    typeof value.buyerName === 'string' &&
    typeof value.sellerName === 'string' &&
    typeof value.amount === 'number' &&
    isCurrency(value.currency) &&
    isPaymentRail(value.paymentRail) &&
    typeof value.status === 'string' &&
    typeof value.deliveryPin === 'string' &&
    Array.isArray(value.events)
  );
}

function parseCreateInput(
  body: Record<string, unknown>
): { ok: true; data: CreateEscrowInput } | { ok: false; error: string } {
  const source = isRecord(body.input) ? body.input : body;

  const title = typeof source.title === 'string' ? source.title.trim() : '';
  const category =
    typeof source.category === 'string' ? source.category.trim() : 'General Escrow';
  const buyerName =
    typeof source.buyerName === 'string' ? source.buyerName.trim() : '';
  const sellerName =
    typeof source.sellerName === 'string' ? source.sellerName.trim() : '';
  const amount =
    typeof source.amount === 'number'
      ? source.amount
      : typeof source.amount === 'string'
        ? Number(source.amount)
        : NaN;

  if (title.length < 3) {
    return { ok: false, error: 'Transaction title must be at least 3 characters.' };
  }
  if (!buyerName) {
    return { ok: false, error: 'Buyer name is required.' };
  }
  if (!sellerName) {
    return { ok: false, error: 'Seller name is required.' };
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Amount must be a positive number.' };
  }
  if (!isCurrency(source.currency)) {
    return { ok: false, error: 'Currency must be one of XAF, EUR, or USD.' };
  }
  if (!isPaymentRail(source.paymentRail)) {
    return {
      ok: false,
      error: 'Payment rail must be mtn_momo, orange_money, or card_stripe.',
    };
  }

  return {
    ok: true,
    data: {
      title,
      category: category || 'General Escrow',
      buyerName,
      sellerName,
      amount,
      currency: source.currency,
      paymentRail: source.paymentRail,
    },
  };
}

function parseTransitionPayload(raw: unknown): TransitionPayload | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    pin: typeof raw.pin === 'string' ? raw.pin : undefined,
    reason: typeof raw.reason === 'string' ? raw.reason : undefined,
    actorName: typeof raw.actorName === 'string' ? raw.actorName : undefined,
  };
}

export async function POST(request: Request) {
  try {
    const rawBody: unknown = await request.json();
    if (!isRecord(rawBody)) {
      return NextResponse.json(
        { ok: false, error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    const operation = rawBody.operation;

    if (operation === 'create') {
      const parsed = parseCreateInput(rawBody);
      if (!parsed.ok) {
        return NextResponse.json(
          { ok: false, error: parsed.error },
          { status: 400 }
        );
      }

      const transaction = createEscrowTransaction(parsed.data);
      return NextResponse.json(
        { ok: true, transaction },
        { status: 201 }
      );
    }

    if (operation === 'transition') {
      if (!isEscrowTransaction(rawBody.transaction)) {
        return NextResponse.json(
          { ok: false, error: 'Valid escrow transaction object is required.' },
          { status: 400 }
        );
      }

      if (!isEscrowAction(rawBody.action)) {
        return NextResponse.json(
          {
            ok: false,
            error:
              'Action must be one of FUND, SHIP, RELEASE, DISPUTE, REFUND, or RESOLVE_SELLER.',
          },
          { status: 400 }
        );
      }

      const payload = parseTransitionPayload(rawBody.payload);
      const result = transitionEscrow(rawBody.transaction, rawBody.action, payload);

      return NextResponse.json(result, {
        status: result.ok ? 200 : 400,
      });
    }

    return NextResponse.json(
      {
        ok: false,
        error: 'Unsupported operation. Expected "create" or "transition".',
      },
      { status: 400 }
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Malformed JSON payload or internal server error.' },
      { status: 400 }
    );
  }
}
