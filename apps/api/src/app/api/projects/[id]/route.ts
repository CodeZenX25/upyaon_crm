import { IdParamsSchema, UpdateProjectBodySchema } from '@re-crm/shared';
import { preflight } from '../../../../lib/handler';
import { authRoute } from '../../../../lib/route';
import { parseBody, parseParams } from '../../../../lib/validation';
import { deleteProject, getProject, updateProject } from '../../../../services/project.service';

export const dynamic = 'force-dynamic';
type P = { id: string };

export const GET = authRoute<P>(({ actor, params }) =>
  getProject(actor, parseParams(params, IdParamsSchema).id),
);
export const PATCH = authRoute<P>(async ({ req, actor, meta, params }) => {
  const { id } = parseParams(params, IdParamsSchema);
  return updateProject(actor, id, await parseBody(req, UpdateProjectBodySchema), meta);
});
export const DELETE = authRoute<P>(async ({ actor, meta, params }) => {
  await deleteProject(actor, parseParams(params, IdParamsSchema).id, meta);
  return null;
});
export const OPTIONS = preflight();
