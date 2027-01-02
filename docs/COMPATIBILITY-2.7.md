# Compatibility review: 2.6.1 / 2.6.2 → the 2.7 build

Written 2027-01-02. Method, data and how to repeat it: [`tools/compat`](../tools/compat/README.md).

## Summary

- One application written for 2.6.x was run unchanged on **2.6.1**, **2.6.2** and the
  **new build**, on **SQLite, PostgreSQL 16 and MySQL 8.4**, with and without a global
  `ValidationPipe({ whitelist: true, transform: true })`. Each run sends 254 requests:
  every route, every operator, paging, relations, aggregates, counts, all writes, plus
  37 queries built by the JavaScript and Dart clients at 2.5.2, 2.6.2 and the new build.
- **2.6.1 and 2.6.2 are identical** (0 differences in 1,524 compared results).
- **2.6.2 and the new build: 1,455 of 1,524 identical.** The 69 differing results are
  14 distinct cases, all listed below. None removes a route, a query parameter, an
  operator or a response field.
- **Old clients keep working against the new server.** The only client query whose
  result changes is "a text column equals the word `true`", which now matches.
- **New clients work against the old server**: all 37 queries answer `200` on 2.6.2.
- **Final run with 2.7.0** (after the two security fixes): the same differences, plus one:
  the hidden `password` field is no longer in the answers of create and update (8 requests).
- Recommendation: **2.7.0**. Reasoning at the end.

## API surface

| | 2.6.2 | New | Removed |
|---|---|---|---|
| Routes (per controller with soft delete) | 37 in the test app | 37 | none |
| List query parameters | 10 | 10 | none |
| Filter operators | 29 | 29 | none |
| Response shapes (`{ items, total }`, arrays, `{ success, message }`, counts) | | unchanged | none |
| Package exports | 34 | 37 | none (`CrudContext`, `CrudContextInterceptor`, `CrudScope` added) |
| `@Crud` options | | `visibleFields`, `query.allowedRelations` added | none, none deprecated |
| Swagger schemas | 24 | 26 (`UpdateMany<Entity>ItemDto` for controllers without a DTO) | none |

## Every change an existing application can observe

"Where" says on how many of the six runs (3 databases × 2 pipe modes) the result differs.

### 1. A text column compared with the words `true` or `null`

| | Request | 2.6.2 | New |
|---|---|---|---|
| | `where={"code":"true"}` | no rows (MySQL, SQLite); the row (PostgreSQL) | the row with code `true` |
| | `where={"code":"null"}` | no rows (treated as "is empty") | the row with code `null` |

- **Why:** the parser guessed a value's type from its look before it knew the column.
  Values are now converted by the column's type.
- **Security:** none. Correctness: searches for these words now work, and MySQL no
  longer compares a text column with a number (`'007' = 7`).
- **Who is affected:** a screen that sends the *text* `"null"` for a **text** column to
  mean "empty". **Change:** send JSON `null` or `{ "$isNull": true }`. Non-text columns
  still read `"null"` as empty.

### 2. A value the column cannot hold

| Request | 2.6.2 | New |
|---|---|---|
| `{"age":"abc"}` (number column) | `500` on PostgreSQL; empty list on MySQL / SQLite | `400 Invalid value for 'age': expected a number` |
| `{"isActive":"maybe"}` (boolean) | `500` on PostgreSQL; empty list on SQLite; **one row on MySQL** (`'maybe'` is read as false) | `400 … expected true or false` |
| `{"createdAt":{"$gte":"soon"}}` | `500` on PostgreSQL and MySQL; empty list on SQLite | `400 … expected a date` |
| `{"id":"abc"}` (PostgreSQL uuid) | `500` | `400 … expected a UUID` |
| `{"role":{"$eq":{"a":1}}}` | `500` on SQLite; empty list on PostgreSQL / MySQL | `400 … expected a single value` |

- **Why:** a wrong value was passed to the database, which answered differently per
  database, including a wrong match on MySQL.
- **Security:** a `500` with a database error is replaced by a `400` that names only
  the field. No data exposure either way.
- **Who is affected:** a client that relied on an empty `200` for a malformed value.
  **Change:** send a value of the column's type, or treat `400` as "no results".

### 3. Bulk update without a DTO

