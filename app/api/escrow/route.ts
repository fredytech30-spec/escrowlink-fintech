import { NextResponse } from 'next/server';
import {
  addDisputeEvidence,
  addDisputeMessage,
  createEscrowTransaction,
  transitionEscrow,
  validateMilestoneInputs,
  type AddDisputeEvidenceInput,
  type AddDisputeMessageInput,
  type CreateEscrowInput,
  type EscrowAction,
  type TransitionPayload,
} from '@/lib/escrow-engine';
import {
  evaluateExpiredEscrows,
  simulateSlaTimeAdvance,
} from '@/lib/expiry-engine';
import {
  IDEMPOTENCY_HEADER,
  escrowIdempotencyStore,
  escrowPinAttemptGuard,
  executeIdempotentOperation,
} from '@/lib/idempotency';
import type {
  Currency,
  DisputeEvidenceType,
  DisputeParty,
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
  'SPLIT_SETTLEMENT',
]);
const VALID_DISPUTE_PARTIES: ReadonlySet<string> = new Set([
  'buyer',
  'seller',
  'arbiter',
]);
const VALID_EVIDENCE_TYPES: ReadonlySet<string> = new Set([
  'document',
  'photo',
  'tracking',
  'chat_log',
  'inspection_report',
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

  let slaHours: number | undefined;
  if (source.slaHours !== undefined) {
    const parsedSla = Number(source.slaHours);
    if (!Number.isFinite(parsedSla) || parsedSla <= 0 || parsedSla > 720) {
      return {
        ok: false,
        error: 'slaHours must be a positive number up to 720.',
      };
    }
    slaHours = parsedSla;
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
      ...(slaHours !== undefined ? { slaHours } : {}),
      ...(milestones ? { milestones } : {}),
    },
  };
}

function parseTransitionPayload(raw: unknown): TransitionPayload | undefined {
  if (!isRecord(raw)) return undefined;
  const rawShare = raw.sellerSharePct;
  const parsedShare =
    typeof rawShare === 'number'
      ? rawShare
      : typeof rawShare === 'string' && rawShare.trim() !== ''
        ? Number(rawShare)
        : undefined;
  return {
    pin: typeof raw.pin === 'string' ? raw.pin : undefined,
    reason: typeof raw.reason === 'string' ? raw.reason : undefined,
    actorName: typeof raw.actorName === 'string' ? raw.actorName : undefined,
    milestoneId: typeof raw.milestoneId === 'string' ? raw.milestoneId : undefined,
    sellerSharePct:
      parsedShare !== undefined && Number.isFinite(parsedShare)
        ? parsedShare
        : undefined,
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
    if (
      operation !== 'create' &&
      operation !== 'transition' &&
      operation !== 'evaluate_expiry' &&
      operation !== 'dispute_evidence' &&
      operation !== 'dispute_message'
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Unsupported operation. Expected "create", "transition", "evaluate_expiry", "dispute_evidence", or "dispute_message".',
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

        if (operation === 'evaluate_expiry') {
          const rawList = Array.isArray(rawBody.transactions)
            ? rawBody.transactions
            : isEscrowTransaction(rawBody.transaction)
              ? [rawBody.transaction]
              : null;

          if (!rawList || !rawList.every(isEscrowTransaction)) {
            return {
              status: 400,
              body: {
                ok: false,
                error:
                  'evaluate_expiry requires a valid transaction or transactions array.',
              },
            };
          }

          const targetTransactionId =
            typeof rawBody.targetTransactionId === 'string'
              ? rawBody.targetTransactionId
              : undefined;

          if (rawBody.hoursAdvance !== undefined) {
            const hours = Number(rawBody.hoursAdvance);
            if (!Number.isFinite(hours) || hours <= 0 || hours > 720) {
              return {
                status: 400,
                body: {
                  ok: false,
                  error: 'hoursAdvance must be a positive number up to 720.',
                },
              };
            }
            const simResult = simulateSlaTimeAdvance(rawList, {
              hours,
              targetTransactionId,
            });
            return {
              status: 200,
              body: { ok: true, ...simResult },
            };
          }

          const evalResult = evaluateExpiredEscrows(rawList, undefined, {
            targetTransactionId,
          });
          return {
            status: 200,
            body: { ok: true, ...evalResult },
          };
        }

        if (operation === 'dispute_evidence') {
          if (!isEscrowTransaction(rawBody.transaction)) {
            return {
              status: 400,
              body: {
                ok: false,
                error: 'Valid escrow transaction object is required.',
              },
            };
          }
          const evInput = isRecord(rawBody.evidence) ? rawBody.evidence : rawBody;
          if (
            typeof evInput.submittedBy !== 'string' ||
            !VALID_DISPUTE_PARTIES.has(evInput.submittedBy)
          ) {
            return {
              status: 400,
              body: {
                ok: false,
                error: 'submittedBy must be buyer, seller, or arbiter.',
              },
            };
          }
          if (
            typeof evInput.type !== 'string' ||
            !VALID_EVIDENCE_TYPES.has(evInput.type)
          ) {
            return {
              status: 400,
              body: { ok: false, error: 'Invalid dispute evidence type.' },
            };
          }
          const payload: AddDisputeEvidenceInput = {
            submittedBy: evInput.submittedBy as DisputeParty,
            type: evInput.type as DisputeEvidenceType,
            title: typeof evInput.title === 'string' ? evInput.title : '',
            description:
              typeof evInput.description === 'string' ? evInput.description : '',
            actorName:
              typeof evInput.actorName === 'string' ? evInput.actorName : undefined,
            fileName:
              typeof evInput.fileName === 'string' ? evInput.fileName : undefined,
            fileSizeBytes:
              typeof evInput.fileSizeBytes === 'number'
                ? evInput.fileSizeBytes
                : undefined,
            contentDigest:
              typeof evInput.contentDigest === 'string'
                ? evInput.contentDigest
                : undefined,
          };
          const res = addDisputeEvidence(rawBody.transaction, payload);
          return { status: res.ok ? 200 : 400, body: res };
        }

        if (operation === 'dispute_message') {
          if (!isEscrowTransaction(rawBody.transaction)) {
            return {
              status: 400,
              body: {
                ok: false,
                error: 'Valid escrow transaction object is required.',
              },
            };
          }
          const msgInput = isRecord(rawBody.message) ? rawBody.message : rawBody;
          if (
            typeof msgInput.senderRole !== 'string' ||
            !VALID_DISPUTE_PARTIES.has(msgInput.senderRole)
          ) {
            return {
              status: 400,
              body: {
                ok: false,
                error: 'senderRole must be buyer, seller, or arbiter.',
              },
            };
          }
          const payload: AddDisputeMessageInput = {
            senderRole: msgInput.senderRole as DisputeParty,
            senderName:
              typeof msgInput.senderName === 'string'
                ? msgInput.senderName
                : undefined,
            body: typeof msgInput.body === 'string' ? msgInput.body : '',
            evidenceId:
              typeof msgInput.evidenceId === 'string'
                ? msgInput.evidenceId
                : undefined,
          };
          const res = addDisputeMessage(rawBody.transaction, payload);
          return { status: res.ok ? 200 : 400, body: res };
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
                'Action must be one of FUND, SHIP, RELEASE, DISPUTE, REFUND, RESOLVE_SELLER, or SPLIT_SETTLEMENT.',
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
