import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { And, EntityManager, Equal, FindOperator, FindOptionsWhere, In, Raw, Repository, SaveOptions, SelectQueryBuilder } from 'typeorm';
import type { DeepPartial } from 'typeorm';

import { BaseEntity } from '../base-entity';
import { sumBy, uniq } from '../utils';
import { AggregateQueryBuilder } from '../helper/aggregate-query-builder';
import { CrudContext } from '../helper/crud-context';
import { FindQueryBuilder } from '../helper/find-query-builder';
import { resolveField } from '../helper/query-builder-helper';
import { stripAuditFields, stripServerManagedFields } from '../helper/new-row';
import { applyListPagination, applyNoPaginationLimit, sanitizeCountsFilter } from '../helper/pagination-limit';
import { RequestQueryParser } from '../helper/request-query-parser';
import { CrudActionsEnum, CrudMessages, CrudOptions, CrudSaveContext, CrudScope, CrudScopeContext, CrudScopeResult, ICountsRequest, ICountsResult, IDeleteManyOptions, IFindManyOptions, IFindOneOptions, FindAllResponse, PaginationResponse } from '../interface/crud';
import { ID } from '../interface/typeorm';
import { CrudConfigService } from './crud-config.service';


export class CrudService<T extends BaseEntity> {

    options: CrudOptions;

    /**
     * Column written by `reorder()`. Defaults to `order` (the column on
     * `BaseEntityWithOrder`). Override in a subclass for entities that sort on a
     * different column:
     *
     * ```ts
     * class BlockService extends CrudService<Block> {
     *   protected reorderColumn = 'sortOrder';
     * }
     * ```
     */
    protected reorderColumn = 'order';

    constructor(readonly repository: Repository<T>) { }

    /**
     * Resolve a response message, allowing a global override via
     * `CrudConfigService.load({ messages })`. Falls back to the English default.
     */
    protected msg(key: keyof CrudMessages, fallback: string): string {
        return CrudContext.get()?.options?.messages?.[key] ?? CrudConfigService.config.messages?.[key] ?? fallback;
    }

    /**
     * The 404 for a row that isn't found. Never carries the search criteria (they can
     * include conditions a scope hook added); set `messages.notFound` to change the text.
     */
    protected notFound(fallback: string): NotFoundException {
        return new NotFoundException(this.msg('notFound', fallback));
    }

    /**
     * Hook that runs before `create()` and `update()` persist data.
     *
     * Use this to:
     * - Normalize/transform incoming fields (e.g. trim strings)
     * - Set server-side defaults (e.g. `createdBy`, `updatedBy`)
     * - Remove/override unsafe values before saving
     *
     * The payload is already sanitized when this runs (see `prepareCreateData` /
     * `prepareUpdateData`): on create it has no generated id or audit columns; on
     * update its primary key is the stored row's, whatever the body said. Anything
     * you set here (including those fields) is kept.
     *
     * @param entity Partial entity payload that will be saved.
     * @param _request Optional original request context (controller can pass anything).
     * @param _context What is being saved: the action and, for `update` /
     *   `updateMany`, the stored row (`oldData`) — so a hook can merge a partial body.
     * @returns The final entity payload that will be passed into TypeORM save/update.
     */
    protected async beforeSave(entity: Partial<T>, _request?: any, _context?: CrudSaveContext<T>): Promise<Partial<T>> {
        return entity;
    }

    /**
     * Sanitize a create body before any hook runs, so a create always **inserts**.
     * Drops the generated primary key and the create / update / delete date and
     * version columns from the row and, recursively, from its owned child rows
     * (one-to-many, inverse one-to-one). References (many-to-one, `...Id` columns,
     * many-to-many) keep their ids. See `stripServerManagedFields`.
     *
     * Override only if clients must supply their own ids (e.g. offline-generated
     * UUIDs) — and then guard against overwriting rows yourself:
     *
     * ```ts
     * protected prepareCreateData(data: Partial<Note>) {
     *   return data; // keep client ids
     * }
     * ```
     */
    protected prepareCreateData(data: Partial<T>): Partial<T> {
        return stripServerManagedFields(this.repository.metadata, data);
    }

    /**
     * Sanitize an update body before any hook runs: drops the create / update /
     * delete date and version columns (so a client can't backdate a row or
     * soft-delete it through `PUT`) and sets the primary key to the stored row's,
     * so hooks never see an id that names another row.
     */
    protected prepareUpdateData(data: Partial<T>, oldData: T): Partial<T> {
        const primaryKey = this.repository.metadata.primaryColumns[0].propertyName;
        return {
            ...stripAuditFields(this.repository.metadata, data),
            [primaryKey]: (oldData as any)[primaryKey],
        } as Partial<T>;
    }

    /**
     * Hook that runs after `save()` and `update()`.
     *
     * Use this to:
     * - Add additional post-save logic (e.g. logging, notifications)
     * - Trigger related actions (e.g. indexing, cache invalidation)
     * - Validate the saved entity (e.g. check for required fields)
     *
     * @param newValue The newly saved entity (reloaded from DB).
     * @param _oldValue The previous entity state (before save).
     * @param _request The original request context.
     * @returns The final entity to return to the client.
     */
    protected async afterSave(newValue: T, _oldValue?: any, _request?: any): Promise<T> {
        return newValue;
    }

    /**
     * Hook that runs before `create()`.
     *
     * Use this to:
     * - Normalize/transform incoming fields (e.g. trim strings)
     * - Set server-side defaults (e.g. `createdBy`, `updatedBy`)
     * - Remove/override unsafe values before saving
     */
    protected async beforeCreate(entity: Partial<T>, _request?: any, _context?: CrudSaveContext<T>) {
        return entity;
    }

    /**
     * Hook that runs after `create()`.
     *
     * Use this to:
     * - Add additional post-save logic (e.g. logging, notifications)
     * - Trigger related actions (e.g. indexing, cache invalidation)
     * - Validate the saved entity (e.g. check for required fields)
     */
    protected async afterCreate(newValue: T, _oldValue?: any, _request?: any) {
        return newValue;
    }

    /**
     * Hook that runs before `update()`.
     *
     * Use this to:
     * - Normalize/transform incoming fields (e.g. trim strings)
     * - Set server-side defaults (e.g. `createdBy`, `updatedBy`)
     * - Remove/override unsafe values before saving
     */
    protected async beforeUpdate(entity: Partial<T>, _entityData?: T, _context?: CrudSaveContext<T>) {
        return entity;
    }

    /**
     * Hook that runs after `update()`.
     *
     * Use this to:
     * - Add additional post-save logic (e.g. logging, notifications)
     * - Trigger related actions (e.g. indexing, cache invalidation)
     * - Validate the saved entity (e.g. check for required fields)
     */
    protected async afterUpdate(newValue: T, _oldValue?: any, _request?: any) {
        return newValue;
    }