| Request | Mode | 2.6.2 | New |
|---|---|---|---|
| `PUT /posts/bulk` `{ bulk: [{ likes: 1 }] }` (no id) | both | `200 []` (item skipped) | `400 bulk.0.id should not be empty` |
| `PUT /posts/bulk` `{ bulk: [{ id, likes: 12 }] }` | global whitelist pipe | `200 []` (the pipe stripped the id: nothing updated) | `200` with the rows |

- **Why:** items were untyped, so nothing was validated, and a whitelist pipe removed
  the id every item needs. Items are now the same class as the single route's body
  plus a required id.
- **Security:** bulk bodies skipped all validation that the single route applied.
- **Who is affected:** a client that sends bulk items without ids and expects them to
  be ignored. **Change:** send the id. (An id that matches no row is still skipped.)
- With an entity that has no validation decorators and a global whitelist pipe, the
  pipe still strips the other properties, exactly as on the single route. Use a DTO.

### 4. Only when the application sets an option that used to do nothing

These never appear for an app that did not set the option.

| Option | 2.6.2 | New | Note |
|---|---|---|---|
| `select` on a controller | ignored | default columns of lists | responses get smaller |
| `query.relations` | ignored | always-joined relations | responses get larger |
| `messages` on a controller | ignored (global only) | used | |
| global `validation` | ignored | applied to every controller | bodies may start to be refused |
| `validation: false` | pipe still ran | pipe off | |
| `debug` | ignored (env var only) | used | |

**Change:** review these options if you set them; remove any you did not mean.

### 5. Hidden fields in the answer of a write

Create, update and their bulk routes answered with the whole saved row, including fields
hidden with `@CrudHidden()` / `hiddenFields`, which the documentation says are never
returned. They are now left out. Nothing else in those answers changes.

- **Security:** closes an exposure present in every earlier version.
- **Who is affected:** a client that read a hidden field from such an answer. **Change:**
  list the field in that controller's `visibleFields`.

### 6. Not visible in the comparison, still changed

| Change | Before | New | Who is affected |
|---|---|---|---|
| Sorted lists | rows that tie on the sort key in database order | primary key added as the last sort key | nobody in the battery (same order on all three databases); pages of tied rows become stable |
| A controller method named `restore` / `deleteFromTrash` / `restoreMany` / `deleteFromTrashMany` with `softDelete` off | exposed as that HTTP route | not a route | an app that relied on the accident: add your own `@Put(':id/restore')` |
| A handler inherited from a base controller class | one of the controllers answered `404` | works on each | none negatively |
| `$exists` on a hidden relation | answered | `400` | a client probing a hidden relation |
| Many-to-many in `$exists` / aggregates | `400` | works | none negatively |
| Swagger ids for numeric / text primary keys | "string, uuid" | the real type | generated API clients may regenerate types |
| `lodash` dependency | installed | removed | an app importing `lodash` without declaring it |
| Every `@Crud()` controller | | has `CrudContextInterceptor` | none (it only stores the request) |

### 7. New, and only when used

`crudScope()`, `visibleFields`, `query.allowedRelations`. One rule comes with `crudScope()`:
on a controller whose service defines it, relations are closed to clients until listed
in `query.allowedRelations` (`['*']` opens all). A service without `crudScope()` is not
affected.

## Clients

| Client | Server 2.6.2 | New server |
|---|---|---|
| JS 2.5.2 (23 queries) | 21 answer as the new client does; `where(x, null)` throws in the client; `'$100'` is sent as an operator (`400`) | same as on 2.6.2, plus the `true` case of change 1 |
| JS 2.6.2 | all `200` | all `200`, identical to the new client |
| JS new | all `200`, same results as on the new server (PostgreSQL) | all `200` |
| Dart 2.5.2 (14 queries) | 12 as the new client; a `DateTime` value throws in the client; `'$100'` `400` | same |
| Dart 2.6.2 / new | all `200` | all `200` |

No server change requires a client upgrade, and no client change requires a server
upgrade. The 2.5.2 client defects were fixed in the 2.6.1 clients.

## Test results

