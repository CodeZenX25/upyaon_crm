# Authentication, users and RBAC

Everything lives in `apps/api`. Shared contracts (roles, permission map, zod schemas, error codes) live in `packages/shared` so the frontend uses the same ones.

| Piece                                                    | Where                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Roles, permission map, record scopes                     | `packages/shared/src/permissions.ts`                                           |
| Request schemas, constants, `PublicUser`                 | `packages/shared/src/auth.ts`                                                  |
| Password hashing (argon2id), JWT, opaque tokens, cookies | `apps/api/src/lib/auth/`                                                       |
| `authenticate`, `requirePermission`, `scopeFilter`       | `apps/api/src/lib/auth/authenticate.ts`, `rbac.ts`                             |
| Route wrappers `publicRoute` / `authRoute`               | `apps/api/src/lib/route.ts`                                                    |
| Business rules                                           | `apps/api/src/services/auth.service.ts`, `user.service.ts`, `audit.service.ts` |
| Models                                                   | `User`, `RefreshToken`, `PasswordToken`, `AuditLog` in `apps/api/src/models/`  |
| Email provider interface + console adapter               | `apps/api/src/email/`                                                          |

## 1. How it works

```
login ──► access token (JWT, 15 min, in the JSON body, kept in memory by the frontend)
      └─► refresh token (opaque, 30 days sliding, httpOnly cookie, path /api/auth)

refresh ──► old refresh token marked used, NEW pair issued (rotation)
            old token shown again  ⇒ the whole token family is revoked (reuse detection)
```

- **Access token**: HS256 JWT with `sub` (user id), `sid` (session = token family id), `iss`, `aud`, `iat`, `exp` (15 min), `jti`, header `typ: at+jwt`. It carries **no roles**. On every request `authenticate()` loads the user from MongoDB, so a role change, deactivation or password change takes effect immediately, not after 15 minutes.
- **Refresh token**: 256 random bits, base64url. Only its SHA-256 hash is stored. One _family_ = one login on one device. Rotation keeps the family id; the family also has an absolute lifetime (`REFRESH_FAMILY_MAX_DAYS`, default 90) after which the user must sign in again.
- **Reuse detection**: rotation is one atomic `findOneAndUpdate({ usedAt: null, revokedAt: null, expiresAt > now })`. If a token that is already used is presented, either an attacker or a legitimate client replayed it, so the whole family is revoked and `auth.refresh_reuse_detected` is audited. Two parallel refreshes with the same token: exactly one wins, the other triggers reuse handling. Frontends must therefore serialize refresh calls (single in-flight refresh promise).
- **Lockout**: 5 consecutive wrong passwords lock the account for 15 minutes (`429 ACCOUNT_LOCKED` with `Retry-After`). While locked the password is not even checked and the lock is not extended. A successful login or a password reset clears the counter.

## 2. Endpoints

All responses use `{ success, data, error: { code, message, details } }`. Auth endpoints are rate limited per IP (`AUTH_RATE_LIMIT_LIMIT` per `AUTH_RATE_LIMIT_WINDOW_MS`, default 10/min).

| Method + path                    | Auth              | Purpose                                                                                    |
| -------------------------------- | ----------------- | ------------------------------------------------------------------------------------------ |
| `POST /api/auth/login`           | none              | `{ email, password }` → `{ accessToken, tokenType, expiresIn, user }` + refresh cookie     |
| `POST /api/auth/refresh`         | refresh cookie    | Rotate. Same response as login. On failure the cookie is cleared                           |
| `POST /api/auth/logout`          | refresh cookie    | Revoke this session, clear cookie. Always 200                                              |
| `POST /api/auth/logout-all`      | Bearer            | Revoke every session of the user                                                           |
| `GET /api/auth/me`               | Bearer            | `{ user, permissions, scope }` (use it to gate the UI)                                     |
| `POST /api/auth/change-password` | Bearer            | `{ currentPassword, newPassword }`. Signs out all _other_ devices, returns a fresh session |
| `POST /api/auth/forgot-password` | none              | `{ email }`. Always the same 200 answer                                                    |
| `POST /api/auth/reset-password`  | none              | `{ token, newPassword }`. Single use, 30 min                                               |
| `GET /api/users`                 | `user:read`       | Paginated list, scoped (see §4). `?page&pageSize&sort&filter[status]=active`               |
| `POST /api/users`                | `user:create`     | Create an active user with a password                                                      |
| `POST /api/users/invite`         | `user:invite`     | Create an `invited` user and email a set-password link (72 h, single use)                  |
| `GET /api/users/:id`             | `user:read`       | One user (404 if outside your scope)                                                       |
| `PATCH /api/users/:id`           | `user:update`     | `name`, `email`, `phone` (E.164)                                                           |
| `POST /api/users/:id/deactivate` | `user:deactivate` | Sets `inactive`, revokes all sessions. Not yourself, not the last admin                    |
| `POST /api/users/:id/reactivate` | `user:deactivate` | Back to `active` (or `invited` if no password was ever set)                                |
| `PUT /api/users/:id/roles`       | `user:assignRole` | `{ roles: [...] }`. Cannot remove your own or the last admin role                          |
| `PUT /api/users/:id/leave`       | `lead:assign`     | `{ until \| null }`. No automatic leads until then                                         |
| `PUT /api/users/:id/team`        | `user:assignTeam` | `{ teamId \| null }`                                                                       |

