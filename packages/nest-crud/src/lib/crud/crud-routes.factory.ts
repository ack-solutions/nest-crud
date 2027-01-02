import { UseGuards } from '@nestjs/common';
import { OmitType } from '@nestjs/swagger';
import deepmerge from 'deepmerge';

import {
    isArrayFull,
    isObjectFull,
    isFunction,
    checkService,
} from '../utils';
import { R } from './reflection.helper';
import { Swagger } from './swagger.helper';
import { Validation } from './validation.helper';
import { CrudActionsEnum, CrudOptions, CrudRoutesOptions, CrudValidationGroupsEnum, RouteOptionsWithName } from '../interface/crud';
import { ID } from '../interface/typeorm';
import { CrudConfigService } from '../service/crud-config.service';
import { withoutHiddenFields } from '../helper/hidden-response';
import { assertBulkSize } from '../helper/pagination-limit';

/**
 * Factory class responsible for creating and configuring CRUD routes dynamically.
 *
 * This factory handles:
 * - Route schema definition for all CRUD operations
 * - Handler method creation for each route
 * - Route metadata configuration (args, types, interceptors, guards, decorators)
 * - Swagger/OpenAPI documentation generation
 * - Response model setup
 * - Relation filtering for security
 *
 * @class CrudRoutesFactory
 */
export class CrudRoutesFactory {
    /** CRUD options configuration */
    protected options: CrudOptions;

    /** Swagger response models for each route */
    protected swaggerModels: any = {};

    /**
     * Creates a new instance of CrudRoutesFactory and initializes routes
     *
     * @param target - The controller class prototype where routes will be attached
     * @param options - CRUD configuration options
     */
    constructor(protected target: any, options: CrudOptions) {
        this.options = options;
        this.create();
    }

    /**
     * Static factory method to create a CrudRoutesFactory instance
     *
     * @param target - The controller class prototype
     * @param options - CRUD configuration options
     * @returns New CrudRoutesFactory instance
     */
    /* istanbul ignore next */
    static create(target: any, options: CrudOptions): CrudRoutesFactory {
        return new CrudRoutesFactory(target, options);
    }

    // ============================================================================
    // GETTERS & PROPERTIES
    // ============================================================================

    /**
     * Gets the prototype of the target controller class
     */
    protected get targetProto(): any {
        return this.target.prototype;
    }

    /**
     * Gets the entity name from options
     */
    protected get entityName(): string {
        return this.options.entity.name;
    }

    /**
     * Gets the entity class/type from options
     */
    protected get entity(): any {
        return this.options.entity;
    }

    // ============================================================================
    // MAIN CREATION FLOW
    // ============================================================================

    /**
     * Main creation method that orchestrates the route setup process
     *
     * Steps:
     * 1. Merge options with global config
     * 2. Create route handlers
     * 3. Enable routes in NestJS
     */
    protected create() {
        this.mergeOptions();

        // Set controller tag if not already set
        this.setControllerTag();
        // Register entity for Swagger models once
        this.setResponseModels();

        // Create Routes Schema.
        // Sort so static paths (e.g. `/bulk`, `/reorder`) are registered before
        // parameterised paths (`/:id`); otherwise the Express router matches
        // `PUT /bulk` as `update` with `id = "bulk"`. The sort is stable, so routes
        // with the same number of params keep their configured order.
        const routes = Object.keys(this.options.routes || {})
            .map((key) => {
                return {
                    ...this.options.routes?.[key],
                    name: key as CrudActionsEnum,
                };
            })
            .sort((a, b) => this.routeParamCount(a.path) - this.routeParamCount(b.path));
        this.createRoutes(routes);
        this.enableRoutes(routes);
    }

    /**
     * Counts the `:param` segments in a route path. Used to register static routes
     * before parameterised ones so specific paths aren't shadowed by `/:id`.
     */
    private routeParamCount(path?: string): number {
        return (path || '').split('/').filter((segment) => segment.startsWith(':')).length;
    }

