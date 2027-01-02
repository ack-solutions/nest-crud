import { Repository, FindManyOptions, SelectQueryBuilder, Not, IsNull, ObjectLiteral } from 'typeorm';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { IFindManyOptions } from '../interface/crud';
import { LhsResolver, WhereQueryBuilder } from './where-query-builder';
import { JoinQueryBuilder } from './join-query-builder';
import { QueryBuilderHelper } from './query-builder-helper';
import { OrderDirectionEnum } from '../types';

export class FindQueryBuilder<T extends ObjectLiteral> {

    private builder: SelectQueryBuilder<T>;
    private whereQueryBuilder: WhereQueryBuilder;
    private joinQueryBuilder: JoinQueryBuilder<T>;
    private helper: QueryBuilderHelper<T>;

    constructor(
        private readonly repository: Repository<T>,
        /** `closedRelations`: see {@link QueryBuilderHelper}. */
        options: { closedRelations?: boolean } = {},
    ) {
        // Create QueryBuilder with the entity name as alias (e.g., 'User')
        this.builder = this.repository.createQueryBuilder(this.repository.metadata.targetName);

        this.helper = new QueryBuilderHelper(this.repository, this.builder, options.closedRelations);
        this.whereQueryBuilder = new WhereQueryBuilder(this.helper);
        this.joinQueryBuilder = new JoinQueryBuilder(this.helper);
    }

    getBuilder() {
        return this.builder;
    }

    /**
     * Restrict a query to a scope, as the **outermost** condition: everything built so
     * far (the client's filter and whatever a hook added, including a hook's
     * `orWhere`) becomes one bracketed group, and the scope is `AND`-ed to it. Nothing
     * added before this call can widen it.
     *
     * The scope is the developer's own filter, so it may use hidden columns. A column
     * of a to-one relation is joined as needed (one row per parent, nothing selected).
     *
     * @param scope A filter, or `false` for "no row".
     */
    static restrict<E extends ObjectLiteral>(
        repository: Repository<E>,
        builder: SelectQueryBuilder<E>,
        scope: Record<string, any> | false,
    ): void {
        const existing = builder.expressionMap.wheres;
        if (existing.length) {
            builder.expressionMap.wheres = [{ type: 'simple', condition: existing }];
        }
        if (scope === false) {
            builder.andWhere('1 = 0');
            return;
        }

        const helper = new QueryBuilderHelper(repository, builder);
        const entity = repository.metadata.name;
        const quote = helper.getIdentifierQuote();
        const where = new WhereQueryBuilder(helper);
        where.setParamsPrefix('scope_param_');

        // A root column, or a column of a to-one relation (joined as needed).
        const resolver: LhsResolver = (key) => {
            const field = helper.resolve(key);
            if (field.kind !== 'column') {
                throw new Error(`${entity}: crudScope() names '${key}', which is not a column`);
            }
            const parts = key.split('.');
            for (let i = 1; i <= field.relations.length; i++) {
                const alias = parts.slice(0, i).join('_');
                if (!builder.expressionMap.aliases.some((a) => a.name === alias)) {
                    builder.leftJoin(helper.propertyPath(parts.slice(0, i).join('.')), alias);
                }
            }
            return { expr: helper.getColumnSql(key), allowed: true, type: field.valueType };
        };

        // Conditions on a to-many relation ("the user is among its members") become
        // one EXISTS per relation and level, so they are met by the same related row
        // and never multiply the root rows.
        const compile = (node: Record<string, any>): { query: string; params: Record<string, any> } => {
            const queries: string[] = [];
            const params: Record<string, any> = {};
            const plain: Record<string, any> = {};
            const related = new Map<string, Record<string, any>>();

            for (const key of Object.keys(node)) {
                if (key === '$and' || key === '$or') {
                    const parts = (node[key] as Record<string, any>[]).map(compile).filter((part) => part.query);
                    parts.forEach((part) => Object.assign(params, part.params));
                    if (parts.length) {
                        queries.push(`(${parts.map((part) => `(${part.query})`).join(key === '$and' ? ' AND ' : ' OR ')})`);
                    }
                    continue;
                }
                const field = helper.resolve(key);
                if (field.kind === 'column' && field.toMany) {
                    if (field.relations.length !== 1) {
                        throw new Error(`${entity}: crudScope() cannot filter on '${key}': only a direct to-many relation is supported`);
                    }
                    const relation = field.relations[0].propertyName;
                    related.set(relation, { ...related.get(relation), [key.slice(relation.length + 1)]: node[key] });
                } else {
                    plain[key] = node[key];
                }
            }

            if (Object.keys(plain).length) {
                const part = where.buildWhereQueryAndParams(plain, resolver);
                if (part.query) { queries.push(part.query); Object.assign(params, part.params); }
            }
            for (const [relation, conditions] of related) {
                const { table, alias, condition } = helper.correlation(relation);
                const part = where.buildWhereQueryAndParams(conditions, (key) => {
                    const field = helper.resolve(`${relation}.${key}`);
                    if (field.kind !== 'column' || field.relations.length !== 1) {
                        throw new Error(`${entity}: crudScope() names '${relation}.${key}', which is not a column`);
                    }
                    return { expr: `${quote}${alias}${quote}.${quote}${field.column!.databaseName}${quote}`, allowed: true, type: field.valueType };
                });
                queries.push(`EXISTS (SELECT 1 FROM ${quote}${table}${quote} ${quote}${alias}${quote} WHERE ${condition} AND (${part.query}))`);
                Object.assign(params, part.params);
            }
            return { query: queries.join(' AND '), params };
        };

        const { query, params } = compile(scope);
        if (!query) {
            // A scope that compiles to no condition would mean "everything".
            throw new ForbiddenException();
        }
        builder.andWhere(`(${query})`, params);
    }