    /**
     * Hook that runs before executing list queries (`findMany()` and `findAll()`).
     *
     * Use this to:
     * - Add additional `andWhere` constraints (tenant scoping, RBAC, etc.)
     * - Force joins/relations
     * - Add default ordering when client didn’t specify one
     *
     * @param queryBuilder The TypeORM query builder produced by `FindQueryBuilder`.
     * @param _orgRequest The original request query object (raw query params).
     * @returns The query builder to execute (can be the same instance).
     */
    protected async beforeFindMany(queryBuilder: SelectQueryBuilder<T>, _orgRequest?: any): Promise<SelectQueryBuilder<T>> {
        return queryBuilder;
    }

    /**
     * Hook that runs before executing `counts()`.
     *
     * @param queryBuilder The TypeORM query builder produced by `FindQueryBuilder`.
     * @param _orgRequest The original request context.
     * @returns The query builder to execute.
     */
    protected async beforeCounts(queryBuilder: SelectQueryBuilder<T>, _orgRequest?: any): Promise<SelectQueryBuilder<T>> {
        return queryBuilder;
    }
    /**
     * Hook that runs before executing `findOne()`.
     *
     * @param queryBuilder The TypeORM query builder produced by `FindQueryBuilder`.
     * @param _orgRequest The original request context.
     * @returns The query builder to execute.
     */
    protected async beforeFindOne(queryBuilder: SelectQueryBuilder<T>, _orgRequest?: any): Promise<SelectQueryBuilder<T>> {
        return queryBuilder;
    }

    /**
     * Decide whether the client may use the soft-delete query flags
     * (`withDeleted` / `onlyDeleted`) on a read. These flags are query *capabilities*,
     * not an authorization boundary — anyone can append `?withDeleted=true` unless you
     * gate it. Return `false` to force them off: the read then sees only live rows no
     * matter what the client sent (applies to `findMany` / `findAll` / `counts`, and
     * the aggregate path). Override to restrict the trash to privileged callers:
     *
     * ```ts
     * protected async allowSoftDeleteFilter() {
     *   return this.ctx.isManager; // members never see soft-deleted rows
     * }
     * ```
     *
     * Default: allowed (unchanged behaviour).
     */
    protected async allowSoftDeleteFilter(_request?: any): Promise<boolean> {
        return true;
    }

    /**
     * Force the soft-delete flags off when {@link allowSoftDeleteFilter} denies them,
     * so a client can't read trashed rows via `?withDeleted` / `?onlyDeleted`.
     */
    private async applySoftDeleteAccess(parsed: IFindManyOptions, request?: any): Promise<void> {
        if ((parsed.withDeleted || parsed.onlyDeleted) && !(await this.allowSoftDeleteFilter(request))) {
            parsed.withDeleted = false;
            parsed.onlyDeleted = false;
        }
    }

    /**
     * Hook that runs before `delete()`.
     *
     * Use this to:
     * - Normalize/transform incoming fields (e.g. trim strings)
     * - Set server-side defaults (e.g. `createdBy`, `updatedBy`)
     * - Remove/override unsafe values before saving
     */
    protected async beforeDelete(data: T) {
        return data;
    }

    /**
     * Hook that runs after `delete()`.
     *
     * Use this to:
     * - Add additional post-save logic (e.g. logging, notifications)
     * - Trigger related actions (e.g. indexing, cache invalidation)
     * - Validate the saved entity (e.g. check for required fields)
     */
    protected async afterDelete(oldData: T) {
        return oldData;
    }

    /**
     * Hook that runs before `deleteMany()`.
     *
     * Use this to:
     * - Normalize/transform incoming fields (e.g. trim strings)
     * - Set server-side defaults (e.g. `createdBy`, `updatedBy`)
     * - Remove/override unsafe values before saving
     */
    protected async beforeDeleteMany(ids: ID[]) {
        return ids;
    }

    /**
     * Hook that runs after `deleteMany()`.
     *
     * Use this to:
     * - Add additional post-save logic (e.g. logging, notifications)
     * - Trigger related actions (e.g. indexing, cache invalidation)
     * - Validate the saved entity (e.g. check for required fields)
     */
    protected async afterDeleteMany(ids: ID[]) {
        return ids;
    }

    /**
     * Hook that runs before `deleteFromTrash()`.
     *
     * Use this to:
     * - Normalize/transform incoming fields (e.g. trim strings)
     * - Set server-side defaults (e.g. `createdBy`, `updatedBy`)
     * - Remove/override unsafe values before saving
     */
    protected async beforeDeleteFromTrash(data: T) {
        return data;
    }

    /**
     * Hook that runs after `deleteFromTrash()`.
     *
     * Use this to:
     * - Add additional post-save logic (e.g. logging, notifications)
     * - Trigger related actions (e.g. indexing, cache invalidation)
     * - Validate the saved entity (e.g. check for required fields)
     */
    protected async afterDeleteFromTrash(oldData: T) {
        return oldData;
    }

    /**
     * Hook that runs before `deleteFromTrashMany()`.
     *
     * Use this to:
     * - Normalize/transform incoming fields (e.g. trim strings)
     * - Set server-side defaults (e.g. `createdBy`, `updatedBy`)
     * - Remove/override unsafe values before saving
     */
    protected async beforeDeleteFromTrashMany(ids: ID[]) {
        return ids;
    }

    /**
     * Hook that runs after `deleteFromTrashMany()`.
     *
     * Use this to:
     * - Add additional post-save logic (e.g. logging, notifications)
     * - Trigger related actions (e.g. indexing, cache invalidation)
     * - Validate the saved entity (e.g. check for required fields)
     */
    protected async afterDeleteFromTrashMany(ids: ID[]) {
        return ids;
    }

    /**
     * Hook that runs before `restore()`.
     *
     * Use this to:
     * - Normalize/transform incoming fields (e.g. trim strings)
     * - Set server-side defaults (e.g. `createdBy`, `updatedBy`)
     * - Remove/override unsafe values before saving
     */
    protected async beforeRestore(data: T) {
        return data;
    }

    /**
     * Hook that runs after `restore()`.
     *
     * Use this to:
     * - Add additional post-save logic (e.g. logging, notifications)
     * - Trigger related actions (e.g. indexing, cache invalidation)
     * - Validate the saved entity (e.g. check for required fields)
     */
    protected async afterRestore(oldData: T) {
        return oldData;
    }

    /**
     * Hook that runs before `restoreMany()`.
     *
     * Use this to:
     * - Normalize/transform incoming fields (e.g. trim strings)
     * - Set server-side defaults (e.g. `createdBy`, `updatedBy`)
     * - Remove/override unsafe values before saving
     */
    protected async beforeRestoreMany(ids: ID[]) {
        return ids;
    }

    /**
     * Hook that runs after `restoreMany()`.
     *
     * Use this to:
     * - Add additional post-save logic (e.g. logging, notifications)
     * - Trigger related actions (e.g. indexing, cache invalidation)
     * - Validate the saved entity (e.g. check for required fields)
     */
    protected async afterRestoreMany(ids: ID[]) {
        return ids;
    }

