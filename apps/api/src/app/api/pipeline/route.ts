import { PipelineConfigSchema } from '@re-crm/shared';
import { preflight } from '../../../lib/handler';
import { authRoute } from '../../../lib/route';
import { parseBody } from '../../../lib/validation';
import { getPipeline, updatePipeline } from '../../../services/pipeline.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ actor }) => getPipeline(actor));
export const PUT = authRoute(async ({ req, actor, meta }) =>
  updatePipeline(actor, await parseBody(req, PipelineConfigSchema), meta),
);
export const OPTIONS = preflight();
