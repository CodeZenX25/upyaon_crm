import { CreateProjectBodySchema } from '@re-crm/shared';
import { preflight, reply } from '../../../lib/handler';
import { authRoute } from '../../../lib/route';
import { parseBody } from '../../../lib/validation';
import { createProject, listProjects } from '../../../services/project.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) =>
  listProjects(actor, new URL(req.url).searchParams),
);
export const POST = authRoute(async ({ req, actor, meta }) => {
  const body = await parseBody(req, CreateProjectBodySchema);
  return reply(await createProject(actor, body, meta), { status: 201 });
});
export const OPTIONS = preflight();
