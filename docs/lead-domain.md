# Lead domain

The lead record, its pipeline, de-duplication, assignment, activities and stage moves. This step is
backend only (`apps/api`, `packages/shared`). Capture channels (Meta, website, WhatsApp) and the UI come later.

## Collections and indexes

Every collection has `createdAt` / `updatedAt`. Unique and partial indexes are created by Mongoose
(`autoIndex` is on outside production; run `Model.syncIndexes()` in a deploy step for production).

### `leads` (soft delete)

| Index                                                                                         | Why                                                                  |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `{ primaryPhone: 1 }` **UNIQUE**, partial: `primaryPhone` is a string and `deletedAt` is null | The de-duplication guard. A deleted or merged lead frees its number. |
| `{ phoneKeys: 1 }` (multikey)                                                                 | Find a duplicate on ANY of a lead's numbers in one query.            |
| `{ emails: 1 }` (multikey)                                                                    | Search by exact email.                                               |
| `{ nameKey: 1 }`                                                                              | Case-insensitive name prefix search.                                 |
| `{ ownerId: 1, createdAt: -1 }`                                                               | "My leads" (own scope), newest first.                                |
| `{ teamId: 1, createdAt: -1 }`                                                                | Team scope.                                                          |
| `{ stage: 1, createdAt: -1 }`, `{ source: 1, createdAt: -1 }`                                 | Board columns and source filters.                                    |
| `{ ownerId: 1, nextFollowUpAt: 1 }`                                                           | "My follow-ups due".                                                 |
| `{ createdBy: 1 }`                                                                            | A creator keeps seeing what they entered (scope rule below).         |
| `{ projectInterestIds: 1 }` (multikey)                                                        | Leads interested in a project.                                       |
| `{ mergedInto: 1 }`, partial: `mergedInto` is an ObjectId                                     | What was merged into a lead.                                         |
| `{ deletedAt: 1 }` (soft delete plugin)                                                       | Soft-delete filter.                                                  |

Phones: `phones[]` is the full list (`e164`, `primary`, `suspicious`, `verified`). `primaryPhone` repeats
the primary so the unique index can guard it. `phoneKeys` repeats every number.

### Other collections

