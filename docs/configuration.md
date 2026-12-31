# Configuration

## `@Crud(options)`

| Option | Type | Description |
| --- | --- | --- |
| `entity` | class | **Required.** The TypeORM entity. |
| `path` | string | URL path the controller mounts at (e.g. `'users'`). Defaults to the entity name. |
| `name` | string | Override the name used for Swagger tags / operation ids. |
| `routes` | object | Per-route config — see below. |
| `softDelete` | boolean | Enable soft-delete + the trash/restore routes. |
| `maxPerPage` | number | Max page size for list queries (default 5000). `maxPageSize` is a legacy alias. |
| `maxBulkSize` | number | Max items in one bulk request (create/update/delete/restore/trash many, reorder); larger requests get `400`. Unlimited by default. Also settable globally. |
| `select` | string[] | Default columns to select when the request doesn't specify `select`. |
| `hiddenFields` | string[] | Columns/relations to hide from the entire query surface (never selected, rejected in `where`/`order`/`aggregates`). Per-controller alternative to the [`@CrudHidden()`](./querying.md#hiding-sensitive-fields) decorator. |
| `query.relations` | string[] | Relations always joined for this controller. |
| `messages` | object | Override response messages (i18n) — `{ deleted, noItemsToDelete, restored, reordered, notFound }`. `notFound` is the text of every 404. |
| `validation` | ValidationPipeOptions \| false | Options for the per-route `ValidationPipe`, or `false` to disable generated validation. |
| `dto.create` / `dto.update` | class | Custom request-body DTOs. When omitted, a DTO derived from the entity (minus `id`/timestamps) is used. |
| `debug` | boolean | Verbose query logging (also toggled by the `NEST_CRUD_DEBUG` env var). |

### `routes`

Each route accepts `{ enabled, guards, interceptors, decorators }` (or the boolean
shorthand `true` / `false`). All routes are enabled by default; list a route with
`{ enabled: false }` to remove it.

```ts
@Crud({
  entity: User,
  path: 'users',
  softDelete: true,
  routes: {
    create:  { enabled: true, guards: [JwtAuthGuard] },
    delete:  { enabled: true, guards: [JwtAuthGuard, AdminGuard] },
    findMany:{ enabled: true, interceptors: [CacheInterceptor] },
    reorder: false, // not an ordered entity → disable
  },
})
```

The route names are: `findMany`, `findAll`, `counts`, `findOne`, `create`,
`createMany`, `update`, `updateMany`, `delete`, `deleteMany`, `deleteFromTrash`,
`deleteFromTrashMany`, `restore`, `restoreMany`, `reorder`.

## Generated routes

| Action | Method & path | Returns |
| --- | --- | --- |
| findMany | `GET /` | `{ items, total }` |
| findAll | `GET /get/all` | `T[]` |
| counts | `GET /get/counts` | `{ total, data? }` |
| findOne | `GET /:id` | `T` |
| create | `POST /` | `T` (201) |
| createMany | `POST /bulk` | `T[]` (201) |
| update | `PUT /:id` | `T` |
| updateMany | `PUT /bulk` | `T[]` |
| delete | `DELETE /:id` | `{ message }` |
| deleteMany | `DELETE /delete/bulk?ids=…` | `{ message }` |
| reorder | `PUT /reorder` | — |
| deleteFromTrash † | `DELETE /:id/trash` | `{ success, message }` |
| deleteFromTrashMany † | `DELETE /trash/bulk?ids=…` | `{ success, message }` |
| restore † | `PUT /:id/restore` | `{ success, message }` |
| restoreMany † | `PUT /restore/bulk` | `{ success, message }` |

† only generated when `softDelete: true`.

The query-based bulk routes take **one or many** ids: `?ids=a&ids=b` for several,
or just `?ids=a` for a single row (a lone id is accepted and treated as a
one-element list). `restoreMany` takes its ids in the body (`{ "ids": [...] }`).

## Hiding sensitive fields

`hiddenFields` (and the `@CrudHidden()` entity decorator) remove columns or
relations from the generated query surface entirely — they're never returned,
and naming one in `where` / `order` / `aggregates` / `relations` returns `400`,
indistinguishable from an unknown field. This is a recently added security
control; the full behaviour table and examples live in
[Querying → Hiding sensitive fields](./querying.md#hiding-sensitive-fields).

```ts
@Crud({ entity: User, path: 'users', hiddenFields: ['passwordHash', 'auditLogs'] })
export class UserController {
  constructor(public service: UserService) {}
}
```

## Response messages (i18n)

Override the messages returned by delete / restore / reorder — per controller via
`messages`, or globally via `CrudConfigService`. Any omitted key falls back to the
English default.

```ts
@Crud({
  entity: User,
  path: 'users',
  messages: {
    deleted: 'Utilisateur supprimé',
    restored: 'Utilisateur restauré',
    reordered: 'Ordre mis à jour',
    notFound: 'Introuvable',
    noItemsToDelete: 'Aucun élément à supprimer',
  },
})
```

## Global defaults — `CrudConfigService` / `NestCrudModule.forRoot`

Set defaults for every controller once. The idiomatic way is `NestCrudModule.forRoot`
in your module:

```ts
import { NestCrudModule } from '@ackplus/nest-crud';

@Module({
  imports: [
    NestCrudModule.forRoot({
      maxPerPage: 1000,      // or the legacy `maxPageSize` alias
      // messages: { ... },  // default response messages for all controllers
      // routes: { ... },    // override default route config globally
    }),
  ],
})
export class AppModule {}
```

Or call the underlying loader directly at bootstrap — equivalent:

```ts
import { CrudConfigService } from '@ackplus/nest-crud';

CrudConfigService.load({ maxPerPage: 1000 });
```

Per-controller `@Crud({ ... })` options always override these globals.

::: tip Call order
`maxPerPage` and `messages` are read per request, so they apply no matter when you
load them. Global **`routes`** overrides are read when each `@Crud()` decorator runs
(at import time), so load them **before** your CRUD controllers are imported — e.g.
`forRoot` at the top of your root module's `imports`.
:::

## See also

- [Querying](./querying.md) — every operator, relations, aggregates, `having`, hiding fields.
- [Packages & links](./packages.md) — the npm and pub.dev client builders that produce these queries.
