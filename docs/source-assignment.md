# Source-based lead assignment

A rule sends the new leads of one Meta ad, ad set, campaign or lead form (or one website form) to one agent.
Nothing is changed inside Meta.

## Which rule wins

1. Rules are tried by type: `AD`, then `ADSET`, then `CAMPAIGN`, then `FORM`. A priority never lifts a rule above
   a more specific type.
2. Between rules for the same source, the lowest `priority` wins, then the oldest rule.
3. Only live rules count: `active`, not deleted, and now between `validFrom` and `validTo`. The time that counts is
   when the lead is assigned, not when the person filled in the form.
4. No rule: the general rules decide ([lead-domain.md](lead-domain.md#assignment)). A website form with its own
   assignment uses that after the source rules.

The rules apply to Meta webhook leads, leads recovered by the daily check, CSV imports, website forms, and
`auto: true` bulk assignment. All of them call `decideOwners` in `apps/api/src/services/assignment-engine.ts`.

They do **not** apply when:

- the lead already exists. A second delivery, a re-import or a returning person never changes the owner, and never
  gives an owner to an existing lead without one (use "Assign waiting leads" for those);
- the import names an owner for the whole file, or automatic assignment is off for that import;
- the master switch (`enabled` in `PUT /api/assignment-rules`) is off. The page shows a warning then.

Website leads carry the form key and UTM values but no Meta ad id, so only `FORM` rules (key `lf_...`) match them.

## When the agent is away

The agent cannot take a lead when deactivated, deleted, without the AGENT or SALES_MANAGER role, or on leave
(`onLeaveUntil` is in the future). Then the rule's `fallback` decides:

| Fallback      | Who gets the lead                                                      |
| ------------- | ---------------------------------------------------------------------- |
| `ROUND_ROBIN` | The next active AGENT, not on leave, in the rule agent's team          |
| `MANAGER`     | The active SALES_MANAGER of that team (in turn when there are several) |
| `UNASSIGNED`  | Nobody. Managers see it among the unassigned leads                     |

An agent without a team, or a team with nobody free, leaves the lead unassigned. It does not go on to the general
rules. The team's sales managers are notified (administrators when the team has none), once per rule for a group of
imported leads, with the number of leads.

## Permissions

| What                                                      | Needs         | Roles                                   |
| --------------------------------------------------------- | ------------- | --------------------------------------- |
| Rules, unmatched sources, assign waiting leads, set leave | `lead:assign` | ADMIN, SALES_MANAGER                    |
| Results per agent and source                              | `report:read` | ADMIN, MARKETING, SALES_MANAGER, VIEWER |
| Notifications                                             | signed in     | everyone, only their own                |

A sales manager can only make and change rules for agents in their own team. They see that a rule of another team
exists, without the agent's name. The numbers in reports count only leads the reader may see.

## Endpoints

| Endpoint                                 | Notes                                                                        |
| ---------------------------------------- | ---------------------------------------------------------------------------- |
| `GET/POST /api/source-rules`             | List is paginated, `filter[matchType]`                                       |
| `PATCH/DELETE /api/source-rules/:id`     | Delete is a soft delete                                                      |
| `GET /api/source-rules/sources`          | `matchType`. Sources already seen on leads and forms, for the picker         |
| `GET /api/source-rules/unmatched`        | `days` (default 30, at most 365)                                             |
| `POST /api/source-rules/assign-existing` | `{ matchType, metaId, agentId, dryRun }`. Only counts unless `dryRun: false` |
| `GET /api/reports/agent-sources`         | `days`, `by` (`AD`, `ADSET`, `CAMPAIGN`, `FORM`)                             |
| `GET /api/notifications`                 | Also returns `unread`                                                        |
| `POST /api/notifications/read`           | `{ ids? }`. Without ids: all of them                                         |
| `PUT /api/users/:id/leave`               | `{ until }`, or `null` to end the leave                                      |

`/api/assignment-rules` is still the general configuration.

## Reports

Both use the first touch of leads created in the period.

- **Unmatched sources**: a lead counts when no live rule matches it at any level. It is listed once, under its most
  specific source.
- **Results per agent and source**: by the lead's current owner. _Qualified_ = ever reached Qualified or a later
  sales stage, _site visits_ = ever reached Site Visit Done, even if the lead was lost afterwards. Leads without the
  chosen source id are left out.

## Data

| Collection         | Indexes                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `assignmentrules`  | `{ matchType, metaId, priority }` (find the rules of a lead); `{ createdAt: -1 }` (list) |
| `notifications`    | `{ userId, createdAt: -1 }`; `{ userId, readAt }` (unread); TTL on `createdAt`, 90 days  |
| `leadattributions` | also `{ 'firstTouch.adId' }`, `{ 'firstTouch.adsetId' }`, `{ 'firstTouch.formId' }`      |

Audit entries: `assignment_rule.created`, `.updated`, `.deleted`, `user.leave_changed`, and `lead.auto_assigned` for
every automatic assignment, with the rule id (`null` when a general rule decided). Notifications hold ids and source
names only. The lead's name is looked up when they are read, and is hidden when the reader may no longer see the lead.
