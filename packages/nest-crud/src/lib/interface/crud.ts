import {
    AggregateSpec,
    OrderDirectionEnum,
    RelationOptions,
    WhereOptions
} from '../types';
import type { EntityManager } from 'typeorm';
import { CanActivate, NestInterceptor, RequestMethod, Type, ValidationPipeOptions } from '@nestjs/common';


type Guard = Type<CanActivate> | CanActivate | ((...args: any[]) => CanActivate);
type Interceptor = Type<NestInterceptor> | NestInterceptor<any, any> | ((...args: any[]) => NestInterceptor<any, any>);
type CrudDecorator = PropertyDecorator | MethodDecorator;

export interface RouteOptions {
    path: string;
    method: RequestMethod;
    enabled?: boolean;
    guards?: Guard[];
    interceptors?: Interceptor[];
    decorators?: CrudDecorator[];
}

export type RouteOptionsWithName = RouteOptions & { name: CrudActionsEnum };

export type CrudRoutesOptions = Record<CrudActionsEnum, Partial<RouteOptions> | boolean>;

export interface CrudQueryOptions {
    /** Relations joined on every list and find-one of this controller, besides those a request asks for. */
    relations?: string[];
    /**
     * The relations a client may use on this controller: load them (`relations`),
     * filter or sort by their columns, aggregate over them, or test `$exists`.
     * Any other relation is refused like an unknown field (`400`). Listing a nested
     * path (`'profile.addresses'`) also allows the paths leading to it (`'profile'`).
     * The relations in `relations` above are always allowed.
     *
     * Omitted: every relation that is not hidden. **Except** on a controller whose
     * service defines a `crudScope()`: there, no relation is open until it is listed,
     * because a relation leads to rows of another entity, which that scope does not
     * cover. `['*']` opens every relation.
     */
    allowedRelations?: string[];
}

/**
 * Customisable response messages (i18n). Any omitted key falls back to the
 * English default. Set globally via `CrudConfigService.load({ messages })`.
 */
export interface CrudMessages {
    deleted?: string;
    noItemsToDelete?: string;
    restored?: string;
    reordered?: string;
    /** Text of the 404 answered when a row is not found (all by-id routes). */
    notFound?: string;
}

export interface CrudOptions {
    debug?: boolean;
    name?: string;
    path?: string;
    /** The columns returned when a request sends no `select` (the primary key is always included). */
    select?: string[];
    /**
     * Columns / relations to hide for this entity. Like `@CrudHidden()`, it applies to
     * the entity wherever it appears: on every controller and when it is loaded through
     * a relation. To show a hidden field on one controller, list it in `visibleFields`
     * there.
     */
    hiddenFields?: string[];
    /**
     * Hidden fields (`@CrudHidden()` or another controller's `hiddenFields`) that
     * **this** controller may return and filter on: `['taxId', 'owner.email']`.
     * For an admin controller on an entity a public controller also serves.
     */
    visibleFields?: string[];
    /**
     * Maximum allowed `take` / `limit` per request for list queries (findMany and counts filter).
     * When omitted, uses `CrudConfigService.config.maxPageSize` or 5000.
     */
    maxPerPage?: number;
    maxPageSize?: number;
    /**
     * Maximum number of items one bulk request may carry (`createMany`, `updateMany`,
     * `deleteMany`, `deleteFromTrashMany`, `restoreMany`, `reorder`). A larger request
     * is rejected with `400`. Unlimited when omitted; can also be set globally via
     * `NestCrudModule.forRoot({ maxBulkSize })`.
     */
    maxBulkSize?: number;
    query?: CrudQueryOptions;
    entity: any;
    routes?: Partial<CrudRoutesOptions>;
    softDelete?: boolean;
    /** Override delete/restore/reorder response messages (i18n). */
    messages?: CrudMessages;
    /** Options of the body `ValidationPipe` of the write routes, or `false` to turn it off. */
    validation?: ValidationPipeOptions | false;
    dto?: {
        create?: any;
        update?: any;
    };
}

export interface PaginationResponse<T> {
    items: T[];
    total: number;
}