    /**
     * (Named `crudScope`, not `scope`: applications already have their own `scope`
     * helpers on base services, and a shared name would replace them.)
     *
     * Which rows the caller may see and change. One rule for **every** operation:
     * lists, find-one, counts, aggregate lists, create, update, delete, restore, trash,
     * their bulk forms and reorder.
     *
     * Return a filter in the package's own filter language, built from whatever your
     * server knows about the caller. The rule is yours; nothing here assumes a tenant
     * column or a role model:
     *
     * ```ts
     * protected crudScope({ request, action }: CrudScopeContext) {
     *   const user = request?.user;
     *   if (!user) return CrudScope.none;                       // not signed in
     *   if (user.isPlatformAdmin) return CrudScope.all;         // explicit: everything
     *   if (action === CrudActionsEnum.DELETE) return { ownerId: user.id };
     *   return { orgId: { $in: user.orgIds } };                 // one or several orgs
     * }
     * ```
     *
     * - `CrudScope.all` is the only way to lift the restriction, and it has to be
     *   returned on purpose. Returning nothing, `{}`, or a filter with an `undefined`
     *   value (`{ orgId: user.orgId }` with no org) answers `403`: a missing rule never
     *   means "everything".
     * - The scope is applied after the client's filter and after the read hooks, as
     *   the outermost condition, so neither can widen it. It may use hidden columns
     *   and columns of to-one relations (`'project.orgId'`).
     * - On create and update, a column the scope pins to one value (`{ orgId: 7 }`) is
     *   written onto the row, so the body cannot name another value; the saved row
     *   must then be inside the scope or the write is rolled back with `403`.
     * - `request` is the HTTP request of the route. A service called from elsewhere
     *   (a job, another service) has none unless the caller wraps the call in
     *   `CrudContext.run({ request }, …)`; decide here what such a call may do.
     * - It can be called more than once for one request; keep it cheap.
     *
     * Rows reached through a relation (loaded children, aggregate subqueries, child
     * rows created by cascade) belong to their own entity and are not covered.
     *
     * Default: `CrudScope.all` (no restriction, as before).
     */
    protected crudScope(_context: CrudScopeContext): CrudScopeResult | Promise<CrudScopeResult> {
        return CrudScope.all;
    }

    /** Whether this service defines a `crudScope()` of its own. */
    private crudHasScope(): boolean {
        return this.crudScope !== CrudService.prototype.crudScope;
    }

    /**
     * The scope for an action: `null` for no restriction, `false` for no row, or the
     * filter. Anything else the hook returned is refused, so a mistake cannot open
     * the data.
     */
    private async crudScopeFor(action: CrudActionsEnum): Promise<Record<string, any> | false | null> {
        const result = await this.crudScope({ action, request: CrudContext.get()?.request });
        if (result === CrudScope.all) return null;
        if (result === CrudScope.none) return false;
        if (!CrudService.isUsableCrudScope(result)) {
            throw new ForbiddenException();
        }
        return result as Record<string, any>;
    }

    /** A non-empty filter with no `undefined` anywhere in it. */
    private static isUsableCrudScope(value: unknown, root = true): boolean {
        if (value === undefined || typeof value === 'symbol' || typeof value === 'function') return false;
        if (value === null || typeof value !== 'object' || value instanceof Date) return !root;
        if (Array.isArray(value)) return !root && value.every((item) => CrudService.isUsableCrudScope(item, false));
        const keys = Object.keys(value as object);
        if (keys.length === 0) return false;
        return keys.every((key) => {
            const item = (value as any)[key];
            if ((key === '$and' || key === '$or') && !(Array.isArray(item) && item.length > 0)) return false;
            return CrudService.isUsableCrudScope(item, false);
        });
    }

    /** Restrict a read to the scope. Call it last, after the read hooks. */
    private async crudRestrictRead(builder: SelectQueryBuilder<T>, action: CrudActionsEnum): Promise<void> {
        const scope = await this.crudScopeFor(action);
        if (scope !== null) {
            FindQueryBuilder.restrict(this.repository, builder, scope);
        }
    }

    /** The values a scope pins root columns to (`{ orgId: 7 }`, `{ orgId: { $eq: 7 } }`). */
    private crudScopeValues(scope: Record<string, any> | null): Partial<T> {
        const values: Record<string, any> = {};
        for (const [key, raw] of Object.entries(scope ?? {})) {
            const value = raw && typeof raw === 'object' && !(raw instanceof Date) && Object.keys(raw).length === 1 && '$eq' in raw ? raw.$eq : raw;
            const single = value === null || ['string', 'number', 'boolean'].includes(typeof value) || value instanceof Date;
            const field = single ? resolveField(this.repository.metadata, key) : undefined;
            if (field?.kind === 'column' && field.relations.length === 0 && !field.column!.embeddedMetadata) {
                values[key] = value;
            }
        }
        return values as Partial<T>;
    }

    /** `403` unless every one of these saved rows is inside the scope. */
    private async crudAssertInScope(manager: EntityManager, ids: ID[], scope: Record<string, any> | null): Promise<void> {
        if (scope === null || ids.length === 0) return;
        const repository = manager.getRepository<T>(this.repository.target);
        const primaryKey = this.repository.metadata.primaryColumns[0].propertyName;
        const builder = repository.createQueryBuilder(this.repository.metadata.targetName)
            .withDeleted()
            .where({ [primaryKey]: In(ids) } as any);
        FindQueryBuilder.restrict(repository, builder, scope);
        if ((await builder.getCount()) !== new Set(ids.map(String)).size) {
            throw new ForbiddenException();
        }
    }

    /**
     * Hook that augments the WHERE used by every mutation-by-criteria method:
     * `update` / `delete` / `deleteFromTrash` / `restore`, their bulk variants, and
     * each per-row write of `reorder`.
     *
     * This is the **write-side counterpart** to `beforeFindMany` / `beforeFindOne`.
     * Whatever criteria you return is what loads AND mutates the row(s), so a row
     * that doesn't match becomes invisible to writes: `update`/`delete` return
     * `404`, and the bulk variants silently skip it. Use it to make mutations
     * tenant-safe in one place instead of guarding each per-action hook.
     *
     * ```ts
     * // Every mutation is scoped to the caller's tenant.
     * protected async beforeMutate(criteria: FindOptionsWhere<Block>) {
     *   return { ...criteria, propertyId: this.ctx.propertyId };
     * }
     * ```
     *
     * The criteria is column-level (TypeORM's `delete`/`update`/`restore` WHERE),
     * so use plain columns — no relation joins. For single-row mutations (and each
     * reorder write) `criteria` is `{ id }`; for bulk it's `{ id: In(ids) }`.
     *
     * @param criteria The id/where criteria the mutation is about to run.
     * @param _action  Which mutation is running (a `CrudActionsEnum` value).
     * @returns The criteria to use (return it unchanged to keep default behaviour).
     */
    protected async beforeMutate(
        criteria: FindOptionsWhere<T>,
        _action: CrudActionsEnum,
    ): Promise<FindOptionsWhere<T>> {
        return criteria;
    }

