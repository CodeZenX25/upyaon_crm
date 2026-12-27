import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { listUnmatchedSources } from '../../../../services/source-report.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) =>
  listUnmatchedSources(actor, new URL(req.url).searchParams),
);
export const OPTIONS = preflight();
