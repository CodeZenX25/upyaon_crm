import { z } from 'zod';
import { IdParamsSchema } from '@re-crm/shared';
import { getConfig } from '../../../../../../config';
import { preflight } from '../../../../../../lib/handler';
import { readLimitedText } from '../../../../../../lib/read-text';
import { authRoute } from '../../../../../../lib/route';
import { parseParams, parseQuery } from '../../../../../../lib/validation';
import { importUnits } from '../../../../../../services/import.service';

export const dynamic = 'force-dynamic';
type P = { id: string };

const QuerySchema = z.object({ dryRun: z.enum(['true', 'false']).default('false') });

/** Body is the CSV itself (Content-Type: text/csv). `?dryRun=true` validates without writing. */
export const POST = authRoute<P>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  const { dryRun } = parseQuery(req, QuerySchema);
  const text = await readLimitedText(req, getConfig().IMPORT_MAX_BYTES, [
    'text/csv',
    'text/plain',
    'application/csv',
  ]);
  return importUnits(actor, id, text, { dryRun: dryRun === 'true' }, meta);
});
export const OPTIONS = preflight();
