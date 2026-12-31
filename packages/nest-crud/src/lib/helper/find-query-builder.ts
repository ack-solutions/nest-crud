import { Repository, FindManyOptions, SelectQueryBuilder, Not, IsNull, ObjectLiteral } from 'typeorm';
import { BadRequestException } from '@nestjs/common';

import { IFindManyOptions } from '../interface/crud';
import { WhereQueryBuilder } from './where-query-builder';
import { JoinQueryBuilder } from './join-query-builder';
import { QueryBuilderHelper } from './query-builder-helper';
import { OrderDirectionEnum } from '../types';

export class FindQueryBuilder<T extends ObjectLiteral> {

    private builder: SelectQueryBuilder<T>;
    private whereQueryBuilder: WhereQueryBuilder;
    private joinQueryBuilder: JoinQueryBuilder<T>;
    private helper: QueryBuilderHelper<T>;

    constructor(private readonly repository: Repository<T>) {
        // Create QueryBuilder with the entity name as alias (e.g., 'User')
        this.builder = this.repository.createQueryBuilder(this.repository.metadata.targetName);

        this.helper = new QueryBuilderHelper(this.repository, this.builder);
        this.whereQueryBuilder = new WhereQueryBuilder(this.helper);
        this.joinQueryBuilder = new JoinQueryBuilder(this.helper);
    }

    getBuilder() {
        return this.builder;
    }

    /**
     * Convert IFindManyOptions to TypeORM's native FindManyOptions
     */
    build(options?: IFindManyOptions) {
        if (options) {
            const findOptions: FindManyOptions<T> = {};

            // Handle basic pagination
            if (options.take !== undefined) {
                findOptions.take = Number(options.take);
            }
            if (options.skip !== undefined) {
                findOptions.skip = Number(options.skip);
            }

            // Handle soft delete options
            if (options.withDeleted) {
                findOptions.withDeleted = true;
            }
            if (options?.onlyDeleted && this.repository.metadata.deleteDateColumn) {
                findOptions.withDeleted = true;
                this.builder.andWhere(`${this.builder.alias}.${this.repository.metadata.deleteDateColumn.propertyName} IS NOT NULL`);
            }

            this.builder.setFindOptions(findOptions);

            // Handle select after relations are established

            this.buildSelect(options.select);


            // Handle relations first so they're available for where clauses
            if (options.relations) {
                this.joinQueryBuilder.build(options.relations);
            }

            // Build WHERE conditions after everything else is set up
            if (options?.where) {
                this.whereQueryBuilder.build(options.where);
                this.collectRelationWhereKeys(options.where);
            }

            // Handle ordering
            if (options.order) {
                this.buildOrder(options.order);
            }
        }


        const cleanFields = Array.from(this.helper.selectedFields).map((fieldName) => {
            return this.helper.cleanFieldName(fieldName);
        });
        this.builder.select(cleanFields);

        return this.builder;
    }

    /**
     * Build select fields using addSelect for main entity fields
     */
    private buildSelect(select?: string[]) {
        if (select !== undefined && select !== null && !(Array.isArray(select) && select.every((f) => typeof f === 'string'))) {
            throw new BadRequestException('Invalid select: expected an array of field names');
        }
        if (!select || select.length === 0) {
            // Default projection excludes hidden columns.
            this.helper.visibleColumns.forEach(col => {
                this.helper.selectedFields.add(this.helper.getFieldWithAlias(col));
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
            this.helper.selectedFields.add(this.helper.getFieldWithAlias(field));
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
                const field = this.helper.getFieldWithAlias(key);
                orderByExpression = this.helper.cleanFieldName(field);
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
