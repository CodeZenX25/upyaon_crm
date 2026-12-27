import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { listFailedJobs } from '../../../../../services/meta/jobs.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) =>
  listFailedJobs(actor, new URL(req.url).searchParams),
);
export const OPTIONS = preflight();
