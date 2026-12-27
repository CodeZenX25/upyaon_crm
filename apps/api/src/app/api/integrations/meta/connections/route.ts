import { ConnectMetaPageBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { parseBody } from '../../../../../lib/validation';
import { connectPage } from '../../../../../services/meta/connection.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute(async ({ req, actor, meta }) =>
  connectPage(actor, await parseBody(req, ConnectMetaPageBodySchema), meta),
);
export const OPTIONS = preflight();
