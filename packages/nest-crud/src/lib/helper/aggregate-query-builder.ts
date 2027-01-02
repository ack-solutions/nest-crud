import { BadRequestException } from '@nestjs/common';
import { ObjectLiteral, Repository, SelectQueryBuilder } from 'typeorm';

import { IFindManyOptions } from '../interface/crud';
import { OrderDirectionEnum, RelationObject, RelationObjectValue, RelationOptions, WhereOptions } from '../types';
import { QueryBuilderHelper } from './query-builder-helper';
import { JoinQueryBuilder } from './join-query-builder';
import { WhereQueryBuilder, LhsResolver } from './where-query-builder';
import { FindQueryBuilder } from './find-query-builder';

/**
 * Executes a list query that carries user-defined aggregates (count/sum/avg/min/max
 * over a relation) using a **two-phase derived-table** strategy:
 *
 *  1. Build an inner query that selects the primary key plus one **correlated scalar
 *     subquery per aggregate**. Wrap it once as a derived table `t` and apply
 *     `having` (filter on aggregate aliases), `order` (root columns + aggregate
 *     aliases) and `LIMIT/OFFSET` against real derived **columns** — robust on
 *     Postgres / MySQL / SQLite, with each subquery written exactly once.
 *     `total` is `COUNT(*)` over the same derived table.
 *  2. Reload the full entities for the page by primary key (with the requested
 *     relations / select), restore phase-1 order, and merge each aggregate value
 *     onto its entity (`user.postCount`).
 *
 * Scalar subqueries do not multiply rows, so combining aggregates with `relations`
 * never inflates a SUM/COUNT. The non-aggregate path is untouched — this runs only
 * when {@link AggregateQueryBuilder.has} is true.
 */
export class AggregateQueryBuilder<T extends ObjectLiteral> {

    constructor(
        private readonly repository: Repository<T>,
        private readonly options: { closedRelations?: boolean } = {},
    ) {}

    /** True when the options request at least one aggregate. */
    static has(options?: IFindManyOptions): boolean {
        return !!options && Array.isArray(options.aggregates) && options.aggregates.length > 0;
    }