    /** The per-query helper (alias, database, field resolution). Internal. */
    getHelper() {
        return this.helper;
    }

    /**
     * The part of a query that decides **which rows** match: the soft-delete flags,
     * the relations a filter needs, and `where`. Every read goes through this one
     * method (lists, find-one, counts and the first phase of aggregate lists), so a
     * rule added here applies to all of them.
     *
     * @param joinRelations Join `options.relations` (needed when a filter uses them).
     */
    filter(options: IFindManyOptions, joinRelations = true) {
        const deleteDate = this.repository.metadata.deleteDateColumn;
        if (options.withDeleted || (options.onlyDeleted && deleteDate)) {
            this.builder.withDeleted();
        }
        if (options.onlyDeleted && deleteDate) {
            this.builder.andWhere(`${this.builder.alias}.${deleteDate.propertyName} IS NOT NULL`);
        }

        if (joinRelations && options.relations) {
            this.joinQueryBuilder.build(options.relations);
        }

        if (options.where) {
            this.whereQueryBuilder.build(options.where);
            this.collectRelationWhereKeys(options.where);
        }
        return this.builder;
    }

    /**
     * Build a list query: paging, the selected columns, {@link filter}, and order.
     */
    build(options?: IFindManyOptions) {
        if (options) {
            const findOptions: FindManyOptions<T> = {};
            if (options.take !== undefined) {
                findOptions.take = Number(options.take);
            }
            if (options.skip !== undefined) {
                findOptions.skip = Number(options.skip);
            }
            this.builder.setFindOptions(findOptions);

            this.buildSelect(options.select);
            // The controller's always-joined relations come first; a request's own
            // entry for the same relation (select, where, join type) replaces it.
            const always = this.helper.defaultRelations;
            const asked = options.relations;
            this.filter(always ? { ...options, relations: [...always, ...(Array.isArray(asked) ? asked : asked ? [asked] : [])] as any } : options);

            if (options.order) {
                this.buildOrder(options.order);
            }
        }

        this.builder.select(Array.from(this.helper.selectedFields));

        return this.builder;
    }

    /**
     * Last step before a list runs, after the read hooks: check the order / filter
     * keys the hooks could still satisfy ({@link assertOrderKeys}), and make a sorted
     * list stable by ending the order with the primary key. Without it, rows that tie
     * on the sort key can repeat or go missing between pages. A list with no order is
     * left as it is.
     */
    public finalize(builder: SelectQueryBuilder<T>): void {
        this.assertOrderKeys(builder);
        const orderBys = builder.expressionMap.orderBys;
        const keys = Object.keys(orderBys);
        // Only when every key is a plain `alias.column`: TypeORM cannot combine a
        // computed alias a hook selected with a column in a paged query with joins.
        if (keys.length === 0 || !keys.every((key) => /^\w+(\.\w+)+$/.test(key))) {
            return;
        }
        for (const primary of this.repository.metadata.primaryColumns) {
            const key = `${builder.alias}.${primary.propertyPath}`;
            if (!(key in orderBys)) {
                builder.addOrderBy(key, 'ASC');
            }
        }
    }

    /**
     * Build select fields using addSelect for main entity fields
     */
    private buildSelect(select?: string[]) {
        if (select !== undefined && select !== null && !(Array.isArray(select) && select.every((f) => typeof f === 'string'))) {
            throw new BadRequestException('Invalid select: expected an array of field names');
        }
        if (!select || select.length === 0) {
            select = this.helper.defaultSelect; // the controller's default, if it has one
        }
        if (!select || select.length === 0) {
            // Default projection excludes hidden columns.
            this.helper.visibleColumns.forEach(col => {
                this.helper.selectedFields.add(this.helper.propertyPath(col));
            })
            return;
        }

        // Silently drop hidden fields from an explicit select (don't reveal them),
        // then always include the root primary key(s). Without the pk, TypeORM cannot
        // map joined relations back to their parent rows and entity identity is lost.
        const fields = select.filter((field) => !this.helper.isHiddenField(field));
        for (const pk of this.helper.entityPrimaryColumns) {
            if (!fields.includes(pk)) {
                fields.push(pk);
            }
        }

        for (const field of fields) {
            if (!this.helper.isAllowedField(field)) {
                throw new BadRequestException(`Invalid select field: '${field}'`);
            }
            this.helper.selectedFields.add(this.helper.propertyPath(field));
        }
    }

