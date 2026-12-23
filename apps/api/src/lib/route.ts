import { connectDb } from './db';
import { withApi } from './handler';
import type { ApiContext, ApiOptions } from './handler';
import { authenticate } from './auth/authenticate';
import type { Actor } from './auth/rbac';
import type { RequestMeta } from '../services/audit.service';

export type DbContext<P> = ApiContext<P> & { meta: RequestMeta };
export type AuthContext<P> = DbContext<P> & { actor: Actor };

const metaOf = <P>(ctx: ApiContext<P>): RequestMeta => ({
  ip: ctx.ip,
  userAgent: ctx.req.headers.get('user-agent') ?? undefined,
  requestId: ctx.requestId,
});

/** Route that does not need a logged-in user (login, forgot password). Connects to the DB. */
export function publicRoute<P = Record<string, string | string[]>>(
  handler: (ctx: DbContext<P>) => Promise<unknown>,
  options: ApiOptions = {},
) {
  return withApi<P>(async (ctx) => {
    await connectDb();
    return handler({ ...ctx, meta: metaOf(ctx) });
  }, options);
}

/**
 * Route that needs a valid access token. The handler receives `actor`; permission checks
 * (`requirePermission`) happen in the SERVICE it calls, not here.
 */
export function authRoute<P = Record<string, string | string[]>>(
  handler: (ctx: AuthContext<P>) => Promise<unknown>,
  options: ApiOptions = {},
) {
  return publicRoute<P>(async (ctx) => {
    const actor = await authenticate(ctx.req);
    return handler({ ...ctx, actor });
  }, options);
}