| Suite | Result |
|---|---|
| Version comparison (this document) | 18 runs × 254 results; differences exactly the 14 cases above |
| Unit, three databases, Jest CommonJS mode | 635 pass |
| Unit, three databases, Jest ES-module mode | 635 pass |
| CI: oldest stack (Node 20, NestJS 10, Swagger 7, TypeORM 0.3.21) | pass (run on the pull request) |
| CI: locked stack (NestJS 11) + Postgres end-to-end | pass |
| CI: latest stack (NestJS 12, TypeORM 1.x, class-validator 0.15) | pass |
| Smoke of the built package, three databases | pass |
| JS client / Dart client | 112 / 48 pass |

## Audit of real applications (after 2.7.0-beta.1)

Read-only audit of the source of four applications on the 2.x line and of the Flutter
code that talks to them. Nothing was installed or run in those projects, so this is
what their code shows, not a run of their test suites.

| Checked | Result |
|---|---|
| A method named like a new `CrudService` member | **One application had its own `protected scope(qb)` helper** on its base service, used from its read hooks. The beta named the new hook `scope`. Reproduced: the application no longer compiles, and if forced to run every request answers `500` or `403` (it fails closed). **Fixed before the stable release: the hook is `crudScope()`**, and the new internal helpers are prefixed `crud…`. No other name collides in the nine applications checked. |
| Options that used to be ignored (`select`, `query`, `messages`, `debug`, global `validation`) | Set by none of the four. |
| Global config | One application sets `maxPerPage: 1000` with `forRoot`. On the version it runs (2.5.2) that limit was not applied to most controllers (fixed in 2.6.1); after upgrading, a request for more than 1,000 rows is refused. Its own code asks for at most 1,000 on CRUD lists. |
| Bulk update without a DTO | Two applications have generic `updateMany(items)` client helpers on controllers without a DTO. Items must carry their id (they do where the call sites build them from ids). |
| Controller methods named like trash routes; handlers inherited from a base controller | None. |
| Use of package classes (`FindQueryBuilder`, `RequestQueryParser`, `resolveMutateWhere`) | One application; all three keep their signatures. |
| Hooks calling `where()` / `orWhere()` on the builder | None. |
| Client filters sending the text `"null"` / `"true"`, or `$isNull: false` | None in web or Flutter code. |
| Flutter | No application uses the `nest_crud_request` package. Two build queries by hand with the standard operators and JSON values; nothing in them is affected. **No mobile update is needed** as far as the code shows. |
| Versions | The four are on 2.2 – 2.5.2 with caret ranges, so they take 2.7.0 on the next fresh install, and the changes of 2.6.0 / 2.6.1 (see "Upgrading to 2.6") apply to them as well. Five other applications are still on 1.x and are outside this review. |

Relation security, for applications that adopt `crudScope()`: see
[Scope → Limits](./scope.md#limits). In short, the rule covers the root rows; relations
are closed until listed; rows reached through a listed relation are **not** filtered.

## 2.7.0 or 3.0.0?

**2.7.0.**

- Nothing is removed or renamed: routes, parameters, operators, response shapes,
  exports and options are a superset of 2.6.2.
- Old and new clients work against old and new servers.
- Of 254 requests from an unchanged application, the ones whose result changes are:
  two searches that were wrong before (change 1), five malformed values that now get a
  clear `400` (change 2), and a bulk item without an id (change 3).
- Changes 2 and 3 are "a request that was tolerated is now refused". Under the
  strictest reading of semantic versioning that is breaking. They are treated as fixes
  here because the old answers were errors or silent no-ops: a database `500`, a wrong
  match on MySQL, an update that updated nothing.

What would justify 3.0.0 instead: if you know of applications that depend on an empty
`200` for malformed filter values, or on bulk items without ids being ignored. In that
case the same code can be published as 3.0.0 with this document as its migration guide;
no code would differ.

Two pre-releases were published and tested in a real application first; see the next section.

## Test in a real application

A property-management system on 2.5.2 (NestJS API with 36 CRUD controllers, two React
portals, a Flutter app) was moved to the 2.7 pre-release. Its tenant code was kept, and
no application code was changed.

| Check | Result |
|---|---|
| Old and new package side by side on one database, four roles, every CRUD route with the queries its clients send | all 2,497 successful answers identical; a relation that does not exist answers `400` instead of `500` |
| SQL statements for 295 typical requests | the same number in both |
| Create, update, delete, restore; attempts on another tenant's row | same results; refused in both |
| A hook that hides some related people, on a request with `aggregates` | 2.5.2 showed them, 2.7 does not |
| Calls and saved fields of the released mobile app | all still accepted |