    /**
     * @param scopeInner Applied to the Phase-1 root query — the same
     * `beforeFindMany` scoping the non-aggregate path uses, so tenant/visibility
     * guards are enforced here too. It must mutate the passed query builder (the
     * standard `andWhere(...)` pattern); its return value isn't swapped in.
     * @param readHook The read hook alone, applied to the Phase-2 load as well: a hook
     * may narrow the joined relations or the selected columns, not only the rows.
     */
    async getManyAndCount(
        options: IFindManyOptions,
        scopeInner?: (qb: SelectQueryBuilder<T>) => Promise<SelectQueryBuilder<T>> | SelectQueryBuilder<T>,
        readHook?: (qb: SelectQueryBuilder<T>) => Promise<SelectQueryBuilder<T>> | SelectQueryBuilder<T>,
    ): Promise<{ items: T[]; total: number }> {
        const meta = this.repository.metadata;
        const pkProp = meta.primaryColumns[0].propertyName;
        const pkDb = meta.primaryColumns[0].databaseName;

        // ---- Phase 1: inner query of { pk, ...aggregate subqueries } ----
        // The same filter step every other read uses (soft-delete flags, joins a
        // filter needs, where). Relations are joined here only when a row filter
        // refers to them, which keeps phase 1 light.
        const find = new FindQueryBuilder(this.repository, this.options);
        const inner = find.getBuilder();
        const helper = find.getHelper();
        const quote = helper.getIdentifierQuote();
        const q = (id: string) => `${quote}${id}${quote}`;

        const joined = !!options.relations && this.needsRowJoins(options);
        find.filter(options, joined);

        // Apply the same row-scoping the non-aggregate path applies via
        // `beforeFindMany` (tenant / visibility guards). Runs on the Phase-1 root
        // query so its constraints filter which rows (and thus which aggregates)
        // survive — mutating the builder in place, the standard hook pattern.
        if (scopeInner) {
            await scopeInner(inner);
        }
        // A filter on a relation that nothing joined is a mistake in the request.
        find.assertOrderKeys(inner);

        // SELECT pk
        inner.select(`${q(inner.alias)}.${q(pkDb)}`, 'pk');

        // Collapse any join fan-out (a row filter's join, or one a hook added), which
        // would multiply pk rows and inflate `total`. Scalar subqueries and root columns
        // stay valid under GROUP BY the primary key on all three engines.
        if (inner.expressionMap.joinAttributes.length) {
            inner.groupBy(`${q(inner.alias)}.${q(pkDb)}`);
        }

        // The matching rows alone: enough for `total` unless HAVING needs the aggregates.
        const rowsSql = inner.getQuery();
        const rowsParams = inner.getParameters();

        // Compile each aggregate to a correlated scalar subquery.
        const compiled = (options.aggregates || []).map((spec) => helper.compileAggregate(spec));
        const aggAliases = new Set(compiled.map((c) => c.as));
        const numericAliases = new Set(compiled.filter((c) => c.numeric).map((c) => c.as));

        // Plan ordering: aggregate alias → derived column directly; root column →
        // select it into the derived table under a private alias and order by that.
        const order = options.order || {};
        const orderPlan: Array<{ alias: string; dir: OrderDirectionEnum }> = [];
        for (const key of Object.keys(order)) {
            if (aggAliases.has(key)) {
                orderPlan.push({ alias: key, dir: order[key] });
                continue;
            }
            if (helper.visibleColumns.includes(key) && !key.includes('.')) {
                const derivedAlias = `ord_${key}`;
                inner.addSelect(helper.getColumnSql(key), derivedAlias);
                orderPlan.push({ alias: derivedAlias, dir: order[key] });
                continue;
            }
            // A column of a to-one relation (many-to-one, or the owning side of a
            // one-to-one): exactly one value per row, so select it via a one-row
            // correlated subquery and sort on that — no join, no row fan-out.
            const toOne = this.toOneRelationColumn(helper, key);
            if (toOne) {
                const derivedAlias = `ord_${key.replace(/[^A-Za-z0-9_]/g, '_')}`;
                inner.addSelect(`(${toOne})`, derivedAlias);
                orderPlan.push({ alias: derivedAlias, dir: order[key] });
                continue;
            }
            throw new BadRequestException(
                `Cannot order an aggregate query by '${key}' — only root columns, columns of a many-to-one / one-to-one relation, and aggregate aliases are supported`,
            );
        }

        // Add each aggregate subquery, splicing in an optional per-aggregate `where`
        // (filters the related rows using the same operator engine as a normal where).
        const aggParams: Record<string, any> = {};
        const specs = options.aggregates || [];
        for (let i = 0; i < compiled.length; i++) {
            const c = compiled[i];
            let subquery = c.sql;
            if (specs[i].where) {
                const filter = this.compileAggregateWhere(helper, c, specs[i].where as WhereOptions);
                if (filter.query) {
                    subquery = `${c.sql} AND (${filter.query})`;
                    Object.assign(aggParams, filter.params);
                }
            }
            inner.addSelect(`(${subquery})`, c.as);
        }
        if (Object.keys(aggParams).length) {
            inner.setParameters({ ...inner.getParameters(), ...aggParams });
        }

        const innerSql = inner.getQuery();
        const innerParams = inner.getParameters();

        // When neither HAVING nor the order uses an aggregate, the page is known without
        // them: cut it inside, so aggregates are computed for its rows, not for every row.
        let pageSql = innerSql;
        const pageFirst = !options.having && options.take !== undefined && !orderPlan.some((o) => aggAliases.has(o.alias));
        if (pageFirst) {
            if (orderPlan.length) {
                inner.orderBy();
                orderPlan.forEach((o) => inner.addOrderBy(q(o.alias), o.dir));
                inner.addOrderBy(q('pk'), 'ASC');
            }
            pageSql = inner.limit(Number(options.take)).offset(Number(options.skip ?? 0)).getQuery();
        }

        // ---- Compile HAVING once against the derived aggregate columns ----
        let havingQuery = '';
        let havingParams: Record<string, any> = {};
        if (options.having) {
            const havingBuilder = new WhereQueryBuilder(helper);
            havingBuilder.setParamsPrefix('having_param_');
            const resolver: LhsResolver = (key) =>
                aggAliases.has(key)
                    ? { expr: `t.${q(key)}`, allowed: true, type: numericAliases.has(key) ? 'number' as const : undefined }
                    : { expr: '', allowed: false };
            const compiledHaving = havingBuilder.buildWhereQueryAndParams(options.having, resolver);
            havingQuery = compiledHaving.query;
            havingParams = compiledHaving.params;
        }

        // ---- total = COUNT(*) over the derived table (with HAVING) ----
        const countQb = this.repository.manager.connection.createQueryBuilder();
        countQb.select('COUNT(1)', 'cnt').from(`(${havingQuery ? innerSql : rowsSql})`, 't').setParameters(havingQuery ? innerParams : rowsParams);
        if (havingQuery) {
            countQb.andWhere(havingQuery, havingParams);
        }
        const totalRaw = await countQb.getRawOne<{ cnt: any }>();
        const total = Number(totalRaw?.cnt) || 0;

        // ---- page of { pk, ...aggregates } ----
        const pageQb = this.repository.manager.connection.createQueryBuilder();
        pageQb.select(`t.${q('pk')}`, 'pk').from(`(${pageSql})`, 't').setParameters(innerParams);
        for (const c of compiled) {
            pageQb.addSelect(`t.${q(c.as)}`, c.as);
        }
        if (havingQuery) {
            pageQb.andWhere(havingQuery, havingParams);
        }
        for (const o of orderPlan) {
            pageQb.addOrderBy(`t.${q(o.alias)}`, o.dir);
        }
        // A sorted list ends with the primary key, so ties keep one order across pages.
        if (orderPlan.length) {
            pageQb.addOrderBy(`t.${q('pk')}`, 'ASC');
        }
        if (options.take !== undefined && !pageFirst) {
            pageQb.limit(Number(options.take));
        }
        if (options.skip !== undefined && !pageFirst) {
            pageQb.offset(Number(options.skip));
        }

        const pageRows = await pageQb.getRawMany<Record<string, any>>();
        if (pageRows.length === 0) {
            return { items: [], total };
        }
        const pageIds = pageRows.map((r) => r.pk);

        // ---- Phase 2: reload entities by pk, restore order, merge aggregates ----
        const hydrate = new FindQueryBuilder(this.repository, this.options);
        hydrate.build({
            where: { [pkProp]: { $in: pageIds } },
            relations: options.relations,
            select: options.select,
            // The page pks were already vetted in phase 1; load them regardless of
            // soft-delete state so an onlyDeleted/withDeleted page still hydrates.
            withDeleted: true,
        });
        if (readHook) {
            await readHook(hydrate.getBuilder());
        }
        const entities = await hydrate.getMany();

        const byId = new Map(entities.map((e) => [String((e as any)[pkProp]), e]));
        const aggByPk = new Map(pageRows.map((r) => [String(r.pk), r]));

        const items: T[] = [];
        for (const id of pageIds) {
            const entity = byId.get(String(id));
            if (!entity) {
                continue;
            }
            const raw = aggByPk.get(String(id));
            for (const c of compiled) {
                (entity as any)[c.as] = this.coerce(raw?.[c.as], c.numeric);
            }
            items.push(entity);
        }

        return { items, total };
    }

