# Changelog

All notable changes to `@ackplus/nest-crud` and `@ackplus/nest-crud-request` are
documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/),
and the project adheres to [Semantic Versioning](https://semver.org/).

## [2.7.0] — 2027-01-02

The two pre-releases below, tested in a real application (API, two web portals and a
Flutter app). Full list of changes: the `2.7.0-beta.1` and `2.7.0-beta.2` sections.
No route, parameter, operator, option or export is removed; no client has to be updated.

- **One scope rule for every read and write:** `crudScope()` ([Scope](./docs/scope.md)). Optional; the older hooks keep working.
- **Filter values are converted by the column's type**; a value the column cannot hold is a `400`.
- **Security:** hidden fields no longer appear in create / update answers, and
  `beforeFindMany` also applies to the rows an aggregate list loads. Both affect every
  earlier version: upgrade if you use `@CrudHidden()` / `hiddenFields`, or a read hook that limits joined rows.
- **Aggregate lists are much faster** (30,000 rows: 504 ms to 12 ms on PostgreSQL, 1,865 ms to 3 ms on MySQL).

Before you upgrade: [Upgrading to 2.7](./MIGRATION.md#upgrading-to-27-values-by-column-type) and
[the measured comparison with 2.6](./docs/COMPATIBILITY-2.7.md).

### Changed since 2.7.0-beta.2

- Grouped `counts` come in the order of their key on every database, as they did in 2.6
  (beta.2 left the order open on MySQL).

## [2.7.0-beta.2] — 2027-01-02 (pre-release)

Published under the npm `beta` tag; `latest` stays 2.6.2. Use this instead of beta.1.

### Changed since 2.7.0-beta.1

- **The scope hook is `crudScope()`, not `scope()`.** An audit of real applications
  found one whose base service already has its own `protected scope(qb)` helper; with
  the beta it no longer compiled and, if forced, answered `500` / `403` on every
  request. No released version had the `scope()` name. The internal helpers added in
  2.7 are prefixed `crud…` for the same reason.
- **Scoped writes are faster.** The check that a saved row is inside the scope is part of
  the reload that follows every save, so a scope adds no statement to a create or an
  update. On MySQL a scoped delete, restore or update no longer reads every row of the
  scope first (200,000 rows: 122 ms to 5 ms for a single delete).
- `counts` uses `COUNT(DISTINCT …)` only when a relation is joined.
- **Aggregate lists are much faster.** Aggregates are computed for the rows of the page,
  not for every row, unless the request sorts or filters (`having`) by one. 30,000 rows:
  504 ms to 12 ms on PostgreSQL, 1,865 ms to 3 ms on MySQL.

### Security

- **`beforeFindMany` also applies to the rows an aggregate list loads.** A hook that
  narrows a joined relation or the selected columns was skipped when a request added
  `aggregates`, so the relation came back in full. Row filters were always applied. This
  affects every earlier version with aggregates. The hook now runs twice for such a list.
- **Create and update answers no longer contain hidden fields.** `@CrudHidden()` /
  `hiddenFields` were removed from every read, as documented, but the generated create,
  update and bulk routes answered with the whole saved row. This affects every earlier
  version. Hooks and the service's own return values still have the full row; a
  controller's `visibleFields` are kept.
- The minimum `qs` version has no known advisories.

### Fixed since 2.7.0-beta.1

- Aggregates, `$exists` and sorting by a relation work for entities in another database schema.

## [2.7.0-beta.1] — 2027-01-02 (pre-release)

Published under the npm `beta` tag for integration testing; `latest` stays 2.6.2.
`npm install @ackplus/nest-crud@beta`

See [Upgrading to 2.7](./MIGRATION.md#upgrading-to-27-values-by-column-type) for the results that change,
and [docs/COMPATIBILITY-2.7.md](./docs/COMPATIBILITY-2.7.md) for the measured comparison with 2.6.1 / 2.6.2.

### Added

- **`crudScope()`: one rule for who may see and change which rows**, applied to every read
  and write (lists, find-one, counts, aggregate lists, create, update, delete, restore,
  trash, bulk, reorder). Return a filter built from the request; `CrudScope.all` lifts
  the restriction on purpose, `CrudScope.none` hides everything, and a missing or
  incomplete rule (`undefined`, `{}`, a filter with an `undefined` value) is a `403`,
  never "everything". It is applied after the client's filter and after the read hooks,
  so neither can widen it. A service without `crudScope()` behaves as before.
  See [Scope](./docs/scope.md).
- A scope rule may go through a direct to-many relation, one-to-many or many-to-many
  (`{ 'memberships.userId': user.id }`), with same-row semantics. Writes check the
  scope in the statement that changes the row. On a controller whose service defines
  `crudScope()`, relations are closed to clients until listed in `query.allowedRelations`.
- Many-to-many relations work in `$exists` and in aggregates (they were refused).
- `visibleFields`: a controller may show (and filter on) a field that `hiddenFields` or
  `@CrudHidden()` hides for the entity, for example an admin controller beside a
  public one. `hiddenFields` itself is unchanged: it hides the field for the entity on
  every controller and through relations.
- `query.allowedRelations`: the only relations a client may load, filter or sort by,
  aggregate over or test with `$exists` on a controller. For controllers whose service
  has a `crudScope()`, since a relation leads to rows that scope does not cover.
- `CrudContext` and `CrudContextInterceptor`: the HTTP request of the route in
  progress, available to `crudScope()` and the hooks without being passed through every
  method. Every `@Crud()` controller sets it.

### Fixed

- **Options that were accepted and ignored now work:** `messages` on a controller,
  `select` (default columns), `debug`, `query.relations` (always-joined relations),
  `validation: false`, and a global `validation`, `query` or `debug`. A per-controller
  option placed in the global config (`softDelete`, `dto`, …) logs a warning.
- **Bulk create / update without a DTO validate their items** like the single routes
  validate a body; a bulk update item needs its id.
- **Swagger describes ids from the entity's primary key**: a number for numeric keys,
  plain text for other keys, a UUID only for UUID keys. Lists of numeric ids are no
  longer required to be text.
- `$exists` on a hidden relation is refused like any hidden field.
- **A controller method that shares a trash route's name is not a route when soft
  delete is off.** A method called `restore` or `deleteFromTrash` on a controller
  without `softDelete` was registered as that HTTP route.
- **A handler inherited from a base class works on every controller that inherits it.**
  The controllers shared one function, so its route, guards and Swagger entry were
  overwritten: one controller answered `404` and guards could land on the wrong one.

### Changed

- **Filter values are converted by the column's type**, not by how they look. Text
  columns keep text (`"12"`, `"true"`, `"null"` are those words), number / boolean /
  date columns accept the usual spellings, and a value the column cannot hold is a
  `400` naming the field instead of a database error. Long digit strings for `bigint`
  / decimal columns keep every digit. The same rules apply to relation columns,
  `having`, and per-aggregate filters. See [Value types](./docs/querying.md#value-types).

- **One filter step for every read.** Lists, find-one, counts and aggregate lists now
  build "which rows match" (soft-delete flags, joins a filter needs, `where`) in the
  same code. Visible effect: an aggregate list that filters on a relation missing from
  `relations` answers `400` naming the relation (it was a `500`).
- **A sorted list is stable across pages.** When a request (or a hook) sorts a list,
  the order now ends with the primary key, so rows that tie on the sort key can no
  longer repeat or go missing between pages. Lists with no `order`, and lists sorted
  by a computed column a hook selects, are unchanged.
- **One field resolver.** Every part of the package that needs to know what a field
  path means (filter, order, select, join, aggregate, counts) now asks the same
  function, instead of walking the entity metadata separately. No request changes its
  result; the duplicated lookups that caused the 2.6.0 bugs are gone.
- **Embedded columns** (`@Column(() => Address) address`) can be filtered, selected and
  sorted by their path (`address.city`). Filtering already worked; select and order
  built the wrong column.
- `min` / `max` over a `money` column are returned as numbers, like other numeric
  columns; over a `point` or `interval` column they are no longer converted.
- The package no longer depends on `lodash` (it used three one-line functions).

### Tests

- The full suite runs on NestJS 12 / TypeORM 1.x / class-validator 0.15 in CI (it was a
  smoke test only). NestJS 12 ships ES modules, so that job runs Jest in its ES-module
  mode (`pnpm -C packages/nest-crud test:esm`). Test entities use TypeORM's
  `Relation<T>` type, which is what entities with circular relations need under ES
  modules.

## [2.6.2] — 2027-01-01

The same code as 2.6.1; only the declared dependency range changes.

### Fixed

- **NestJS 10 apps can install the package without a peer-dependency conflict.** The
  declared range for `@nestjs/swagger` was `^10 || ^11 || ^12`, but there is no Swagger
  10: NestJS 10 uses Swagger 7 or 8. The range is now `^7.1 || ^8 || ^11 || ^12`. The
  code already worked there; the full suite passes on NestJS 10 with Swagger 7 and the
  smoke test with Swagger 8.

### Tests

- A CI job runs the full suite on the oldest supported stack (Node 20, NestJS 10,
  Swagger 7, TypeORM 0.3.21, class-validator 0.14.1) on SQLite, PostgreSQL and MySQL.
- `operators-matrix.spec`: the result of every filter operator is pinned on all three
  databases, and a new operator without an entry fails the test.
- `clients/fixtures/query-cases.json`: one set of cases that both the JavaScript and
  the Dart query builder must produce, read by both test suites.

## [2.6.1] — 2027-01-01

### Fixed

- **A global `maxPerPage` is applied.** A limit set with `NestCrudModule.forRoot` /
  `CrudConfigService.load` was ignored by every controller declared before that call,
  which is the normal import order: the default (5000) had been fixed when `@Crud` ran.
  The limit is now read per request. A limit set on the controller still wins.
- **A custom DTO is validated by the package's own pipe.** The pipe passed a
  validation group, and class-validator then skips every rule that has no group, so
  `dto.create` / `dto.update` were only checked if the app added a global
  `ValidationPipe`. With `validation: { whitelist: true, forbidNonWhitelisted: true }`
  (the README example) every request was refused. A DTO is now validated as written,
  on the single and the bulk routes. A DTO that uses validation groups keeps the group
  rules.
- `beforeCounts` receives the counts request as its second argument (it was always
  `undefined`).
- Clients (`@ackplus/nest-crud-request`, `nest_crud_request` for Dart):
  - `mergeOptions()` kept nothing that `where()`, `addRelation()` or `having()` had
    built. It now keeps the query and merges into it; a deep merge replaces arrays.
  - A string value starting with `$` (`'$100'`) was sent as an operator. Only known
    operator names are operators.
  - A query saved with `toObject()` / `toJson()` can be loaded again with
    `new QueryBuilder(saved)`; `select` / `order` were double-encoded and aggregates
    dropped.
  - `relations` may be a single name; `where` may be a list of conditions.
  - JS: the options object passed in is copied, not changed.
  - Dart: a `DateTime` value is sent as an ISO 8601 UTC string (it threw);
    `toQueryParameters()` encodes lists and maps as JSON.

### Changed

- JS client: `where('status', undefined)` adds no condition (it sent an empty one,
  which the server ignores, so the result is the same). Documented as the way to write
  an optional filter; use `null` to match empty values.

### Upgrading

- If you set a global `maxPerPage`, requests above it are now refused with `400`. Check
  that no screen asks for more rows than your limit.
- If you use `dto.create` / `dto.update` without a global `ValidationPipe`, bodies that
  break the DTO's rules are now refused with `400`.
- The Swagger document shows a maximum for `take` only when the controller sets
  `maxPerPage` itself.

## [2.6.0] — 2027-01-01

See [Upgrading to 2.6](./MIGRATION.md#upgrading-to-26-query-fixes) for the results that change.

### Fixed

- **Bulk update works with a `whitelist` validation pipe** (#28). `PUT /bulk` finds
  each row by `item.id`, but items were validated with the update DTO, which normally
  has no `id`: with `forbidNonWhitelisted` every request was refused
  (`bulk.0.property id should not exist`), and with `whitelist` alone the id was
  stripped and the request answered 200 having changed nothing. Items are now
  validated with the update DTO **plus a required id**; an item without one is a `400`.
  Controllers without an update DTO are unchanged.
- **Mistakes in `relations` / `order` answer `400`, not `500`** (#30): an unknown
  relation (top level or nested), an unknown order field, and ordering by a relation
  column whose relation isn't loaded (the message says which relation to add).
  Ordering by a column or select a read hook adds still works.
- **404 messages no longer expose the query** (#29). `delete`, `restore` and
  `deleteFromTrash` answered `<Entity> with criteria {…} not found`, which included
  conditions a scope hook had added. They now answer `Record not found`.

- **Columns whose database name differs from the property name can be filtered.**
  With `@Column({ name: 'item_code' }) code` (or a snake_case naming strategy),
  `where={"code":…}` failed with a database error, as did `counts` grouped by such a
  column, an aggregate over one, and ordering an aggregate list by one. All of them
  now use the database column name.
- **Numeric strings in a filter keep their text.** `"007"`, a phone number with a
  leading zero or a 20-digit code was turned into a number, so it never matched (and
  `$startsWith: "01"` searched for `1%`). A numeric string becomes a number only when
  nothing is lost (`"12"` → 12).
- **A text column is compared as text.** A value such as `7` reaches the server as a
  number, and MySQL compares a text column with a number numerically, so
  `where={"code":"7"}` also returned `007` and `7abc`. A number aimed at a text column
  (`varchar`, `text`, `uuid`, …) is now sent as text. Found by running the tests on a
  real MySQL.
- **`null` in a filter matches.** `{ note: null }` and `{ note: { $eq: null } }` produced
  `= NULL`, which matches nothing; they now mean `IS NULL`, and `$ne: null` means
  `IS NOT NULL`. An array as the value means `IN` (`$ne` → `NOT IN`).
- `{ $isNull: false }` now means `IS NOT NULL` (it meant `IS NULL`); the same for
  `$isNotNull`, `$isTrue`, `$isFalse`.
- **`counts` does not count a row twice** when the filter joins a to-many relation,
  quotes identifiers for the connected database (it used `"`, so on MySQL every
  `counts` request failed with a syntax error),
  and **refuses a hidden column as `groupByKey`** (the groups listed its values).
- More request mistakes answer `400` instead of `500`: filtering by a relation column
  whose relation isn't in `relations`, an unknown `select` field, a `select` that isn't
  an array, an `order` that isn't an object, a direction other than `ASC` / `DESC`. A
  negative `skip` is treated as 0.
- `findOne` uses `createFindQueryBuilder()` like the list routes, so an overridden
  builder applies to it too.
- Client (`@ackplus/nest-crud-request`): `where('field', null)`, `where('field', new Date())`
  and `where('field', [])` threw a `TypeError`; they now send `$eq`.

### Tests

- The query tests run on real **MySQL 8.4** and **PostgreSQL 16** as well as SQLite
  (`TEST_MYSQL_URL` / `TEST_PG_URL`), and CI now starts both databases, so the
  database-specific tests are no longer skipped there.
- Fixed random test failures on macOS (a `404`, a wrong status code or
  `Parse Error: Expected HTTP/` on an arbitrary request): supertest started the app on
  every interface on a random port, and another local program listening on that port
  number on `127.0.0.1` answered instead. Test apps now listen on `127.0.0.1`.
  Test timeouts are 20 s (unit) and 30 s (end-to-end) so a busy machine doesn't fail them.
- `pnpm -C packages/nest-crud smoke`: boots a real app from the built package in plain
  Node, builds its Swagger document and calls every kind of route. It caught a Swagger
  failure in this release's bulk-update change before it shipped.

### Added

- **NestJS 12, TypeORM 1.x and class-validator 0.15 are supported** (peer ranges
  widened; NestJS 10 / 11 and TypeORM 0.3 keep working). Checked on every change by a
  CI job that installs the newest versions and runs a smoke test of the built package
  on SQLite, PostgreSQL and MySQL; the full test suite also passes on TypeORM 1.1.
  NestJS 12 needs Node 20.19+.
- `messages.notFound` — set the text of every 404 (per app, like the other messages).

## [2.5.2] — 2026-10-20

Sums on the counts route and a soft-delete fix. All packages release together at
this version.

### Added

- **Sums on the counts route.** `GET {resource}/get/counts?groupByKey=status&sum=total`
  returns `[{ status, count, total }]` plus overall `sum: { total }`, using the same
  filter — no custom endpoint for summary cards. Repeat `sum` for several columns;
  only visible numeric columns are accepted (`400` otherwise). Without `groupByKey`
  the reply is `{ total, sum }`.

### Fixed

- **`$exists` / `$notExists` and aggregates skip soft-deleted related rows.** Their
  correlated subqueries had no `deletedAt IS NULL`, so an order whose only invoice was
  soft-deleted still matched `{ invoices: { $exists: true } }`, and aggregate counts
  and sums included deleted children — unlike a loaded relation, which hides them.
  Sorting an aggregate list by a to-one relation column follows the same rule.

## [2.5.1] — 2026-10-18

Small addition on the 2.x line. All packages release together at this version.

### Added

- **Aggregate lists can sort by a to-one relation column.** With `aggregates` in the
  request, `order` only accepted aggregate aliases and the record's own columns, so
  sorting e.g. products-with-counts by `productCategory.name` returned `400` (plain
  lists already allowed it). A column of a many-to-one relation, or the owning side
  of a one-to-one, is now accepted — it has one value per row, so it is selected via
  a one-row subquery with no join or row fan-out. One-to-many columns and hidden
  fields are still refused with `400`.

## [2.5.0] — 2026-10-10

A second AI-assistant skill, for client projects. All packages release together at
this version.

### Added

- **AI skill for `@ackplus/nest-crud-request`.** A scenario-based guide for frontend
  / client code: building queries with `QueryBuilder`, every operator, which route
  fits which screen, counts via `filter`, aggregates, trash views, bulk calls, long
  queries and common mistakes. Ships inside the package; install with
  `npx @ackplus/nest-crud-request add-skill` (same `--tool` options as the server
  one). Also at `/skill-request.md` on the docs site.

### Changed

- The server skill's client section is now a short pointer to the client skill.

## [2.4.0] — 2026-10-10

A malformed-id fix and an optional bulk-size cap. All packages release together at
this version.

### Fixed

- **A malformed id no longer causes a `500`.** For a UUID primary key, an id that
  isn't UUID-shaped made Postgres raise an error: every by-id route answered `500`,
  and one bad id in `PUT /bulk` or `DELETE /delete/bulk` failed the whole request.
  Such an id is now treated as "not found" — `404` on `findOne` / `update` /
  `delete` / `restore` / `deleteFromTrash`, and skipped by the bulk routes and
  `reorder`.

### Added

- **`maxBulkSize`** — `@Crud({ maxBulkSize })` or `NestCrudModule.forRoot({ maxBulkSize })`
  caps the items in one bulk request (`createMany`, `updateMany`, `deleteMany`,
  `deleteFromTrashMany`, `restoreMany`, `reorder`); a larger request gets `400`.
  Unlimited by default, as before.
- AI skill: a "use the generated API first" table, the bulk rules (skips, cap,
  malformed ids), and `ctx` on `beforeCreate` / `beforeUpdate`; the controller
  property only has to be *named* `service` (it need not be public).

## [2.3.0] — 2026-10-10

Bulk-route hook fix and an AI-assistant skill. All packages release together at this
version.

### Fixed

- **Bulk hooks no longer run on the wrong side of the transaction.** `updateMany`
  and `createMany` save inside one transaction but called every hook without its
  entity manager, so a hook using `this.repository` ran on another connection:
  - an `afterUpdate` / `afterSave` that **wrote to the row being updated** waited
    forever on the transaction's own lock (the request never answered);
  - a hook that **read** the row saw the values from before the change.

  After-hooks (`afterSave`, `afterCreate`, `afterUpdate`) now run **after the
  transaction commits**, as they already did for single `create` / `update`.
  Before-hooks receive the transaction's manager as `context.manager`.
- Docs: the client builder class is `QueryBuilder` (one example called it
  `RequestQueryBuilder`).

### Added

- **AI-assistant skill.** A short, scenario-based guide to using the package
  correctly ships inside it (`skills/nest-crud/SKILL.md`). Install it into a project
  with `npx @ackplus/nest-crud add-skill` (`--tool claude | cursor | agents |
  copilot | all`); nothing is written at `npm install` time. Also published at
  `/skill.md` with an `/llms.txt` index on the docs site. See
  [AI assistants](./docs/ai-assistants.md).
- GitHub bug-report issue template.
- `CrudSaveContext.manager` — the transaction's `EntityManager`, set for
  `createMany` / `updateMany`.
- `beforeCreate(data, request?, context?)` and `beforeUpdate(data, oldData?, context?)`
  now receive the same `CrudSaveContext` as `beforeSave`. Existing overrides keep
  working.

### Changed

- In `createMany` / `updateMany`, an after-hook that throws no longer rolls back the
  saved rows (they are already committed) — the same as single `create` / `update`.
  Do work that must be atomic with the save in a before-hook through
  `context.manager`.
- `createMany` runs its before-hooks one item at a time instead of concurrently, so
  hooks can safely query through `context.manager`.

## [2.2.0] — 2026-09-25

Security hardening of the write path, plus hook context for updates. All packages
release together at this version.

Released as a **minor**: the behaviours removed below were never documented or
supported, and every existing hook, route and client call keeps working. Most apps
upgrade with no code changes — see [Upgrading](#upgrading-to-220) below and the
[migration guide](./MIGRATION.md#upgrading-to-22-security-hardening-of-writes).

### Security

- **`create` / `createMany` always insert.** A body `id` passed the column filter
  and `repository.save()` treated it as "update this row": a `POST` carrying another
  tenant's id **overwrote that row** and moved it into the caller's tenant. A child
  row sent with an id (one-to-many, or the inverse side of a one-to-one) was
  re-parented and rewritten the same way. The generated primary key and the
  create / update / delete date and version columns are now dropped from the row
  and, recursively, from owned child rows **before** any hook runs. References
  (many-to-one objects, `...Id` columns, many-to-many links, the owning side of a
  one-to-one) keep their ids, so linking to existing rows works as before.
- **Updates can no longer rewrite server-managed columns.** A `PUT` body's
  `deletedAt` soft-deleted the row (bypassing the delete route, its guards and
  hooks) and `createdAt` backdated it. Update bodies now drop the create / update /
  delete date and version columns.
- **`reorder` goes through `beforeMutate`** like every other mutation (it wrote by
  raw id), so a tenant scope there also scopes reorder: ids outside the scope are
  not written. With the default (no-op) `beforeMutate` nothing changes.

### Added

- **Hook context on saves.** `beforeSave(data, request?, context?)` gets a third,
  optional argument `CrudSaveContext` — `{ action, oldData? }`. For `update` /
  `updateMany`, `oldData` is the stored row as loaded before the change, so a hook
  can merge a partial body or enforce "locked after confirm" rules without loading
  the row again. Existing two-argument overrides keep working.
- **`stripServerManagedFields(metadata, body)`** exported — the same create rule for
  your own (non-CRUD) create paths.
- **`prepareCreateData(data)` / `prepareUpdateData(data, oldData)`** — overridable
  service methods where the sanitizing happens (e.g. to keep client-generated ids).

### Changed

- On `update` / `updateMany`, the payload hooks receive now carries the **stored
  row's primary key** — previously it had no id, or whatever id the body sent. The
  save itself was already pinned to the loaded row and still is (also after hooks).
- A create body containing **only** server-managed fields (e.g. just `{ "id": … }`)
  now returns `400 No data provided for insert.` instead of rewriting that row.

### Upgrading to 2.2.0

- Hooks may still set any of the dropped fields — only the client body is cleaned.
- If you pre-saved child rows and then passed them (with their ids) into `create()`,
  remove the pre-save and let the cascade write them — their ids are now dropped, so
  they would be inserted twice.
- If clients supply their own ids on purpose (e.g. offline-generated UUIDs),
  override `prepareCreateData(data)` to return `data` unchanged, and guard against
  overwriting existing rows yourself.
- Entities with a client-supplied (non-generated) `@PrimaryColumn` keep it; `create`
  behaves as before for them.

## [2.1.1] — 2026-08-03

Patch on the 2.x line. All packages release together at this version.

### Fixed

- **`allowSoftDeleteFilter` now also gates `findOne`.** The hook (added in 2.1.0)
  covered `findMany` / `findAll` / `counts` and the aggregate path, but `findOne`
  built its query without it — so a denied caller could still fetch a single trashed
  row by id via `GET /:id?withDeleted=true`. `findOne` now applies the same gate, so
  the hook covers **every** read.

## [2.1.0] — 2026-07-30

Minor on the 2.x line — adds the `allowSoftDeleteFilter` hook and closes a read-path
scoping gap. All packages release together at this version.

### Security

- **The aggregate path no longer bypasses `beforeFindMany`.** A list request carrying
  a non-empty `aggregates` array short-circuited into the two-phase aggregate builder,
  which skipped `beforeFindMany` — so every tenant/visibility guard riding on that hook
  was bypassed for aggregate queries (e.g. `GET /polls?aggregates=[…]` could return
  other tenants' rows). `beforeFindMany` is now applied to the aggregate path's
  row-selection query, so the same scoping holds. (Reachable once a guarded entity
  declares a relation; caught before it went live.)

### Added

- **`allowSoftDeleteFilter(request)` hook** — gate the client soft-delete flags.
  `withDeleted` / `onlyDeleted` are query capabilities, not authorization; return
  `false` from this hook and they are forced off for the request (across `findMany` /
  `findAll` / `counts` and the aggregate path), so a caller can't read trashed rows via
  `?withDeleted=true`. Default is allowed (unchanged). See
  [Gating the soft-delete flags](./docs/lifecycle-hooks.md#gating-the-soft-delete-flags).

## [2.0.3] — 2026-07-14

Patch on the 2.x line. All packages release together at this version.

### Fixed

- **Bulk delete now accepts a single id.** `deleteMany` (`DELETE /delete/bulk`) and
  `deleteFromTrashMany` (`DELETE /trash/bulk`) read `ids` from the query and validated
  with `@IsArray()`. Over HTTP a one-element array serialises to a scalar (`?ids=x`) —
  Express only builds an array from repeated keys — so deleting exactly one row via the
  bulk route failed with `400 "ids must be an array"` (two+ ids worked). The delete DTO
  now coerces a scalar to a one-element array, and the service normalises `ids`
  defensively, so `?ids=x` works like `?ids=a&ids=b`. (`restoreMany` reads ids from the
  body and was unaffected.)

## [2.0.2] — 2026-06-13

Patch on the 2.x line. All packages release together at this version.

### Fixed

- **`counts` now honours the whole `filter`** — fixes both `where` and the
  soft-delete flags. `GET {resource}/get/counts` ran a JSON-string `filter` through
  `qs` instead of `JSON.parse`, so the **entire** filter was silently dropped:
  `where` was ignored and `withDeleted` / `onlyDeleted` never applied (counts always
  returned the active set). `counts()` now normalises the filter to an object first,
  so everything the [request query builder](./packages.md) puts in it is honoured —
  e.g. `?filter={"onlyDeleted":true}` or `?filter={"where":{…},"onlyDeleted":true}`
  (optionally with `groupByKey`). The soft-delete flags live **inside** `filter` (its
  `IFindManyOptions` shape already carries them) — no separate root query params. A
  malformed `filter` JSON now returns `400`.

## [2.0.1] — 2026-06-13

Patch on the 2.0.0 (v2) line. Makes the documented global-config entrypoint actually
importable. All packages release together at this version.

### Added

- **`NestCrudModule.forRoot(config)`** — register global CRUD defaults (`maxPerPage`
  / `maxPageSize`, i18n `messages`, route overrides) the idiomatic NestJS way (in a
  module's `imports`), equivalent to calling `CrudConfigService.load(config)` at
  bootstrap.

### Fixed

- **`CrudConfigService` is now exported from the package barrel.** The documented
  global-config entrypoint — `CrudConfigService.load({ maxPageSize, … })` — was
  declared but not re-exported from `index`, so the documented import didn't resolve.
  It's now part of the public API (with a regression test importing it from the entry).

## [1.3.0] — 2026-06-13

Non-breaking. A `@nestjs/swagger@11.4` runtime-crash fix and tenant-scopable
mutations. All packages (`@ackplus/nest-crud`, `@ackplus/nest-crud-request`,
`nest_crud_request`) release together at this version.

### Added

- **Write-side scoping hooks** — `beforeMutate(criteria, action)` augments the WHERE
  for `update` / `delete` / `deleteFromTrash` / `restore` and their bulk variants
  (the write-side counterpart to `beforeFindMany` / `beforeFindOne`), so mutations
  can be tenant-scoped in one place. `reorder` gains a `beforeReorder(ids)` hook and
  a configurable `reorderColumn` (default `order`, e.g. set `sortOrder`); it now
  throws `400` if that column doesn't exist. See
  [Securing mutations](./docs/lifecycle-hooks.md#securing-mutations-write-side-scoping).

### Fixed

- **Runtime crash on `@nestjs/swagger@11.4.x`**: the Swagger helper deep-imported
  `@nestjs/swagger/dist/constants`, which swagger 11 no longer exposes in its
  `exports` map — Node threw `ERR_PACKAGE_PATH_NOT_EXPORTED` at import time for
  consumers on that version (it compiled fine because `tsc` ignores `exports`). The
  helper now inlines the stable metadata keys instead. A new test guards against any
  `@nestjs/*/dist` or `/lib` deep import being reintroduced.

### Security

- **Mutations can now be tenant-scoped** via the new `beforeMutate` hook. Previously
  `update` / `delete` / `deleteFromTrash` / `restore` (and bulk) located rows by
  **id alone**, independent of the read hooks — so scoping only `beforeFindMany` /
  `beforeFindOne` left `PUT`/`DELETE /:id` cross-tenant exploitable (IDOR) unless the
  consumer guarded each write hook. Override `beforeMutate` (ideally on a base
  service) to AND a tenant column into every mutation's WHERE; non-matching rows then
  return `404` (single) or are skipped (bulk). Default behaviour is unchanged.
  `reorder` is likewise scopable via `beforeReorder`. See
  [Securing mutations](./docs/lifecycle-hooks.md#securing-mutations-write-side-scoping).

---

## v2 track — advanced querying (aggregates, HAVING, operators, extensibility)

> Historical: this section and the two below pre-date the tag-driven release flow
> and describe what shipped **cumulatively on the way to 2.0.0** — the registries
> went 1.2.x → 1.3.0 → 2.0.0, so these were never separate published versions.

**Additive** — per-row aggregates, `having`, more operators, and extension points.
See [Querying → Aggregates](./docs/querying.md#aggregates).

### Added

- **Aggregates** on list endpoints: `aggregates=[{ fn, field, as }]` attaches a
  `count` / `sum` / `avg` / `min` / `max` over a relation to each row. Implemented
  as correlated scalar subqueries (no row-multiplication) executed in two phases
  (compute keys + aggregates → reload entities by id), robust on
  Postgres / MySQL / SQLite.
- **Per-aggregate `where`** — an `AggregateSpec` can carry its own `where` to
  filter the related rows it counts/sums (e.g. count only published posts), using
  the same operator engine as the top-level `where`. Appended inside that
  aggregate's correlated subquery, so aggregates stay independent; unknown/hidden
  columns are rejected with `400`. Exposed on the client `addAggregate({ …, where })`.
- **`having`** — filter on aggregate aliases using the same operator syntax as
  `where`; `total` reflects the filter and is independent of pagination.
- **Order by aggregate alias** (alongside root columns).
- **Hidden / sensitive fields** — mark a column or relation with `@CrudHidden()`
  (or `@Crud({ hiddenFields })`) and it is dropped from responses and rejected in
  `where` / `order` / `aggregates` / `relations` (like an unknown field, so its
  existence isn't revealed). See
  [Querying → Hiding sensitive fields](./docs/querying.md#hiding-sensitive-fields).
- **New operators**: `$ieq` (case-insensitive equality), `$exists` / `$notExists`
  (relation existence).
- **Custom-operator registry** — `WhereOperatorRegistry.register()` /
  `unregister()` to add operators without forking.
- **Service extension points** — overridable `createFindQueryBuilder()` and
  `createAggregateQueryBuilder()`.
- Client builder (`@ackplus/nest-crud-request`): `addAggregate()`, `having()` /
  `andHaving()` / `orHaving()`, and `removeAggregate()`; aggregates / having are
  serialised in `toObject()` / `toJson()`. `addRelation()` now supports `joinType`
  (positional or `{ select, where, joinType }` object form); `RelationBuilder` is
  exported. Removed dead code; the README documents every operator with its type.

### Changed

- Swagger: the generated list endpoints now document the `aggregates` and `having`
  query parameters (with examples) alongside the existing `where` / `relations` /
  `order` / `select` / pagination / soft-delete params.
- Swagger usability: JSON-encoded query params (`where`, `relations`, `order`,
  `select`, `aggregates`, `having`, counts `filter`) are now documented as
  `type: string` with **JSON-string** examples derived from the **real entity**
  columns / relations (hidden ones excluded). Previously they used `oneOf`
  string/object schemas with object examples, which made Swagger UI's "Try it out"
  reject the value with "Parameter string value must be valid JSON" and show
  field names that didn't match the entity. Every example now submits as-is.
- The `apps/example-app` is now a full feature demo — User / Profile / Post /
  Comment with 1:1, 1:n and nested relations, hidden column + hidden relation,
  soft-delete, and seed data on boot — so every feature is testable from Swagger.
- An explicit `select` now always includes the entity's primary key, so nested
  relations hydrate and entity identity is preserved when `select` omits the id.
- The 23-operator `where` builder was refactored to a registry (behaviour and
  emitted SQL are identical for existing operators).

### Fixed

- **`createMany` reload**: bulk-create reloaded each saved row with a separate
  `findOneByOrFail` inside `Promise.all` — N concurrent queries on the transaction's
  single connection, which pg deprecates (and removes in pg@9). It now reloads all
  rows with a single `IN(...)` query (also fewer round-trips). Behaviour unchanged.
- **`PUT /reorder` over HTTP**: the route handler passed the validated body object
  (`{ ids: [...] }`) straight to `service.reorder()` (which expects an id array),
  so with validation enabled reordering silently did nothing. The handler now
  unwraps `ids`. The documented body is `{ "ids": [...] }` (the old raw-array
  example was incorrect). Covered by a new HTTP reorder test and the Postgres e2e
  suite in `apps/example-app`.

### Notes

- Order keys in an **aggregate** query are restricted to aggregate aliases and
  root columns; an unknown key returns `400` (the non-aggregate path is unchanged).
- Aggregates cover single-level relations; many-to-many is not yet supported.

## v2 track — response unification & removals (breaking)

See [MIGRATION.md](./MIGRATION.md). Includes everything below plus:

### Added

- Configurable / i18n response messages via `CrudConfigService.load({ messages })`
  (delete / restore / reorder; omitted keys keep the English default).

### Changed (breaking)

- Mutation endpoints now share a unified `{ success, message }` response.
  `delete` / `deleteMany` gain a `success: true` field; `reorder` now returns a
  body (it previously returned none).

### Removed

- The unused `CRUD_AUTH_OPTIONS_METADATA` export.

---

## v1.2 track — hardening, tests & docs

A non-breaking hardening, testing, and documentation release. Existing apps
upgrade with no code changes.

### Added

- Full HTTP route test suite over an in-memory database, plus coverage for
  soft-delete, bulk operations, per-route guards/interceptors, lifecycle hooks,
  and a Swagger contract test (150+ tests, CI-gated).
- A column / relation **allowlist** for `where` filters — unknown fields are now
  rejected with `400` instead of producing a database error.
- Developer documentation under [`docs/`](./docs/) (getting-started, querying,
  configuration, lifecycle hooks, soft-delete, auth & guards, error handling,
  troubleshooting) and a `CHANGELOG`.
- `LICENSE` files (MIT) in the repo and both packages.

### Fixed

- **Route ordering**: `updateMany` (`PUT /bulk`) and `reorder` (`PUT /reorder`)
  were shadowed by `PUT /:id` and returned 404. Static routes are now registered
  before parameterised ones.
- The boolean route shorthand `routes: { x: true | false }` now works (previously
  it silently registered nothing).
- `findOne` now honours the query builder returned by `beforeFindOne` (it was
  discarded, bypassing scoping/tenant hooks on single reads).
- `counts()` uses the entity's real primary key instead of a hardcoded `"id"`
  (works for non-`id` primary keys) and guards an empty result.
- `createMany()` returns fully reloaded entities (generated columns/defaults
  present), matching `create()`.
- `reorder()` runs inside a transaction.
- `?withDeleted=true` / `?onlyDeleted=true` no longer fail validation (`400`)
  under a global `ValidationPipe`; the two flags are handled independently.
- Empty `$notIn` / `$notinL` now match everything instead of producing invalid
  SQL; `$between` requires a `[start, end]` array; `$in`/`$notIn` require arrays.
- Empty-body `create` and an invalid `groupByKey` now return `400` instead of `500`.
- The Swagger page-size cap honours both `maxPerPage` and the legacy `maxPageSize`.

### Changed

- Create/update request bodies now document only writable fields — server-managed
  `id`, `createdAt`, `updatedAt`, and `deletedAt` are hidden from the Swagger
  schema. Runtime behaviour is unchanged.
- `id` path parameters are documented with `format: uuid`.
- Build/test tooling standardised on pnpm + tsc + jest; tests are runnable and run
  in CI on every PR. Publishing is consolidated on the tag-based workflow.

## [1.1.42] and earlier

See the Git history for prior releases.