Error codes used by auth: `INVALID_CREDENTIALS` (401), `ACCOUNT_LOCKED` (429), `ACCOUNT_DISABLED` (403), `TOKEN_INVALID` / `TOKEN_EXPIRED` / `UNAUTHORIZED` (401), `REFRESH_TOKEN_INVALID` (401), `RESET_TOKEN_INVALID` (400), `PASSWORD_INCORRECT` (400), `UNTRUSTED_ORIGIN` (403), `LAST_ADMIN` (409), `FORBIDDEN` (403).

Password policy (shared zod `PasswordSchema`): 12–128 characters, not blank, not on a short deny-list. Length over composition rules (NIST 800-63B). Phones must be E.164 (`+8801712345678`).

### First admin (there is no public sign-up)

```powershell
$env:ADMIN_EMAIL='you@company.com'; $env:ADMIN_PASSWORD='a long passphrase'; pnpm --filter @re-crm/api admin:create
```

The password is read from the environment, never from argv, and never printed. Then invite everyone else with `POST /api/users/invite`.

### Forgot / reset / invite in development

`EmailProvider` (`apps/api/src/email/provider.ts`) is an interface. Development uses `ConsoleEmailProvider`, which prints the email (recipient masked) to the API terminal so you can copy the link. It **throws in production**: those emails contain live secrets. Implement `EmailProvider` for SES/SendGrid/etc. and call `setEmailProvider()` at startup. The link looks like `APP_URL/reset-password#token=...`; the token is in the **fragment** so it is never sent to a server or in a `Referer`. The frontend reads it from `location.hash`, then POSTs it.

## 3. Roles and permissions

Defined once in `packages/shared/src/permissions.ts` (`ROLE_PERMISSIONS`, `ROLE_SCOPE`). A table-driven test checks **every role × every permission** against an independent literal table.

| Permission                                                           | ADMIN | MARKETING | SALES_MANAGER | AGENT | PARTNER | VIEWER |
| -------------------------------------------------------------------- | :---: | :-------: | :-----------: | :---: | :-----: | :----: |
| user:read                                                            |   ✓   |           |       ✓       |       |         |        |
| user:create / invite / update / deactivate / assignRole / assignTeam |   ✓   |           |               |       |         |        |
| audit:read, settings:manage, lead:delete                             |   ✓   |           |               |       |         |        |
| lead:read                                                            |   ✓   |     ✓     |       ✓       |   ✓   |    ✓    |   ✓    |
| lead:create                                                          |   ✓   |           |       ✓       |   ✓   |    ✓    |        |
| lead:update                                                          |   ✓   |           |       ✓       |   ✓   |         |        |
| lead:assign                                                          |   ✓   |           |       ✓       |       |         |        |
| booking:read                                                         |   ✓   |           |       ✓       |   ✓   |         |   ✓    |
| booking:create                                                       |   ✓   |           |       ✓       |   ✓   |         |        |
| campaign:read                                                        |   ✓   |     ✓     |       ✓       |       |         |   ✓    |
| campaign:manage                                                      |   ✓   |     ✓     |               |       |         |        |
| report:read                                                          |   ✓   |     ✓     |       ✓       |       |         |   ✓    |

