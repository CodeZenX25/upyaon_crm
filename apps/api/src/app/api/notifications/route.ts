import { preflight } from '../../../lib/handler';
import { authRoute } from '../../../lib/route';
import { listNotifications } from '../../../services/notification.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) =>
  listNotifications(actor, new URL(req.url).searchParams),
);
export const OPTIONS = preflight();