    /**
     * Merges user-provided options with global CRUD configuration
     *
     * Merges:
     * - Query configuration
     * - Routes configuration (using deep merge)
     * - DTO configuration
     */
    protected mergeOptions() {
        // Merge query config with global defaults
        const query = isObjectFull(this.options.query) ? this.options.query : {};
        this.options.query = {
            ...CrudConfigService.config.query,
            ...query,
        };

        // Merge routes config with global defaults (array values are replaced, not merged).
        // Normalise the shorthand `routes: { findMany: true }` / `{ delete: false }` to
        // `{ enabled: boolean }` first, so a boolean merges with the default path/method
        // instead of replacing the whole route object (which left `enabled` undefined).
        const userRoutes = isObjectFull(this.options.routes) ? this.options.routes : {};
        const normalizedRoutes: Record<string, any> = {};
        for (const [key, value] of Object.entries(userRoutes)) {
            normalizedRoutes[key] = typeof value === 'boolean' ? { enabled: value } : value;
        }
        this.options.routes = deepmerge(CrudConfigService.config.routes as CrudRoutesOptions, normalizedRoutes as CrudRoutesOptions, {
            arrayMerge: (_a, b, _c) => b,
        });

        // Initialize DTO config if not provided
        if (!isObjectFull(this.options.dto)) {
            this.options.dto = {};
        }

        // `maxPerPage` is NOT resolved here: a global limit is usually loaded
        // (NestCrudModule.forRoot / CrudConfigService.load) after this decorator has run,
        // so it is read per request (see resolveMaxPerPage).

        // Store merged options in reflection metadata
        R.setCrudOptions(this.options, this.target);
    }


    // ============================================================================
    // ROUTE HANDLERS - READ OPERATIONS
    // ============================================================================

