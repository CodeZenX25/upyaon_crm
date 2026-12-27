# RE-CRM

Real estate CRM and marketing intelligence platform. Monorepo (pnpm workspaces):

| Path              | What                                                  | Dev port |
| ----------------- | ----------------------------------------------------- | -------- |
| `apps/api`        | Next.js App Router, route handlers as the backend     | 3001     |
| `apps/web`        | Next.js App Router + Tailwind frontend                | 3000     |
| `apps/worker`     | Node + TypeScript background worker (jobs come later) | -        |
| `packages/shared` | zod schemas, enums, types, config helpers             | -        |

Project rules live in [CLAUDE.md](CLAUDE.md).

## Quick start (about 5 minutes)

Prerequisites: Node 22+, pnpm 12 (version pinned via `packageManager`) (`corepack enable`), and nothing else (Docker is disabled for now).

```bash
# 1. Install (also sets up git hooks)
pnpm install

# 2. Create env files
pnpm setup:env      # creates the single root .env (MONGODB_URI, API_URL, JWT secret); pnpm dev also does this

# 3. Start MongoDB (single-node replica set, so transactions work)
pnpm db:memory     # in-memory replica set on :27017, keep it running in its own terminal
# Docker is disabled for now: docker-compose.yml is commented out (re-enable in a later step)

# 4. Run everything
pnpm dev
```

```powershell
# 5. In a second terminal: create the first admin (there is no public sign-up)
$env:ADMIN_EMAIL='you@company.com'; $env:ADMIN_PASSWORD='a long passphrase'; pnpm --filter @re-crm/api admin:create
```

Open <http://localhost:3000> and sign in with that admin. The dashboard shows the API status (**Healthy**).
You can also hit <http://localhost:3001/api/health> directly.

## Scripts (run from the repo root)

| Script           | Purpose                                                         |
| ---------------- | --------------------------------------------------------------- |
| `pnpm dev`       | Run api, web and worker in watch mode                           |
| `pnpm build`     | Build all packages                                              |
| `pnpm lint`      | ESLint (zero warnings allowed)                                  |
| `pnpm typecheck` | `tsc --noEmit` in every package                                 |
| `pnpm test`      | Vitest unit/integration tests with coverage (shared, api, etc.) |
| `pnpm test:e2e`  | Playwright e2e + axe (starts its own in-memory DB, api and web) |
| `pnpm db:memory` | Start an in-memory MongoDB replica set (no Docker)              |

| `pnpm seed` | Seed the database (placeholder until models exist) |

<!-- Docker disabled for now: `pnpm db:up` / `pnpm db:down` return when docker-compose.yml is re-enabled -->

First e2e run: `pnpm --filter @re-crm/web exec playwright install chromium`.
Tests use `mongodb-memory-server`, which downloads a MongoDB binary on first use.

## Configuration

All apps share one root `.env` (see `.env.example`). Config is validated with zod at startup and the process **fails fast**
naming the missing or invalid variables (never their values). Schemas live in each app's
`src/config.ts`, built on `parseEnv` from `packages/shared`.

## Backend building blocks

Shared API infrastructure (errors, `withApi`, validation, rate limit, pagination, idempotency, outbox) is
documented in [docs/backend-foundation.md](docs/backend-foundation.md).

Authentication, users and RBAC (login, refresh rotation, roles, cookie/CORS setup, security notes)
are documented in [docs/auth.md](docs/auth.md).

## Meta Lead Ads

Setup guide (app permissions, webhook, tokens, troubleshooting): [docs/meta-leadgen.md](docs/meta-leadgen.md).
The worker must be running for leads to arrive.

## Frontend building blocks

The web app shell, i18n (English/Bangla), auth provider, API client, DataTable and form conventions are
documented in [docs/web-foundation.md](docs/web-foundation.md).

## Inventory

Projects, blocks and units, the unit status state machine, atomic holds, CSV import, stats and the
hold-expiry worker job are documented in [docs/inventory.md](docs/inventory.md).

## Lead domain

The lead model, pipeline, de-duplication, assignment, activities and stage moves are documented in
[docs/lead-domain.md](docs/lead-domain.md).

Lead capture (website forms with a public endpoint and generated snippets, manual sources, CSV import)
is documented in [docs/lead-capture.md](docs/lead-capture.md).

Leads of a given ad, ad set, campaign or form can go to a given agent, with notifications and reports:
[docs/source-assignment.md](docs/source-assignment.md).

## Conventions

- Conventional commits are enforced (commitlint). Lint-staged runs ESLint + Prettier on commit.
- API envelope: `{ success, data, error: { code, message, details } }`.
- CI (`.github/workflows/ci.yml`): install, lint, format check, typecheck, test, build, then e2e.

## Troubleshooting

- `Invalid configuration for ...`: run `pnpm setup:env` (step 2).
- Cannot sign in at all: no user exists yet. Create the first admin (step 5).
- Dashboard says "API unreachable": the api is not running, or `API_URL` in the root `.env` is wrong.
- Dashboard says "Unhealthy": MongoDB is not running (step 3).
