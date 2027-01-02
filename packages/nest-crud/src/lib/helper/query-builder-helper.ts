import { BadRequestException } from '@nestjs/common';
import { EntityMetadata, ObjectLiteral, Repository, SelectQueryBuilder } from 'typeorm';
import { AggregateSpec } from '../types';
import { getHiddenFields } from '../decorator/crud-hidden.decorator';
import { CrudContext } from './crud-context';
import { CrudConfigService } from '../service/crud-config.service';

/** TypeORM's column / relation metadata, without a deep import into its internals. */
type ColumnMetadata = EntityMetadata['columns'][number];
type RelationMetadata = EntityMetadata['relations'][number];

/** What kind of value a column holds, as far as filtering and aggregating care. */
export type FieldValueType = 'text' | 'uuid' | 'number' | 'boolean' | 'date' | 'other';

/**
 * Everything the package needs to know about a field path such as `name`,
 * `owner.fullName` or `profile.addresses`. This is the only place that walks entity
 * metadata for a path: filtering, ordering, selecting, joining, aggregating and
 * counting all ask here, so they cannot disagree.
 */
export interface ResolvedField {
    path: string;
    /** A column, a relation (every segment is a relation), or neither. */
    kind: 'column' | 'relation' | 'unknown';
    /** The column, for `kind: 'column'`. */
    column?: ColumnMetadata;
    /** The relations walked to get there, in order (empty for a root column). */
    relations: RelationMetadata[];
    /** The entity that owns the column, or the entity a relation path leads to. */
    metadata: EntityMetadata;
    /** Query alias: of the entity owning the column, or of the relation itself. */
    alias: string;
    /** Whether the path crosses a one-to-many or many-to-many relation. */
    toMany: boolean;
    /** Hidden by `@CrudHidden()` / `hiddenFields` at any step of the path. */
    hidden: boolean;
    valueType: FieldValueType;
}

const NUMERIC_TYPES = new Set([
    'int', 'integer', 'int2', 'int4', 'int8', 'smallint', 'mediumint', 'bigint', 'tinyint',
    'decimal', 'numeric', 'float', 'float4', 'float8', 'double', 'double precision', 'real',
    'money', 'smallmoney', 'dec', 'fixed', 'number',
]);

/** Classify a column by its declared type (`@Column({ type })` or the property type). */
export function valueTypeOf(column: ColumnMetadata | undefined): FieldValueType {
    if (!column) {
        return 'other';
    }
    const type = column.type;
    if (type === String) return 'text';
    if (type === Number) return 'number';
    if (type === Boolean) return 'boolean';
    if (type === Date) return 'date';
    if (typeof type !== 'string') return 'other';

    const name = type.toLowerCase().replace(/\(.*\)/, '').replace(/\b(unsigned|zerofill)\b/g, '').replace(/\s+/g, ' ').trim();
    if (name === 'uuid') return 'uuid';
    if (/char|text|string|citext/.test(name)) return 'text';
    if (NUMERIC_TYPES.has(name) || /\b(int|integer)\b/.test(name)) return 'number';
    if (name === 'boolean' || name === 'bool') return 'boolean';
    if (/^(date|time|datetime|timestamp)/.test(name)) return 'date';
    return 'other';
}

/**
 * Resolve a field path against an entity. Pure: depends only on the metadata.
 *
 * - `name`                → a root column
 * - `address.city`        → an embedded column, when `address` is an embedded object
 * - `owner.fullName`      → a column reached through relations (alias `owner`)
 * - `profile.addresses`   → a relation (alias `profile_addresses`)
 */
export function resolveField(
    root: EntityMetadata,
    path: string,
    rootAlias: string = root.targetName,
    /** Paths a controller shows although they are hidden elsewhere (`visibleFields`). */
    visible?: ReadonlySet<string>,
): ResolvedField {
    const result: ResolvedField = {
        path, kind: 'unknown', relations: [], metadata: root, alias: rootAlias, toMany: false, hidden: false, valueType: 'other',
    };
    if (!path || typeof path !== 'string') {
        return result;
    }

    const parts = path.split('.');
    let hiddenHere = getHiddenFields(root.target);
    let current = root;

    for (let i = 0; i < parts.length; i++) {
        const rest = parts.slice(i).join('.');
        if (
            (hiddenHere.has(parts[i]) || hiddenHere.has(rest)) &&
            !(visible && (visible.has(parts.slice(0, i + 1).join('.')) || visible.has(path)))
        ) {
            result.hidden = true;
        }

        const relation = current.relations.find((rel) => rel.propertyName === parts[i]);
        if (relation) {
            result.relations.push(relation);
            current = relation.inverseEntityMetadata;
            hiddenHere = getHiddenFields(current.target);
            continue;
        }

        // Not a relation: the rest of the path must name a column of this entity
        // (one segment, or an embedded path such as `address.city`).
        const column = current.columns.find((c) => (c.embeddedMetadata ? c.propertyPath : c.propertyName) === rest);
        if (column) {
            result.kind = 'column';
            result.column = column;
            result.valueType = valueTypeOf(column);
        }
        result.metadata = current;
        result.alias = i === 0 ? rootAlias : parts.slice(0, i).join('_');
        result.toMany = result.relations.some((rel) => rel.isOneToMany || rel.isManyToMany);
        return result;
    }

    // Every segment was a relation.
    result.kind = 'relation';
    result.metadata = current;
    result.alias = parts.join('_');
    result.toMany = result.relations.some((rel) => rel.isOneToMany || rel.isManyToMany);
    return result;
}