A user may hold several roles; permissions are the union and the record scope is the widest.

### Using the guard in a new feature

Route handlers authenticate; **services authorize** (CLAUDE.md: RBAC in the service layer).

```ts
// route.ts
export const GET = authRoute(({ req, actor }) => listLeads(actor, new URL(req.url).searchParams));

// leads.service.ts
export async function listLeads(actor: Actor, params: URLSearchParams) {
  requirePermission(actor, 'lead:read'); // 403 if the role lacks it
  const query = buildListQuery(params, LEAD_LIST_CONFIG);
  const scope = scopeFilter(actor, { ownerField: 'assignedTo', teamField: 'teamId' });
  return paginate(LeadModel, query, scope); // scope is AND-ed with client filters
}
```

## 4. Record-level scope

| Scope  | Roles                 | `scopeFilter` result                                  |
| ------ | --------------------- | ----------------------------------------------------- |
| `all`  | ADMIN, MARKETING      | `{}`                                                  |
| `team` | SALES_MANAGER, VIEWER | records of the actor's team **or** owned by the actor |
| `own`  | AGENT, PARTNER        | records owned by the actor                            |

A team-scoped user without a team degrades to `own`. A record outside the scope returns **404**, not 403, so existence is not revealed. The client can never widen the scope with filters (it is AND-ed on the server). For the `users` collection the "owner" is the user itself (`ownerField: '_id'`).

## 5. Cookie and CORS setup for two separate Next.js apps

`apps/web` and `apps/api` are separate Next.js apps (ports 3000 and 3001 in development). The refresh cookie belongs to the **API** (`Path=/api/auth`, `HttpOnly`, `Secure`, `SameSite`). Pick one topology:

### A. Same-origin proxy (recommended, what `apps/web/next.config.ts` does today)

The browser only talks to the web origin; `rewrites()` forwards `/api/*` to the API. The cookie is first-party, no CORS is involved, `SameSite=Lax` (default) is enough.

```
COOKIE_SAMESITE=lax
APP_URL=https://app.example.com          # also counts as a trusted Origin for cookie endpoints
```

### B. Sibling subdomains (`app.example.com` + `api.example.com`)

Same _site_, different _origin_. The browser calls the API directly.

```
# api
CORS_ALLOWED_ORIGINS=https://app.example.com     # exact origin, no wildcard
COOKIE_SAMESITE=lax                              # same site: Lax works
COOKIE_DOMAIN=                                   # leave empty (host-only cookie) unless you really need to share
COOKIE_SECURE=true
APP_URL=https://app.example.com
```

```ts
// web: every call to the API
await fetch('https://api.example.com/api/auth/login', {
  method: 'POST',
  credentials: 'include', // send/receive the cookie cross-origin
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password }),
});
// authenticated calls: Authorization: Bearer <accessToken kept in memory>
```

The API answers with `Access-Control-Allow-Origin: <that exact origin>` and `Access-Control-Allow-Credentials: true` (never `*`; a wildcard is rejected at startup). `Allow-Headers` includes `Authorization`, `Content-Type`, `Idempotency-Key`, `X-Request-Id`.

### C. Different registrable domains (`app.com` + `api.net`)

The cookie becomes third-party: `COOKIE_SAMESITE=none` + `COOKIE_SECURE=true` (the API refuses `none` without Secure). Third-party cookies are being phased out by browsers: prefer A or B.

### Frontend rules

1. Keep the access token **in memory** (a variable / React state), never `localStorage`. On page load call `POST /api/auth/refresh` to get one.
2. When a call returns `401 TOKEN_EXPIRED`, call refresh **once** (share one in-flight promise across concurrent requests), then retry.
3. `401 REFRESH_TOKEN_INVALID` ⇒ go to the login screen.
4. Local plain-http development: Chrome and Firefox accept `Secure` cookies on `localhost`; Safari does not. For Safari set `COOKIE_SECURE=false` in the root `.env` (never allowed in production).

### CSRF on cookie endpoints

`refresh` and `logout` are authenticated by the cookie, so they check `Origin`: if present it must be in `CORS_ALLOWED_ORIGINS` or equal to the `APP_URL` origin, otherwise `403 UNTRUSTED_ORIGIN`. This sits on top of `SameSite` and of the fact that responses are only readable by CORS-allowed origins. All other endpoints use a `Bearer` header, which a cross-site form cannot set.

