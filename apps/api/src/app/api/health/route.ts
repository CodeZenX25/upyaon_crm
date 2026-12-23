import { preflight, withApi } from '../../../lib/handler';
import { getHealth } from '../../../services/health.service';

export const dynamic = 'force-dynamic';

// Health checks are polled by monitors: no per-IP rate limit.
export const GET = withApi(() => getHealth(), { rateLimit: false });
export const OPTIONS = preflight();