    /**
     * Hook that runs before `reorder()` writes the new positions.
     *
     * Return a narrowed/transformed id list. Tenant scoping doesn't need this any
     * more — each reorder write already goes through `beforeMutate` — but it's the
     * place to drop foreign ids up front so positions stay contiguous (0, 1, 2…)
     * for the rows that are actually written:
     *
     * ```ts
     * protected async beforeReorder(ids: ID[]) {
     *   const owned = await this.repository.find({
     *     where: { id: In(ids), propertyId: this.ctx.propertyId } as any,
     *     select: ['id'],
     *   });
     *   const ownedIds = new Set(owned.map(r => r.id));
     *   return ids.filter(id => ownedIds.has(id as string)); // preserves order
     * }
     * ```
     */
    protected async beforeReorder(ids: ID[]): Promise<ID[]> {
        return ids;
    }

    /**
     * Create a single record.
     *
     * - Input: partial entity payload (only valid columns/relations are persisted)
     * - Output: the newly created entity (reloaded from DB)
     *
     * Hooks:
     * - `beforeSave()` then `beforeCreate()` run before persistence
     * - `afterSave()` then `afterCreate()` run after persistence
     *
     * Always inserts: a body `id` (and child-row ids) are dropped first by
     * `prepareCreateData`, so a create can never overwrite an existing row.
     */
    async create(data: Partial<T>, saveOptions: SaveOptions = {}): Promise<T> {
        if (data) {
            data = this.prepareCreateData(data);
        }
        if (!data || Object.keys(data).length === 0) {
            throw new BadRequestException('No data provided for insert.');
        }
        const scope = await this.crudScopeFor(CrudActionsEnum.CREATE);
        if (scope === false) {
            throw new ForbiddenException();
        }
        const context: CrudSaveContext<T> = { action: CrudActionsEnum.CREATE };
        data = await this.beforeSave(data, undefined, context);

        // Filter out invalid columns
        const validColumns = this.repository.metadata.columns.map(c => c.propertyName);
        const validRelations = this.repository.metadata.relations.map(r => r.propertyName);
        const validProperties = [...validColumns, ...validRelations];

        let filteredData: any = Object.fromEntries(Object.entries(data).filter(([key]) => validProperties.includes(key)));
        filteredData = await this.beforeCreate(filteredData, undefined, context);

        // What the scope pins is written last, so neither the body nor a hook names another value.
        Object.assign(filteredData, this.crudScopeValues(scope));

        const primaryKey = this.repository.metadata.primaryColumns[0].propertyName;
        const entity = this.repository.create(filteredData);
        const byId = (row: any) => ({ [primaryKey]: row[primaryKey] }) as FindOptionsWhere<T>;
        const createdEntity: T = scope === null
            ? await this.repository.findOneByOrFail(byId(await this.repository.save(entity as unknown as T, saveOptions)))
            : await this.repository.manager.transaction(async (manager) => {
                const row: any = await manager.save(entity as unknown as T, saveOptions);
                const repository = manager.getRepository<T>(this.repository.target);
                // The reload carries the scope, so finding the row is the check.
                const found = await repository.findOneBy(this.crudWithinScope(byId(row), scope));
                if (found) return found;
                await this.crudAssertInScope(manager, [row[primaryKey]], scope);
                return repository.findOneByOrFail(byId(row));
            });

        await this.afterSave(createdEntity, null, filteredData);
        await this.afterCreate(createdEntity, null, filteredData);

        return createdEntity;
    }

    /**
     * Create multiple records in a transaction.
     *
     * - Input: `{ bulk: Partial<T>[] }`
     * - Output: array of created entities
     *
     * Hooks:
     * - For each item: `beforeSave()` + `beforeCreate()` before persistence
     * - For each saved item: `afterSave()` + `afterCreate()` after persistence
     */
    async createMany(
        data: { bulk: Partial<T>[] },
        saveOptions: SaveOptions = {},
        ..._others: any[]
    ): Promise<T[]> {
        const reloaded = await this.repository.manager.transaction(async (manager) => {
            const scope = await this.crudScopeFor(CrudActionsEnum.CREATE_MANY);
            if (scope === false) {
                throw new ForbiddenException();
            }
            const context: CrudSaveContext<T> = { action: CrudActionsEnum.CREATE_MANY, manager };
            // Always insert: drop body / child ids before any hook (see prepareCreateData).
            // Sequential, not Promise.all: hooks may query through `context.manager`,
            // and concurrent queries on a transaction's single connection are unsafe.
            const bulk: Partial<T>[] = [];
            for (const item of data.bulk) {
                let row = await this.beforeSave(this.prepareCreateData(item), undefined, context);
                row = await this.beforeCreate(row, undefined, context);
                bulk.push(Object.assign(row, this.crudScopeValues(scope)));
            }

            const entities = manager.create(this.repository.target as any, bulk);

            const savedEntities = await manager.save<T>(entities as T[], saveOptions);

            // Reload so generated columns / DB defaults / relations are present,
            // matching the single create() behaviour. One IN(...) query (not N
            // concurrent ones) — concurrent queries on a transaction's single
            // connection are deprecated in pg and removed in pg@9.
            const primaryKey = this.repository.metadata.primaryColumns[0].propertyName;
            const ids = savedEntities.map((saved: any) => saved[primaryKey]);
            // The reload carries the scope: every row found means every row is inside it.
            const found = await manager.find(this.repository.target as any, {
                where: this.crudWithinScope({ [primaryKey]: In(ids) } as FindOptionsWhere<T>, scope),
            }) as T[];
            if (found.length < ids.length) {
                await this.crudAssertInScope(manager, ids, scope);
            }
            const byId = new Map(found.map((e: any) => [String(e[primaryKey]), e]));
            return savedEntities.map((saved: any) => byId.get(String(saved[primaryKey])) ?? saved) as T[];
        });

        // After-hooks run once the transaction has committed (like single create()):
        // a hook using `this.repository` sees the saved rows and can't block on them.
        for (let i = 0; i < reloaded.length; i++) {
            await this.afterSave(reloaded[i], null, data.bulk[i]);
            await this.afterCreate(reloaded[i], null, data.bulk[i]);
        }

        return reloaded;
    }