## 6. Configuration

| Variable                               | Default                 | Notes                                                                                                                       |
| -------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `JWT_ACCESS_SECRET`                    | **required**            | ≥ 32 chars. `pnpm dev` generates one into the root `.env` if missing. Placeholder-looking values are rejected in production |
| `JWT_ISSUER` / `JWT_AUDIENCE`          | `re-crm-api` / `re-crm` | Verified on every token                                                                                                     |
| `REFRESH_TOKEN_TTL_DAYS`               | 30                      | Sliding                                                                                                                     |
| `REFRESH_FAMILY_MAX_DAYS`              | 90                      | Absolute cap per login                                                                                                      |
| `REFRESH_COOKIE_NAME`                  | `refresh_token`         |                                                                                                                             |
| `COOKIE_SECURE`                        | `true`                  | Must be `true` in production                                                                                                |
| `COOKIE_SAMESITE`                      | `lax`                   | `lax`, `strict`, `none`                                                                                                     |
| `COOKIE_DOMAIN`                        | unset                   | Host-only cookie unless set                                                                                                 |
| `APP_URL`                              | `http://localhost:3000` | Reset/invite links, trusted Origin                                                                                          |
| `AUTH_RATE_LIMIT_LIMIT` / `_WINDOW_MS` | 10 / 60000              | Per IP, per endpoint                                                                                                        |
| `TRUST_PROXY`                          | `false`                 | Needed behind a proxy, otherwise every client shares the IP `unknown` and one rate-limit bucket                             |

The access-token lifetime (15 min), lockout (5 attempts / 15 min), reset (30 min) and invite (72 h) lifetimes are constants in `packages/shared/src/auth.ts` on purpose: they are part of the security policy, not deployment knobs.

## 7. Audit log

`AuditLog` is append-only (the model rejects updates and deletes). It records `auth.login`, `auth.login_failed` (with a reason such as `bad_password`, `unknown_user`, `locked`, `account_locked`), `auth.logout`, `auth.logout_all`, `auth.refresh_reuse_detected`, `auth.password_changed`, `auth.password_reset_requested`, `auth.password_reset`, `user.created`, `user.invited`, `user.updated`, `user.deactivated`, `user.reactivated`, `user.roles_changed` (before/after), `user.team_changed`. Each row has actor, target, IP, user agent and request id. Mutations write their audit row **in the same transaction** as the change. `metadata` is sanitized: keys that look like passwords, tokens, hashes, emails or phones are dropped, so a failed login for an unknown address stores no address.

Indexes (documented on the models): `users {email} unique, {phone} unique partial, {teamId,status}, {status,createdAt}`; `refreshtokens {tokenHash} unique, {familyId}, {userId,revokedAt}, TTL {expiresAt}`; `passwordtokens {tokenHash} unique, {userId,purpose}, TTL {expiresAt}`; `auditlogs {createdAt}, {actorId,createdAt}, {targetType,targetId,createdAt}, {action,createdAt}`. In production `autoIndex` is off, so create them with a migration step before the first deploy.

## 8. Security notes: threats considered and mitigations