export type ListResponse<T> = PaginationResponse<T>;

export type FindAllResponse<T> = T[];

/**
 * What `CrudService.crudScope()` may return besides a filter.
 *
 * - `CrudScope.all`: no restriction. It has to be returned on purpose: returning
 *   nothing, or a filter with a missing value, denies access.
 * - `CrudScope.none`: no row is visible or writable.
 */
export const CrudScope = {
    all: Symbol.for('@ackplus/nest-crud:scope.all'),
    none: Symbol.for('@ackplus/nest-crud:scope.none'),
} as const;

/** A filter in the package's own filter language, or one of the {@link CrudScope} values. */
export type CrudScopeResult = Record<string, any> | typeof CrudScope.all | typeof CrudScope.none;

export interface CrudScopeContext {
    /** The operation being performed (a `CrudActionsEnum` value). */
    action: CrudActionsEnum;
    /** The HTTP request; `undefined` when the service was not called from a route. */
    request?: any;
}

export enum CrudValidationGroupsEnum {
    CREATE = 'create',
    UPDATE = 'update',
}

export enum CrudActionsEnum {
    FIND_ALL = 'findAll',
    FIND_MANY = 'findMany',
    COUNTS = 'counts',
    FIND_ONE = 'findOne',
    CREATE = 'create',
    CREATE_MANY = 'createMany',
    UPDATE = 'update',
    UPDATE_MANY = 'updateMany',
    DELETE = 'delete',
    DELETE_MANY = 'deleteMany',
    DELETE_FROM_TRASH = 'deleteFromTrash',
    DELETE_FROM_TRASH_MANY = 'deleteFromTrashMany',
    RESTORE = 'restore',
    RESTORE_MANY = 'restoreMany',
    REORDER = 'reorder',
}

/**
 * Passed to `beforeSave` as its third argument so the hook knows what it is
 * saving: which action runs, and — for `update` / `updateMany` — the stored row
 * as loaded before the change (useful to merge a partial body or enforce
 * rules like "locked after confirm" without loading the row again).
 */
export interface CrudSaveContext<T = any> {
    action: CrudActionsEnum;
    /** The stored row (update / updateMany only). */
    oldData?: T;
    /**
     * The transaction's entity manager (`createMany` / `updateMany` only). The bulk
     * methods save inside one transaction; a before-hook that reads or writes the
     * database must use this manager to see (and be part of) that transaction —
     * `this.repository` runs on another connection, outside it.
     */
    manager?: EntityManager;
}


export interface IFindManyOptions {
    relations?: RelationOptions;
    skip?: number;
    offset?: number;
    take?: number;
    order?: Record<string, OrderDirectionEnum>;
    where?: WhereOptions;
    select?: string[];
    /** Computed aggregates attached to each row (count/sum/avg/min/max over a relation). */
    aggregates?: AggregateSpec[];
    /** Filter on aggregate aliases (same operator syntax as `where`), e.g. `{ postCount: { $gt: 5 } }`. */
    having?: WhereOptions;
    onlyDeleted?: boolean;
    withDeleted?: boolean;
    [extraQueryParams: string]: any;
}

export interface IFindOneOptions {
    relations?: string[];
    select?: string[];
    [extraQueryParams: string]: any;
}

export interface ICountsRequest {
    /**
     * Same shape as a findMany query — `where`, `relations`, `order`, `select`,
     * and the soft-delete flags `withDeleted` / `onlyDeleted`. Build it with the
     * request query builder; everything in it is honoured by the count.
     */
    filter: IFindManyOptions;
    groupByKey?: string | string[];
    /**
     * Numeric columns to sum over the same filter. Each group row gets one key per
     * column (`{ status, count, total }`), and the result gets overall sums in `sum`.
     */
    sum?: string | string[];
    [extraQueryParams: string]: any;
}

export interface ICountsResult {
    total: number;
    data?: Array<{ count: number } & Record<string, any>>;
    /** Overall sums per requested column (when `sum` is given). */
    sum?: Record<string, number>;
}

export interface IDeleteManyOptions {
    ids?: string[];
    [extraQueryParams: string]: any;
}