    async findMany(query: IFindManyOptions, crudOptions?: Partial<CrudOptions>, ..._others: any[]): Promise<PaginationResponse<T>> {
        /**
         * List endpoint WITH pagination metadata.
         *
         * Query parameters (same for `findMany` and `findAll`):
         * - `where`: JSON string or nested object. Supports operators like `$eq`, `$in`, `$like`, `$and`, `$or`, etc.
         * - `relations`: JSON string/object to join relations (and optional relation-level where/select).
         * - `order`: JSON string/object like `{ "createdAt": "DESC" }`
         * - `select`: JSON string/array of columns to select
         * - Soft delete flags: `withDeleted=true` or `onlyDeleted=true`
         *
         * Pagination parameters:
         * - `take` / `limit`: page size (server enforces `maxPerPage`)
         * - `skip` / `offset`: starting index
         *
         * Response:
         * - `{ items: T[]; total: number }`
         */
        const parsedOptions = RequestQueryParser.parse(query || {});
        await this.applySoftDeleteAccess(parsedOptions, query);
        applyListPagination(parsedOptions, crudOptions);

        // Aggregate path: user-defined count/sum/avg/min/max over relations, with
        // optional HAVING/order on the aggregate aliases (two-phase derived table).
        // Runs the SAME `beforeFindMany` scoping as the normal path so tenant /
        // visibility guards are enforced here too.
        if (AggregateQueryBuilder.has(parsedOptions)) {
            return this.createAggregateQueryBuilder().getManyAndCount(
                parsedOptions,
                async (qb) => {
                    await this.beforeFindMany(qb, query);
                    await this.crudRestrictRead(qb, CrudActionsEnum.FIND_MANY);
                    return qb;
                },
                (qb) => this.beforeFindMany(qb, query),
            );
        }

        let queryBuilder = this.createFindQueryBuilder();

        let builder = queryBuilder.build(parsedOptions);
        builder = await this.beforeFindMany(builder, query);
        await this.crudRestrictRead(builder, CrudActionsEnum.FIND_MANY);
        queryBuilder.finalize(builder);
        const [items, total] = await builder.getManyAndCount();

        return {
            items,
            total,
        };
    }

    /**
  * List endpoint WITHOUT pagination metadata.
  *
  * - Uses the same filtering/sorting/relations/select parameters as `findMany()`
  * - Ignores any `skip/offset` so clients can’t page through results here
  * - Still enforces `maxPerPage` as a hard cap to prevent unbounded queries
  *
  * Response:
  * - `T[]` (only data, no `total`)
  */
    async findAll(query: IFindManyOptions, crudOptions?: Partial<CrudOptions>, ..._others: any[]): Promise<FindAllResponse<T>> {
        const parsedOptions = RequestQueryParser.parse(query || {});
        await this.applySoftDeleteAccess(parsedOptions, query);
        applyNoPaginationLimit(parsedOptions, crudOptions);

        if (AggregateQueryBuilder.has(parsedOptions)) {
            const { items } = await this.createAggregateQueryBuilder().getManyAndCount(
                parsedOptions,
                async (qb) => {
                    await this.beforeFindMany(qb, query);
                    await this.crudRestrictRead(qb, CrudActionsEnum.FIND_ALL);
                    return qb;
                },
                (qb) => this.beforeFindMany(qb, query),
            );
            return items;
        }

        let queryBuilder = this.createFindQueryBuilder();

        let builder = queryBuilder.build(parsedOptions);
        builder = await this.beforeFindMany(builder, query);
        await this.crudRestrictRead(builder, CrudActionsEnum.FIND_ALL);
        queryBuilder.finalize(builder);
        return builder.getMany();
    }

    /**
     * Factory for the list query builder. Override in a subclass to customise how
     * filtering / relations / select are turned into SQL (the standard extension
     * point alongside the `beforeFindMany` hook).
     */
    protected createFindQueryBuilder(): FindQueryBuilder<T> {
        return new FindQueryBuilder(this.repository, { closedRelations: this.crudHasScope() });
    }

    /**
     * Factory for the aggregate (two-phase) query builder. Override to customise the
     * aggregate execution. `beforeFindMany` IS applied on this path too (its scoping
     * runs on the Phase-1 root query), so tenant/visibility guards hold for
     * aggregate requests as well.
     */
    protected createAggregateQueryBuilder(): AggregateQueryBuilder<T> {
        return new AggregateQueryBuilder(this.repository, { closedRelations: this.crudHasScope() });
    }

    /**
     * Return counts for the given filter.
     *
     * - Input: `{ filter: <same query shape as findMany/findAll>, groupByKey?: string|string[] }`
     * - Output:
     *   - Without `groupByKey`: `{ total: number }`
     *   - With `groupByKey`: `{ total: number; data: Array<{ count: number } & Record<string, any>> }`
     *
     * Notes:
     * - Pagination fields are removed from the filter so the count isn't page-limited.
     * - `maxPerPage` is still enforced if the client tries to pass `take/limit` above the max.
     */
    async counts(request: ICountsRequest, crudOptions?: Partial<CrudOptions>): Promise<ICountsResult> {
        const groupByKey = request.groupByKey ?? null;

        // `filter` is the same shape as a findMany query (where / relations / order /
        // select + the soft-delete flags withDeleted / onlyDeleted). Over HTTP it
        // arrives as a JSON string — typically the request query builder's output —
        // or as an object (bracket notation / a direct service call). Normalise a
        // JSON-string filter to an object first: passing the raw string into
        // RequestQueryParser would run it through `qs` and silently drop the ENTIRE
        // filter (that's why counts ignored `where` and the soft-delete flags).
        let filter: any = request?.filter ?? {};
        if (typeof filter === 'string') {
            try {
                filter = JSON.parse(filter);
            } catch {
                throw new BadRequestException('Invalid `filter`: expected a JSON object.');
            }
        }
        const parsedOptions = RequestQueryParser.parse(filter);
        await this.applySoftDeleteAccess(parsedOptions, request);
        sanitizeCountsFilter(parsedOptions, crudOptions);

        // Parse filter if it's a raw query parameter
        let queryBuilder = this.createFindQueryBuilder();
        let query = queryBuilder.build(parsedOptions);
        query = await this.beforeCounts(query, request);
        await this.crudRestrictRead(query, CrudActionsEnum.COUNTS);
        queryBuilder.assertOrderKeys(query);

        let result: ICountsResult = {
            total: 0,
        }

        const sumColumns = this.resolveSumColumns(request?.sum);
        const escape = (name: string) => this.repository.manager.connection.driver.escape(name);
        // Database column names (not property names), quoted for the connected database.
        // DISTINCT only when something is joined: a to-many relation joined for filtering
        // must not count a row twice, and without a join the plain count is cheaper.
        const distinct = query.expressionMap.joinAttributes.length ? 'DISTINCT ' : '';
        const countSql = `COUNT(${distinct}${escape(query.alias)}.${escape(this.repository.metadata.primaryColumns[0].databaseName)})`;
        const addSums = () => sumColumns.forEach(({ propertyName, databaseName }) => {
            query.addSelect(`COALESCE(SUM(${escape(query.alias)}.${escape(databaseName)}), 0)`, `sum_${propertyName}`);
        });

        // No groupByKey: return total count (and overall sums)
        if (!groupByKey) {
            query.select(countSql, 'count');
            addSums();
            const response = await query.getRawOne() as Record<string, any> | undefined;
            result.total = Number(response?.count) || 0;
            if (sumColumns.length) {
                result.sum = Object.fromEntries(sumColumns.map(({ propertyName }) =>
                    [propertyName, Number(response?.[`sum_${propertyName}`]) || 0]));
            }
            return result;
        }

        // Normalize and validate groupByKey
        const groupKeys = Array.isArray(groupByKey) ? uniq(groupByKey) : [groupByKey];
        // Hidden columns can't be grouped on: the groups would list their values.
        const invalidKeys = groupKeys.filter(key => !this.crudGroupableColumn(key));
        const validColumns = this.repository.metadata.columns.map(col => col.propertyName).filter(name => this.crudGroupableColumn(name));

        if (invalidKeys.length) {
            throw new BadRequestException(`Invalid groupByKey: ${invalidKeys.join(', ')}. Valid columns are: ${validColumns.join(', ')}`);
        }

        const clash = sumColumns.find(({ propertyName }) => propertyName === 'count' || groupKeys.includes(propertyName));
        if (clash) {
            throw new BadRequestException(`Cannot sum '${clash.propertyName}': it is also a group key or 'count'`);
        }

        // Add COUNT, sums and groupings
        query.select(countSql, 'count');
        addSums();
        groupKeys.forEach(key => {
            const column = this.crudGroupableColumn(key)!.column!;
            const sql = `${escape(query.alias)}.${escape(column.databaseName)}`;
            query.addSelect(sql, key);
            query.addGroupBy(sql);
            // Groups come in the order of their key. Databases used to do this by themselves
            // for a DISTINCT count; a plain count leaves the order open.
            query.addOrderBy(sql, 'ASC');
        });
        query.limit(1000);

        const response = await query.getRawMany() as Array<{ count: number } & Record<string, any>>;
        const total = sumBy(response, (item) => Number(item.count) || 0);

        result.total = total;
        result.data = response.map((item) => {
            const row: Record<string, any> = { ...item, count: Number(item.count) || 0 };
            for (const { propertyName } of sumColumns) {
                row[propertyName] = Number(item[`sum_${propertyName}`]) || 0;
                delete row[`sum_${propertyName}`];
            }
            return row as { count: number } & Record<string, any>;
        });
        if (sumColumns.length) {
            result.sum = Object.fromEntries(sumColumns.map(({ propertyName }) =>
                [propertyName, sumBy(result.data, (row) => row[propertyName])]));
        }
        return result;
    }

