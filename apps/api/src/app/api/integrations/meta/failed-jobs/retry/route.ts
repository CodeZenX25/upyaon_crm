import { preflight } from '../../../../../../lib/handler';
import { authRoute } from '../../../../../../lib/route';
import { retryFailedJobs } from '../../../../../../services/meta/jobs.service';

export const dynamic = 'force-dynamic';

/** Retry every failed job. */
export const POST = authRoute(({ actor, meta }) => retryFailedJobs(actor, null, meta));
export const OPTIONS = preflight();