    /**
     * For an order key `relation.column` on a to-one relation (many-to-one, or the
     * owning side of a one-to-one), the SQL of a correlated subquery returning that
     * column for the row; otherwise null. Hidden relations/columns are refused.
     */
    private toOneRelationColumn(helper: QueryBuilderHelper<T>, key: string): string | null {
        const field = helper.resolve(key);
        const relation = field.relations[0];
        if (
            field.kind !== 'column' || field.hidden || field.relations.length !== 1 ||
            !(relation.isManyToOne || relation.isOneToOneOwner) || field.column!.embeddedMetadata
        ) {
            return null;
        }
        const { table, alias, condition } = helper.correlation(relation.propertyName);
        const quote = helper.getIdentifierQuote();
        const q = (id: string) => `${quote}${id}${quote}`;
        return `SELECT ${q(alias)}.${q(field.column!.databaseName)} FROM ${table} ${q(alias)} WHERE ${condition}`;
    }

    /**
     * Compile a per-aggregate `where` against the related rows using the same
     * operator engine as a normal `where`. Filter keys are columns of the related
     * entity (hidden ones excluded); the resolver maps each to the subquery's child
     * alias. A unique param prefix avoids collisions across aggregates and the
     * outer query.
     */
    private compileAggregateWhere(
        helper: QueryBuilderHelper<T>,
        compiled: { as: string; alias: string; relationPath: string },
        where: WhereOptions,
    ): { query: string; params: Record<string, any> } {
        const quote = helper.getIdentifierQuote();

        // Keys are columns of the related entity, resolved like any other field; the
        // SQL uses the subquery's own alias for that entity.
        const resolver: LhsResolver = (key) => {
            const field = helper.resolve(`${compiled.relationPath}.${key}`);
            if (field.kind !== 'column' || field.hidden || field.relations.length !== 1) {
                return { expr: '', allowed: false };
            }
            return {
                expr: `${quote}${compiled.alias}${quote}.${quote}${field.column!.databaseName}${quote}`,
                allowed: true,
                type: field.valueType,
            };
        };

        const wb = new WhereQueryBuilder(helper);
        wb.setParamsPrefix(`agg_${compiled.as}_param_`);
        return wb.buildWhereQueryAndParams(where, resolver);
    }

