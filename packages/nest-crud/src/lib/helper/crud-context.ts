import { AsyncLocalStorage } from 'async_hooks';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';

import { CRUD_OPTIONS_METADATA } from '../constants';
import type { CrudOptions } from '../interface/crud';

/** What the package knows about the call in progress. */
export interface CrudRequestContext {
    /** The HTTP request, when the call came through a controller. */
    request?: any;
    /** The `@Crud()` options of the controller handling the request. */
    options?: Partial<CrudOptions>;
}

const storage = new AsyncLocalStorage<CrudRequestContext>();

/**
 * The request a `CrudService` call belongs to, without passing it through every
 * method. Every `@Crud()` controller sets it for its routes (generated and custom).
 * A service called from somewhere else (a job, a queue consumer, another controller)
 * has no context unless you give it one:
 *
 * ```ts
 * await CrudContext.run({ request }, () => this.orders.findMany(query));
 * ```
 */
export const CrudContext = {
    run<R>(context: CrudRequestContext, fn: () => R): R {
        return storage.run(context, fn);
    },
    get(): CrudRequestContext | undefined {
        return storage.getStore();
    },
};

/**
 * Makes the HTTP request available to `CrudService.crudScope()` and the hooks for the
 * whole handling of a route. Applied to every `@Crud()` controller; add it with
 * `@UseInterceptors(CrudContextInterceptor)` to another controller that calls a
 * `CrudService`.
 */
@Injectable()
export class CrudContextInterceptor implements NestInterceptor {
    intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
        const request = context.switchToHttp().getRequest();
        const options = Reflect.getMetadata(CRUD_OPTIONS_METADATA, context.getClass());
        return new Observable((subscriber) =>
            CrudContext.run({ request, options }, () => next.handle().subscribe(subscriber)),
        );
    }
}
