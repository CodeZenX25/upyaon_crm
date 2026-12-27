import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { getMetaHealth } from '../../../../services/meta/connection.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ actor }) => getMetaHealth(actor));
export const OPTIONS = preflight();