| Collection           | Indexes                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `leadattributions`   | `{ leadId }` **UNIQUE**; `{ 'firstTouch.campaignId' }`; `{ 'lastTouch.campaignId' }`; `{ 'lastTouch.fbclid' }` partial (string) |
| `stagehistories`     | `{ leadId, at: -1 }` (a lead's timeline); `{ to, at: -1 }` (who reached a stage, when)                                          |
| `leadactivities`     | `{ leadId, occurredAt: -1 }`; `{ actorId, occurredAt: -1 }`                                                                     |
| `leadfilters`        | `{ ownerId, nameKey }` **UNIQUE** (no two saved filters with one name)                                                          |
| `pipelineconfigs`    | `{ key }` **UNIQUE** (one document, key `default`)                                                                              |
| `assignmentconfigs`  | `{ key }` **UNIQUE** (one document)                                                                                             |
| `assignmentrules`    | see [source-assignment.md](source-assignment.md)                                                                                |
| `notifications`      | see [source-assignment.md](source-assignment.md)                                                                                |
| `assignmentcounters` | `{ key }` **UNIQUE** (round-robin positions, bumped with `$inc`)                                                                |

## Phone normalization (`packages/shared/src/phone.ts`)

`normalizePhone(input)` accepts `01XXXXXXXXX`, `1XXXXXXXXX`, `8801XXXXXXXXX`, `+8801XXXXXXXXX`,
`008801XXXXXXXXX`, `+880 (0)1XXX-XXXXXX`, spaces, dashes, dots, brackets and Bangla digits, and returns the
E.164 value, the operator, or a reason it is invalid (`empty`, `too_long`, `invalid_characters`,
`invalid_length`, `invalid_operator`, `not_mobile`, `unsupported_format`). The operator digit must be 3-9.
Numbers of other countries need a `+` or `00` and 8-15 digits.

Fake-number heuristics flag (but do not reject) numbers such as `01711111111`, `01712345678`, `01712121212`:
`all_same_digit`, `repeated_run`, `sequential`, `repeating_pattern`, `low_variety`. The flag is stored per phone
(`suspicious`) so reports and agents can see it. Real VIP numbers exist, so the system never refuses on it.

## Pipeline

Default stages (key: label): `new` New, `contacted` Contacted, `qualified` Qualified, `site_visit_scheduled`
Site Visit Scheduled, `site_visit_done` Site Visit Done, `negotiation` Negotiation, `booking` Booking,
`sold` Sold, `lost` Lost, `nurture` Nurture.

`PipelineConfig` (`GET/PUT /api/pipeline`, write needs `settings:manage`) holds, per stage, the label, the
**required fields** to enter it, the **SLA minutes** and the **allowed next stages**. Order of `stages` is the
pipeline order. The default:

| From                 | May move to                                      | Required to ENTER the target             |
| -------------------- | ------------------------------------------------ | ---------------------------------------- |
| new                  | contacted, lost, nurture                         | contacted: owner                         |
| contacted            | qualified, lost, nurture                         | qualified: budgetMax, projectInterestIds |
| qualified            | site_visit_scheduled, negotiation, lost, nurture | site_visit_scheduled: nextFollowUpAt     |
| site_visit_scheduled | site_visit_done, qualified, lost, nurture        |                                          |
| site_visit_done      | negotiation, site_visit_scheduled, lost, nurture |                                          |
| negotiation          | booking, site_visit_scheduled, lost, nurture     | booking: projectInterestIds              |
| booking              | sold, negotiation, lost                          |                                          |
| sold                 | (final)                                          |                                          |
| lost                 | contacted, nurture                               | lost: **lostReason (always)**            |
| nurture              | contacted, qualified, lost                       | nurture: nextFollowUpAt                  |

SLA minutes: new 15, contacted 1440, qualified 2880, site_visit_scheduled 1440, site_visit_done 2880,
negotiation 10080, booking 10080, nurture 43200, sold/lost none. `GET /api/leads/:id` returns `slaDueAt` and
`slaBreached` (stage entered + SLA, only for open stages).

### Stage change (`POST /api/leads/:id/stage`)

Body: `{ stage, lostReason?, note?, fields?, expectedStage? }`. In one transaction: check the move is allowed
(409 `INVALID_STATE_TRANSITION`, `details.allowed` lists the valid targets), check the target's required fields
after applying `fields` (422 `STAGE_REQUIREMENTS_NOT_MET`, `details.missing`), write the lead with a filter on the
stage that was read, append a `StageHistory` row (with the time spent in the previous stage), write an audit
entry and the `lead.stageChanged` outbox event. Leaving Lost clears `lostReason`; entering Sold or Lost clears
`nextFollowUpAt`.

Concurrency: two simultaneous moves are serialized by the database. A move that was decided on a stage the
lead has since left is rejected when the caller sends `expectedStage` (409 `VERSION_CONFLICT`). Without it, each
request is validated against the stage at that moment, so two valid moves can both apply, one after the other.

### Outbox

`lead.stageChanged` and `lead.created` always run the in-process listeners. A row for the external destination
`meta_capi` is written only when the lead has marketing consent AND came from Meta (source `meta_lead_ad`, or a
`fbclid`/`fbc`/`fbp` in its touches). Payloads hold ids and stage keys only, never names, phones or emails. The
future delivery handler must check consent again before sending.

## De-duplication

1. All phones of a create are normalized. If any of them is already on a live lead (`phoneKeys`), the create
   becomes a **merge into that lead**: new facts fill gaps only (existing values are never overwritten),
   a touchpoint is appended, a system note activity is added, `duplicateCount` goes up, the newest explicit
   consent statement wins, and an audit entry `lead.duplicate_merged` is written. The API answers 200 with
   `duplicate: true` (201 for a new lead).
2. If the caller may not see that lead, the merge still happens but the response is `{ lead: null, duplicate: true }`.
3. Race: two creates with one phone at the same time. Both may pass the lookup; the unique index on
   `primaryPhone` lets exactly one insert. The other catches the duplicate-key error and retries as a merge.
   Tested with 12 parallel creates: one lead, eleven merges, twelve touchpoints.

## Merge (`POST /api/leads/:id/merge`, body `{ sourceId }`)

Needs `lead:assign` (managers, admins) and access to both leads. The source is merged INTO the lead in the path.
Every activity of the source moves to the survivor (and keeps `mergedFromLeadId`), touchpoints are combined and
first/last touch recomputed, phones/emails/tags/interests are added, the earlier `firstContactedAt` and later
`lastActivityAt` are kept, the newer consent wins, an unassigned survivor takes the source's owner. The source
stays as a record with `mergedInto` set and `primaryPhone: null` (its number is free again), and with its stage
history intact. Merged leads are hidden from lists and refuse further changes (409 `LEAD_MERGED`).

## Assignment

`AssignmentConfig` (`GET` needs `lead:assign`, `PUT /api/assignment-rules` needs `settings:manage`):
`enabled` (master switch), `defaultStrategy`, ordered `rules`. A rule has `match` (`sources`, `projectIds`),
`strategy`, `agentIds` (empty = every active AGENT), `teamId`, `maxOpenLeads`. The first enabled matching rule decides.

| Strategy      | Behaviour                                                                                             |
| ------------- | ----------------------------------------------------------------------------------------------------- |
| `round_robin` | An atomic counter walks the pool in id order. 1,000 leads over 7 agents: every agent gets 142 or 143. |
| `by_project`  | A rule for leads interested in given projects; round-robin inside the rule's agents.                  |
| `by_load`     | The agent with the fewest OPEN leads (not sold/lost); agents at `maxOpenLeads` are skipped.           |
| `manual`      | Leave the lead unassigned for a manager.                                                              |

On create: an explicit `ownerId` (needs `lead:assign`), else an AGENT who enters a lead keeps it, else the rules
choose (unless `autoAssign: false`). No eligible agent means the lead stays unassigned. Manual assign
(`POST /leads/:id/assign`) and bulk assign (`POST /leads/bulk-assign`, up to 200, `ownerId` or `auto: true`,
per-lead results) require an active AGENT or SALES_MANAGER; a team-scope manager may only assign inside their team.

Leads whose ad, ad set, campaign or form has a source rule go to that rule's agent before any of the rules above are
tried. See [source-assignment.md](source-assignment.md). People on leave are skipped by every automatic strategy.

## Activities

`POST/GET /api/leads/:id/activities`. Types `call`, `whatsapp`, `sms`, `email`, `note`, `visit`; each has its own
list of allowed `outcome` values; `durationSeconds` only for calls and visits; notes need text. Adding one moves
`lastActivityAt`, sets `firstContactedAt` on the first attempt to reach the lead (not for notes), and can set the
next follow-up. Activities cannot be in the future (5 minutes of clock skew allowed).

## Visibility

Role scope (`ROLE_SCOPE`): ADMIN and MARKETING see all, SALES_MANAGER and VIEWER the team, AGENT and PARTNER
their own. A lead is also visible to the person who entered it (`createdBy`), so a partner keeps seeing a
referral after it was assigned. Managers (with `lead:assign`) also see UNASSIGNED leads, because they triage them.
A team scope without a team falls back to own. Anything outside the scope answers 404, exactly like a missing
id. Scope is applied in the service layer with `$and`, so client filters can only narrow the result.

## Endpoints

`GET/POST /api/leads` | `GET/PATCH/DELETE /api/leads/:id` | `POST /api/leads/:id/assign|stage|merge` |
`GET/POST /api/leads/:id/activities` | `POST /api/leads/bulk-assign` | `GET/POST /api/lead-filters`,
`DELETE /api/lead-filters/:id` | `GET/PUT /api/pipeline` | `GET/PUT /api/assignment-rules`.

List query: `page`, `pageSize` (max 100), `sort` (`createdAt, updatedAt, name, score, nextFollowUpAt,
lastActivityAt, stageEnteredAt`), `filter[field]` on a whitelist (stage, source, ownerId, teamId, score,
createdAt, nextFollowUpAt, lastActivityAt, tags, projectInterestIds, phoneVerified, purpose, paymentMode,
lostReason, budgetMin, budgetMax), `search` (name prefix, any-format phone, exact email), `unassigned=true`,
`savedFilterId` (a saved query; parameters in the request override it).

## Assumptions

- `flatSize` is the wanted size in sqft. `score` is set manually (0-100); no scoring engine yet.
- Deleting a lead is ADMIN only (`lead:delete`) and frees its phone.
- A returning lead that was Lost or in Nurture is not moved automatically on a duplicate submission.
- `phoneVerified` can only be set by a future verification flow, never through the create/update bodies.
- By-load assignment can pick the same agent twice for two simultaneous creates; the next pick re-balances.
