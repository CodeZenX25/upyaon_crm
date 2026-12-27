import { MarkReadBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody } from '../../../../lib/validation';
import { markNotificationsRead } from '../../../../services/notification.service';

export const dynamic = 'force-dynamic';

export const POST = authRoute(async ({ req, actor }) =>
  markNotificationsRead(actor, await parseBody(req, MarkReadBodySchema)),
);
export const OPTIONS = preflight();
