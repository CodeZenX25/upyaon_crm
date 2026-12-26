import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import type { PublicSubmitResult } from '@re-crm/shared';
import { AppError } from '../../../../../lib/errors';
import { API_SECURITY_HEADERS } from '../../../../../lib/security-headers';
import { connectDb } from '../../../../../lib/db';
import { reply, withApi } from '../../../../../lib/handler';
import {
  consumePublicFormLimits,
  formCorsHeaders,
  loadFormForOrigin,
  readPublicBody,
  requestOrigin,
} from '../../../../../lib/public-form';
import {
  htmlResultPage,
  isFormNavigation,
  redirectAfterSubmit,
} from '../../../../../lib/public-form-html';
import { findFormByKey } from '../../../../../services/lead-form.service';
import { submitPublicLead } from '../../../../../services/public-lead.service';

export const dynamic = 'force-dynamic';

type Params = { formKey: string };

/**
 * POST /api/public/leads/:formKey: the website form endpoint (no login).
 * Checks, in order: form exists -> Origin on the form's allowlist -> form active -> rate limits ->
 * body size/type -> honeypot -> captcha -> consent -> fields -> idempotency -> create or merge.
 */
const submit = withApi<Params>(async ({ req, params, ip, requestId }) => {
  await connectDb();
  const { form, cors } = await loadFormForOrigin(req, params.formKey);
  try {
    await consumePublicFormLimits(form.formKey, ip, cors);
    const raw = await readPublicBody(req);
    const outcome = await submitPublicLead(
      form,
      { raw, ip, headerKey: req.headers.get('idempotency-key') },
      { ip, userAgent: req.headers.get('user-agent') ?? undefined, requestId },
    );
    const result: PublicSubmitResult & { redirect: string | null } = {
      ok: true,
      message: outcome.message,
      redirect: outcome.redirect,
    };
    return reply(result, { headers: cors });
  } catch (err) {
    if (err instanceof AppError) Object.assign(err.headers, cors);
    throw err;
  }
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<Params> },
): Promise<NextResponse> {
  const res = await submit(req, ctx);
  if (!isFormNavigation(req)) return res;
  // A plain HTML form: answer with a redirect or a small page instead of JSON.
  const body = (await res.json()) as {
    success: boolean;
    data?: { message: string; redirect: string | null };
    error?: { message: string };
  };
  if (body.success && body.data)
    return body.data.redirect
      ? redirectAfterSubmit(body.data.redirect)
      : htmlResultPage(body.data.message, true, 200);
  return htmlResultPage(body.error?.message ?? 'Something went wrong', false, res.status);
}

/** Preflight for the embed script (JSON POST from another origin). Only the form's own origins pass. */
export async function OPTIONS(req: NextRequest, ctx: { params: Promise<Params> }) {
  const { formKey } = await ctx.params;
  const headers: Record<string, string> = { ...API_SECURITY_HEADERS, Vary: 'Origin' };
  try {
    await connectDb();
    const form = await findFormByKey(formKey);
    const origin = requestOrigin(req);
    if (form && origin && form.allowedOrigins.includes(origin))
      Object.assign(headers, formCorsHeaders(origin, true));
  } catch {
    /* no CORS headers: the browser blocks the call */
  }
  return new NextResponse(null, { status: 204, headers });
}
