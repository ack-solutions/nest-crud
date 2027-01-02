# nest-crud — Architecture plan (after 2.6.0)

Status: **Phases 0, 1 and 2 are implemented.** 2.6.1 and 2.6.2 are published; the
Phase 2 core is merged and unpublished (proposed as 2.7.0). Section 9 is the review of
where things stand; section 8 records every place the implementation differs from the
proposal below, and why. Phases 3 to 6 are not started.

Design principle for every feature below: the package supplies the mechanism and a
sensible default; the application supplies the rules. Nothing assumes a tenant column,
a role model or a user shape, and nothing is switched on by a client parameter.

How to read the evidence labels:

- **Confirmed** — reproduced by running the code.
- **Read** — follows from reading the code; not run.
- **Reported** — found by a review pass and not yet reproduced.

## 1. How a request is handled today

```
@Crud(options)                      decoration time
  └─ CrudRoutesFactory              merges options, builds DTOs, registers routes,
                                    validation pipes and Swagger metadata
HTTP request
  └─ generated handler              passes the @Query() object / body / id to the service
       └─ CrudService method
            ├─ RequestQueryParser   query string → IFindManyOptions (guesses value types)
            ├─ FindQueryBuilder     select, joins (JoinQueryBuilder), where (WhereQueryBuilder), order
            │    or AggregateQueryBuilder (own copy of soft-delete, where and join set-up)
            ├─ read hook            beforeFindMany / beforeFindOne / beforeCounts
            └─ execute              counts builds its own SQL inside the service
       writes: resolveMutateWhere → beforeMutate → repository.findOne(where) → save / delete
```

The shape is sound and stays: decorator → routes factory → service → query builders.
The problems are inside the boxes.

## 2. Findings

### 2.1 Duplicated logic

| What | Where it is repeated | Evidence |
|---|---|---|
| "Which column or relation does this field path name, and is it allowed or hidden?" | 17 relation walks and 10 column lookups in `query-builder-helper.ts`, 5 + 3 more in `aggregate-query-builder.ts`, 9 column lookups in `crud-service.ts`. Seven methods answer parts of the same question (`getFieldWithAlias`, `getColumnSql`, `findColumn`, `isAllowedField`, `isHiddenField`, `getRelationMetadata`, `relationHiddenFields`). | Confirmed (counted) |
| "Is this column numeric?" | Two different type lists: `crud-service.ts:760`, `query-builder-helper.ts:472` | Confirmed |
| Soft-delete set-up of a query | `find-query-builder.ts:46-52` and `aggregate-query-builder.ts:59-65` | Confirmed |
| Primary key | `primaryColumns[0]` in five places, a walk of `getMetadataArgsStorage()` in `validation.helper.ts`, and a hard-coded `id` in `crud-service.ts` (`{ id: In(ids) }`) and `swagger.helper.ts` | Read |
| Server-managed fields (id, dates, version) | Real metadata in `new-row.ts`; two hard-coded lists in `crud-routes.factory.ts:697` and `validation.helper.ts:36` | Read |
| Per-action facts (has an id? a body? which DTO?) | Four `switch` blocks across the routes factory and the Swagger helper | Reported |
| Page-size cap | Once in the generated DTO (`@Max`), again in `pagination-limit.ts` | Reported |
| Bulk DTO builders | `createBulkDto` / `updateBulkDto` are near-identical, ~200 lines of them example payloads unrelated to the entity | Reported |
| Wire types | `nest-crud-request/src/lib/types.ts` is a hand copy of the server's `types.ts` | Confirmed identical today |

The 2.6.0 bugs (filters on renamed columns, hidden `groupByKey`, MySQL counts) all came
from the first row: one copy was right and another was not.

### 2.2 Bugs in 2.6.0 that are not fixed yet