/**
 * Per-query helper shared by the query builders: the query's alias and database, the
 * selected fields, and access to {@link resolveField} for this entity.
 */
export class QueryBuilderHelper<T extends ObjectLiteral> {

    public selectedFields: Set<string> = new Set();
    public readonly dbType: string;
    public readonly rootAlias: string;
    /** Root column names (an embedded column by its full path, e.g. `address.city`). */
    public readonly entityColumns: string[];
    public readonly entityPrimaryColumns: string[];

    /** The controller's `visibleFields`: hidden elsewhere, shown here. */
    private readonly visible?: ReadonlySet<string>;
    /** The controller's (or global) `query.allowedRelations`; undefined = all. */
    private readonly allowedRelations?: string[];
    /** The controller's (or global) `query.relations`: always joined. */
    public readonly defaultRelations?: string[];
    /** The controller's default `select`, used when a request sends none. */
    public readonly defaultSelect?: string[];

    private readonly resolved = new Map<string, ResolvedField>();

    constructor(
        readonly repository: Repository<T>,
        readonly builder: SelectQueryBuilder<T>,
        /** The service has a `crudScope()`: relations are closed to clients unless listed. */
        closedRelations = false,
    ) {
        const metadata = this.repository.metadata;
        this.rootAlias = builder.alias;
        this.dbType = metadata.connection.options.type;
        this.entityColumns = metadata.columns.map((c) => (c.embeddedMetadata ? c.propertyPath : c.propertyName));
        this.entityPrimaryColumns = metadata.columns.filter((c) => c.isPrimary).map((c) => c.propertyName);

        // What the controller handling this request configured. A service called
        // outside a route has none: then only the entity-wide rules apply.
        const options = CrudContext.get()?.options;
        if (options?.entity === undefined || options.entity === metadata.target) {
            this.visible = options?.visibleFields?.length ? new Set(options.visibleFields) : undefined;
            this.defaultSelect = options?.select?.length ? options.select : undefined;
            const query = { ...CrudConfigService.config.query, ...options?.query };
            this.defaultRelations = query.relations?.length ? query.relations : undefined;
            // `['*']` opens every relation. With no list, a controller whose service
            // has a scope allows none: a relation leads to rows that scope does not cover.
            const listed = query.allowedRelations ?? (closedRelations && options ? [] : undefined);
            this.allowedRelations = listed && !listed.includes('*')
                ? [...listed, ...(this.defaultRelations ?? [])]
                : undefined;
        }
    }

    /** {@link resolveField} for this query's entity, with the controller's rules (cached for the query). */
    public resolve(field: string): ResolvedField {
        let found = this.resolved.get(field);
        if (!found) {
            found = resolveField(this.repository.metadata, field, this.rootAlias, this.visible);
            // A relation that is not on the controller's list is treated as hidden.
            if (this.allowedRelations && found.relations.length && !found.hidden) {
                const relationPath = field.split('.').slice(0, found.relations.length).join('.');
                const allowed = this.allowedRelations.some((entry) => entry === relationPath || entry.startsWith(`${relationPath}.`));
                if (!allowed) {
                    found = { ...found, hidden: true };
                }
            }
            this.resolved.set(field, found);
        }
        return found;
    }

    /**
     * Get database-specific identifier quote character
     */
    public getIdentifierQuote(): string {
        return ['mysql', 'mariadb'].includes(this.dbType) ? '`' : '"';
    }

    /**
     * `alias.property` for a field, the form TypeORM expects in `select`, `orderBy`
     * and join paths (it maps property names to database columns itself).
     */
    public propertyPath(field: string): string {
        const found = this.resolve(field);
        if (found.kind === 'column') {
            return `${found.alias}.${found.column!.propertyPath}`;
        }
        const parts = field.split('.');
        if (found.kind === 'relation') {
            const parent = parts.length === 1 ? this.rootAlias : parts.slice(0, -1).join('_');
            return `${parent}.${parts[parts.length - 1]}`;
        }
        return parts.length === 1
            ? `${this.rootAlias}.${field}`
            : `${parts.slice(0, -1).join('_')}.${parts[parts.length - 1]}`;
    }