    /**
     * Validate the columns requested in `counts`' `sum`: real, visible, numeric
     * columns of the root entity. Anything else is a `400`.
     */
    private resolveSumColumns(sum: string | string[] | undefined): Array<{ propertyName: string; databaseName: string }> {
        if (sum === undefined || sum === null || sum === '') return [];
        const names = uniq((Array.isArray(sum) ? sum : String(sum).split(',')).map((s) => String(s).trim()).filter(Boolean));
        return names.map((name) => {
            const field = this.crudGroupableColumn(name);
            if (!field || field.valueType !== 'number') {
                throw new BadRequestException(`Invalid sum column: '${name}' (must be a numeric column)`);
            }
            return { propertyName: field.column!.propertyName, databaseName: field.column!.databaseName };
        });
    }

    /** A visible column of the root entity itself (not embedded, not through a relation). */
    private crudGroupableColumn(name: string) {
        const field = resolveField(this.repository.metadata, name);
        const ok = field.kind === 'column' && !field.hidden && field.relations.length === 0 && !field.column!.embeddedMetadata;
        return ok ? field : undefined;
    }

    /**
     * Find one record by `id`.
     *
     * - Input:
     *   - `id`: primary identifier
     *   - `query`: same join/select options as list endpoints (relations/select/where)
     * - Output: entity `T`
     *
     * Notes:
     * - `id` is always enforced via `where: { id: { $eq: id } }` (merged with extra `where`).
     * - Throws `NotFoundException` when nothing matches.
     */
    async findOne(id: ID, query: IFindOneOptions = {}, ..._others: any[]): Promise<T> {
        // Parse query parameters for joins
        this.assertFindableId(id);
        const parsedOptions = RequestQueryParser.parse(query || {});
        // Gate the client soft-delete flags here too, so `allowSoftDeleteFilter`
        // covers EVERY read (findOne can otherwise fetch a trashed row by id via
        // `?withDeleted=true`).
        await this.applySoftDeleteAccess(parsedOptions, { id, ...query });

        const queryBuilder = this.createFindQueryBuilder();

        const whereWithId = {
            ...(parsedOptions?.where || {}),
            // Enforced last so a caller-provided `where.id` can't override the path id.
            id: { $eq: id },
        };

        let builder = queryBuilder.build({
            ...(parsedOptions || {}),
            where: whereWithId,
        });

        builder = await this.beforeFindOne(builder, { id, ...query });
        await this.crudRestrictRead(builder, CrudActionsEnum.FIND_ONE);
        queryBuilder.assertOrderKeys(builder);

        const results = await builder.getOne();
        if (!results) {
            throw this.notFound(`${this.repository.metadata.name} not found`);
        }
        return results;
    }

    /**
     * Update a single record by id or where-criteria.
     *
     * - Input:
     *   - `criteria`: `id` (string/number) or `FindOptionsWhere<T>`
     *   - `data`: partial entity payload
     * - Output: updated entity `T` (reloaded from DB)
     *
     * Hooks:
     * - `beforeSave()` then `beforeUpdate()` run before persistence; both see the
     *   stored row's primary key on `data`, and `beforeSave` gets the stored row as
     *   `context.oldData`
     * - `afterSave()` then `afterUpdate()` run after persistence
     *
     * Throws `NotFoundException` if record doesn't exist.
     */
    async update(criteria: ID | FindOptionsWhere<T>, data: Partial<T>, ..._others: any[]) {
        this.assertFindableId(criteria);
        const where = await this.resolveMutateWhere(criteria, CrudActionsEnum.UPDATE);
        const oldData = await this.repository.findOne({ where });
        if (!oldData) {
            throw this.notFound(`${this.repository.metadata.name} not found`);
        }
        data = this.prepareUpdateData(data ?? {}, oldData);
        const context: CrudSaveContext<T> = { action: CrudActionsEnum.UPDATE, oldData };
        data = await this.beforeSave(data, undefined, context);
        data = await this.beforeUpdate(data, oldData, context);
        const scope = await this.crudScopeFor(CrudActionsEnum.UPDATE);
        // Pinned again after the hooks: the save always targets the loaded row, and
        // keeps what the scope pins (a row cannot be moved out of the caller's scope).
        const entity = this.repository.create({
            ...data,
            ...this.crudScopeValues(scope || null),
            id: oldData?.id,
        } as DeepPartial<T>);
        let result: T;
        if (scope === null) {
            await this.repository.save(entity);
            result = await this.repository.findOne({ where }) as T;
        } else {
            result = await this.repository.manager.transaction(async (manager) => {
                await manager.save(entity);
                // `where` carries the scope, so a row it still finds is still inside.
                const found = await manager.findOne<T>(this.repository.target, { where });
                if (!found) await this.crudAssertInScope(manager, [oldData.id], scope || null);
                return found as T;
            });
        }

        await this.afterSave(result, oldData, data);
        await this.afterUpdate(result, oldData, data);
        return result;
    }