    /**
     * Creates handler for finding multiple entities with filtering, sorting, and pagination
     * Applies relation whitelist filtering for security
     */
    protected findManyHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function findMany(req: any) {
            checkService(this);
            return this.service.findMany(req, R.getCrudOptions(this.constructor));
        };
    }

    /**
     * Creates handler for retrieving items without pagination metadata.
     * Still enforces server-side maxPerPage as a hard cap.
     */
    protected findAllHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function findAll(req: any) {
            checkService(this);
            return this.service.findAll(req, R.getCrudOptions(this.constructor));
        };
    }

    /**
     * Creates handler for getting entity counts with filtering
     * Applies relation whitelist filtering for security
     */
    protected countsHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function counts(req: any) {
            checkService(this);
            return this.service.counts(req, R.getCrudOptions(this.constructor));
        };
    }

    /**
     * Creates handler for finding a single entity by ID
     * Applies relation whitelist filtering for security
     */
    protected findOneHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function findOne(id: ID, ...others: any[]) {
            checkService(this);
            return this.service.findOne(id, ...others);
        };
    }

    // ============================================================================
    // ROUTE HANDLERS - CREATE OPERATIONS
    // ============================================================================

    /**
     * Creates handler for creating a single entity
     */
    protected createHandler(name: CrudActionsEnum) {
        this.targetProto[name] = async function create(dto: any) {
            checkService(this);
            return withoutHiddenFields(await this.service.create(dto), R.getCrudOptions(this.constructor)?.visibleFields);
        };
    }

    /**
     * Creates handler for creating multiple entities in bulk
     */
    protected createManyHandler(name: CrudActionsEnum) {
        this.targetProto[name] = async function createMany(dto: any) {
            checkService(this);
            assertBulkSize(dto?.bulk?.length ?? 0, R.getCrudOptions(this.constructor));
            return withoutHiddenFields(await this.service.createMany(dto), R.getCrudOptions(this.constructor)?.visibleFields);
        };
    }

    // ============================================================================
    // ROUTE HANDLERS - UPDATE OPERATIONS
    // ============================================================================

    /**
     * Creates handler for updating a single entity by ID
     */
    protected updateHandler(name: CrudActionsEnum) {
        this.targetProto[name] = async function update(id: ID, dto: any) {
            checkService(this);
            return withoutHiddenFields(await this.service.update(id, dto), R.getCrudOptions(this.constructor)?.visibleFields);
        };
    }

    /**
     * Creates handler for updating multiple entities in bulk
     */
    protected updateManyHandler(name: CrudActionsEnum) {
        this.targetProto[name] = async function updateMany(dto: any) {
            checkService(this);
            assertBulkSize(dto?.bulk?.length ?? 0, R.getCrudOptions(this.constructor));
            return withoutHiddenFields(await this.service.updateMany(dto), R.getCrudOptions(this.constructor)?.visibleFields);
        };
    }

    // ============================================================================
    // ROUTE HANDLERS - DELETE OPERATIONS
    // ============================================================================

    /**
     * Creates handler for deleting a single entity by ID
     * Supports both hard delete and soft delete based on configuration
     */
    protected deleteHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function deleteOne(id: ID, ...others: any) {
            checkService(this);
            const options = R.getCrudOptions(this.constructor);
            const softDelete = !!options?.softDelete;
            return this.service.delete(id, softDelete, ...others);
        };
    }

    /**
     * Creates handler for deleting multiple entities in bulk
     * Supports both hard delete and soft delete based on configuration
     */
    protected deleteManyHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function deleteMany(dto: any, ...others: any) {
            checkService(this);
            const options = R.getCrudOptions(this.constructor);
            const softDelete = !!options?.softDelete;
            assertBulkSize(Array.isArray(dto?.ids) ? dto.ids.length : (dto?.ids === undefined ? 0 : 1), options);
            return this.service.deleteMany(dto, softDelete, ...others);
        };
    }

    // ============================================================================
    // ROUTE HANDLERS - TRASH OPERATIONS (Soft Delete)
    // ============================================================================

    /**
     * Creates handler for permanently deleting a single entity from trash
     * Only available when softDelete is enabled
     */
    protected deleteFromTrashHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function deleteFromTrash(id: ID) {
            checkService(this);
            return this.service.deleteFromTrash(id);
        };
    }

    /**
     * Creates handler for permanently deleting multiple entities from trash
     * Only available when softDelete is enabled
     */
    protected deleteFromTrashManyHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function deleteFromTrashMany(dto: any) {
            checkService(this);
            assertBulkSize(Array.isArray(dto?.ids) ? dto.ids.length : (dto?.ids === undefined ? 0 : 1), R.getCrudOptions(this.constructor));
            return this.service.deleteFromTrashMany(dto);
        };
    }

    // ============================================================================
    // ROUTE HANDLERS - RESTORE OPERATIONS (Soft Delete)
    // ============================================================================

    /**
     * Creates handler for restoring a single soft-deleted entity
     * Only available when softDelete is enabled
     */
    protected restoreHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function restore(id: ID) {
            checkService(this);
            return this.service.restore(id);
        };
    }

    /**
     * Creates handler for restoring multiple soft-deleted entities
     * Only available when softDelete is enabled
     */
    protected restoreManyHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function restoreMany(dto: any) {
            checkService(this);
            assertBulkSize(Array.isArray(dto?.ids) ? dto.ids.length : (dto?.ids === undefined ? 0 : 1), R.getCrudOptions(this.constructor));
            return this.service.restoreMany(dto);
        };
    }

    // ============================================================================
    // ROUTE HANDLERS - REORDER OPERATION
    // ============================================================================

    /**
     * Creates handler for reordering entities
     * Used for maintaining custom sort order of entities
     */
    protected reorderHandler(name: CrudActionsEnum) {
        this.targetProto[name] = function reorder(dto: any) {
            checkService(this);
            // Body is `{ ids: [...] }` (the validated DTO) or a raw id array (when
            // validation is disabled). Pass the array through to the service.
            const ids = Array.isArray(dto) ? dto : dto?.ids;
            assertBulkSize(ids?.length ?? 0, R.getCrudOptions(this.constructor));
            return this.service.reorder(ids);
        };
    }

    // ============================================================================
    // ROUTE CONFIGURATION
    // ============================================================================

    /**
     * Determines if a route should be created based on configuration
     *
     * Rules:
     * - Trash/restore routes are only available when softDelete is enabled
     * - Routes can be explicitly disabled via route configuration
     * - Routes are enabled by default
     *
     * @param name - Route name to check
     * @returns True if route should be created, false otherwise
     */
    protected canCreateRoute(name: CrudActionsEnum) {
        const routes = this.options.routes;

        if (!this.entityHasSoftDelete()) {
            if (
                name === 'restore' ||
                name === 'deleteFromTrash' ||
                name === 'restoreMany' ||
                name === 'deleteFromTrashMany') {
                return false;
            }
        }

        // Check if route is explicitly disabled in configuration
        const routeConfig = routes?.[name];
        if (routeConfig && typeof routeConfig === 'object') {
            return routeConfig.enabled === true;
        }

        // Default to enabled
        return true;
    }

    private entityHasSoftDelete() {
        return this.options.softDelete === true;
    }

    /**
     * Checks if a route handler method already exists on the controller prototype
     *
     * This is used to detect user-defined route handlers that should override
     * the default CRUD handlers
     *
     * @param name - Route name to check
     * @returns True if a handler method already exists, false otherwise
     */
    protected hasExistingHandler(name: CrudActionsEnum): boolean {
        // Check if method exists on prototype and is a function
        const existingMethod = this.targetProto[name];
        return existingMethod !== undefined && typeof existingMethod === 'function';
    }

    /**
     * Creates route handlers and sets up metadata for each route in the schema
     *
     * Route Override Behavior:
     *
     * If a route allows override (override: true) and a user has defined a handler
     * with the same name in their controller, the existing handler will be preserved
     * and all metadata will be automatically applied to it:
     *
     * - Route arguments (@Param, @Query, @Body) and types
     * - Interceptors (merged with existing if any)
     * - Action metadata
     * - Swagger/OpenAPI documentation
     * - Custom decorators (from route configuration)
     * - Guards (from route configuration and global guards)
     * - Route path and HTTP method (from schema)
     *
     * Important: Users should NOT apply route decorators (@Get, @Post, etc.) to
     * overridden methods as the factory will set route metadata automatically.
     * Other decorators like @UseGuards, @ApiTags, etc. can be applied and will
     * be merged with the factory's decorators.
     *
     * Example:
     * ```typescript
     * @Crud({ entity: User, name: 'users' })
     * export class UsersController {
     *   // Override findMany - all metadata will be automatically applied
     *   async findMany(@Query() query: any) {
     *     // Custom logic here
     *     return this.service.findMany(query, R.getCrudOptions(this.constructor));
     *   }
     * }
     * ```
     *
     * @param routesSchema - Array of route schema definitions
     */
    protected createRoutes(routesSchema: RouteOptionsWithName[]) {
        routesSchema.forEach((route) => {
            if (this.canCreateRoute(route.name)) {
                const hasExisting = this.hasExistingHandler(route.name);
                const shouldOverride = hasExisting;

                if (shouldOverride) {
                    // A handler inherited from a base class is one function shared by
                    // every controller that extends it, and route metadata (path,
                    // guards, Swagger) lives on the function: the controllers would
                    // overwrite each other. Give this controller its own method.
                    if (!Object.prototype.hasOwnProperty.call(this.targetProto, route.name)) {
                        const inherited = this.targetProto[route.name];
                        const own = function (this: any, ...args: any[]) { return inherited.apply(this, args); };
                        Object.defineProperty(own, 'name', { value: route.name });
                        Object.defineProperty(this.targetProto, route.name, { value: own, writable: true, configurable: true });
                    }
                    // User has defined their own handler - preserve it and apply metadata
                    // The handler already exists, so we skip creating a new one
                    // but still apply all the metadata (decorators, guards, interceptors, etc.)
                    this.setBaseRouteMeta(route.name);
                } else {
                    // No existing handler or override not allowed - create default handler
                    // Dynamically call the appropriate handler method
                    this[`${route.name}Handler`](route.name);

                    // Set up route metadata only if handler was successfully created
                    if (this.targetProto[route.name]) {
                        this.setBaseRouteMeta(route.name);
                    }
                }
            }
        });
    }

    /**
     * Enables routes in NestJS by registering them with the router
     *
     * Registers route metadata (path and HTTP method) for all enabled routes.
     * This works for both default handlers and user-overridden handlers.
     *
     * Note: Route path and method from the schema will be applied to overridden routes.
     * Users should NOT apply @Get(), @Post(), etc. decorators to overridden methods
     * as the factory will set the route metadata automatically.
     *
     * @param routesSchema - Array of route schema definitions
     */
    protected enableRoutes(routesSchema: RouteOptionsWithName[]) {
        routesSchema.forEach((route) => {
            // `canCreateRoute` again: a controller method that merely shares a route's
            // name (`restore` with soft delete off) must not become that route.
            if (route.enabled && this.canCreateRoute(route.name) && this.targetProto[route.name]) {
                // Ensure method exists and is a function before registering
                const method = this.targetProto[route.name];
                if (typeof method === 'function') {
                    // Set route metadata (path and method) for both default and overridden handlers
                    R.setRoute(route, method);
                }
            }
        });
    }

    /**
     * Sets up all metadata for a route in the correct order
     *
     * This method applies metadata to both default handlers and user-overridden handlers.
     * When a user overrides a route, all decorators, guards, interceptors, and Swagger
     * documentation are automatically applied to their custom handler.
     *
     * Order matters:
     * 1. Route arguments (params, query, body)
     * 2. Route argument types
     * 3. Interceptors (merged with existing if route is overridden)
     * 4. Action metadata (CRUD action name stored as metadata)
     * 5. Swagger documentation (operation, params, responses)
     * 6. Custom decorators (after Swagger so they can override)
     * 7. Guards (merged with existing if route is overridden)
     *
     * @param name - Route name
     */
    protected setBaseRouteMeta(name: CrudActionsEnum) {
        // Ensure the method exists before applying metadata
        if (!this.targetProto[name] || typeof this.targetProto[name] !== 'function') {
            return;
        }

        this.setRouteArgs(name);
        this.setRouteArgsTypes(name);
        this.setInterceptors(name);
        // Set CRUD action metadata on the handler method
        // This allows reliable identification of the action even when code is minified
        // Store on both prototype and directly on handler function for easy access
        const handler = this.targetProto[name];
        R.setCrudAction(name, this.targetProto, name, handler);
        this.setSwaggerOperation(name);
        this.setSwaggerPathParams(name);
        this.setSwaggerResponse(name);
        // Set decorators after Swagger so custom decorators can override Swagger metadata
        this.setDecorators(name);
        this.setGuards(name);

    }


    // ============================================================================
    // RESPONSE MODELS SETUP
    // ============================================================================

    /**
     * Sets up entity model for Swagger documentation
     *
     * Simply stores the entity type - no need for complex DTO classes.
     * Swagger will use inline schemas defined in createResponseMeta.
     */
    protected setResponseModels() {
        // Store the entity type for Swagger schema generation
        const modelType = isFunction(this.entity) ? this.entity : null;

        // Store entity type for routes that return the entity directly
        this.swaggerModels.entity = modelType;

        // Register entity model with Swagger if it exists
        if (modelType) {
            Swagger.setExtraModels({
                entity: modelType,
                get: this.target
            });
        }
    }

    // ============================================================================
    // ROUTE ARGUMENTS CONFIGURATION
    // ============================================================================

    /**
     * Configures route arguments (params, query, body) for each route type
     *
     * Sets up NestJS decorators (@Param, @Query, @Body) for route handlers
     *
     * @param name - Route name
     */
    protected setRouteArgs(name: CrudActionsEnum) {
        let args = {};

        switch (name) {
            case 'findAll':
            case 'findMany':
            case 'counts':
                // Query parameters for filtering, sorting, pagination
                args = {
                    ...R.setQueryArg(0),
                };
                break;

            case 'findOne':
                // ID parameter + query parameters
                args = {
                    ...R.setParamsArg('id', 0),
                    ...R.setQueryArg(1),
                };
                break;

            case 'create':
            case 'createMany':
                // Request body with CREATE validation group
                args = {
                    ...R.setBodyArg(0, [
                        Validation.getValidationPipe(this.options.validation, CrudValidationGroupsEnum.CREATE, this.options.dto?.create)
                    ]),
                };
                break;

            case 'update':
                // ID parameter + request body with UPDATE validation group
                args = {
                    ...R.setParamsArg('id', 0),
                    ...R.setBodyArg(1, [
                        Validation.getValidationPipe(this.options.validation, CrudValidationGroupsEnum.UPDATE, this.options.dto?.update)
                    ]),
                };
                break;

            case 'updateMany':
                // Request body with UPDATE validation group
                args = {
                    ...R.setBodyArg(0, [
                        Validation.getValidationPipe(this.options.validation, CrudValidationGroupsEnum.UPDATE, this.options.dto?.update)
                    ]),
                };
                break;

            case 'delete':
            case 'deleteFromTrash':
            case 'restore':
                // ID parameter only
                args = {
                    ...R.setParamsArg('id', 0),
                };
                break;

            case 'deleteMany':
            case 'deleteFromTrashMany':
                // Query parameters for bulk delete
                args = {
                    ...R.setQueryArg(0),
                };
                break;

            case 'restoreMany':
                // Request body for bulk restore
                args = {
                    ...R.setBodyArg(0),
                };
                break;

            case 'reorder':
                // Request body with UPDATE validation group
                args = {
                    ...R.setBodyArg(0, [
                        Validation.getValidationPipe(this.options.validation, CrudValidationGroupsEnum.UPDATE)
                    ]),
                };
                break;

            default:
        }

        R.setRouteArgs(args, this.target, name);
    }

    private writableDto: any;

    /**
     * Default request-body DTO for create/update: the entity minus server-managed
     * fields (id, timestamps, soft-delete column) so they are not shown as writable
     * in Swagger. The service still filters unknown/extra fields at runtime, so a
     * client that sends them is unaffected.
     */
    private getWritableDto() {
        if (!this.writableDto) {
            this.writableDto = OmitType(this.entity, ['id', 'createdAt', 'updatedAt', 'deletedAt'] as any);
            Object.defineProperty(this.writableDto, 'name', {
                value: `Writable${this.entity?.name || 'Entity'}Dto`,
            });
        }
        return this.writableDto;
    }

    /**
     * Sets TypeScript type metadata for route arguments
     *
     * This enables proper type checking and Swagger schema generation
     *
     * @param name - Route name
     */
    protected setRouteArgsTypes(name: CrudActionsEnum) {
        switch (name) {
            case 'findAll': {
                const findManyDto = Validation.createFindManyDto(this.options);
                R.setRouteArgsTypes([findManyDto], this.targetProto, name);
                break;
            }
            case 'findMany': {
                const findManyDto = Validation.createFindManyDto(this.options);
                R.setRouteArgsTypes([findManyDto], this.targetProto, name);
                break;
            }
            case 'counts': {
                const countsDto = Validation.createCountsDto(this.options);
                R.setRouteArgsTypes([countsDto], this.targetProto, name);
                break;
            }
            case 'findOne': {
                const findOneDto = Validation.createFindOneDto(this.options);
                R.setRouteArgsTypes([String, findOneDto], this.targetProto, name);
                break;
            }
            case 'create': {
                const createDto = this.options.dto?.create || this.getWritableDto();
                R.setRouteArgsTypes([createDto], this.targetProto, name);
                break;
            }
            case 'createMany': {
                const createManyDto = Validation.createBulkDto(this.options, this.getWritableDto());
                R.setRouteArgsTypes([createManyDto], this.targetProto, name);
                break;
            }
            case 'update': {
                const updateDto = this.options.dto?.update || this.getWritableDto();
                R.setRouteArgsTypes([String, updateDto], this.targetProto, name);
                break;
            }
            case 'updateMany': {
                const updateManyDto = Validation.updateBulkDto(this.options, this.getWritableDto());
                R.setRouteArgsTypes([updateManyDto], this.targetProto, name);
                break;
            }
            case 'delete':
            case 'deleteFromTrash':
            case 'restore':
                R.setRouteArgsTypes([String], this.targetProto, name);
                break;
            case 'deleteMany': {
                const deleteManyDto = Validation.createDeleteManyDto(this.options);
                R.setRouteArgsTypes([deleteManyDto], this.targetProto, name);
                break;
            }
            case 'deleteFromTrashMany': {
                const deleteFromTrashManyDto = Validation.createTrashDeleteManyDto(this.options);
                R.setRouteArgsTypes([deleteFromTrashManyDto], this.targetProto, name);
                break;
            }
            case 'restoreMany': {
                const restoreManyDto = Validation.createRestoreManyDto(this.options);
                R.setRouteArgsTypes([restoreManyDto], this.targetProto, name);
                break;
            }
            case 'reorder': {
                const reorderDto = Validation.createReorderDto(this.options);
                R.setRouteArgsTypes([reorderDto], this.targetProto, name);
                break;
            }
            default:
                R.setRouteArgsTypes([], this.targetProto, name);
                break;
        }
    }

    // ============================================================================
    // INTERCEPTORS, DECORATORS & GUARDS
    // ============================================================================

    /**
     * Sets up interceptors for a route
     *
     * Interceptors can be configured per-route or globally.
     * If the route is overridden, existing interceptors are preserved and merged
     * with configured interceptors.
     *
     * @param name - Route name
     */
    protected setInterceptors(name: CrudActionsEnum) {
        const configuredInterceptors = (this.options.routes?.[name] as any)?.interceptors || [];
        const existingInterceptors = R.getInterceptors(this.targetProto[name]) || [];

        // Merge interceptors from an overridden handler with the configured ones
        const allInterceptors = [
            ...(isArrayFull(existingInterceptors) ? existingInterceptors : []),
            ...(isArrayFull(configuredInterceptors) ? configuredInterceptors : []),
        ];

        R.setInterceptors(allInterceptors, this.targetProto[name]);
    }

    /**
     * Sets up custom decorators for a route
     *
     * Custom decorators are applied after Swagger metadata so they can override it.
     * When a route is overridden, decorators are applied using Reflect.decorate which
     * properly merges them with any existing decorators on the method.
     *
     * @param name - Route name
     */
    protected setDecorators(name: CrudActionsEnum) {
        const decorators = (this.options.routes?.[name] as any)?.decorators;
        const allDecorators = [
            ...(isArrayFull(decorators) ? decorators : []),
        ];

        // Apply decorators if any exist (either global or route-specific)
        if (allDecorators.length > 0) {
            // R.setDecorators uses Reflect.decorate which properly merges decorators
            R.setDecorators(allDecorators, this.targetProto, name);
        }
    }

    /**
     * Sets up guards (authentication/authorization) for a route
     *
     * Guards can be configured per-route or globally.
     * Global guards are merged with route-specific guards.
     * When a route is overridden, guards are applied via decorators which will
     * be merged with any existing guards already on the method.
     *
     * @param name - Route name
     */
    protected setGuards(name: CrudActionsEnum) {
        const routeGuards = (this.options?.routes?.[name] as any)?.guards || [];

        const allGuards = [
            ...(isArrayFull(routeGuards) ? routeGuards : []),
        ];

        // Apply guards if any are configured
        // UseGuards decorator will merge with existing guards if route is overridden
        if (allGuards.length > 0) {
            R.setDecorators([UseGuards(...allGuards)], this.targetProto, name);
        }
    }


    // ============================================================================
    // SWAGGER/OPENAPI DOCUMENTATION
    // ============================================================================

    /**
     * Sets controller tag if not already set
     */
    protected setControllerTag() {
        // Get the default tag name
        const defaultName = this.options.name || this.entityName;

        // This will automatically set the tag if controller doesn't have one
        Swagger.getControllerTagForRoutes(this.target, defaultName);
    }

    /**
     * Sets up Swagger operation metadata (summary, description, operationId, tags)
     *
     * @param name - Route name
     */
    protected setSwaggerOperation(name: CrudActionsEnum) {
        const controllerName = this.targetProto.constructor.name.replace(/Controller$/, '');
        Swagger.setOperationForRoute(
            this.targetProto[name],
            name,
            this.entityName,
            controllerName,
            this.target,
            this.options.name || this.entityName
        );
    }

    /**
     * Sets up Swagger path parameters documentation
     *
     * @param name - Route name
     */
    protected setSwaggerPathParams(name: CrudActionsEnum) {
        Swagger.setPathParamsForRoute(this.targetProto[name], name, this.entity);
    }

    /**
     * Sets up Swagger response documentation
     *
     * @param name - Route name
     */
    protected setSwaggerResponse(name: CrudActionsEnum) {
        const entityType = this.swaggerModels.entity || this.entity;
        Swagger.setResponseForRoute(this.targetProto[name], name, entityType, this.target);
    }

}
