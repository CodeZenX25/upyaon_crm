# Web foundation (apps/web)

Design system, app shell, auth screens and the reusable pieces every later screen builds on.
Backend contract: [auth.md](auth.md) and [backend-foundation.md](backend-foundation.md).

## Map

| Area         | Where                                                      |
| ------------ | ---------------------------------------------------------- |
| Routes       | `src/app/(auth)/*` (public), `src/app/(app)/*` (signed in) |
| Shell        | `src/components/shell/*` (sidebar, bottom nav, topbar)     |
| UI kit       | `src/components/ui/*` (shadcn/ui style, Radix + Tailwind)  |
| Auth         | `src/auth/auth-provider.tsx`, `src/auth/guards.tsx`        |
| API client   | `src/lib/api/client.ts`, `src/lib/api/endpoints.ts`        |
| i18n         | `messages/en.json`, `messages/bn.json`, `src/i18n/*`       |
| Data table   | `src/components/data/*`                                    |
| Forms        | `src/components/forms/*`, `src/lib/zod-issues.ts`          |
| Feature code | `src/features/<feature>/*` (login, users admin, ...)       |

## Theme (light and dark)

Colors are CSS variables in `src/app/globals.css` (`:root` and `.dark`), exposed to Tailwind as
`bg-background`, `text-muted-foreground`, `bg-primary`, `border-input`, and so on. `next-themes` switches
the `dark` class (Light / Dark / System in the user menu). Every foreground/background pair was chosen for
WCAG AA contrast in both themes, and axe runs on both (`e2e/a11y.spec.ts`).

Use the tokens, never raw palette colors, so dark mode keeps working. Add new tokens next to the existing ones.

## App shell and navigation

- Desktop: sidebar (`md` and up). Mobile: bottom navigation. Both render `NAV_ITEMS` from
  `src/components/shell/nav-items.ts`, so there is one list to edit.
- The phone bottom bar shows at most five entries. With more, it shows the first four and a "More" sheet with
  the rest (`splitMobileNav`), so the order of `NAV_ITEMS` decides what is one tap away.
- `DataTable` shows rows as labelled cards below `lg`, with a "Sort by" list instead of the column headers.
  The first column is the card's title; give the buttons column the id `actions` so it gets the full width.
- `e2e/mobile-layout.spec.ts` opens every screen at 320, 390 and 768 px and fails if anything needs sideways
  scrolling. Add new screens to its `PAGES` list.
- Add a screen: create `src/app/(app)/<path>/page.tsx`, add a `NAV_ITEMS` entry with the `permission` that
  should see it, and wrap the page in `<RequirePermission permission="...">`.
- The skip link, landmarks (`nav`, `main`, `header`) and `aria-current="page"` are in `app-shell.tsx`.

### Route guards (read this)

The access token lives **in memory only**, and the refresh cookie is `HttpOnly` with `Path=/api/auth`, so
Next.js server code never sees a session. Guards are therefore client-side:

- `(app)/layout.tsx` wraps everything in `RequireAuth`: anonymous visitors go to `/login?next=<path>`,
  and the login page returns them there (`safeNext` only allows same-site paths: no open redirect).
- `RequirePermission` hides a page from roles that lack a permission and shows a "no access" state.

These guards are a UX layer. **The API enforces the same permission map on every request**
(`packages/shared/src/permissions.ts`), and `e2e/rbac.spec.ts` proves an AGENT gets 403 from `/api/users`.
Never put secrets or data in a page's static HTML on the assumption that the guard hides it.

## i18n (English and Bangla)

- All user-facing text lives in `messages/en.json` and `messages/bn.json` (next-intl). The locale is a
  cookie (`NEXT_LOCALE`), so URLs are identical in both languages. The language switcher is in the topbar and
  on the auth screens.
- Components: `const t = useTranslations('users')` then `t('title')`. Server components use
  `getTranslations` from `next-intl/server`.
- **Enforced**: ESLint rule `react/jsx-no-literals` fails the build on text written directly in `.tsx`.
  `src/i18n/messages.test.ts` fails if the two files differ in keys or `{placeholders}`, if any value is empty,
  or if an API error code has no message.
- API errors: the UI never shows the server's `message`. `useErrorMessage()` maps `error.code` to
  `errors.<CODE>` (unknown codes fall back to `errors.UNKNOWN`).
- Validation: the shared zod schemas carry English API messages, so the UI maps each zod issue to a key in the
  `validation` namespace (`src/lib/zod-issues.ts`). An empty field is always "required".
- Add a language: add `messages/<code>.json`, add the code to `LOCALES` in `src/i18n/config.ts`, and extend the
  parity test.
- Not translatable by design: the PWA manifest (static, cannot follow a cookie) and the `RE` glyph in the
  generated iOS icon.

## Auth provider

`<AuthProvider>` (mounted in the root layout) owns one `ApiClient` and exposes `useAuth()`:

```tsx
const { status, user, permissions, scope, can, login, logout, api, sessionEnded } = useAuth();
if (can('lead:create')) { ... }
```

- On first load it calls `POST /api/auth/refresh`; the httpOnly cookie becomes an in-memory access token
  (`status`: `loading` then `authenticated` or `unauthenticated`).
- It refreshes again 60 s before the token expires. `permissions`/`scope` come from the shared role map using
  the roles the server returned.
- `sessionEnded` is true when a signed-in session died without the user asking (refresh failed), so the login
  page can say so.

## API client

```ts
const { api } = useAuth();
const page = await api.listUsers({ page: 1, pageSize: 20, sort: '-createdAt', status: 'active' });
```

- Every endpoint is a typed function in `src/lib/api/endpoints.ts`: request bodies use the shared zod types,
  responses are validated with the shared response schemas (`PublicUserSchema`, `paginatedSchema`, ...), so
  contract drift fails loudly instead of rendering garbage.
- **401 handling**: refresh once, retry once. Concurrent 401s share one in-flight refresh (rotating refresh
  tokens would otherwise look like token reuse and revoke the family). If the refresh is rejected the session is
  cleared and the guard sends the user to `/login`. A network failure during refresh does not log anyone out.
- Errors are always `ApiClientError { code, status, details }`. Network failures use code `NETWORK`.
- `auth: false` requests (login, forgot/reset) never refresh, so a wrong password is not retried.
- To add an endpoint: add a function in `endpoints.ts` (and a response schema in `packages/shared` if needed).

## Forms

```tsx
const {
  register,
  handleSubmit,
  formState: { errors },
} = useForm<LoginBody>({
  resolver: zodResolver(LoginBodySchema, tValidation),
});
<Field label={t('email')} error={errors.email?.message} required>
  {(c) => <Input {...c} type="email" {...register('email')} />}
</Field>;
```

`Field` wires label, hint and error to the control (`aria-invalid`, `aria-describedby`). Use the same shared
schema the API uses; wrap it only for UI-specific input handling (see `features/users/schemas.ts`).
Server failures go in an `<Alert tone="error">` using `useErrorMessage()`. Toasts: `toast.success(t('...'))`
(sonner). Destructive actions use `<ConfirmDialog>`.

## DataTable (server-side)

```tsx
const table = useServerTable<PublicUser, { status: string }>(
  (p, signal) => api.listUsers({ page: p.page, pageSize: p.pageSize, sort: p.sort, status: p.filters.status }, signal),
  { filters: { status: '' }, sort: '-createdAt' },
);
<DataTable caption=... columns=... rows={table.data?.items ?? []} loading={table.loading} error={...}
  sort={table.params.sort} onSortChange={table.setSort} page=... onPageChange={table.setPage} toolbar={...} />
```

`useServerTable` refetches on every page/sort/filter change, resets to page 1 when sort or filters change, and
aborts the previous request so a slow stale response never overwrites a newer one. Sort/filter fields must be on
the API's whitelist. `DataTable` handles loading skeletons, empty, error with retry, `aria-sort`, and a keyboard
focusable scroll region on narrow screens. Use `EmptyState`, `ErrorState` and `LoadingState`
(`components/states.tsx`) for the same three states elsewhere.

## Admin: users

`/admin/users` (needs `user:read`): list with status/role filters, sorting, pagination; create (password or
invite email), edit (name, email, phone, roles), deactivate/reactivate with confirmation. Buttons appear only
when the role has the matching permission (`user:create`, `user:update`, `user:assignRole`,
`user:deactivate`). You cannot deactivate yourself (no button; the API refuses it too).
Team assignment has no UI yet because there is no Team collection.

## PWA and mobile basics

- `src/app/manifest.ts` (standalone, theme color), SVG icon in `public/icon.svg`, generated PNG
  `apple-icon.tsx` for iOS, viewport with `viewport-fit=cover`, safe-area padding on the bottom bar, 40 px+
  touch targets.
- There is **no service worker** yet, so the app is installable-looking but not offline-capable. Offline support
  is a later decision.

## Testing

| What                              | Where                                                                                   |
| --------------------------------- | --------------------------------------------------------------------------------------- |
| Unit and component (Vitest + RTL) | `src/**/*.test.ts(x)`: API client, auth provider, DataTable, resolver, i18n files, etc. |
| End-to-end and accessibility      | `e2e/*.spec.ts` (Playwright, desktop and mobile projects, `@axe-core/playwright`)       |

`pnpm test` runs Vitest. `pnpm test:e2e` starts an in-memory MongoDB, the API and the web app on throwaway
ports, creates an admin and an agent (`e2e/global-setup.ts`), and runs every spec. First run:
`pnpm --filter @re-crm/web exec playwright install chromium`.

Lighthouse: `pnpm --filter @re-crm/web build`, start it with `next start`, then
`npx lighthouse http://localhost:<port>/login --only-categories=accessibility`.
