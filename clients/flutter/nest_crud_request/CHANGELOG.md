## 2.7.0

- Version aligned with the `@ackplus/nest-crud` 2.7.0 release (server-side: filter values by
  column type, `crudScope()`, two security fixes). No changes to the Dart query builder;
  queries built by 2.5.2 and later keep working against the new server.

## 2.7.0-beta.2

- Pre-release aligned with `@ackplus/nest-crud` 2.7.0-beta.2 (server-side: the scope hook
  is named `crudScope()`, scoped writes are faster). No changes to the Dart query builder.

## 2.7.0-beta.1

- Pre-release aligned with `@ackplus/nest-crud` 2.7.0-beta.1 (server-side: filter values
  by column type, `scope()`, relation allow-list). No changes to the Dart query builder
  since 2.6.1; queries built by 2.5.2 and later keep working against the new server.

## 2.6.2

- Version aligned with the `@ackplus/nest-crud` 2.6.2 release (a dependency-range fix on
  the server package). No changes to the Dart query builder.

## 2.6.1

- `mergeOptions` keeps what `where` / `addRelation` / `having` built and merges into it.
- A string value that starts with `$` is a value unless it is a known operator name.
- A `DateTime` value is sent as an ISO 8601 UTC string (it threw before).
- A query saved with `toObject()` / `toJson()` loads again with `QueryBuilder(saved)`.
- `relations` may be a single name; `where` may be a list of conditions.
- `toQueryParameters()` encodes lists and maps as JSON.

## 2.6.0

- Version aligned with the `@ackplus/nest-crud` 2.6.0 release. Server-side changes that
  affect what a query returns: `null` in a filter means `IS NULL` (`$ne: null` means
  `IS NOT NULL`), `$isNull: false` means `IS NOT NULL`, and numeric strings such as
  `"007"` stay text. No changes to the Dart query builder itself.

## 2.5.2

- Version aligned with the `@ackplus/nest-crud` 2.5.2 release (server-side: `sum` on
  the counts route; `$exists` and aggregates skip soft-deleted rows). No changes to the
  Dart query builder itself — all packages release together at one version.

## 2.5.1

- Version aligned with the `@ackplus/nest-crud` 2.5.1 release (server-side: aggregate
  lists can sort by a many-to-one column). No changes to the Dart query builder itself —
  all packages release together at one version.

## 2.5.0

- Version aligned with the `@ackplus/nest-crud` 2.5.0 release (an AI-assistant skill
  for the JS/TS client). No changes to the Dart query builder itself — all packages
  release together at one version.

## 2.4.0

- Version aligned with the `@ackplus/nest-crud` 2.4.0 release (server-side: malformed
  ids answer 404 instead of 500, optional `maxBulkSize`). No changes to the Dart query
  builder itself — all packages release together at one version.

## 2.3.0

- Version aligned with the `@ackplus/nest-crud` 2.3.0 release (server-side: bulk-route
  hooks fixed, AI-assistant skill added). No changes to the Dart query builder itself —
  all packages release together at one version.

## 2.2.0

- Version aligned with the `@ackplus/nest-crud` 2.2.0 release (server-side: create
  always inserts, update hooks receive the stored row, reorder goes through
  `beforeMutate`). No changes to the Dart query builder itself — all packages release
  together at one version.

## 2.1.1

- Version aligned with the `@ackplus/nest-crud` 2.1.1 release (server-side:
  `allowSoftDeleteFilter` now also gates `findOne`). No changes to the Dart query
  builder itself — all packages release together at one version.

## 2.1.0

- Version aligned with the `@ackplus/nest-crud` 2.1.0 release (server-side: the
  aggregate path now applies `beforeFindMany`, plus a new `allowSoftDeleteFilter`
  hook). No changes to the Dart query builder itself — all packages release together
  at one version.

## 2.0.3

- Version aligned with the `@ackplus/nest-crud` 2.0.3 release (server-side: bulk
  delete routes now accept a single id). No changes to the Dart query builder itself —
  all packages release together at one version.

## 2.0.2

- Version aligned with the `@ackplus/nest-crud` 2.0.2 release (server-side: the
  `counts` endpoint now honours the whole `filter` — `where` and the soft-delete
  flags). No changes to the Dart query builder itself — all packages release together
  at one version.

## 2.0.1

- Version aligned with the `@ackplus/nest-crud` 2.0.1 release (server-side:
  `CrudConfigService` is now exported + `NestCrudModule.forRoot`). No changes to the
  Dart query builder itself — all packages release together at one version.

## 1.3.0

- Version aligned with the `@ackplus/nest-crud` 1.3.0 release (server-side: a
  `@nestjs/swagger@11.4` import-crash fix and tenant-scopable mutations). No changes
  to the Dart query builder itself — all packages release together at one version.

## 1.2.0

- Initial release. Dart / Flutter query builder for `@ackplus/nest-crud`, the twin
  of the JS `@ackplus/nest-crud-request`. Build `where` (all 29 operators + `$and`/
  `$or`), `relations` (select / where / joinType), `aggregates` + per-aggregate
  `where` + `having`, `order`, pagination and soft-delete flags. Produces identical
  wire query strings; released together with the JS packages at the same version.
