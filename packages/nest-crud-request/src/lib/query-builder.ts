import { RelationBuilder } from './relation-builder';
import { QueryBuilderOptions, OrderDirectionEnum, AggregateSpec, RelationObjectValue } from './types';
import { clone, deepMerge, parseMaybeJson } from './utils';
import { WhereBuilder, WhereBuilderCondition } from './where-builder';


export class QueryBuilder {

    private options: QueryBuilderOptions = {};

    private whereBuilder: WhereBuilder = new WhereBuilder();

    private havingBuilder: WhereBuilder = new WhereBuilder();

    private relationBuilder: RelationBuilder = new RelationBuilder();

    constructor(options?: QueryBuilderOptions) {
        if (options) {
            this.setOptions(options);
        }
    }

    /**
     * Replace the whole query. Accepts both forms `toObject()` produces: nested
     * (objects / arrays) and flat (JSON strings), so a saved query can be loaded
     * again. The object passed in is copied, never changed.
     */
    setOptions(options: QueryBuilderOptions): this {
        const next: QueryBuilderOptions = clone(options ?? {});
        for (const key of ['select', 'order', 'aggregates'] as const) {
            if (typeof next[key] === 'string') {
                (next as any)[key] = parseMaybeJson(next[key]);
            }
        }
        this.options = next;
        this.whereBuilder = new WhereBuilder(parseMaybeJson(next.where));
        this.havingBuilder = new WhereBuilder(parseMaybeJson(next.having));
        this.relationBuilder = new RelationBuilder(parseMaybeJson(next.relations));
        return this;
    }

    /**
     * Merge options into the current query, keeping what was built so far
     * (`where()`, `addRelation()`, `having()`, …). Shallow by default: a key in
     * `options` replaces the current value. With `deep`, objects such as `where`
     * and `order` are merged key by key (arrays are replaced).
     */
    mergeOptions(options: QueryBuilderOptions, deep = false): this {
        const current = this.toObject(true);
        const incoming: QueryBuilderOptions = clone(options ?? {});
        for (const key of ['where', 'having', 'relations', 'select', 'order', 'aggregates'] as const) {
            if (typeof incoming[key] === 'string') {
                (incoming as any)[key] = parseMaybeJson(incoming[key]);
            }
        }
        this.setOptions(deep ? deepMerge(current, incoming) : { ...current, ...incoming });
        return this;
    }

    addSelect(fields: string | string[]): this {
        // Ensure select is always an array
        if (!this.options.select || typeof this.options.select === 'string') {
            this.options.select = [];
        }
        if (Array.isArray(fields)) {
            this.options.select.push(...fields);
        } else {
            this.options.select.push(fields);
        }
        return this;
    }

    removeSelect(fields: string | string[]): this {
        // Ensure select is an array before filtering
        if (this.options.select && Array.isArray(this.options.select)) {
            if (Array.isArray(fields)) {
                this.options.select = this.options.select.filter(field => !fields.includes(field));
            } else {
                this.options.select = this.options.select.filter(field => field !== fields);
            }
        }
        return this;
    }

    addRelation(
        relation: string,
        select?: string[] | RelationObjectValue,
        where?: Record<string, any>,
        joinType?: 'left' | 'inner',
    ): this {
        this.relationBuilder.add(relation, select as any, where, joinType);
        return this;
    }

    removeRelation(relation: string): this {
        this.relationBuilder.remove(relation);
        return this;
    }

    where(...args: WhereBuilderCondition): this {
        this.whereBuilder.where(...args);
        return this;
    }

    andWhere(...args: WhereBuilderCondition): this {
        this.whereBuilder.andWhere(...args);
        return this;
    }

    orWhere(...args: WhereBuilderCondition): this {
        this.whereBuilder.orWhere(...args);
        return this;
    }

    addOrder(orderBy: string, order: OrderDirectionEnum): this {
        if (!this.options.order) {
            this.options.order = {};
        }
        this.options.order[orderBy] = order;
        return this;
    }

    /**
     * Add a per-row aggregate over a relation, e.g.
     * `.addAggregate({ fn: 'count', field: 'posts.id', as: 'postCount' })`.
     * The alias can then be used with `.having(...)` and `.addOrder(...)`.
     */
    addAggregate(aggregate: AggregateSpec): this {
        if (!Array.isArray(this.options.aggregates)) {
            this.options.aggregates = [];
        }
        this.options.aggregates.push(aggregate);
        return this;
    }

    removeAggregate(as: string): this {
        if (Array.isArray(this.options.aggregates)) {
            this.options.aggregates = this.options.aggregates.filter((a) => a.as !== as);
        }
        return this;
    }

    /** Filter on an aggregate alias — same operator syntax as `where`. */
    having(...args: WhereBuilderCondition): this {
        this.havingBuilder.where(...args);
        return this;
    }

    andHaving(...args: WhereBuilderCondition): this {
        this.havingBuilder.andWhere(...args);
        return this;
    }

    orHaving(...args: WhereBuilderCondition): this {
        this.havingBuilder.orWhere(...args);
        return this;
    }

    removeOrder(orderBy: string): this {
        if (this.options.order) {
            delete this.options.order[orderBy];
        }
        return this;
    }

    setSkip(skip: number): this {
        this.options.skip = skip;
        return this;
    }

    setTake(take: number): this {
        this.options.take = take;
        return this;
    }

    setWithDeleted(withDeleted: boolean): this {
        this.options.withDeleted = withDeleted;
        return this;
    }

    setOnlyDeleted(onlyDeleted: boolean): this {
        this.options.onlyDeleted = onlyDeleted;
        return this;
    }

    set(key: string, value: any): this {
        this.options[key] = value;
        return this;
    }
    
    toObject(constrainToNestedObject = false) {
        const options = {
            ...this.options,
        };

        // Convert where conditions to JSON string
        if (this.whereBuilder.hasConditions()) {
            if (constrainToNestedObject) {
                options.where = this.whereBuilder.toObject();
            } else {
                options.where = JSON.stringify(this.whereBuilder.toObject());
            }
        } else {
            delete options.where;
        }

        // Convert relations to JSON string
        if (this.relationBuilder.hasRelations()) {
            if (constrainToNestedObject) {
                options.relations = this.relationBuilder.toObject();
            } else {
                options.relations = JSON.stringify(this.relationBuilder.toObject());
            }
        } else {
            delete options.relations;
        }

        // Convert order to a JSON string unless emitting nested objects
        if (options.order && Object.keys(options.order).length > 0) {
            if (!constrainToNestedObject) {
                options.order = JSON.stringify(options.order);
            }
        } else {
            delete options.order;
        }

        // Convert select to a JSON string unless emitting nested objects
        if (options.select && options.select.length > 0) {
            if (!constrainToNestedObject) {
                options.select = JSON.stringify(options.select);
            }
        } else {
            delete options.select;
        }

        // Serialise aggregates (JSON string unless emitting nested objects)
        if (Array.isArray(this.options.aggregates) && this.options.aggregates.length > 0) {
            options.aggregates = constrainToNestedObject
                ? this.options.aggregates
                : JSON.stringify(this.options.aggregates);
        } else {
            delete options.aggregates;
        }

        // Convert having conditions like where (the builder is the source of truth)
        if (this.havingBuilder.hasConditions()) {
            options.having = constrainToNestedObject
                ? this.havingBuilder.toObject()
                : JSON.stringify(this.havingBuilder.toObject());
        } else {
            delete options.having;
        }

        return options;
    }

    toJson() {
        const obj = this.toObject(true);
        return JSON.stringify(obj);
    }

}
