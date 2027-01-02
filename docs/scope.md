# Scope: who may see and change which rows

`scope()` is one rule, written once on the service, that applies to **every**
operation: lists, find-one, counts, aggregate lists, create, update, delete, restore,
trash, their bulk forms and reorder.

The rule is yours. The package does not know what a tenant, an organisation or a role
is; you return a filter built from whatever your server knows about the caller.

```ts
import { CrudActionsEnum, CrudScope, CrudScopeContext, CrudService } from '@ackplus/nest-crud';

@Injectable()
export class OrderService extends CrudService<Order> {
  constructor(@InjectRepository(Order) repo: Repository<Order>) { super(repo); }

  protected scope({ request, action }: CrudScopeContext) {
    const user = request?.user;
    if (!user) return CrudScope.none;                    // not signed in: nothing
    if (user.isPlatformAdmin) return CrudScope.all;      // explicitly everything
    if (action === CrudActionsEnum.DELETE) return { createdBy: user.id };   // a stricter rule for one action
    return { orgId: { $in: user.orgIds } };              // one organisation or several
  }
}
```

The filter is written in the same language as a client `where` (operators, `$and`,
`$or`), so there is nothing new to learn.

## What you may return

| Return | Meaning |
|---|---|
| a filter, e.g. `{ orgId: 7 }` | only matching rows are visible and writable |
| `CrudScope.all` | no restriction. This is the only way to lift it, and it must be returned on purpose |
| `CrudScope.none` | no row: lists are empty, a single read or write is `404`, create is `403` |
| nothing, `null`, `{}`, or a filter containing `undefined` | **`403`**. A rule that is missing or incomplete never means "everything" |

The last row is the important one. `{ orgId: user.orgId }` for a user with no
organisation is `{ orgId: undefined }`; it is refused, not treated as "no filter".

A service that does not define `scope()` is unrestricted, as before.

## What it guarantees

- **A client cannot widen it.** It is applied after the client's filter, as a separate
  condition; no query parameter turns it off.
- **A hook cannot widen it.** It is applied after `beforeFindMany` / `beforeFindOne` /
  `beforeCounts`, around everything they built, including a hook's `orWhere()` or
  `where()`.
- **Writes use the same rule as reads.** A row outside the scope is not there: `404`
  for a single write, skipped in a bulk one.
- **New and changed rows stay inside it.** A column the scope pins to one value
  (`{ orgId: 7 }`) is written onto the row, so the body cannot name another value.
  With several allowed values (`$in`) the body chooses; a row that ends up outside the
  scope is rolled back with `403`. A row cannot be moved out of the caller's scope.
- It may use **hidden columns** (`@CrudHidden()`): hide `orgId` from clients and still
  scope by it.
- It may use a column of a **to-one relation**: `{ 'project.orgId': 7 }` on a task.

## Where the request comes from

Every `@Crud()` controller makes the HTTP request available for the whole handling of
its routes, generated and custom. Nothing has to be passed around, and requests
running at the same time each keep their own.

A service called from somewhere else has no request:

| Caller | What `scope()` receives | What to do |
|---|---|---|
| a route of a `@Crud()` controller | `request` | nothing |
| another controller | `request: undefined` | add `@UseInterceptors(CrudContextInterceptor)` to it |
| a job, a queue consumer, a script | `request: undefined` | decide in `scope()` what such a call may do, or wrap the call: `CrudContext.run({ request: { user: systemUser } }, () => service.findMany(q))` |

Because a missing user is a case your rule handles explicitly (`CrudScope.none` in the
example above), a call with no context cannot see everything by accident.

## Limits

- **Related rows are their own entity.** The scope of `OrderService` decides which
  orders are visible. Rows loaded through a relation (`relations: ["items"]`), counted
  by an aggregate, or created by cascade belong to another entity and are not filtered
  by this rule. A nested path can lead far: `task → assignee → assignee.projects`
  reaches every project of that person. Control it on the controller with
  `query: { allowedRelations: ['project', 'assignee'] }` (only these may be loaded,
  filtered, sorted or aggregated), or hide a relation with `@CrudHidden()`.
- **A to-many relation cannot be used in a scope yet** (`{ 'members.userId': 5 }`); it
  is a clear error, never an open door. Filtering through to-many relations is planned.
- The rows a write may touch are selected first and then written by id. Between the
  two steps another request could change a row; use database constraints where that
  matters.
- `scope()` can run more than once for one request. Keep it cheap, or cache what it
  needs on the request.

## With the older hooks

`beforeFindMany`, `beforeFindOne`, `beforeCounts` and `beforeMutate` keep working and
can be combined with a scope. If you scoped by tenant in those four hooks, you can
replace them with one `scope()`; see [Migration](./migration.md).
