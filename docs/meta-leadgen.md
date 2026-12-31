# Meta Lead Ads: setup guide and how it works

> **Needs verification against current Meta documentation.** Everything about Meta in this guide
> (permissions, menu names, versions, limits) was read from Meta's documentation in December 2026
> and has **not** been tried with a live Meta app. Meta changes these often. Before you go live, check each
> step marked **[verify]** against the pages listed under [Sources](#sources).

Leads from Facebook and Instagram lead forms arrive by webhook, are fetched from the Graph API by
the worker and are created through the same service as every other lead, so duplicates, assignment,
attribution and consent behave the same. A daily check imports anything the webhook missed.

## 1. What you need

- A Meta app of the Business type, connected to the business that owns the page **[verify]**.
- A person with the ADVERTISE task on the Facebook page, to create the token **[verify]**. If the
  business restricts lead access (Leads Access Manager), that person and the app need access there too.
- The API reachable from the internet over HTTPS with a valid certificate.
- The **worker** running. The webhook only stores the notification; the worker imports the lead.

## 2. Permissions of the Meta app **[verify]**

| Permission              | Why                                                       |
| ----------------------- | --------------------------------------------------------- |
| `leads_retrieval`       | read the leads                                            |
| `pages_manage_metadata` | subscribe the page to the app's webhook                   |
| `pages_show_list`       | find the pages a person manages                           |
| `pages_read_engagement` | read the page                                             |
| `ads_management`        | listed by Meta for lead and ad details                    |
| `pages_manage_ads`      | listed by Meta for reading a page's forms and their leads |

Pages of other businesses need App Review and Advanced Access. While the app is in development mode,
only leads sent by people who have a role in the app are delivered.

## 3. Server settings

Set these for **both** the API and the worker (they share the root `.env`), then restart both.

| Variable                        | Default                      | Notes                                                                                     |
| ------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------- |
| `SECRETS_ENCRYPTION_KEY`        | none                         | 32 random bytes, base64. `pnpm setup:env` creates one. Encrypts the access tokens.        |
| `META_APP_SECRET`               | none                         | App dashboard, Settings, Basic. Checks webhook signatures.                                |
| `META_WEBHOOK_VERIFY_TOKEN`     | none                         | Any long random text (16 characters or more). You type the same text into Meta in step 4. |
| `META_GRAPH_API_VERSION`        | none                         | For example `v27.0`. Take the current version from Meta's changelog **[verify]**.         |
| `PUBLIC_API_URL`                | see `.env.example`           | Public address of the API. The webhook address shown in the app is built from it.         |
| `META_LEAD_FIELDS`              | see `apps/api/src/config.ts` | Fields requested for each lead. Change it if Meta renames or refuses one **[verify]**.    |
| `META_GRAPH_BASE_URL`           | `https://graph.facebook.com` | Only for tests.                                                                           |
| `META_GRAPH_TIMEOUT_MS`         | `10000`                      | Per Graph API call.                                                                       |
| `META_RECONCILE_INTERVAL_HOURS` | `24`                         | How often each page is compared with Meta.                                                |
| `META_RECONCILE_LOOKBACK_HOURS` | `72`                         | How far back it looks. Goes back further by itself after an outage (at most 90 days).     |
| `META_TOKEN_WARNING_DAYS`       | `14`                         | Warn this many days before a token expires.                                               |
| `META_MAINTENANCE_INTERVAL_MS`  | `60000`                      | Worker: how often it looks for due checks.                                                |

Keep a safe copy of `SECRETS_ENCRYPTION_KEY`. If it is lost or changed, stored tokens cannot be read:
use **Replace token** for every page. Without the first four settings the feature is off, and the
page **Meta lead ads** names what is missing.

## 4. Connect

1. **Webhook** **[verify]**: in the Meta app dashboard add the Webhooks product and choose the object
   _Page_. Callback URL: the address shown on **Meta lead ads** (`https://<api>/api/webhooks/meta`).
   Verify token: your `META_WEBHOOK_VERIFY_TOKEN`. Save, then subscribe to the field `leadgen`.
2. **Token** **[verify]**: create a long-lived access token for the page with the permissions above. A system
   user of the business is the usual choice, because its token does not depend on one person's login.
3. **In the CRM** (ADMIN): **Meta lead ads**, **Connect a page**; enter the page ID, app ID and
   token. The CRM checks the token with Meta, stores it encrypted, and subscribes the page. If you
   give a user token and Meta returns the page's own token, the page token is stored.
4. **Form questions**: after the first check (about a minute) the page's forms are listed. Open each
   one, check which question fills which lead field, and save.
5. **Consent**: sending the form is recorded as marketing consent (`consent.marketing`, source
   `meta_lead_form`, the form id, and Meta's `created_time` as its time). Exception: if the person left
   a checkbox of the form unticked, no consent is recorded. So every form you connect must tell people
   what they agree to. Turn on the WhatsApp switch only if the form asks for that too. Without consent
   nothing is sent to Meta or by WhatsApp for that lead.
6. **Test** with Meta's Lead Ads Testing Tool **[verify]**. Meta's own dummy leads show up as
   "Ignored (test lead)" and are not added to the CRM. To see a real lead arrive, fill the form with
   a real phone number.

## 5. How it works

```
Meta --POST--> /api/webhooks/meta: check signature, store WebhookEvent + outbox job, answer 200
worker:  fetch lead -> map answers -> create or merge lead + attribution -> mark event processed
worker:  daily per page: list leads on Meta -> queue the missing ones
worker:  daily per page: check the token -> alert ADMINs
```

- **Signature**: HMAC-SHA256 of the raw body with the app secret, compared in constant time. A wrong or
  missing one gets 401 and nothing is stored.
- **Once per lead**: `WebhookEvent.leadgenId` is unique, the job has the dedupe key of the lead, and
  the lead itself keeps `metaLeadId`. A second delivery, a retry or a CSV import of the same lead does
  not create or merge it again.
- **Order**: events may arrive in any order. First and last touch follow the time the form was sent.
- **Answers** are stored in `lead.extraAnswers` as `{ key, rawValue, label, value, field }`: `key` and
  `rawValue` are what Meta sent, `label` and `value` have spaces instead of underscores. `field` names
  the lead field the answer was read into (timeline, budget, location, flat size), or is null.
- **Reading answers**: English and Bangla ("৩ মাসের মধ্যে" becomes `within_3_months`, "৫০-৬০ লাখ" a budget
  range). An answer that cannot be read for certain stays an extra answer; nothing is guessed.
- **Unknown questions** are kept in the lead's extra information and added to the form's question list.
- **An unconfirmed form** uses an automatic guess, so no lead waits for the mapping.
- **Retries**: 8 attempts with growing delays. A rate limit waits as long as Meta asks and does not use up an
  attempt. After that the job is _failed_ and is listed on the page with its reason.
- **Not retried automatically**: a lead with no valid phone number. Correct the mapping, then retry.
- **Tokens**: AES-256-GCM, bound to the page, never returned by the API, sent in a header with
  `appsecret_proof`. Logs and errors hold only codes, never Meta's message text.

### Who may do what

| Action                                               | Permission        | Roles by default                        |
| ---------------------------------------------------- | ----------------- | --------------------------------------- |
| See the page and the failed leads                    | `campaign:read`   | ADMIN, MARKETING, SALES_MANAGER, VIEWER |
| Edit a form's mapping and consent                    | `campaign:manage` | ADMIN, MARKETING                        |
| Connect, replace token, disconnect, retry, check now | `settings:manage` | ADMIN                                   |

### API

`GET|POST /api/webhooks/meta` (public). Under `/api/integrations/meta`: `GET /`, `POST /connections`,
`DELETE /connections/:id`, `POST /connections/:id/reconcile`, `GET /failed-jobs`,
`POST /failed-jobs/retry`, `POST /failed-jobs/:id/retry`, `GET /forms`, `PUT /forms/:id`.

### Collections and indexes

| Collection        | Holds                                                                                      | Indexes                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `metaconnections` | page, app, encrypted token, status, expiry, next checks; soft delete (the token is erased) | `{pageId}` unique while not deleted, `{nextReconcileAt}`, `{nextTokenCheckAt}` |
| `webhookevents`   | one row per lead id: ids, status, resulting lead; no personal data                         | `{leadgenId}` unique, `{receivedAt: -1}`                                       |
| `metaforms`       | questions, mapping, consent switches                                                       | `{formId}` unique                                                              |
| `metasyncruns`    | result of each daily check                                                                 | `{connectionId, startedAt: -1}`, TTL 90 days on `startedAt`                    |
| `outboxevents`    | the jobs (`destination: meta_leadgen`); `failed` is the dead-letter list                   | plus `{destination, status, updatedAt: -1}`                                    |

## 6. When something is wrong

| What you see                        | What to do                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| "Missing settings"                  | Set the named variables for API and worker, restart both.                                                          |
| Meta cannot verify the callback URL | The API must be public over HTTPS, and the verify token must match exactly.                                        |
| Webhook calls get 401               | `META_APP_SECRET` belongs to another app, or a proxy changes the body.                                             |
| Leads stay "Waiting to be imported" | The worker is not running, or Meta is limiting requests (it continues by itself).                                  |
| "Token not accepted"                | **Replace token**. Failed leads of the page are then tried again by themselves.                                    |
| "Meta refused the request"          | A permission or lead access is missing, or the lead was deleted. Correct it, then **Retry**.                       |
| "Page is not subscribed"            | Give the token `pages_manage_metadata`, then **Replace token**. Until then leads arrive only with the daily check. |
| "No valid phone number"             | Map the right question to **Phone** under **Form questions**, then **Retry**.                                      |

Token alerts go to every active ADMIN by email, and a warning is shown on their dashboard. **The project
has no production email provider yet, so in production only the dashboard warning works** until one is added.

### Repair leads imported by an older version

Fixes missing consent and raw answers of leads this import created or added to. Leads from CSV files are
left alone, and so is any consent, timeline or other value a person entered. It sends nothing to Meta.
`ADMIN_EMAIL` must name an active ADMIN.

```
pnpm --filter @re-crm/api meta:backfill                  # dry run: counts and five examples
pnpm --filter @re-crm/api meta:backfill --confirm-apply  # writes, one audit entry per lead
```

The old import did not store whether a checkbox was left unticked, so the repair cannot see that. If a
form has optional checkboxes, check those leads on Meta before you apply.

## 7. Limits **[verify]**

- Meta retries a failed webhook for about 36 hours, then drops it. The daily check covers longer outages.
- Leads can be read from Meta for a limited time (often given as 90 days; not confirmed in the pages read).
- Lead calls are rate limited per page, based on its number of leads in the last 90 days.

## Sources

Read in December 2026:

- [Webhooks for leadgen](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-leadgen/)
- [Webhooks: getting started](https://developers.facebook.com/docs/graph-api/webhooks/getting-started)
- [Lead ads: webhooks quickstart](https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/lead-ads/quickstart/webhooks-integration.md)
- [Lead ads: retrieving leads](https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/lead-ads/retrieving)
- [Graph API rate limits](https://developers.facebook.com/docs/graph-api/overview/rate-limiting/)
- [Graph API changelog](https://developers.facebook.com/documentation/development/graph-api/changelog)

Not stated in those pages, so check them first: the lead fields `ad_name`, `adset_name`, `campaign_name` and
`platform`; that the signature is a hex HMAC of the raw body; the exact minimum set of permissions.
