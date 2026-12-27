import { NextResponse } from 'next/server';
import { publicRoute } from '../../../../lib/route';
import { withApi } from '../../../../lib/handler';
import { ForbiddenError } from '../../../../lib/errors';
import { getConfig } from '../../../../config';
import { readLimitedBytes } from '../../../../lib/read-text';
import { API_SECURITY_HEADERS } from '../../../../lib/security-headers';
import {
  assertSignature,
  parseNotification,
  receiveLeadgen,
  verifyWebhookChallenge,
} from '../../../../services/meta/leadgen.service';
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

// Meta sends from many addresses and in bursts; a refusal would only delay leads.
const rateLimit = { limit: 6000, windowMs: 60_000 };

const refuse = withApi(async () => {
  throw new ForbiddenError('Verification failed');
});

/** Meta expects the bare challenge as the answer, not our JSON envelope. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  let challenge: string | null = null;
  try {
    challenge = verifyWebhookChallenge(req.nextUrl.searchParams);
  } catch {
    // not configured: refused like a wrong token, details are on the health page
  }
  return challenge === null
    ? refuse(req, {})
    : new NextResponse(challenge, {
        headers: { ...API_SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' },
      });
}

/** Check, store, queue, answer. Everything slow happens in the worker. */
export const POST = publicRoute(
  async ({ req }) => {
    const raw = await readLimitedBytes(req, getConfig().MAX_BODY_BYTES, ['application/json']);
    assertSignature(raw, req.headers.get('x-hub-signature-256'));
    return receiveLeadgen(parseNotification(raw), 'webhook');
  },
  { rateLimit },
);
