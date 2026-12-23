import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { me } from '../../../../services/auth.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ actor }) => me(actor));
export const OPTIONS = preflight();