    /**
     * The quoted SQL column for a field path, for raw SQL fragments (`WHERE`, raw
     * selects): uses the column's **database** name, which differs from the property
     * name under `@Column({ name })` or a naming strategy. `owner.fullName` resolves
     * through the relation to `"owner"."full_name"`.
     */
    public getColumnSql(field: string): string {
        const quote = this.getIdentifierQuote();
        const found = this.resolve(field);
        if (found.kind === 'column') {
            return `${quote}${found.alias}${quote}.${quote}${found.column!.databaseName}${quote}`;
        }
        return this.propertyPath(field).split('.').map((part) => `${quote}${part}${quote}`).join('.');
    }

    /**
     * A relation path (`profile`, `profile.addresses`) with what a join needs: the
     * path to join on, its alias, and the related entity's columns. Undefined when
     * the path is not made of relations only.
     */
    public getRelationMetadata(field: string) {
        const found = this.resolve(field);
        if (found.kind !== 'relation') {
            return undefined;
        }
        const columns = found.metadata.columns.map((c) => c.propertyPath);
        return {
            alias: found.alias,
            path: this.propertyPath(field),
            columns,
            allowedColumns: columns,
            primaryColumns: found.metadata.primaryColumns.map((c) => c.propertyPath),
        };
    }

    /**
     * Whether a where / order / select field is a real, visible column: a root
     * column, or a column reached through real relations. Anything else is rejected
     * with a 400 by the callers, never passed to the database.
     */
    public isAllowedField(field: string): boolean {
        const found = this.resolve(field);
        return found.kind === 'column' && !found.hidden;
    }

    /**
     * Whether a field path touches a hidden column/relation at any segment — a hidden
     * relation, or a hidden column on the root or a related entity. Declared via
     * `@CrudHidden()` or `@Crud({ hiddenFields })`.
     */
    public isHiddenField(field: string): boolean {
        return this.resolve(field).hidden;
    }

    /** Root entity columns minus hidden ones — the default (no explicit select) projection. */
    public get visibleColumns(): string[] {
        return this.entityColumns.filter((col) => !this.resolve(col).hidden);
    }

    /** Non-hidden columns of a related entity reached at `relationPath`. */
    public visibleRelationColumns(relationPath: string, columns: string[]): string[] {
        return columns.filter((col) => !this.resolve(`${relationPath}.${col}`).hidden);
    }

    /**
     * An aggregate field must be relation-qualified (`posts.id`) and resolve to a
     * real column reached through real relations — same allowlist walk as a where key.
     */
    public isAllowedAggregateField(field: string): boolean {
        return typeof field === 'string' && field.includes('.') && this.isAllowedField(field);
    }