| # | Bug | Effect | Evidence |
|---|---|---|---|
| B1 | A global `maxPerPage` set with `CrudConfigService.load` / `NestCrudModule.forRoot` is ignored by controllers that were decorated first, which is the normal import order. The factory pins the default at decoration time. | `take=100` is accepted with a global limit of 50. The documented protection against large pages does not apply. | Confirmed |
| B2 | The package's own validation pipe sets `groups`, so validators without a group on a custom `dto.create` / `dto.update` are skipped. | `{ name: 123 }` is accepted by a DTO with `@IsString() name` unless the app adds its own global `ValidationPipe`. | Confirmed |
| B3 | Bulk create / update validate nothing per item in the same situation. | Same as B2 for `POST /bulk`, `PUT /bulk`. | Confirmed |
| B4 | `hiddenFields` is stored on the entity class, not the controller. | A second controller on the same entity (an admin one) silently inherits the first controller's hidden fields. | Confirmed |
| B5 | `beforeCounts` is called without the request although its signature has one. | A counts hook cannot see the query. | Read (`crud-service.ts`, `this.beforeCounts(query)`) |
| B6 | Per-controller `messages`, and global `softDelete` / `validation` / `dto` / `hiddenFields`, are accepted and ignored. Options `select`, `debug`, `query.relations` are declared and never read. | Documented options that do nothing. | Reported (`messages`: read) |
| B7 | `validation: false` does not turn the body pipe off. | Docs say it does. | Reported |
| B8 | List ordering has no tie-breaker. | With offset paging, rows that tie on the sort key can repeat or be skipped between pages. | Read |
| B9 | Route `guards` / `decorators` are lost for a handler inherited from a base controller class; a controller method named `restore` becomes a live route with `softDelete` off. | Needs an end-to-end test before it is called a bug. | Reported |
| B10 | Swagger documents every id as a UUID string. | Wrong docs for numeric keys. | Reported |

Client SDKs (all confirmed by running the builders):

| # | Bug | Effect |
|---|---|---|
| C1 | JS `where('tenantId', undefined)` sends `{ "tenantId": {} }`, and the server applies no condition for an empty operator object. | A filter on an unset value returns every row instead of none. |
| C2 | Both clients treat a string value that starts with `$` as an operator: `where('price', '$100')` → `{ "price": { "$100": true } }`. | 400 from the server. |
| C3 | Both clients: `mergeOptions()` after `where()` / `addRelation()` discards them. | `.where('a', 1).mergeOptions({ take: 5 })` sends only `take`. |
| C4 | JS: `new QueryBuilder(qb.toObject())` double-encodes `select` and `order` and drops aggregates. | A saved query cannot be reloaded. |
| C5 | JS: `relations: 'posts'` in options throws `SyntaxError`; the constructor mutates the caller's options object. | |
| C6 | Dart: a `DateTime` value cannot be serialized (throws); the doc example for `having` does not compile. | |

### 2.3 Structural facts that shape the design

- **No service method can see the HTTP request** (Reported, consistent with the code I
  read). Handlers pass only the `@Query()` object, the body or the id. The parameter the
  hooks call `request` is the query object. Tenant rules therefore need a request-scoped
  provider or an async context in the app today.
- **A read hook can remove every filter.** Hooks receive the TypeORM builder; calling
  `qb.where(...)` replaces all conditions, and a top-level `orWhere` widens them (Read).
  Any scope applied before the hooks can be undone by them.
- **`beforeMutate` is column-only.** It returns a TypeORM `FindOptionsWhere`, so a scope
  that depends on a relation cannot be expressed for writes.
- **Only `FindQueryBuilder` is public** among the query classes. `QueryBuilderHelper`,
  `WhereQueryBuilder`, `JoinQueryBuilder` and `AggregateQueryBuilder` are not exported,
  so they can be restructured without a breaking change.
- **Filtering a loaded relation also trims the loaded children** (a condition on a
  joined alias). Apps may rely on it.
- **Test coverage** is 91.6 % of statements and 77.7 % of branches. The weak spots are
  `where-operators.ts` (64 % / 58 %) and `aggregate-query-builder.ts` (74 % of branches).
- **NestJS 12 ships ES modules.** Jest loads it only in its ES-module mode; the
  latest-stack CI job runs the full suite that way (since the step after 2.6.2).

