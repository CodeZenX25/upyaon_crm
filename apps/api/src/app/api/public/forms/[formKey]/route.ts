import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { connectDb } from '../../../../../lib/db';
import { withApi } from '../../../../../lib/handler';
import { reply } from '../../../../../lib/handler';
import { formCorsHeaders, loadFormForOrigin, requestOrigin } from '../../../../../lib/public-form';
import { API_SECURITY_HEADERS } from '../../../../../lib/security-headers';
import { findFormByKey, toPublicConfig } from '../../../../../services/lead-form.service';

export const dynamic = 'force-dynamic';

type Params = { formKey: string };

/** GET /api/public/forms/:formKey: what the embed script needs to draw the form. Origin checked. */
export const GET = withApi<Params>(async ({ req, params }) => {
  await connectDb();
  const { form, cors } = await loadFormForOrigin(req, params.formKey);
  return reply(toPublicConfig(form), { headers: cors });
});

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
    /* no CORS headers */
  }
  return new NextResponse(null, { status: 204, headers });
}
