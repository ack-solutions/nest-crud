# Migrating from v1 to v2

v2 is a small, focused breaking release that builds on top of the non-breaking
1.2.x improvements. **Most applications need no code changes.**

## Breaking changes

### 1. Unified mutation response shape

Every mutating endpoint now returns the same `{ success: true, message: string }`
envelope:

| Endpoint | v1 response | v2 response |
| --- | --- | --- |
| `DELETE /:id` | `{ message }` | `{ success: true, message }` |
| `DELETE /delete/bulk` | `{ message }` | `{ success: true, message }` |
| `PUT /reorder` | *(empty body)* | `{ success: true, message }` |
| `restore`, `restoreMany`, `…/trash` | `{ success, message }` | *(unchanged)* |

**What to do:**
- Reading `message`? No change.
- Asserting on the *exact* delete body? Add `success: true`.
- Relying on `reorder` returning no body? It now returns a small JSON object.

This change is additive for delete/deleteMany (a new field), so most clients are
unaffected.

### 2. Removed `CRUD_AUTH_OPTIONS_METADATA`

This exported constant was a metadata key for a feature that was never
implemented. It has been removed.

**What to do:** remove any `import { CRUD_AUTH_OPTIONS_METADATA }` (extremely
unlikely to exist in real code).

## Not changed

The query format, generated routes, `@Crud()` options, lifecycle hooks, entity
base classes, and the `@ackplus/nest-crud-request` client are all identical to
v1.2.x.

## New in v2 (non-breaking additions)

- **Configurable response messages (i18n).** Override the delete / restore /
  reorder messages globally; omitted keys keep the English default:
  ```ts
  CrudConfigService.load({
    messages: { deleted: 'Eliminado', restored: 'Restaurado', reordered: 'Reordenado' },
  });
  ```

## New in v2.1 (non-breaking additions)