## 3. Design

Rule for every item: change what is inside the existing classes; add a class or an
option only where the table says so.

### 3.1 One field resolver

One function answers everything about a field path, from TypeORM metadata, cached per
entity:

```ts
resolveField('owner.fullName') → {
  kind: 'column' | 'relation' | 'unknown',
  column,            // TypeORM ColumnMetadata (database name, type)
  relations,         // the relation chain walked, in order
  alias,             // query alias the column lives under
  toMany,            // true if any step is one-to-many / many-to-many
  hidden,            // @CrudHidden / hiddenFields at any step
  valueType,         // 'text' | 'number' | 'boolean' | 'date' | 'json' | 'other'
}
```

**Implemented** (after 2.6.1) as `resolveField(metadata, path)` in
`query-builder-helper.ts`, a pure function of TypeORM metadata; `valueType` is one of
`text`, `number`, `boolean`, `date`, `other`, and `kind` has no separate "virtual"
value (a custom field never reaches the resolver). It also understands embedded
columns (`address.city`).

It lives in `query-builder-helper.ts`. The seven methods listed in 2.1, the two numeric
type lists, `toOneRelationColumn`, the per-aggregate resolver, `resolveSumColumns` and
the counts `groupByKey` check all become calls to it and are then deleted. No old and
new implementation side by side.

### 3.2 Values by column type

