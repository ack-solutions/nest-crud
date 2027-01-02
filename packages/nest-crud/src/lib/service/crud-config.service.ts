import deepmerge from 'deepmerge';

import { CrudOptions } from '../interface/crud';
import { RequestMethod } from '@nestjs/common';

import { DEFAULT_MAX_PER_PAGE } from '../constants';


export class CrudConfigService {

    static config: Partial<CrudOptions> = {
        maxPageSize: DEFAULT_MAX_PER_PAGE,
        routes: {
            findAll: {
                path: '/get/all',
                method: RequestMethod.GET,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            findMany: {
                path: '/',
                method: RequestMethod.GET,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            findOne: {
                path: '/:id',
                method: RequestMethod.GET,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            counts: {
                path: '/get/counts',
                method: RequestMethod.GET,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            create: {
                path: '/',
                method: RequestMethod.POST,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            createMany: {
                path: '/bulk',
                method: RequestMethod.POST,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            update: {
                path: '/:id',
                method: RequestMethod.PUT,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            updateMany: {
                path: '/bulk',
                method: RequestMethod.PUT,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            delete: {
                path: '/:id',
                method: RequestMethod.DELETE,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            deleteMany: {
                path: '/delete/bulk',
                method: RequestMethod.DELETE,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            deleteFromTrash: {
                path: '/:id/trash',
                method: RequestMethod.DELETE,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            deleteFromTrashMany: {
                path: '/trash/bulk',
                method: RequestMethod.DELETE,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            restore: {
                path: '/:id/restore',
                method: RequestMethod.PUT,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            restoreMany: {
                path: '/restore/bulk',
                method: RequestMethod.PUT,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
            reorder: {
                path: '/reorder',
                method: RequestMethod.PUT,
                enabled: true,
                interceptors: [],
                decorators: [],
            },
        },
    };

    /** Options that only make sense on a controller; setting them globally does nothing. */
    private static readonly controllerOnly = ['entity', 'name', 'path', 'dto', 'softDelete', 'select', 'hiddenFields', 'visibleFields'];
    private static warned = new Set<string>();

    /**
     * Set defaults for every `@Crud()` controller: `routes`, `maxPerPage`,
     * `maxBulkSize`, `messages`, `validation`, `query` and `debug`. A controller's own
     * value wins. Except for `routes`, they are read per request, so it does not
     * matter whether this runs before or after the controllers are declared.
     */
    static load(config: Partial<CrudOptions> = {}) {
        for (const key of Object.keys(config)) {
            if (CrudConfigService.controllerOnly.includes(key) && !CrudConfigService.warned.has(key)) {
                CrudConfigService.warned.add(key);
                console.warn(`[NestCrud] '${key}' is a per-controller option and has no effect in the global config; set it in @Crud({ ${key} }).`);
            }
        }
        CrudConfigService.config = deepmerge(
            CrudConfigService.config,
            config,
            { arrayMerge: (_a, b, _c) => b },
        );
    }

}