| #   | Threat                                | Mitigation                                                                                                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Credential stuffing / brute force** | Account lockout (5 → 15 min), per-IP rate limit on every auth endpoint, argon2id makes each guess expensive, `change-password` also counts wrong current passwords                                                                                                                                                                                                                  |
| 2   | **Password database leak**            | argon2id (m=19 MiB, t=2, p=1, per-hash salt, parameters stored in the hash so they can be raised). `passwordHash` is `select: false`, never in DTOs, logs or audit                                                                                                                                                                                                                  |
| 3   | **User enumeration**                  | Same 401 message for unknown email / wrong password / invited user; a dummy argon2 verification equalizes timing; `forgot-password` always returns the same 200; the disabled-account error is only shown after a correct password. _Residual:_ the 429 lock response confirms an account exists after 5 tries (accepted trade-off for usability)                                   |
| 4   | **Stolen / forged access token**      | HS256 pinned (no `alg: none`, no algorithm confusion), `iss`/`aud`/`typ`/`exp` enforced, 15 min life, secret ≥ 32 chars validated at startup. User is re-read from the DB each request, so deactivation, role change and password change apply immediately. Tokens issued before a password change are rejected                                                                     |
| 5   | **XSS stealing tokens**               | Refresh token is `HttpOnly` (JS cannot read it). Access token lives in memory only. API responses are JSON with a locked-down CSP and `nosniff`                                                                                                                                                                                                                                     |
| 6   | **Stolen refresh token / replay**     | Rotation on every use; only the hash is stored; reuse of a rotated token revokes the entire family and is audited; absolute family lifetime; logout, logout-all, password change/reset and deactivation revoke sessions                                                                                                                                                             |
| 7   | **Refresh race / double spend**       | Atomic single-document claim; concurrent duplicates cannot both succeed (tested with parallel requests)                                                                                                                                                                                                                                                                             |
| 8   | **CSRF on cookie endpoints**          | `SameSite`, cookie `Path=/api/auth` (never sent to business endpoints), Origin allowlist check (`UNTRUSTED_ORIGIN`), Bearer header for everything else, no wildcard CORS                                                                                                                                                                                                            |
| 9   | **Reset-token attacks**               | 256-bit random token, hashed at rest, 30 min expiry, single use enforced atomically (parallel use: one wins), newest link only, token in URL fragment, answer never reveals the account, reset signs out all sessions and unlocks the account, whole reset is one transaction                                                                                                       |
| 10  | **Privilege escalation**              | Permission map in one shared file, checked in the service layer; only ADMIN can assign roles; cannot remove your own admin role, deactivate yourself, or remove/deactivate the last active admin; role changes audited with before/after                                                                                                                                            |
| 11  | **IDOR / horizontal access**          | `scopeFilter` is AND-ed into every scoped query; out-of-scope records return 404; client filters cannot widen scope; list sort/filter fields are whitelisted                                                                                                                                                                                                                        |
| 12  | **NoSQL injection**                   | Every body/query/param passes the operator sanitizer then zod (`email: { "$ne": null }` is rejected before it reaches Mongo); emails are validated strings                                                                                                                                                                                                                          |
| 13  | **Secrets in logs / responses**       | Pino redaction of password, token, email, phone, cookie, authorization; error logs carry name/code/frames, never messages; audit metadata sanitized; the console email adapter masks the recipient and refuses to run in production. A test runs a whole auth lifecycle and asserts no password, token, hash, email or phone appears in any log line, and no secret in any response |
| 14  | **Session fixation / token mix-up**   | Every login creates a new family and token; `typ: at+jwt` blocks use of other JWTs; refresh tokens are opaque, not JWTs                                                                                                                                                                                                                                                             |
| 15  | **Tampering with audit trail**        | `AuditLog` is append-only at the model layer; audit rows are written in the same transaction as the change                                                                                                                                                                                                                                                                          |
| 16  | **Weak secrets / misconfiguration**   | Startup validation: JWT secret length, `COOKIE_SECURE` forced in production, `SameSite=None` requires Secure, wildcard CORS rejected                                                                                                                                                                                                                                                |
| 17  | **Oversized / malformed requests**    | Body size limit, strict zod schemas, password max 128 chars (bounds argon2 CPU)                                                                                                                                                                                                                                                                                                     |

### Known limitations (deliberately out of scope or accepted)

- **Logout is not instant for access tokens**: an already-issued access token works until it expires (≤ 15 min) after `logout`/`logout-all`. Deactivation and password changes _are_ instant. Add a session lookup to `authenticate()` if instant logout is required.
- **Rate limiter is per process** (in-memory). With several API instances use a Redis implementation of `RateLimiter`. Behind a proxy, set `TRUST_PROXY=true` or all clients share one bucket.
- **No MFA, no OAuth/SSO, no CAPTCHA**, no breached-password (HIBP) check.
- **Emails are sent directly through `EmailProvider`, not via the outbox**: reset/invite tokens must not be stored in clear in an outbox row. If emails must be retried, encrypt the payload or enqueue "send reset for user X" and generate the token in the worker.
- **Teams** are only an id on the user; there is no `Team` collection yet.
- **Last-admin protection** is checked inside a transaction but is best effort under heavy concurrent admin edits.
- **Refresh tokens are not bound to a device/IP**; IP and user agent are stored for audit only.