**Implemented** (after 2.6.2) in `helper/field-value.ts`; the table in
[Querying → Value types](./querying.md#value-types) is the current behaviour.

Originally planned: today the parser guesses from how a value looks (`"12"` → 12, `"true"` → true,
`"null"` → null) before anyone knows the column. Conversion moves to where the field is
resolved:

| Column | Accepted | Otherwise |
|---|---|---|
| text, uuid, enum | kept as text; a number is sent as text | — |
| number | a number, or a numeric string | 400 |
| boolean | `true` / `false`, `"true"` / `"false"`, `1` / `0` | 400 |
| date | ISO string or number | 400 |
| json, array, other | passed through | — |
| custom field (3.5) | passed through untouched | — |

`null` means `IS NULL` for every type. The string `"null"` keeps meaning null only for
non-text columns (needed for bracket-style query strings, which cannot express null).

Behaviour changes: `"true"` and `"null"` on a **text** column become text; an unusable
value for a number / boolean / date column becomes a 400 where it was a database error
or a silent mismatch.

### 3.3 One filter pipeline

**Implemented** (after 2.6.2): `FindQueryBuilder.filter()` is that step, used by the
list builder itself and by the aggregate builder's first phase; `finalize()` adds the
order tie-breaker. Counts SQL is still assembled in `CrudService` on top of the shared
filter; moving it is left for when counts next changes.

Originally planned: list, find-one, counts and the first phase of aggregates each set up "root query +
soft delete + joins needed for filtering + where" separately. That set-up becomes one
step inside `FindQueryBuilder` (`build` is split into a filter part and a projection
part). The aggregate builder and counts call the filter part. Counts SQL moves out of
`CrudService` next to the other builders. Result: a rule added to filtering (scope,
allow-list, search) applies to every read by construction.

Also here: order gets the primary key appended as a tie-breaker (B8).

### 3.4 Scope

**Implemented** (after 2.6.2). [docs/scope.md](./scope.md) is the current behaviour;
the text below is the original proposal.

```ts
class OrderService extends CrudService<Order> {
  protected crudScope(ctx: { action: CrudActionsEnum; request?: Request }) {
    return { tenantId: ctx.request.user.tenantId };   // the package's own filter language
  }
}
```

- **Reads** (list, find-one, counts, aggregates): the scope is compiled through the same
  pipeline as a trusted filter (it may use hidden columns and ignores allow-lists) and
  is applied **after** the hooks, as the outermost `AND` around everything else, so a
  client filter, a custom filter or a hook cannot widen it.
- **Writes by id** (update, delete, restore, trash, their bulk forms, reorder): the
  target ids are selected through the scoped pipeline, then mutated by id. A scope that
  uses a relation works for writes too. `beforeMutate` keeps working and composes.
- **Create and update**: a plain equality on a root column in the scope is written onto
  the row after the hooks, so a body cannot name another tenant. The saved row is
  reloaded through the scoped query (create already reloads); if it is not visible the
  transaction rolls back.
- **Request**: generated handlers pass the HTTP request to the service as a context
  argument, so `scope` and hooks can read `request.user` without extra libraries. A
  direct service call has no request; `ctx.request` is then undefined.
- Kept separate from the `query` block because it covers writes.
- **The rule is the application's.** `scope` returns any filter, built from whatever
  the server knows about the caller, or nothing at all:

  ```ts
  protected crudScope({ request }) {
    const user = request.user;
    if (user.isPlatformAdmin) return undefined;                    // no restriction
    if (user.orgIds.length > 1) return { orgId: { $in: user.orgIds } };
    return { orgId: user.orgIds[0] };
  }
  ```

  It can also differ by `action` (read everything, write only your own). An exception
  is therefore always a server decision: no query parameter can turn the scope off.
  On create, a value is written onto the row only when the scope pins the column to a
  single value; with `$in` or no scope the body's value is kept and then checked
  against the scope like any other row.

Limits, stated in the docs: rows reached through a relation (joined children, aggregate
subqueries, cascaded child rows on create) are governed by their own entity, not by the
root's scope.

To prove during implementation: that re-applying the scope as the outer `AND` after a
hook holds when the hook used `where()` or `orWhere()`. If TypeORM's public API cannot
do it, the fallback is to run the hooked query as an id subquery of the scoped one.

### 3.5 The `query` block

`CrudOptions.query` already exists (with one field nothing reads). It becomes the single
place for read configuration:

```ts
@Crud({
  entity: Order,
  query: {
    filter: ['status', 'createdAt', 'customer.name'],   // allow-list; omitted = today's behaviour
    sort:   ['createdAt', 'total'],
    search: ['number', 'customer.name'],                 // ?search=ann
    filters: {                                            // custom fields (#25)
      overdue: (value, ctx) => ({ dueDate: { $lt: new Date() }, status: { $ne: 'paid' } }),
    },
    params: OrderListQuery,                               // extra validated query DTO (#31)
    count: 'exact',                                       // 'exact' | 'none' | { cap: 10000 }
    maxSkip: 100000,
  },
})
```

- An allow-list entry may restrict operators: `{ field: 'createdAt', operators: ['$gte', '$lte'] }`.
- A custom filter returns a filter object, not SQL. It therefore goes through the same
  resolver, stays parameterised, and works inside `$or`, in counts and in aggregates.
  A raw-SQL form is not planned until a real case needs it.
- `params` is validated, shown in Swagger and given to hooks and custom filters in `ctx`.
- Everything is off by default; an app that sets nothing behaves as today.

### 3.6 Relation filters

The resolver knows whether a path crosses a to-many relation, so the package chooses:

| Situation | Query | Why |
|---|---|---|
| Relation is in `relations` | Condition on the joined alias (today's behaviour) | Keeps results identical, including the trimmed children |
| Not loaded, to-one only | Join without selecting it | One row per parent; sortable; uses indexes |
| Not loaded, crosses a to-many | `EXISTS` subquery | No row multiplication; counts stay right |
| `{ posts: { $exists: { status: 'published' } } }`, many-to-many | `EXISTS` through the junction table | |

Conditions on the same relation at the same level go into one `EXISTS`, so they must be
met by the same related row. No setting.

### 3.7 Performance and paging

- `count` and `maxSkip` (3.5) first: small and isolated.
- Separate-query loading of to-many relations (#24): opt-in per controller until two
  releases of real use show identical results, then the default. This is the one place
  a temporary switch is justified, because the SQL changes for every list.
- Cursor paging (#27): decided after measurements. It needs the tie-breaker from 3.3.
- Method: one dataset per database (PostgreSQL, MySQL) of about 100 000 parents with
  three to-many relations of ~10 rows each; record time and the query plan before and
  after for each change. No result is claimed in this document.

### 3.8 Client SDKs

- Fix C1–C6.
- One JSON file of cases ("these builder calls must produce this query") read by both
  the Jest and the Dart tests. Both runners can read a file with no new dependency.
- The server keeps ignoring an empty operator object (`{ "field": {} }`). See section 8.
- The client's copy of the wire types is checked against the server's by a test.

## 4. Supported versions and how they are tested

Proposed official support (needs approval):

| | Versions |
|---|---|
| Node | 20.19+, 22, 24 |
| NestJS | 10, 11, 12 |
| TypeORM | 0.3.21+, 1.x |
| class-validator | 0.14, 0.15 |
| Databases | PostgreSQL 16, MySQL 8.4, SQLite |

CI does not run every combination. Three jobs cover the edges:

| Job | Stack | Runs |
|---|---|---|
| oldest (exists) | Node 20, NestJS 10, Swagger 7, TypeORM 0.3.21, class-validator 0.14.1 | full suite and smoke, three databases |
| locked (today's `test`) | Node 20, NestJS 11, TypeORM 0.3.x | full suite, e2e, smoke |
| latest (exists) | Node 22, NestJS 12, TypeORM 1.x, class-validator 0.15 | full suite (Jest ES-module mode) and smoke, three databases |

Other TypeORM databases (MariaDB, MSSQL, Oracle, CockroachDB) are "may work, not tested".

## 5. Phases

Each phase is one or more small releases. A phase starts only when the previous one is
released and its tests are in CI.

| Phase | Content | Behaviour changes for existing apps |
|---|---|---|
| **0. Patch** (2.6.1) | B1, B2, B3, B5; C1–C6; server rejects `{ field: {} }` | A global page limit starts to apply. Requests that a custom DTO should have refused are refused. Both are the documented behaviour. |
| **1. Safety net** | Characterisation tests for every operator on three databases, aggregates, counts, hooks order, Swagger document snapshot; `oldest` CI job; shared SDK fixtures; full suite on NestJS 12 | None (tests only) |
| **2. Core** | 3.1 resolver, 3.2 values, 3.3 pipeline, B4, B6–B8, B10, removal of dead code; then 3.4 scope | 3.2 as listed there; order among tied rows becomes stable; `hiddenFields` applies per controller (B4) |
| **3. Security and flexibility** | `query.filter`, `query.sort`, `query.filters`, `query.params` | None unless configured |
| **4. Query features** | 3.6 relation filters, `$exists` with conditions and many-to-many, `query.search` | None: each is a request that fails today |
| **5. Performance** | `count`, `maxSkip`, separate-query relation loading (opt-in), with measurements | None by default |
| **6. Paging** | Cursor paging if the measurements justify it | None by default |

Future major version only: `timestamptz` columns in `BaseEntity` (#23). A non-breaking
step is possible earlier: an additional base class with `timestamptz` columns that new
projects can choose. The default cannot change in 2.x because `synchronize` would alter
existing columns.

Not planned: a raw-SQL custom filter, a query-strategy setting, per-feature plugins.

## 6. Where this differs from the requested order

1. **A patch release before any refactor.** B1–B3 weaken protections that the docs
   promise (page limit, DTO validation) in the released version. They are small and
   independent of the architecture, so they should not wait for Phase 2.
2. **The request must reach the service** (part of 3.4). Without it a common scope
   still depends on each app wiring its own request context, which is the custom code
   the scope is meant to remove.
3. **Scope is applied after the hooks, not before.** A hook can replace the whole
   `WHERE` today, so "preserving existing hooks" and "cannot be bypassed by hooks" are
   only both true if the scope goes on last.
4. **Client SDK fixes and shared fixtures are in Phases 0–1**, not a later item: C1 is a
   data-exposure bug on its own.
5. **Separate-query relation loading keeps an opt-in switch at first**, although the
   agreed direction is "no strategy settings". It is temporary and removed once proven.

## 7. Decisions needed

1. Release Phase 0 as 2.6.1 now, before the refactor? It makes B1 and B2/B3 start
   refusing requests that are accepted today.
2. Pass the HTTP request into the service for `scope` and hooks (3.4)?
3. The value rules in 3.2, in particular `"true"` / `"null"` staying text on text
   columns and 400 for unusable values.
4. `hiddenFields` per controller instead of per entity (B4). An app with two controllers
   on one entity that relied on the leak would expose the field on the second one.
5. The supported-version table in section 4, including dropping nothing and testing
   NestJS 10.
6. `BaseEntity` with `timestamptz` as an additional class now, default change in 3.0?

## 8. Changes made while implementing

| Phase | Planned | Done instead | Why |
|---|---|---|---|
| 0 | Server answers 400 for an empty condition `{ "field": {} }`; client throws on `where(field, undefined)` | Server unchanged; the JS client adds no condition for `undefined` | `where('status', filter.status)` with an unset filter is how optional filters are written, and it works today because the server ignores the empty condition. A 400 would break those screens. A client filter is not a security boundary; the scope (3.4) is. |
| 0 | B3: validate bulk items on every controller | Fixed only where a DTO is configured | Without a DTO the items would have to be typed as the entity. An app that runs a strict global pipe (`whitelist` + `forbidNonWhitelisted`) over an entity with no validators would then have every bulk request refused. Needs the Phase 2 handling of entity bodies. |
| 2 | Hook named `scope()` (published as such in 2.7.0-beta.1) | Renamed to `crudScope()` before the stable release | An existing application already had `protected scope(qb)` on its base service; the shared name broke it (compile error, then `500` / `403`). A name with the package's prefix cannot collide with application helpers. Found by auditing real applications, not by the package's own tests. |
| 2 | Scoped writes: select the ids, then write by id | The scope is a subquery inside the write's own WHERE (`id IN (…)`) | One statement, so nothing can change between the check and the write; also one query fewer. MySQL needs the subquery wrapped once more to update a table it reads. Tested on all three databases. |
| 2 | To-many relations in a scope: later (Phase 4) | A direct to-many relation works now (one EXISTS per relation and level) | "I am a member of it" is the most common rule after "same tenant", and refusing it pushed people back to hand-written hooks. Nested to-many stays refused. |
| 2 | Relation-level security: apply the related entity's own scope to joins | Relations of a scoped service are closed until listed (`query.allowedRelations`) | Propagating scopes needs a registry of services per entity, asynchronous resolution before the query is built, and a rule for entities served by several services. Closing relations is deterministic and one line to configure. Propagation remains possible later. |
| 2 | B4: make `hiddenFields` per controller | `hiddenFields` keeps hiding the field for the entity everywhere; new `visibleFields` shows it on one controller | Per-controller hiding would stop protecting the entity when another controller loads it through a relation (a post's `author.passwordHash`). Hiding too much is the safe failure; showing is the step that should be explicit. |
| 2 | Give the unused `query.relations` the meaning "allow-list" | `query.relations` does what the docs always said (always-joined relations); the allow-list is a new `query.allowedRelations` | An app that had set `query.relations` expecting joins would have had every other relation refused. |
| 2 | Options resolved when `@Crud` runs | The controller's options travel with the request (`CrudContext.options`) and are merged with the global config per request | A global config is normally loaded after the controllers are declared (bug B1); one service can also serve several controllers with different options. |
| 2 | Scope: generated handlers pass the request to the service as an argument | The request travels in an `AsyncLocalStorage` context (`CrudContext`), set by an interceptor on every `@Crud()` controller | No service method signature changes; it reaches hooks, nested service calls and custom routes on the same controller; concurrent requests are isolated (tested). A service called outside a route has no request, which the rule must handle explicitly. |
| 2 | Scope: `undefined` means "no restriction" | Only `CrudScope.all` lifts the restriction; `undefined`, `{}`, or any `undefined` inside the filter is a `403` | `{ orgId: user.orgId }` for a user without an organisation becomes `{ orgId: undefined }`. Treating that as "no filter" would expose every row; failing closed makes the mistake visible instead. |
| 2 | Scope on writes: add the scope to the write's WHERE | The rows are selected through the scoped query, then written by id | `beforeMutate` criteria are column-only TypeORM objects; selecting first lets a scope use a to-one relation, and needs no change at the call sites (`resolveMutateWhere`). Cost: no extra query; the scope is part of the load, the write and the reload (`query-count.spec`). |
| 2 | Scope covers relation-level security | Root rows only; to-one relation columns usable in the rule; to-many refused with an error | Related rows belong to another entity whose own rule this service does not know. To-many conditions need the relation-filter work of Phase 4; an allow-list of loadable relations belongs to Phase 3. |
| 2 | Always end the order with the primary key | Only when the list has an order made of plain columns | With no order, many apps rely on the database's natural order (insertion order in practice); appending a UUID key would shuffle their lists. With an order by a computed column that a hook selects, TypeORM cannot build a paged query that mixes it with a column (found by an existing test). |
| 2 | uuid treated as text | `uuid` is its own value type | PostgreSQL raises an error for any non-UUID text compared with a `uuid` column, so that case is a `400` there; on databases that store it as text the value is passed through, because such a column may hold other ids. The text `"null"` also has to mean "empty" for a uuid column, or `ownerId=null` in a query string would reach PostgreSQL as text. |
| 2 | Numeric strings become numbers | A numeric string that a JavaScript number cannot hold exactly stays text | `bigint` and long decimals would be rounded; the database reads the text exactly. Verified with `9007199254740993` on all three databases. |
| 2 | Conversion for every operator | Not for `$like`-style patterns or custom operators | A pattern is text whatever the column is; a custom operator defines its own value shape. |
| 1 | Test NestJS 10 | Also fixed the `@nestjs/swagger` peer range | There is no Swagger 10; NestJS 10 uses Swagger 7 / 8, so the declared range never matched a NestJS 10 install. Found by setting up the oldest-stack job. |
| 1 | Full Jest suite on NestJS 12 | Moved to Phase 2 | Tried two ways. Compiling NestJS's ES modules to CommonJS inside Jest fails on its use of `import.meta`. Jest's native ES-module mode does load NestJS 12; the suite then stops on two CommonJS habits in our own source (named imports from `lodash`, `require('pluralize')`). `lodash` is used for three one-line functions, so Phase 2 removes the dependency and replaces the `require`, after which the latest-stack job can run the full suite. |
| 1 | A Swagger document snapshot | Not added | The oldest and latest stacks run different Swagger majors, which produce different documents. The smoke test builds the document on each stack instead. |
| 0 | B2: apply a DTO's ungrouped rules in addition to the action's group | A DTO is validated without a group unless it declares groups itself | class-validator cannot combine "rules without a group" and "rules of this group" in one pass, and its whitelist depends on the group, so two passes cannot be merged safely. Choosing by whether the DTO uses groups needs no merging and matches class-validator's own documented rules. |

## 9. Review after Phase 2 (2027-01-02)

### What the core is now

```
HTTP request
  └─ CrudContextInterceptor        request + the controller's @Crud options, for the whole call
       └─ generated / custom handler
            └─ CrudService method
                 ├─ FindQueryBuilder.filter()      one "which rows match" step for every read
                 │    ├─ resolveField()            the only walk of entity metadata
                 │    └─ coerceFilterValue()       values by column type
                 ├─ read hooks
                 ├─ crudScope()  → FindQueryBuilder.restrict()   outermost condition, fails closed
                 └─ finalize() / execute
            writes: beforeMutate → scope as a subquery in the write's own WHERE → verify saved rows in scope
```

| Plan item | Status |
|---|---|
| B1, B2, B5 (page limit, DTO validation, counts hook) | fixed, 2.6.1 |
| C1–C6 (client builders) | fixed, 2.6.1 |
| NestJS 10 peer range | fixed, 2.6.2 |
| 3.1 resolver, 3.2 values, 3.3 filter step, 3.4 scope | merged |
| B3 bulk validation without a DTO | merged |
| B4 hidden fields | merged, differently: `hiddenFields` stays entity-wide, `visibleFields` added |
| B6, B7 ignored options, `validation: false` | merged |
| B8 order tie-breaker | merged (sorted lists only) |
| B9 inherited handlers; method named like a trash route | merged (both were reproduced first) |
| B10 Swagger id types | merged |

### Security review of the scope

Checked by tests on sql.js, MySQL 8.4 and PostgreSQL 16, on three stacks:

| Vector | Result |
|---|---|
| Client filter, `$or`, hidden scope column | cannot widen |
| Read hook using `where()` / `orWhere()` | cannot widen (everything before the scope is bracketed) |
| Missing rule: `undefined`, `null`, `{}`, `undefined` inside the filter, empty `$or` | `403`, nothing written |
| Update / delete / restore / trash / reorder of a row outside the scope | `404` or skipped |
| A row that leaves the scope between the check and the write | not written (the write's own WHERE carries the scope) |
| A rule through a to-many relation (one-to-many, many-to-many from either side) | same-row semantics, no duplicate rows |
| Relations on a controller whose service has a scope | closed until listed |
| Create or update that lands outside the scope (single and bulk) | rolled back, `403` |
| `beforeMutate`, `beforeSave`, `beforeCreate`, `beforeUpdate` setting other values | scope is applied after them |
| Trash flags (`withDeleted`, `onlyDeleted`) | scoped |
| Concurrent requests | each keeps its own request |
| Call with no request | gets what the rule gives a missing user |

Not covered by the scope, by design, and what controls it instead:

| Gap | Control today | Possible next step |
|---|---|---|
| Rows loaded through a relation, including nested paths (`task → assignee → assignee.projects`) | Closed by default for a scoped service; opened per relation with `query.allowedRelations`; `@CrudHidden()` | Apply the related entity's own `crudScope()` to the join |
| Rows counted or summed by an aggregate or `$exists` over a relation | same | same |
| Child rows created by cascade in a create body | none | validate children against their entity's scope |
| A to-many relation behind another relation inside a scope rule (a direct one works) | refused with an error | Phase 4 relation filters |
| Code that uses `this.repository` directly | none; outside the package | — |

### Remaining weaknesses in the code

- `CrudService` still assembles the counts SQL itself (on top of the shared filter step).
- `crud-routes.factory.ts` and `swagger.helper.ts` describe each action in four separate
  `switch` blocks; `createBulkDto` / `updateBulkDto` are near-duplicates with ~200 lines
  of example payloads.
- Entities declared with `EntitySchema` (no decorators) are not supported by the DTO and
  Swagger builders, which read decorator metadata.
- `reflection.helper.ts` imports two internal NestJS paths (`@nestjs/common/constants`,
  `…/route-paramtypes.enum`). They exist in NestJS 10, 11 and 12 (CI proves it) but are
  not public API.
- `crudScope()` may run several times per request.
- The client's copy of the wire types is still maintained by hand.
- The example app does not show `crudScope()` yet.

None of these changes a result for a user; they are maintenance cost.

### Version: 2.7.0, not 3.0.0

Nothing was removed from the public API (`src/index.ts` exports are a superset of
2.6.2), no option changed meaning, and an app that defines none of the new options and
sends well-formed requests gets the same answers. Every observable change is either a
documented behaviour that did not work before, or a request that used to fail in the
database and now fails with a `400`. They are listed under "Upgrading to 2.7" in
`MIGRATION.md`. That is a minor release by semantic versioning.

Because the list is long, publish `2.7.0-beta.1` first (the workflow publishes a
`-beta` tag under the `beta` dist-tag, so `latest` stays 2.6.2), try it in a real
application, then publish 2.7.0.

### Decisions

1. Publish `2.7.0-beta.1`, then 2.7.0.
2. Related-entity scope (each entity's rule following it into joins): not built.
   Relations of a scoped service are closed until listed instead (section 8). It can
   still be added later without changing that default.

The measured comparison with 2.6.1 / 2.6.2 is in [COMPATIBILITY-2.7.md](./COMPATIBILITY-2.7.md).
