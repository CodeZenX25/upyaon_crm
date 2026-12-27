import { MatchImportTemplateBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody } from '../../../../lib/validation';
import { matchImportTemplate } from '../../../../services/lead-import-template.service';

export const dynamic = 'force-dynamic';

/** POST (the header list does not fit a query string): the saved mapping for these columns. */
export const POST = authRoute(async ({ req, actor }) =>
  matchImportTemplate(actor, (await parseBody(req, MatchImportTemplateBodySchema)).headers),
);
export const OPTIONS = preflight();
