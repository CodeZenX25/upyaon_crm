import { preflight } from '../../../../../lib/handler';
import { authRoute } from '../../../../../lib/route';
import { listMetaForms } from '../../../../../services/meta/form.service';

export const dynamic = 'force-dynamic';

export const GET = authRoute(({ req, actor }) =>
  listMetaForms(actor, new URL(req.url).searchParams),
);
export const OPTIONS = preflight();