    /**
     * Build the pieces of a correlated scalar subquery for an aggregate over a
     * single-level relation: the related table (quoted), a unique child alias, and the
     * `child.fk = root.pk` join condition (derived from `RelationMetadata`).
     *
     * Supports to-one / one-to-many (FK on either side). Many-to-many is rejected
     * (it needs a junction join — a documented limitation for now).
     */
    public correlation(relationPath: string): { table: string; alias: string; condition: string } {
        const relation = this.repository.metadata.relations.find((rel) => rel.propertyName === relationPath);
        if (!relation) {
            throw new BadRequestException(`Unknown relation '${relationPath}' for aggregate`);
        }

        const quote = this.getIdentifierQuote();
        const q = (id: string) => `${quote}${id}${quote}`;
        // A table in another schema (or database) keeps its prefix, each part quoted.
        const tableOf = (metadata: EntityMetadata) => {
            const { tableName, tablePath } = metadata;
            const prefix = tablePath.endsWith(`.${tableName}`) ? tablePath.slice(0, -(tableName.length + 1)).split('.') : [];
            return [...prefix, tableName].map(q).join('.');
        };
        const alias = `agg_${relationPath.replace(/[^A-Za-z0-9_]/g, '_')}`;
        let condition: string;

        if (relation.isManyToMany) {
            // Through the junction table: the related row's key is among those the
            // junction links to this root row.
            const owner = relation.isOwning ? relation : relation.inverseRelation;
            const junction = relation.junctionEntityMetadata ?? owner?.junctionEntityMetadata;
            const toRoot = relation.isOwning ? owner?.joinColumns : owner?.inverseJoinColumns;
            const toChild = relation.isOwning ? owner?.inverseJoinColumns : owner?.joinColumns;
            if (!junction || toRoot?.length !== 1 || toChild?.length !== 1) {
                throw new BadRequestException(`Cannot use the many-to-many relation '${relationPath}' here`);
            }
            const link = `link_${alias}`;
            condition = `${q(alias)}.${q(toChild[0].referencedColumn!.databaseName)} IN (` +
                `SELECT ${q(link)}.${q(toChild[0].databaseName)} FROM ${tableOf(junction)} ${q(link)} ` +
                `WHERE ${q(link)}.${q(toRoot[0].databaseName)} = ${q(this.rootAlias)}.${q(toRoot[0].referencedColumn!.databaseName)})`;
        } else {
            // The FK lives on the child for one-to-many / inverse one-to-one; otherwise
            // it lives on the root (many-to-one / owning one-to-one).
            const fkOnChild = relation.isOneToMany || relation.isOneToOneNotOwner;
            const joinColumns = fkOnChild ? relation.inverseRelation?.joinColumns : relation.joinColumns;
            if (!joinColumns || joinColumns.length === 0) {
                throw new BadRequestException(`Cannot build an aggregate for relation '${relationPath}'`);
            }
            condition = joinColumns
                .map((jc) => {
                    const childCol = fkOnChild ? jc.databaseName : jc.referencedColumn!.databaseName;
                    const rootCol = fkOnChild ? jc.referencedColumn!.databaseName : jc.databaseName;
                    return `${q(alias)}.${q(childCol)} = ${q(this.rootAlias)}.${q(rootCol)}`;
                })
                .join(' AND ');
        }

        // Skip soft-deleted related rows, as a relation join does: an order whose only
        // invoice was deleted has no invoice for $exists, aggregates and sorting.
        const deleteDate = relation.inverseEntityMetadata.deleteDateColumn;
        const live = deleteDate ? ` AND ${q(alias)}.${q(deleteDate.databaseName)} IS NULL` : '';

        return { table: tableOf(relation.inverseEntityMetadata), alias, condition: condition + live };
    }

    /**
     * Compile an {@link AggregateSpec} into a correlated scalar subquery string.
     * `count`/`sum` are wrapped in `COALESCE(…, 0)` (empty set → 0); `avg`/`min`/`max`
     * stay NULL (undefined over an empty set). Returns the SQL plus the alias and a
     * `numeric` flag — true when the raw string result should be coerced to a number
     * (`count`/`sum`/`avg`, and `min`/`max` over a numeric column; `min`/`max` over a
     * date/string column are returned verbatim).
     */
    public compileAggregate(spec: AggregateSpec): { as: string; sql: string; numeric: boolean; alias: string; relationPath: string } {
        if (!spec || typeof spec.as !== 'string' || typeof spec.field !== 'string') {
            throw new BadRequestException('Invalid aggregate spec');
        }
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(spec.as)) {
            throw new BadRequestException(`Invalid aggregate alias: '${spec.as}'`);
        }
        if (this.entityColumns.includes(spec.as)) {
            throw new BadRequestException(`Aggregate alias '${spec.as}' collides with an entity column`);
        }
        if (!this.isAllowedAggregateField(spec.field)) {
            throw new BadRequestException(`Invalid aggregate field: '${spec.field}'`);
        }

        const parts = spec.field.split('.');
        const relationPath = parts.slice(0, -1).join('.');
        const field = this.resolve(spec.field);
        const column = field.column!.databaseName;
        const fn = String(spec.fn).toLowerCase();

        const { table, alias, condition } = this.correlation(relationPath);
        const quote = this.getIdentifierQuote();
        const col = `${quote}${alias}${quote}.${quote}${column}${quote}`;

        let inner: string;
        switch (fn) {
            case 'count': inner = `COUNT(${spec.distinct ? 'DISTINCT ' : ''}${col})`; break;
            case 'sum': inner = `SUM(${col})`; break;
            case 'avg': inner = `AVG(${col})`; break;
            case 'min': inner = `MIN(${col})`; break;
            case 'max': inner = `MAX(${col})`; break;
            default: throw new BadRequestException(`Unsupported aggregate function: '${spec.fn}'`);
        }

        const expr = fn === 'count' || fn === 'sum' ? `COALESCE(${inner}, 0)` : inner;
        // The subquery ends in its correlation WHERE; an optional per-aggregate
        // filter is appended (as ` AND (...)`) by the AggregateQueryBuilder.
        const sql = `SELECT ${expr} FROM ${table} ${quote}${alias}${quote} WHERE ${condition}`;
        return { as: spec.as, sql, numeric: fn !== 'min' && fn !== 'max' ? true : field.valueType === 'number', alias, relationPath };
    }

}
