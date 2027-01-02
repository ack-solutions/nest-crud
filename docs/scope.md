# Scope: who may see and change which rows

`crudScope()` is one rule, written once on the service, that applies to **every**
operation: lists, find-one, counts, aggregate lists, create, update, delete, restore,
trash, their bulk forms and reorder.

The rule is yours. The package does not know what a tenant, an organisation or a role
is; you return a filter built from whatever your server knows about the caller.

```ts
import { CrudActionsEnum, CrudScope, CrudScopeContext, CrudService } from '@ackplus/nest-crud';

@Injectable()
export class OrderService extends CrudService<Order> {
  constructor(@InjectRepository(Order) repo: Repository<Order>) { super(repo); }

  protected crudScope({ request, action }: CrudScopeContext) {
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

A service that does not define `crudScope()` is unrestricted, as before.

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
- It may go through a **to-many relation**, one-to-many or many-to-many:
  `{ 'memberships.userId': user.id }` ("I am a member of it"). Conditions on the same
  relation must be met by the same related row: `{ 'memberships.userId': user.id,
  'memberships.role': 'admin' }` means "I am an admin member", not "I am a member and
  someone is an admin".
- **A write checks the scope in the same statement** that changes the row. A row that
  leaves the scope a moment before the write is not written.

## Where the request comes from

Every `@Crud()` controller makes the HTTP request available for the whole handling of
its routes, generated and custom. Nothing has to be passed around, and requests
running at the same time each keep their own.

A service called from somewhere else has no request:

| Caller | What `crudScope()` receives | What to do |
|---|---|---|
| a route of a `@Crud()` controller | `request` | nothing |
| another controller | `request: undefined` | add `@UseInterceptors(CrudContextInterceptor)` to it |
| a job, a queue consumer, a script | `request: undefined` | decide in `crudScope()` what such a call may do, or wrap the call: `CrudContext.run({ request: { user: systemUser } }, () => service.findMany(q))` |

Because a missing user is a case your rule handles explicitly (`CrudScope.none` in the
example above), a call with no context cannot see everything by accident.

## Relations of a scoped service

A relation leads to rows of another entity, and this service's rule says nothing about
them. A nested path can lead far: `task → assignee → assignee.projects` reaches every
project of that person.

So on a controller whose service defines `crudScope()`, **relations are closed to clients
until you list them**:

```ts
@Crud({ entity: Task, path: 'tasks', query: { allowedRelations: ['project', 'comments'] } })
```

Only listed relations can be loaded, filtered or sorted by, aggregated over or tested
with `$exists`; any other answers `400`. A nested entry (`'project.owner'`) also allows
the path to it. `['*']` opens every relation, if you have checked that is safe.
Relations in `query.relations` (always joined) are allowed by themselves, and code that
calls the service outside a controller is not restricted.

## Limits

- **Rows reached through an allowed relation are not filtered by this rule.** List only
  relations whose rows belong to the same owner as the parent, or hide sensitive ones
  with `@CrudHidden()`. The same goes for aggregates over a relation and for child
  rows created by cascade in a create body.
- A `beforeFindMany` hook that narrows a join limits which related rows are **loaded**, also
  for a list with aggregates. It does not limit the aggregate itself: `count`, `min` or `max`
  over that relation still see every related row. Hide the relation or leave it out of
  `query.allowedRelations` when even that must not be known.
- A scope rule can go through a **direct** to-many relation; a to-many relation behind
  another relation (`'project.members.userId'`) is refused with a clear error.
- `crudScope()` can run more than once for one request. Keep it cheap, or cache what it
  needs on the request.

## With the older hooks

`beforeFindMany`, `beforeFindOne`, `beforeCounts` and `beforeMutate` keep working and
can be combined with a scope. If you scoped by tenant in those four hooks, you can
replace them with one `crudScope()`; see [Migration](./migration.md).