    /** Coerce a raw aggregate value: numbers for count/sum/avg (+ numeric min/max), else verbatim. */
    private coerce(value: any, numeric: boolean): any {
        if (value === null || value === undefined) {
            return null;
        }
        if (!numeric) {
            return value;
        }
        const n = Number(value);
        return Number.isNaN(n) ? null : n;
    }

    /**
     * Phase 1 only needs to join relations when a row filter references them:
     * either a top-level `where` key that starts with a relation name, or a
     * relation-scoped `where` block in the relations config.
     */
    private needsRowJoins(options: IFindManyOptions): boolean {
        return this.whereReferencesRelation(options.where) || this.relationsHaveWhere(options.relations);
    }

    private whereReferencesRelation(where: any): boolean {
        if (!where || typeof where !== 'object') {
            return false;
        }
        const relationNames = new Set(this.repository.metadata.relations.map((r) => r.propertyName));
        const scan = (node: any): boolean => {
            if (!node || typeof node !== 'object') {
                return false;
            }
            if (Array.isArray(node)) {
                return node.some(scan);
            }
            for (const key of Object.keys(node)) {
                if (key === '$and' || key === '$or') {
                    if (scan(node[key])) {
                        return true;
                    }
                    continue;
                }
                if (key.includes('.') && relationNames.has(key.split('.')[0])) {
                    return true;
                }
            }
            return false;
        };
        return scan(where);
    }

    private relationsHaveWhere(relations?: RelationOptions): boolean {
        if (!relations || typeof relations === 'string') {
            return false;
        }
        if (Array.isArray(relations)) {
            return relations.some((r) => typeof r !== 'string' && this.relationObjectHasWhere(r));
        }
        return this.relationObjectHasWhere(relations);
    }

    private relationObjectHasWhere(obj: RelationObject): boolean {
        for (const key of Object.keys(obj)) {
            const value = obj[key] as RelationObjectValue | boolean;
            if (value && typeof value === 'object' && value.where) {
                const w = value.where;
                if (Array.isArray(w) ? w.length > 0 : Object.keys(w).length > 0) {
                    return true;
                }
            }
        }
        return false;
    }
}
