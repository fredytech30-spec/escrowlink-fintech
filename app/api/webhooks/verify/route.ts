import { NextResponse } from 'next/server';
import {
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  MAX_WEBHOOK_TOLERANCE_SECONDS,
  WEBHOOK_SIGNATURE_HEADER,
  signWebhookPayload,
  verifyWebhookSignature,
} from '@/lib/webhooks';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveRawPayload(
  rawPayload: unknown
): { ok: true; payload: string } | { ok: false; error: string } {
  if (typeof rawPayload === 'string') {
    if (rawPayload.length === 0) {
      return { ok: false, error: 'Webhook payload cannot be empty.' };
    }
    return { ok: true, payload: rawPayload };
  }

  if (isRecord(rawPayload)) {
    return { ok: true, payload: JSON.stringify(rawPayload) };
  }

  return {
    ok: false,
    error: 'Webhook payload must be a non-empty string or JSON object.',
  };
}

export async function POST(request: Request) {
  try {
    const rawBody: unknown = await request.json();
    if (!isRecord(rawBody)) {
      return NextResponse.json(
        {
          ok: false,
          valid: false,
          code: 'INVALID_BODY',
          error: 'Request body must be a JSON object.',
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const operation =
      rawBody.operation === undefined ? 'verify' : rawBody.operation;

    if (operation !== 'verify' && operation !== 'sign') {
      return NextResponse.json(
        {
          ok: false,
          valid: false,
          code: 'UNSUPPORTED_OPERATION',
          error: 'Unsupported operation. Expected "verify" or "sign".',
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const payloadCheck = resolveRawPayload(rawBody.payload);
    if (!payloadCheck.ok) {
      return NextResponse.json(
        {
          ok: false,
          valid: false,
          code: 'PAYLOAD_INVALID',
          error: payloadCheck.error,
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const secret =
      typeof rawBody.secret === 'string' ? rawBody.secret : '';
    if (!secret) {
      return NextResponse.json(
        {
          ok: false,
          valid: false,
          code: 'SECRET_MISSING',
          error: 'Webhook signing secret is required.',
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (operation === 'sign') {
      let timestampSeconds: number | undefined;
      if (rawBody.timestampSeconds !== undefined) {
        const ts = Number(rawBody.timestampSeconds);
        if (!Number.isSafeInteger(ts) || ts < 0) {
          return NextResponse.json(
            {
              ok: false,
              code: 'TIMESTAMP_INVALID',
              error: 'timestampSeconds must be a non-negative integer.',
            },
            { status: 400, headers: NO_STORE_HEADERS }
          );
        }
        timestampSeconds = ts;
      }

      const rotationSecrets = Array.isArray(rawBody.rotationSecrets)
        ? rawBody.rotationSecrets.filter(
            (s): s is string => typeof s === 'string' && s.length > 0
          )
        : undefined;

      const signed = signWebhookPayload({
        payload: payloadCheck.payload,
        secret,
        timestampSeconds,
        rotationSecrets,
      });

      return NextResponse.json(
        {
          ok: true,
          ...signed,
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    const signatureHeader =
      typeof rawBody.signatureHeader === 'string'
        ? rawBody.signatureHeader
        : request.headers.get(WEBHOOK_SIGNATURE_HEADER);

    if (!signatureHeader || !signatureHeader.trim()) {
      return NextResponse.json(
        {
          ok: false,
          valid: false,
          code: 'SIGNATURE_HEADER_MISSING',
          error: `Missing signatureHeader in body or ${WEBHOOK_SIGNATURE_HEADER} HTTP header.`,
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    let toleranceSeconds = DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
    if (rawBody.toleranceSeconds !== undefined) {
      const parsedTolerance = Number(rawBody.toleranceSeconds);
      if (
        !Number.isFinite(parsedTolerance) ||
        parsedTolerance < 0 ||
        parsedTolerance > MAX_WEBHOOK_TOLERANCE_SECONDS
      ) {
        return NextResponse.json(
          {
            ok: false,
            valid: false,
            code: 'INVALID_TOLERANCE',
            error: `toleranceSeconds must be between 0 and ${MAX_WEBHOOK_TOLERANCE_SECONDS}.`,
          },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      toleranceSeconds = parsedTolerance;
    }

    let nowSeconds: number | undefined;
    if (rawBody.nowSeconds !== undefined) {
      const parsedNow = Number(rawBody.nowSeconds);
      if (!Number.isSafeInteger(parsedNow) || parsedNow < 0) {
        return NextResponse.json(
          {
            ok: false,
            valid: false,
            code: 'TIMESTAMP_INVALID',
            error: 'nowSeconds must be a non-negative integer.',
          },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      nowSeconds = parsedNow;
    }

    const verification = verifyWebhookSignature({
      payload: payloadCheck.payload,
      signatureHeader,
      secret,
      toleranceSeconds,
      nowSeconds,
    });

    if (!verification.valid) {
      return NextResponse.json(
        {
          ok: false,
          headerName: WEBHOOK_SIGNATURE_HEADER,
          ...verification,
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        headerName: WEBHOOK_SIGNATURE_HEADER,
        ...verification,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        valid: false,
        code: 'MALFORMED_JSON',
        error: 'Malformed JSON payload.',
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
}
