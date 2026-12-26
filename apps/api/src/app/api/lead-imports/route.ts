import { LeadImportBodySchema } from '@re-crm/shared';
import { getConfig } from '../../../config';
import { BadRequestError } from '../../../lib/errors';
import { preflight, reply } from '../../../lib/handler';
import { readLimitedText } from '../../../lib/read-text';
import { authRoute } from '../../../lib/route';
import { assertNoOperators } from '../../../lib/sanitize';
import { importLeads, listLeadImports } from '../../../services/lead-import.service';
import { ERROR_CODES } from '@re-crm/shared';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) =>
  listLeadImports(actor, new URL(req.url).searchParams),
);

/**
 * POST /api/lead-imports: JSON `{ csv, mapping, ... }`. The CSV travels as a string inside the JSON
 * so the column mapping and options arrive together; the whole body is capped at IMPORT_MAX_BYTES
 * plus headroom for the JSON wrapping.
 */
export const POST = authRoute(async ({ req, actor, meta }) => {
  const text = await readLimitedText(req, getConfig().IMPORT_MAX_BYTES + 64 * 1024, [
    'application/json',
  ]);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BadRequestError('Request body is not valid JSON', { code: ERROR_CODES.INVALID_JSON });
  }
  const body = LeadImportBodySchema.parse(assertNoOperators(json));
  const result = await importLeads(actor, body, meta);
  return reply(result, { status: result.dryRun ? 200 : 201 });
});
export const OPTIONS = preflight();
