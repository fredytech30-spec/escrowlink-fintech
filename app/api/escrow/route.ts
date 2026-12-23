import { NextResponse } from 'next/server';
import {
  createEscrowTransaction,
  transitionEscrow,
  validateMilestoneInputs,
  type CreateEscrowInput,
  type EscrowAction,
  type TransitionPayload,
} from '@/lib/escrow-engine';
import {
  IDEMPOTENCY_HEADER,
  escrowIdempotencyStore,
  escrowPinAttemptGuard,
  executeIdempotentOperation,
} from '@/lib/idempotency';
import type {
  Currency,
  EscrowMilestoneInput,
  EscrowMode,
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

  let escrowMode: EscrowMode = 'SINGLE';
  let milestones: EscrowMilestoneInput[] | undefined;
  const rawMode = source.escrowMode;
  if (rawMode !== undefined && rawMode !== 'SINGLE' && rawMode !== 'MILESTONE') {
    return {
      ok: false,
      error: 'escrowMode must be SINGLE or MILESTONE.',
    };
  }

  if (rawMode === 'MILESTONE' || source.milestones !== undefined) {
    if (!Array.isArray(source.milestones)) {
      return {
        ok: false,
        error: 'Milestones must be an array of { title, percentage } objects.',
      };
    }
    const parsedMilestones: EscrowMilestoneInput[] = source.milestones.map((item) => {
      if (!isRecord(item)) {
        return { title: '', percentage: NaN };
      }
      return {
        title: typeof item.title === 'string' ? item.title : '',
        percentage:
          typeof item.percentage === 'number'
            ? item.percentage
            : typeof item.percentage === 'string'
              ? Number(item.percentage)
              : NaN,
      };
    });
    const msCheck = validateMilestoneInputs(parsedMilestones);
    if (!msCheck.ok) {
      return { ok: false, error: msCheck.error };
    }
    escrowMode = 'MILESTONE';
    milestones = msCheck.normalized;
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
      escrowMode,
      ...(milestones ? { milestones } : {}),
    },
  };
}

function parseTransitionPayload(raw: unknown): TransitionPayload | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    pin: typeof raw.pin === 'string' ? raw.pin : undefined,
    reason: typeof raw.reason === 'string' ? raw.reason : undefined,
    actorName: typeof raw.actorName === 'string' ? raw.actorName : undefined,
    milestoneId: typeof raw.milestoneId === 'string' ? raw.milestoneId : undefined,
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
    if (operation !== 'create' && operation !== 'transition') {
      return NextResponse.json(
        {
          ok: false,
          error: 'Unsupported operation. Expected "create" or "transition".',
        },
        { status: 400 }
      );
    }

    const idempotencyKey = request.headers.get(IDEMPOTENCY_HEADER);

    const idempotentResult = await executeIdempotentOperation({
      store: escrowIdempotencyStore,
      idempotencyKey,
      fingerprintPayload: rawBody,
      run: () => {
        if (operation === 'create') {
          const parsed = parseCreateInput(rawBody);
          if (!parsed.ok) {
            return {
              status: 400,
              body: { ok: false, error: parsed.error },
            };
          }

          const transaction = createEscrowTransaction(parsed.data);
          return {
            status: 201,
            body: { ok: true, transaction },
          };
        }

        if (!isEscrowTransaction(rawBody.transaction)) {
          return {
            status: 400,
            body: {
              ok: false,
              error: 'Valid escrow transaction object is required.',
            },
          };
        }

        if (!isEscrowAction(rawBody.action)) {
          return {
            status: 400,
            body: {
              ok: false,
              error:
                'Action must be one of FUND, SHIP, RELEASE, DISPUTE, REFUND, or RESOLVE_SELLER.',
            },
          };
        }

        const payload = parseTransitionPayload(rawBody.payload);
        const hydratedTx = escrowPinAttemptGuard.hydrateTransaction(
          rawBody.transaction
        );
        const result = transitionEscrow(hydratedTx, rawBody.action, payload);
        escrowPinAttemptGuard.syncFromTransaction(result.transaction);

        const status = result.ok
          ? 200
          : result.code === 'PIN_LOCKED'
            ? 423
            : 400;

        return {
          status,
          body: result,
        };
      },
    });

    return NextResponse.json(idempotentResult.body, {
      status: idempotentResult.status,
      headers: idempotentResult.headers,
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Malformed JSON payload or internal server error.' },
      { status: 400 }
    );
  }
}
