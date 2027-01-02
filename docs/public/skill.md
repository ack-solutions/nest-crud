---
name: nest-crud
description: Use when working in a NestJS + TypeORM project that depends on @ackplus/nest-crud (or its client query builders @ackplus/nest-crud-request / nest_crud_request) — adding a CRUD resource, building list filters, counts or aggregates, tenant scoping, soft delete, custom or overridden routes, write hooks, bulk routes, or diagnosing a 400/404 from a generated endpoint.
---

# @ackplus/nest-crud

`@Crud()` on a controller generates the REST routes; a `CrudService<T>` subclass holds
the behaviour. You extend both in the app — never edit or patch the package.

Full docs: https://ack-solutions.github.io/nest-crud/ · changelog:
https://github.com/ack-solutions/nest-crud/blob/main/CHANGELOG.md

## Add a resource

```ts
@Entity('notes')
export class Note extends BaseEntity {          // id (uuid), createdAt, updatedAt, deletedAt
  @Column() title: string;
}

@Injectable()
export class NoteService extends CrudService<Note> {
  constructor(@InjectRepository(Note) public repository: Repository<Note>) { super(repository); }
}

@Crud({ entity: Note, path: 'notes', softDelete: true })   // also registers the controller path
export class NoteController {
  constructor(public service: NoteService) {}   // the property must be named `service`
}
```

Routes: `GET /` (page: `{ items, total }`), `GET /get/all`, `GET /get/counts`,
`GET /:id`, `POST /`, `POST /bulk`, `PUT /:id`, `PUT /bulk`, `DELETE /:id`,
`DELETE /delete/bulk?ids=`, `PUT /reorder`; with `softDelete: true` also
`PUT /:id/restore`, `PUT /restore/bulk`, `DELETE /:id/trash`, `DELETE /trash/bulk?ids=`.
Disable one with `routes: { reorder: false }`.

## Use the generated API before writing a new endpoint

Most "new endpoint" requests are already covered. Reach for a custom route only when
none of these fit:

| Need | Already there |
| --- | --- |
| Search / filter / sort / paginate a list | `GET /` with `where`, `order`, `take`, `skip` |
| Dropdown or export of all matching rows | `GET /get/all` (same filters, no paging) |
| Badge or tab counts, counts per status | `GET /get/counts?filter=…&groupByKey=status` |
| Amounts per status (summary cards) | same, plus `&sum=total` |
| "Number of posts per user" on each row | `aggregates` (+ `having`, order by the alias) |
| Load related data | `relations` (no extra "with-details" endpoint) |
| Trash view / count | `filter` or query with `onlyDeleted: true` |
| Save or delete many rows | `POST /bulk`, `PUT /bulk`, `DELETE /delete/bulk?ids=` |
| Drag-and-drop ordering | `PUT /reorder` |
| Different logic on a standard route | override the service method or hook, keep the route |

## Querying

Query params are JSON strings: `where`, `relations`, `order`, `select`, `aggregates`,
`having`, plus `take`/`skip`, `withDeleted`, `onlyDeleted`. Client code should build
them with `QueryBuilder` from `@ackplus/nest-crud-request` — that package ships its
own skill (`npx @ackplus/nest-crud-request add-skill`).

- **Counts** take the whole query inside `filter`, not as root params:
  `GET /notes/get/counts?filter={"where":{…},"onlyDeleted":true}&groupByKey=status`.
- **Counts can sum** numeric columns per group: `&groupByKey=status&sum=total` →
  `[{ status, count, total }]` plus overall `sum` — no custom "totals" endpoint needed.
- `$exists`, aggregates and relation sorts skip soft-deleted related rows.
- **Aggregates** need a relation path: `{ fn: 'count', field: 'posts.id', as: 'postCount' }`.
  An aggregate list can still sort by a to-one relation column (`order: {"category.name":"ASC"}`).
- An unknown or hidden field in `where`/`order`/`relations` is a `400`, by design.
- Query too long for a URL: `CrudMethodOverrideModule.forRoot()` (see "Large queries" in the docs).

## Tenant / row scoping — one `crudScope()` on the service

`crudScope()` applies to every read **and** write (lists, find-one, counts, aggregates,
create, update, delete, restore, trash, bulk, reorder). Return a filter in the `where`
language, built from the request:

```ts
protected crudScope({ request, action }: CrudScopeContext) {
  const user = request?.user;
  if (!user) return CrudScope.none;                  // nothing
  if (user.isPlatformAdmin) return CrudScope.all;    // explicit: everything
  return { orgId: { $in: user.orgIds } };
}
```

- Only `CrudScope.all` lifts the restriction. Returning nothing, `{}`, or a filter with
  an `undefined` value is a `403`, never "everything".
- Applied after the client filter and after the read hooks; neither can widen it.
- A column pinned to one value (`{ orgId: 7 }`) is written onto created / updated rows;
  a row that ends up outside the scope is rolled back with `403`.