    /** Order keys that are not root columns; validated by {@link assertOrderKeys}. */
    private pendingOrderKeys: string[] = [];
    /** Relation columns named in the top-level `where`; their relation must be joined. */
    private pendingWhereKeys: string[] = [];

    private collectRelationWhereKeys(where: any): void {
        if (!where || typeof where !== 'object') return;
        if (Array.isArray(where)) {
            where.forEach((w) => this.collectRelationWhereKeys(w));
            return;
        }
        for (const key of Object.keys(where)) {
            if (key === '$and' || key === '$or') {
                this.collectRelationWhereKeys(where[key]);
            } else if (key.includes('.') && !this.helper.entityColumns.includes(key)) {
                this.pendingWhereKeys.push(key);
            }
        }
    }

    /**
     * Reject order keys the final query cannot sort on, with a `400` instead of a
     * database error: a relation column whose relation is not joined, and a name that
     * is neither a column nor a selected alias. Call it on the builder that will be
     * executed, after the read hooks have run (they may add joins or computed selects).
     */
    public assertOrderKeys(builder: SelectQueryBuilder<T>): void {
        for (const key of this.pendingWhereKeys) {
            const alias = key.split('.').slice(0, -1).join('_');
            if (!builder.expressionMap.aliases.some((a) => a.name === alias)) {
                throw new BadRequestException(
                    `Cannot filter by '${key}': add '${key.split('.').slice(0, -1).join('.')}' to relations`,
                );
            }
        }
        for (const key of this.pendingOrderKeys) {
            if (key.includes('.')) {
                const alias = key.split('.').slice(0, -1).join('_');
                const relation = key.split('.').slice(0, -1).join('.');
                if (!builder.expressionMap.aliases.some((a) => a.name === alias)) {
                    throw new BadRequestException(
                        `Cannot order by '${key}': add '${relation}' to relations`,
                    );
                }
            } else if (!builder.expressionMap.selects.some((s) => s.aliasName === key)) {
                throw new BadRequestException(`Invalid order field: '${key}'`);
            }
        }
    }

    private buildOrder(order: Record<string, OrderDirectionEnum>) {
        const quote = this.helper.getIdentifierQuote();
        if (!order || typeof order !== 'object' || Array.isArray(order)) {
            throw new BadRequestException('Invalid order: expected an object like { "createdAt": "DESC" }');
        }
        // Don't call orderBy which overwrites everything, just use addOrderBy
        for (const key in order) {
            const direction = String(order[key]).toUpperCase();
            if (direction !== 'ASC' && direction !== 'DESC') {
                throw new BadRequestException(`Invalid order direction for '${key}': use ASC or DESC`);
            }
            // Never order by a hidden column/relation (reject like an unknown field).
            if (this.helper.isHiddenField(key)) {
                throw new BadRequestException(`Invalid order field: '${key}'`);
            }

            let orderByExpression: string;
            const isColumn = this.helper.entityColumns.includes(key);
            const hasDot = key.includes('.');
            if (!isColumn && hasDot) {
                // A relation column: it must be a real column of a real relation. Whether
                // that relation is joined is checked later (see assertOrderKeys), since a
                // read hook may add the join.
                if (!this.helper.isAllowedField(key)) {
                    throw new BadRequestException(`Invalid order field: '${key}'`);
                }
                this.pendingOrderKeys.push(key);
            } else if (!isColumn) {
                // Not a column: only valid if something selects it under this alias
                // (e.g. a computed column added by a read hook) — checked later.
                this.pendingOrderKeys.push(key);
            }
            if (hasDot || isColumn) {
                // Relation path (e.g. "profile.name") – use alias and preserve quotes for DB
                orderByExpression = this.helper.propertyPath(key);
            }  else {
                // Virtual/computed alias (e.g. relation count "emailCount") – quote identifier only
                // so PostgreSQL preserves case (SELECT ... AS "emailCount" requires ORDER BY "emailCount")
                const unquoted = key.replace(new RegExp(quote, 'g'), '');
                orderByExpression = `${quote}${unquoted}${quote}`;
            }
            this.builder.addOrderBy(orderByExpression, direction as 'ASC' | 'DESC');
        }
    }

    /**
     * Execute the query using repository methods
     */
    async getManyAndCount(): Promise<[T[], number]> {
        return this.builder.getManyAndCount();
    }

    /**
     * Execute query with just count
     */
    async getCount(): Promise<number> {
        return this.builder.getCount();
    }

    /**
     * Execute query to get many records
     */
    async getMany(): Promise<T[]> {
        return this.builder.getMany();
    }
}
