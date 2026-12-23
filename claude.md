# RE-CRM: Project Rules

## Product

Real estate CRM and marketing intelligence platform. It captures leads (Meta Lead Ads, website, WhatsApp, manual, partners), runs the sales pipeline, ties every lead to its ad, sends stage outcomes back to Meta (Conversions API), and recommends boosting changes from real outcome data.

## Stack

- Monorepo (pnpm workspaces): apps/api (Next.js App Router, route handlers as backend), apps/web (Next.js App Router, Tailwind, shadcn/ui), apps/worker (Node + TypeScript, Agenda on MongoDB), packages/shared (zod schemas, enums, types, permission map).
- Database: MongoDB with Mongoose (replica set, so transactions work).
- Auth: JWT. Short-lived access token plus rotating refresh token in an httpOnly, Secure, SameSite cookie.
- Language: TypeScript strict mode. No `any`.

## Architecture rules

- Layers: route handler -> service -> repository/model. Route handlers stay thin. Business rules live in services.
- Every input is validated with zod from packages/shared. The same schemas are used by the frontend.
- API response shape: { success, data, error: { code, message, details } }. Lists are paginated with a whitelist for sort and filter fields.
- Every collection has timestamps, soft delete where users can delete, and documented indexes.
- Domain events (lead.created, lead.stageChanged, booking.created) go through an internal event layer. Anything that must reach an external system (Meta, WhatsApp, email) uses a transactional outbox plus a worker with retries and backoff.
- Config comes from environment variables validated at startup. No secrets in code.

## Security and privacy

- Follow OWASP ASVS basics: RBAC checked in the service layer, rate limiting, strict CORS allowlist, security headers, NoSQL injection sanitizing, safe file upload.
- Phone numbers are stored in E.164 (+880...). Never log tokens, passwords, phone numbers or emails (logger redaction is on).
- Sensitive actions write an AuditLog entry.
- Consent is stored per lead. Do not send data to Meta or messages on WhatsApp without consent.
- Meta and WhatsApp API versions and field requirements come from environment config and the official documentation. Do not hardcode them.

## Quality rules (Definition of Done)

- Tests: Vitest for unit and integration (mongodb-memory-server for DB tests), Playwright for critical end-to-end flows. Target at least 80% coverage on services.
- Write tests for the happy path, validation errors, permission errors, edge cases and race conditions.
- Lint, typecheck, tests and build must all pass before a step is finished.
- UI: mobile-first, accessible (keyboard, labels, contrast), English and Bangla (i18n), loading, empty and error states on every screen.

## Working method

1. Read this file and the existing code. Briefly plan before coding.
2. Implement only the current step. Do not build features from later steps.
3. If something is unclear, choose the safest reasonable option and state it as an assumption. Do not stop to ask unless blocked.
4. Keep commits small with conventional commit messages.

## Final report (end of every step)

- Summary of what was built
- Files created or changed
- Commands to run it
- Test results (paste real command output)
- Assumptions made
- Known gaps or risks
- Suggested manual QA checklist for me