`2.1.0` is **purely additive** over `2.0.0` — upgrade with no code changes. See
[Querying → Aggregates](./querying#aggregates).

- **Aggregates + `having` + order-by-aggregate.** Attach per-row
  `count`/`sum`/`avg`/`min`/`max` over a relation, filter on them, and sort by them:
  ```
  GET /users?aggregates=[{"fn":"count","field":"posts.id","as":"postCount"}]&having={"postCount":{"$gt":5}}&order={"postCount":"DESC"}
  ```
- **Hidden / sensitive fields.** `@CrudHidden()` on a column/relation (or
  `@Crud({ hiddenFields })`) removes it from responses and blocks it in
  `where` / `order` / `aggregates` / `relations`. The previously-inert
  `hiddenFields` option is now enforced. See [Hiding sensitive fields](./querying#hiding-sensitive-fields).
- **New operators.** `$ieq` (case-insensitive equality), `$exists` / `$notExists`
  (relation existence).
- **Custom operators.** `WhereOperatorRegistry.register(token, handler)` to add your
  own without forking.
- **Service extension points.** Override `createFindQueryBuilder()` /
  `createAggregateQueryBuilder()` in a subclass.
- **Client builder.** `.addAggregate()`, `.having()`, `.removeAggregate()`.
- **Large queries via method override.** Send a too-long filter in a POST body,
  handled as a GET. See [Large queries](./large-queries).

One behaviour tightening to be aware of: in an **aggregate** query, an unknown
`order` key now returns `400` (only aggregate aliases, root columns and — from 2.5.1 —
columns of a many-to-one / one-to-one relation are
sortable). Plain (non-aggregate) queries are unchanged. An explicit `select` now
always includes the primary key so nested relations keep hydrating.

## Upgrading to 2.2 (security hardening of writes)

`2.2.0` closes three write-path holes. Most apps upgrade with **no code changes** —
the old behaviours below were never documented, and hooks can still set every field.

| Before 2.2 | From 2.2 |
| --- | --- |
| `POST` with an existing row's `id` **overwrote that row** (child rows sent with ids were moved under the new parent) | create **always inserts**: the body's generated id and date/version columns are dropped, recursively through owned child rows; references (many-to-one, `...Id`, many-to-many) keep their ids |
| `PUT` with `deletedAt` soft-deleted the row; `createdAt` backdated it | date / version columns in an update body are ignored |
| `beforeSave(data)` on update saw the raw body — no id, or another row's | `data` carries the stored row's id, and `beforeSave(data, request, { action, oldData })` gets the stored row |
| `reorder` wrote by raw id, ignoring `beforeMutate` | each reorder write goes through `beforeMutate` |

Check these three things when you upgrade:

1. **Do you pre-save child rows, then pass them (with their ids) into `create()`?**
   Those ids are now dropped, so the children would be inserted twice. Remove the
   pre-save and let the cascade write them.
2. **Do clients send their own ids on create on purpose** (e.g. offline-generated
   UUIDs)? Override `prepareCreateData(data)` to return `data` unchanged, and guard
   against overwriting existing rows yourself.
3. **Do you write rows outside `CrudService.create()`?** Apply the same rule there
   with the exported `stripServerManagedFields(repository.metadata, body)`.

Entities whose primary key the client supplies (a non-generated `@PrimaryColumn`)
keep it; for those, `create` still behaves as before. Details:
[What the write hooks receive](./lifecycle-hooks#what-the-write-hooks-receive).

## Upgrading to 2.7 (values by column type)

The measured comparison with 2.6.1 / 2.6.2 (254 requests, three databases, old and new
clients) is in [the compatibility review](https://github.com/ack-solutions/nest-crud/blob/main/docs/COMPATIBILITY-2.7.md).

Filter values are now converted by the column's type instead of by how they look. For
requests that send sensible values nothing changes. These do:

| Request | Before | 2.7 |
|---|---|---|
| `{ "code": "true" }` / `{ "code": "null" }` on a **text** column | compared with the boolean `true` / treated as "is empty" | the words `true` / `null` |
| `{ "qty": "abc" }` on a number column | database error (`500`) on PostgreSQL, no match elsewhere | `400` |
| `{ "active": "maybe" }` on a boolean column | database error or no match | `400` |
| `{ "createdAt": { "$gte": "soon" } }` | database error or no match | `400` |
| `{ "ownerId": "abc" }` on a PostgreSQL `uuid` column | database error (`500`) | `400` |
| `{ "code": { "$eq": { "a": 1 } } }` on a text column | database error (`500`) | `400` |
| a bigint compared with a long digit string | rounded to a JavaScript number | exact |

If a screen sends the text `"null"` to mean "empty" for a **text** column, send a real
`null` (JSON) or `{ "$isNull": true }` instead.

Also in 2.7:

| Request or setting | Before | 2.7 |
|---|---|---|
| bulk create / update **without a DTO** | items were not validated | each item is validated like the single route's body, and a bulk update item needs its id |
| `{ "logs": { "$exists": true } }` on a hidden relation | answered | `400`, like any hidden field |
| global `validation` options | ignored | applied to every controller (a controller's own `validation` is merged over them; `false` turns the pipe off) |
| `select` / `messages` / `debug` / `query.relations` on a controller | ignored | applied as documented |
| a controller method named `restore` / `deleteFromTrash` / `restoreMany` / `deleteFromTrashMany`, with `softDelete` off | exposed as that route | not a route (turn `softDelete` on, or add your own `@Put()` to keep it) |
| Swagger: ids | always "string, uuid" | a number for numeric keys, plain text for other keys |
| a hidden field (`@CrudHidden()` / `hiddenFields`) in the answer of create, update and their bulk routes | returned | left out, as in every read (a controller's `visibleFields` are kept; hooks still get the whole row) |
| a `beforeFindMany` hook that narrows a joined relation, on a list with `aggregates` | skipped for the loaded relation | applied (the hook runs twice for such a list) |

`hiddenFields` keeps its meaning (the field is hidden for the entity everywhere). New:
`visibleFields` shows a hidden field on one controller.

### Replacing tenant hooks with `crudScope()` (optional)

If a base service scopes by tenant in `beforeFindMany`, `beforeFindOne`, `beforeCounts`,
`beforeMutate` and `beforeSave`, all five can become one method:

```ts
protected crudScope({ request }: CrudScopeContext) {
  const tenantId = request?.user?.tenantId;
  return tenantId ? { tenantId } : CrudScope.none;
}
```

The old hooks keep working; nothing has to change. See [Scope](./scope.md).

## Upgrading to 2.6 (query fixes)

No code changes are needed. These results change, all towards what the request says:

| Request | Before | 2.6 |
|---|---|---|
| `{ "note": null }`, `{ "note": { "$eq": null } }` | no rows (`= NULL`) | rows where `note` is null |
| `{ "note": { "$ne": null } }` | no rows | rows where `note` is not null |
| `{ "note": { "$isNull": false } }` (also `$isNotNull`, `$isTrue`, `$isFalse` with `false`) | same as `true` | the opposite |
| `{ "status": ["a", "b"] }` | database error | `IN ('a','b')` |
| `{ "code": "007" }` on a text column | compared with the number 7 | compared with the text `007` |
| `{ "code": "7" }` on a text column, MySQL | also matched `007`, `7abc` | matches `7` only |
| `counts` with a to-many relation in `filter.relations` | a row counted once per related row | each row counted once |
| `counts?groupByKey=<hidden column>` | listed the hidden values | `400` |
| `where` on `relation.column` without that relation in `relations` | `500` | `400` naming the relation |
| unknown `select` field; `select` / `order` of the wrong shape; bad direction | `500` | `400` |
| `DELETE /:id`, restore, trash on a missing row | `404` with the entity name and criteria | `404` `Record not found` |
| `PUT /bulk` item without `id`, when an update DTO is set | skipped | `400` |

Check these if they apply to you:

1. **Client code that reads the 404 text** of delete / restore / trash: it is now
   `Record not found` (set `messages.notFound` for your own text). `findOne` / `update`
   still answer `<Entity> not found`.
2. **A filter that relied on `$isNull: false` meaning "is null"**: send `$isNull: true`.
3. **A dashboard that groups `counts` by a hidden column**: unhide it, or use a custom
   endpoint.
4. **A service subclass with its own method named `notFound`**: `CrudService` now has a
   protected `notFound(fallback)` that builds its 404s; rename yours.

`PUT /bulk` still skips an id that matches no row and returns only the rows it updated.

## Already supported — no change needed

- **Custom / extra routes.** Add standard NestJS route methods (`@Get`, `@Post`, …)
  to your `@Crud` controller; they coexist with the generated routes, and the
  factory registers generated routes *after* your custom ones, so a custom
  `@Get('active')` is never shadowed by `GET /:id`.

## Planned for later v2.x

- Normalized lifecycle-hook signatures (consistent `request` / transaction args).
- `this.options` available inside `CrudService` (deferred — needs request scoping
  to remain safe with singleton service instances).

## Upgrading

```bash
npm install @ackplus/nest-crud@^2 @ackplus/nest-crud-request@^2
```

Releases are published to the `latest` dist-tag; all three packages
(`@ackplus/nest-crud`, `@ackplus/nest-crud-request`, `nest_crud_request`) share one
version. See the [CHANGELOG](https://github.com/ack-solutions/nest-crud/blob/main/CHANGELOG.md)
for per-release notes.