- May use hidden columns, to-one relation columns (`'project.orgId'`) and a direct
  to-many relation (`'memberships.userId'`, same-row semantics).
- With a `crudScope()`, relations are closed to clients until listed in
  `@Crud({ query: { allowedRelations: [...] } })` (`['*']` opens all).
- `request` is set for routes of a `@Crud()` controller. Elsewhere use
  `@UseInterceptors(CrudContextInterceptor)` or `CrudContext.run({ request }, fn)`.
- Rows reached through an allowed relation are not filtered by the rule.
- The older hooks still work: read hooks (`beforeFindMany` / `beforeFindOne` /
  `beforeCounts`) must **return** the query builder and must not call `.select()`;
  `beforeMutate` criteria are plain columns.
- To stop clients reading trashed rows with `?withDeleted=true`, override
  `allowSoftDeleteFilter()` to return `false` for non-privileged callers.
- Hide columns/relations from every query and response with `@CrudHidden()`.

## Write hooks

`beforeSave` → `beforeCreate`/`beforeUpdate` → save → `afterSave` → `afterCreate`/`afterUpdate`.

- The body is cleaned **before** hooks: on create the generated `id` and date/version
  columns are dropped (also from child rows), so a create always inserts; on update
  the body carries the stored row's `id`. Don't re-implement this.
- `beforeSave(data, request, ctx)`, `beforeCreate(data, request, ctx)` and
  `beforeUpdate(data, oldData, ctx)` all receive `ctx`: `ctx.action`, on updates
  `ctx.oldData` (the stored row — don't load it again), in bulk `ctx.manager`.
- **Bulk routes run in one transaction.** In a before-hook, database work must go
  through `ctx.manager` (not `this.repository`). After-hooks run after the commit.
- **Bulk replies list only what was written.** `PUT /bulk` skips an item with no id,
  a malformed id, or a row outside the `beforeMutate` scope, without an error —
  compare the ids you sent with the ids returned to report skips.
- Cap bulk requests with `@Crud({ maxBulkSize: 200 })` (or globally in
  `NestCrudModule.forRoot`); larger requests get `400`. There is no cap by default.
- A malformed id (not a UUID) is "not found": `404` on single routes, skipped in bulk.
  Don't add your own id-format checks.
- Don't save child rows yourself and then pass them to `create()` — let the cascade
  write them.
- Writing rows outside `CrudService.create()`? Clean the body with
  `stripServerManagedFields(repository.metadata, body)`.

## Custom routes and overrides

- New endpoint: a normal `@Get('active')` on the controller plus a service method.
- Override a generated route: define a method with the **same name** (`findMany`,
  `create`, …) and **no** `@Get`/`@Post` decorator.
- Shared endpoint on every resource via a base controller: give it a **two-segment**
  path (`@Get('summary/count')`), or the generated `/:id` captures it.
- Reuse `this.service.findMany(query)` in custom routes to keep filters and scoping.

## Common mistakes

| Symptom | Cause |
| --- | --- |
| Counts ignore a filter | Sent `where`/`onlyDeleted` as root params; they belong inside `filter` |
| Another tenant's row can be updated | Scope is only in read hooks; use `crudScope()` (or add `beforeMutate`) |
| Every request answers `403` | `crudScope()` returned nothing, `{}` or a filter with `undefined`; return `CrudScope.all` / `CrudScope.none` on purpose |
| Scope added in a read hook has no effect | The hook didn't return the query builder |
| Bulk update hangs or hook sees old values | Hook used `this.repository` inside the bulk transaction; use `ctx.manager` |
| Bulk request with hundreds of items accepted | No cap by default; set `maxBulkSize` |
| `400 Cannot order by 'x.y': add 'x' to relations` | Sorting on a relation column needs that relation in `relations` |
| Reorder fails with "column does not exist" | Set `protected reorderColumn = 'sortOrder'` on the service |
| Global `maxPageSize` not applied | Use `NestCrudModule.forRoot({ maxPageSize })` |
| Import error from `@ackplus/nest-crud/dist/...` | Import only from the package root |

## If the package itself looks wrong

Do not patch `node_modules`, deep-import internals, or quietly work around it.

1. Check the installed version (`npm ls @ackplus/nest-crud`) against the CHANGELOG —
   it may already be fixed.
2. Reduce it to the smallest entity + request that shows the problem.
3. Draft an issue for https://github.com/ack-solutions/nest-crud/issues/new/choose with:
   package version, NestJS/TypeORM/database versions, the entity and `@Crud()`
   options, the exact request, expected vs actual result. **Show the draft to the
   user and file it only if they agree.** Never include secrets or customer data.
4. If the app is blocked, add a workaround using public hooks only, with a comment
   linking the issue so it can be removed after the fix.