    /**
     * Update multiple records in a transaction.
     *
     * - Input: `{ bulk: Array<Partial<T> & { id: ID }> }`
     * - Output: array of updated entities (only those found + updated)
     *
     * Notes:
     * - Items without `id` are skipped (over HTTP with an update DTO they are a `400`).
     * - Missing records are skipped (no error).
     * - Hooks `beforeSave/beforeUpdate` and `afterSave/afterUpdate` run per item.
     */
    async updateMany(
        data: { bulk: (Partial<T> & { id: ID })[] },
        ..._others: any[]
    ): Promise<T[]> {
        const saved = await this.repository.manager.transaction(async (manager) => {
            const results: Array<{ updated: T; oldData: T; newData: Partial<T> }> = [];

            for (const item of data.bulk) {
                const id = item.id;
                // No id, or one that can't match a row: skipped like a row not found.
                if (!this.isValidId(id)) continue;

                const where = await this.resolveMutateWhere(id, CrudActionsEnum.UPDATE_MANY);

                const oldData = await manager.findOne(this.repository.target as any, {
                    where,
                });

                if (!oldData) continue;

                let newData = this.prepareUpdateData(item, oldData as T);
                const context: CrudSaveContext<T> = {
                    action: CrudActionsEnum.UPDATE_MANY,
                    oldData: oldData as T,
                    manager,
                };
                newData = await this.beforeSave(newData, undefined, context);
                newData = await this.beforeUpdate(newData, oldData as T, context);

                const scope = await this.crudScopeFor(CrudActionsEnum.UPDATE_MANY);
                await manager.save(this.repository.create({
                    ...newData,
                    ...this.crudScopeValues(scope || null),
                    id: oldData?.id,
                } as DeepPartial<T>));

                // `where` carries the scope, so a row it still finds is still inside.
                const updated = await manager.findOne(this.repository.target as any, {
                    where,
                });
                if (!updated) await this.crudAssertInScope(manager, [(oldData as any).id], scope || null);

                if (updated) {
                    results.push({ updated: updated as T, oldData: oldData as T, newData });
                }
            }

            return results;
        });

        // After-hooks run once the transaction has committed (like single update()):
        // a hook using `this.repository` sees the new values, and writing to the row
        // it was called for no longer waits on the transaction's own lock.
        for (const { updated, oldData, newData } of saved) {
            await this.afterSave(updated, oldData, newData);
            await this.afterUpdate(updated, oldData, newData);
        }

        return saved.map((r) => r.updated);
    }

    /**
     * Delete a single record by id or where-criteria.
     *
     * - If `softDelete` is true: uses TypeORM `softDelete`
     * - Else: uses TypeORM `delete` (hard delete)
     *
     * Output: `{ message: string }`
     * Throws `NotFoundException` if record doesn't exist.
     */
    async delete(criteria: ID | FindOptionsWhere<T>, softDelete?: boolean, ..._others: any) {
        this.assertFindableId(criteria);
        const where = await this.resolveMutateWhere(criteria, CrudActionsEnum.DELETE);

        const oldData = await this.repository.findOne({ where });
        if (!oldData) {
            throw this.notFound('Record not found');
        }

        await this.beforeDelete(oldData);

        if (softDelete) {
            await this.repository.softDelete(where);
        } else {
            await this.repository.delete(where);
        }

        await this.afterDelete(oldData);
        return {
            success: true,
            message: this.msg('deleted', 'Successfully deleted'),
        };
    }

    /**
     * Delete multiple records by ids.
     *
     * - Input: `{ ids: string[] }`
     * - Behavior:
     *   - If `softDelete` is true: soft-deletes by ids
     *   - Else: hard-deletes by ids
     * - Output: `{ message: string }`
     */
    async deleteMany(params: IDeleteManyOptions, softDelete?: boolean, ..._others: any) {
        const idList = this.toIdList(params?.ids as any);
        if (idList.length === 0) {
            return {
                success: true,
                message: this.msg('noItemsToDelete', 'No items to delete'),
            };
        }
        const ids = await this.beforeDeleteMany(idList as any);
        if (ids?.length > 0) {
            const where = await this.resolveMutateWhere(
                { id: In(ids) } as FindOptionsWhere<T>,
                CrudActionsEnum.DELETE_MANY,
            );
            if (softDelete) {
                await this.repository.softDelete(where);
            } else {
                await this.repository.delete(where);
            }
            await this.afterDeleteMany(ids);
            return {
                success: true,
                message: this.msg('deleted', 'Successfully deleted'),
            };
        }
        return {
            success: true,
            message: this.msg('noItemsToDelete', 'No items to delete'),
        };
    }

    /**
     * Permanently delete a single record from trash (soft-delete enabled mode).
     *
     * - Input: `id` or where-criteria
     * - Output: `{ success: true, message: string }`
     *
     * Notes:
     * - Reads with `withDeleted: true` so it can target soft-deleted rows.
     */
    async deleteFromTrash(criteria: ID | FindOptionsWhere<T>, ..._others: any[]) {
        this.assertFindableId(criteria);
        const where = await this.resolveMutateWhere(criteria, CrudActionsEnum.DELETE_FROM_TRASH);

        const oldData = await this.repository.findOne({
            where,
            withDeleted: true,
        });

        if (!oldData) {
            throw this.notFound('Record not found');
        }

        await this.beforeDeleteFromTrash(oldData);

        await this.repository.delete(where);
        await this.afterDeleteFromTrash(oldData);
        return {
            success: true,
            message: this.msg('deleted', 'Successfully deleted'),
        };
    }

    /**
     * Permanently delete multiple records from trash (soft-delete enabled mode).
     *
     * - Input: `{ ids: string[] }`
     * - Output: `{ success: true, message: string }`
     */
    async deleteFromTrashMany(params: IDeleteManyOptions, ..._others: any[]) {
        const idList = this.toIdList(params?.ids as any);
        if (idList.length === 0) {
            return {
                success: true,
                message: this.msg('noItemsToDelete', 'No items to delete'),
            };
        }
        const ids = await this.beforeDeleteFromTrashMany(idList as any);
        if (ids?.length > 0) {
            const where = await this.resolveMutateWhere(
                { id: In(ids) } as FindOptionsWhere<T>,
                CrudActionsEnum.DELETE_FROM_TRASH_MANY,
            );
            await this.repository.delete(where);
            await this.afterDeleteFromTrashMany(ids);
        }
        return {
            success: true,
            message: this.msg('deleted', 'Successfully deleted'),
        };
    }

    /**
     * Restore a single soft-deleted record.
     *
     * - Input: `id` or where-criteria
     * - Output: `{ success: true, message: string }`
     *
     * Notes:
     * - Reads with `withDeleted: true` so it can restore soft-deleted rows.
     */
    async restore(criteria: ID | FindOptionsWhere<T>, ..._others: any[]) {
        this.assertFindableId(criteria);
        const where = await this.resolveMutateWhere(criteria, CrudActionsEnum.RESTORE);

        const oldData = await this.repository.findOne({
            where,
            withDeleted: true,
        });
        if (!oldData) {
            throw this.notFound('Record not found');
        }

        await this.beforeRestore(oldData);

        await this.repository.restore(where);

        await this.afterRestore(oldData);
        return {
            success: true,
            message: this.msg('restored', 'Successfully restored'),
        };
    }

