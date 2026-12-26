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
pnpm setup:env      # creates .env (root, holds MONGODB_URI) and per-app env files; pnpm dev also does this

# 3. Start MongoDB (single-node replica set, so transactions work)
pnpm db:memory     # in-memory replica set on :27017, keep it running in its own terminal
# Docker is disabled for now: docker-compose.yml is commented out (re-enable in a later step)

# 4. Run everything
pnpm dev
```

Open <http://localhost:3000>: the home page calls `GET /api/health` and should show **Healthy**.
You can also hit <http://localhost:3001/api/health> directly.

## Scripts (run from the repo root)

| Script           | Purpose                                                          |
| ---------------- | ---------------------------------------------------------------- |
| `pnpm dev`       | Run api, web and worker in watch mode                            |
| `pnpm build`     | Build all packages                                               |
| `pnpm lint`      | ESLint (zero warnings allowed)                                   |
| `pnpm typecheck` | `tsc --noEmit` in every package                                  |
| `pnpm test`      | Vitest unit/integration tests with coverage (shared, api, etc.)  |
| `pnpm test:e2e`  | Playwright smoke test (starts its own in-memory DB, api and web) |
| `pnpm db:memory` | Start an in-memory MongoDB replica set (no Docker)               |

<!-- Docker disabled for now: `pnpm db:up` / `pnpm db:down` return when docker-compose.yml is re-enabled -->

| `pnpm seed` | Seed the database (placeholder until models exist) |

First e2e run: `pnpm --filter @re-crm/web exec playwright install chromium`.
Tests use `mongodb-memory-server`, which downloads a MongoDB binary on first use.

## Configuration

Each app has a `.env.example`. Config is validated with zod at startup and the process **fails fast**
naming the missing or invalid variables (never their values). Schemas live in each app's
`src/config.ts`, built on `parseEnv` from `packages/shared`.

## Backend building blocks

Shared API infrastructure (errors, `withApi`, validation, rate limit, pagination, idempotency, outbox) is
documented in [docs/backend-foundation.md](docs/backend-foundation.md).

Authentication, users and RBAC (login, refresh rotation, roles, cookie/CORS setup, security notes)
are documented in [docs/auth.md](docs/auth.md).

## Conventions

- Conventional commits are enforced (commitlint). Lint-staged runs ESLint + Prettier on commit.
- API envelope: `{ success, data, error: { code, message, details } }`.
- CI (`.github/workflows/ci.yml`): install, lint, format check, typecheck, test, build, then e2e.

## Troubleshooting

- `Invalid configuration for ...`: copy the `.env.example` files (step 2).
- Home page says "API unreachable": the api is not running, or `API_URL` in `apps/web/.env.local` is wrong.
- Home page says "Unhealthy": MongoDB is not running (step 3).
