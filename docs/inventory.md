# Inventory: projects, blocks and units

Property projects contain optional blocks, and blocks (or the project directly) contain units.
Bookings and payments are out of scope here.

## Who can do what

| Permission         | Roles                                                       |
| ------------------ | ----------------------------------------------------------- |
| `inventory:read`   | all roles                                                   |
| `inventory:manage` | ADMIN, MARKETING (create, edit, delete, import, set status) |
| `inventory:hold`   | ADMIN, SALES_MANAGER, AGENT (hold a unit, release own hold) |

A manager may release anyone's hold. Roles are checked in the service layer, not only in routes.

## API (all under `/api`, standard envelope)

| Method and path                                             | Purpose                                          |
| ----------------------------------------------------------- | ------------------------------------------------ |
| `GET/POST /projects`, `GET/PATCH/DELETE /projects/:id`      | Projects (paginated, whitelisted sort/filter)    |
| `GET/POST /projects/:id/blocks`, `PATCH/DELETE /blocks/:id` | Blocks                                           |
| `GET/POST /projects/:id/units`                              | Units (filter by status, block, unit type)       |
| `GET/PATCH/DELETE /units/:id`                               | One unit                                         |
| `POST /units/:id/hold` `{ minutes }`                        | Atomic hold                                      |
| `POST /units/:id/release`                                   | Release a hold                                   |
| `POST /units/:id/status` `{ status }`                       | Move to AVAILABLE, BOOKED or SOLD                |
| `POST /projects/:id/units/import?dryRun=true`               | CSV import (raw `text/csv` body)                 |
| `GET /inventory/stats?projectId=`                           | Counts by status and unit type, sold-out percent |

## Unit status state machine

```
AVAILABLE -> HELD, BOOKED
HELD      -> AVAILABLE, BOOKED
BOOKED    -> SOLD, AVAILABLE
SOLD      -> (terminal)
```

HELD is entered only through the hold endpoint. Every change writes an AuditLog entry. An illegal move
returns 409 `INVALID_STATE_TRANSITION`.

## Atomic holds

A hold is one `findOneAndUpdate` whose filter requires `status: AVAILABLE`, or `HELD` with an expired
`holdUntil`, inside a transaction. When several people hold the same unit at once, exactly one wins and
the rest get 409 `UNIT_NOT_AVAILABLE`. Because an expired hold can be taken over directly, a late worker
never blocks sales.

## CSV import

Columns: `unitNo, block, unitType, floor, sizeSqft, bedrooms, facing, price`. Required: `unitNo`, `floor`,
`sizeSqft`, `bedrooms`, `price`. Prices are whole BDT. Unit numbers are unique per project, ignoring case.

- File-level problems (empty, no rows, missing or duplicate columns, too many rows, unclosed quote)
  return 422 `IMPORT_FILE_INVALID` with `details.reason`.
- Row problems are reported per row and column (up to 2000, then `errorsTruncated`). Valid rows are
  imported in one transaction; invalid rows are skipped. `?dryRun=true` only validates.
- The UI wizard runs the dry run first, shows the problems and offers a downloadable error report
  (cells starting with `=`, `+`, `-`, `@` are prefixed so spreadsheets do not run them).
- Limits: `IMPORT_MAX_BYTES` (2 MiB) and `IMPORT_MAX_ROWS` (5000).

## Worker: hold expiry

`HoldExpiryJob` runs at start and then every `HOLD_EXPIRY_INTERVAL_MS`. Each expired unit is released in
its own transaction and logged as `unit.hold_expired`. Ticks never overlap and errors never stop the
loop. `HOLD_EXPIRY_BATCH_SIZE` caps one pass.

## Assumptions

- No limit on holds per user. SOLD is terminal. `soldOutPercent` counts SOLD only.
- No domain events or outbox messages are emitted for inventory yet.
