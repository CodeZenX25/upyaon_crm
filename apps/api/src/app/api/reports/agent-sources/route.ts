import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { agentSourceReport } from '../../../../services/source-report.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) =>
  agentSourceReport(actor, new URL(req.url).searchParams),
);
export const OPTIONS = preflight();