    /**
     * Restore multiple soft-deleted records.
     *
     * - Input: `{ ids: ID[] }`
     * - Output: `{ success: true, message: string }`
     */
    async restoreMany(params: { ids: ID[] }, ..._others: any[]) {
        const ids = await this.beforeRestoreMany(this.toIdList(params?.ids as any));
        if (ids?.length > 0) {
            const where = await this.resolveMutateWhere(
                { id: In(ids) } as FindOptionsWhere<T>,
                CrudActionsEnum.RESTORE_MANY,
            );
            await this.repository.restore(where);
            await this.afterRestoreMany(ids);
        }
        return {
            success: true,
            message: this.msg('restored', 'Successfully restored'),
        };
    }

    /**
     * Reorder records by writing their new position into the `reorderColumn`.
     *
     * - Input: ordered array of ids
     * - Output: `{ success, message }`
     *
     * Hooks / config:
     * - `beforeReorder(ids)` runs first — narrow or re-order the id list.
     * - Each write goes through `beforeMutate(criteria, REORDER)` like every other
     *   mutation, so a tenant scope there also scopes reorder: ids outside it are
     *   simply not written.
     * - `reorderColumn` (default `order`) selects the column written; override it
     *   for entities that sort on a different column (e.g. `sortOrder`).
     *
     * Notes:
     * - Throws `400` if `reorderColumn` isn't a real column on the entity.
     * - Writes \(N\) updates (one per id) inside a transaction.
     */
    async reorder(order: ID[], ..._others: any[]) {
        order = await this.beforeReorder(this.toIdList(order as any));
        if (!order?.length) {
            return {
                success: true,
                message: this.msg('reordered', 'Successfully reordered'),
            };
        }

        const column = this.reorderColumn;
        const hasColumn = this.repository.metadata.columns.some(c => c.propertyName === column);
        if (!hasColumn) {
            throw new BadRequestException(
                `Reorder column "${column}" does not exist on ${this.repository.metadata.name}. Set "reorderColumn" on the service to the entity's sort column.`,
            );
        }

        // Wrap in a transaction so a partial reorder is never committed on failure.
        await this.repository.manager.transaction(async (manager) => {
            for (let i = 0; i < order.length; i++) {
                const where = await this.resolveMutateWhere(order[i], CrudActionsEnum.REORDER);
                await manager.update(this.repository.target, where as any, { [column]: i } as any);
            }
        });
        return {
            success: true,
            message: this.msg('reordered', 'Successfully reordered'),
        };
    }

    /**
     * Normalize "criteria" input into a TypeORM `FindOptionsWhere<T>`.
     *
     * - If criteria is `string|number`, it becomes `{ id: criteria }`
     * - If it's already an object, it's returned as-is
     */
    protected parseFindOptions(criteria: ID | FindOptionsWhere<T>, ..._others: any[]) {
        if (typeof criteria === 'string' || typeof criteria === 'number') {
            criteria = { id: criteria } as any;
        }
        return criteria as FindOptionsWhere<T>;
    }

    /**
     * Normalize criteria and run it through `beforeMutate`, so every mutation
     * loads and writes through the same (optionally scoped) WHERE.
     */
    protected async resolveMutateWhere(
        criteria: ID | FindOptionsWhere<T>,
        action: CrudActionsEnum,
    ): Promise<FindOptionsWhere<T>> {
        const where = await this.beforeMutate(this.parseFindOptions(criteria), action);
        return this.crudWithinScope(where, await this.crudScopeFor(action));
    }

    /** `where`, limited to the rows the scope allows. */
    private crudWithinScope(where: FindOptionsWhere<T>, scope: Record<string, any> | false | null): FindOptionsWhere<T> {
        if (scope === null) {
            return where;
        }

        // With a scope, the write itself carries it: "…and the id is among the rows
        // the scope allows" is part of the statement's WHERE, so the check and the
        // write cannot be separated by another request. Trashed rows are included
        // (restore and trash need them; the other writes exclude them themselves).
        // A row outside the scope is simply not there: `404` on a single write,
        // skipped in a bulk one.
        const primary = this.repository.metadata.primaryColumns[0];
        const escape = (name: string) => this.repository.manager.connection.driver.escape(name);
        const inner = this.repository.createQueryBuilder(`scoped_${this.repository.metadata.targetName}`).withDeleted();
        FindQueryBuilder.restrict(this.repository, inner, scope);
        const given = (where as any)[primary.propertyName];
        // Known ids are repeated inside the subquery. It changes no result, but MySQL
        // builds the subquery first: without them that is every row of the scope.
        const ids = given instanceof FindOperator ? (given.type === 'in' ? given.value : undefined) : given;
        const known = (Array.isArray(ids) ? ids : [ids]).filter((id) => ['string', 'number'].includes(typeof id));
        if (known.length > 0 && known.length === (Array.isArray(ids) ? ids.length : 1) && !primary.transformer) {
            inner.andWhere(`${inner.alias}.${primary.propertyName} IN (:...crud_scope_ids)`, { crud_scope_ids: known });
        }
        const sql = inner.select(`${inner.alias}.${primary.propertyName}`, 'scoped_id').getQuery();
        // The extra SELECT level lets MySQL update a table it also reads in the subquery.
        const inScope = Raw(
            (column) => `${column} IN (SELECT ${escape('scoped_id')} FROM (${sql}) ${escape('in_scope')})`,
            inner.getParameters(),
        );
        return {
            ...(where as any),
            [primary.propertyName]: given === undefined
                ? inScope
                : And(given instanceof FindOperator ? given : Equal(given), inScope),
        } as FindOptionsWhere<T>;
    }

    /**
     * Normalise a bulk `ids` input to an array. Over HTTP a one-element array
     * serialises to a scalar (`?ids=x`), so `params.ids` can arrive as a single id
     * rather than an array — accept both (and treat missing as empty).
     */
    protected toIdList(ids: ID | ID[] | undefined | null): ID[] {
        if (ids === undefined || ids === null) return [];
        return (Array.isArray(ids) ? ids : [ids]).filter((id) => this.isValidId(id));
    }

    /**
     * Whether `id` can possibly match a row. For a UUID primary key, a value that
     * isn't UUID-shaped never can — and databases with a real `uuid` type (Postgres)
     * raise an error on it instead of matching nothing. Such ids are treated as "not
     * found": `404` on single-row routes, skipped in bulk ones.
     */
    protected isValidId(id: unknown): boolean {
        if (id === undefined || id === null || id === '') return false;
        const pk = this.repository.metadata.primaryColumns[0];
        const isUuid = pk?.type === 'uuid' || pk?.generationStrategy === 'uuid';
        if (!isUuid) return true;
        return typeof id === 'string'
            && /^\{?[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\}?$/i.test(id);
    }

    /** `404` when a by-id criteria carries an id that can't match (see `isValidId`). */
    private assertFindableId(criteria: ID | FindOptionsWhere<T>): void {
        if ((typeof criteria === 'string' || typeof criteria === 'number') && !this.isValidId(criteria)) {
            throw this.notFound(`${this.repository.metadata.name} not found`);
        }
    }

}
