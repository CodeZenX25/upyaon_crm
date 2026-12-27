import { z } from 'zod';
import { SourceMatchTypeSchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseQuery } from '../../../../lib/validation';
import { listKnownSources } from '../../../../services/source-rule.service';

export const dynamic = 'force-dynamic';

const Query = z.object({ matchType: SourceMatchTypeSchema });

/** At most 200, newest first: it fills a picker. */
export const GET = authRoute(({ req, actor }) =>
  listKnownSources(actor, parseQuery(req, Query).matchType),
);
export const OPTIONS = preflight();
