import { Column, DataSource, Entity, JoinColumn, ManyToOne, OneToMany } from 'typeorm';

import { BaseEntity } from '../../lib/base-entity';
import { WhereOperatorRegistry } from '../../lib/helper/where-operators';
import { CrudService } from '../../lib/service/crud-service';

/**
 * Pins what every filter operator returns, on every tested database. This is the
 * safety net for changes to the query core: a result that moves here is a behaviour
 * change and must be intended.
 *
 * Runs on sql.js always, and on real databases when a URL is given (it creates and
 * empties its own `om_*` tables there):
 *   TEST_MYSQL_URL=mysql://…   TEST_PG_URL=postgres://…
 */
@Entity('om_owner')
class Owner extends BaseEntity {
    @Column() name: string;
    @OneToMany(() => Thing, (t: any) => t.owner) things: any[];
}

@Entity('om_thing')
class Thing extends BaseEntity {
    @Column() kind: string;
    @Column({ default: 0 }) qty: number;
    @Column({ default: true }) active: boolean;
    @Column({ nullable: true }) note: string;
    @Column({ nullable: true }) ownerId: string;
    @ManyToOne(() => Owner, (o) => o.things) @JoinColumn({ name: 'ownerId' }) owner: Owner;
}

const targets: Array<[string, Record<string, any>]> = [['sqljs', { type: 'sqljs' }]];
if (process.env.TEST_MYSQL_URL) targets.push(['mysql', { type: 'mysql', url: process.env.TEST_MYSQL_URL }]);
if (process.env.TEST_PG_URL) targets.push(['postgres', { type: 'postgres', url: process.env.TEST_PG_URL }]);

describe.each(targets)('operators (%s)', (database, connection) => {
    let ds: DataSource;
    let things: CrudService<Thing>;
    let owners: CrudService<Owner>;

    // LIKE without "i" follows the database: case-sensitive on PostgreSQL only.
    const exactCase = database === 'postgres';
    const ALL = ['Apple', 'Banana', 'apricot'];

    // field, operator, value, expected kinds (sorted)
    const table: Array<[string, string, any, string[]]> = [
        ['kind', '$eq', 'Apple', ['Apple']],
        ['kind', '$ne', 'Apple', ['Banana', 'apricot']],
        ['kind', '$ieq', 'APPLE', ['Apple']],
        ['qty', '$gt', 1, ['Banana', 'apricot']],
        ['qty', '$gte', 1, ALL],
        ['qty', '$lt', 1, []],
        ['qty', '$lte', 1, ['Apple']],
        ['kind', '$like', 'ap%', exactCase ? ['apricot'] : ['Apple', 'apricot']],
        ['kind', '$notLike', 'ap%', exactCase ? ['Apple', 'Banana'] : ['Banana']],
        ['kind', '$iLike', 'AP%', ['Apple', 'apricot']],
        ['kind', '$notIlike', 'AP%', ['Banana']],
        ['kind', '$startsWith', 'ap', exactCase ? ['apricot'] : ['Apple', 'apricot']],
        ['kind', '$endsWith', 'E', exactCase ? [] : ['Apple']],
        ['kind', '$iStartsWith', 'AP', ['Apple', 'apricot']],
        ['kind', '$iEndsWith', 'A', ['Banana']],
        ['kind', '$in', ['Apple', 'x'], ['Apple']],
        ['kind', '$notIn', ['Apple', 'x'], ['Banana', 'apricot']],
        ['kind', '$inL', ['apple'], ['Apple']],
        ['kind', '$notinL', ['apple'], ['Banana', 'apricot']],
        ['note', '$isNull', true, ['Banana', 'apricot']],
        ['note', '$isNotNull', true, ['Apple']],
        ['qty', '$between', [1, 2], ['Apple', 'apricot']],
        ['qty', '$notBetween', [1, 2], ['Banana']],
        ['active', '$isTrue', true, ['Apple', 'Banana']],
        ['active', '$isFalse', true, ['apricot']],
    ];
    // Operators whose result is not a plain list on every database, tested separately.
    const elsewhere = ['$contArr', '$intersectsArr'];

    const kinds = async (where: any) =>
        (await things.findMany({ where: JSON.stringify(where) } as any)).items.map((t) => t.kind).sort();
    const status = (p: Promise<any>) => p.then(() => 200, (e) => e.status ?? 500);

    beforeAll(async () => {
        ds = await new DataSource({ ...connection, entities: [Owner, Thing], synchronize: true } as any).initialize();
        // Only this file's tables: other database specs run at the same time.
        await ds.getRepository(Thing).createQueryBuilder().delete().execute();
        await ds.getRepository(Owner).createQueryBuilder().delete().execute();
        const ann = await ds.getRepository(Owner).save({ name: 'Ann' });
        await ds.getRepository(Owner).save({ name: 'Bob' });
        await ds.getRepository(Thing).save([
            { kind: 'Apple', qty: 1, note: 'x', ownerId: ann.id },
            { kind: 'apricot', qty: 2, active: false, ownerId: ann.id },
            { kind: 'Banana', qty: 3 },
        ] as any);
        things = new CrudService(ds.getRepository(Thing));
        owners = new CrudService(ds.getRepository(Owner));
    });
    afterAll(() => ds.destroy());

    it('every built-in operator is pinned by this file', () => {
        const pinned = new Set([...table.map((row) => row[1]), ...elsewhere]);
        expect(WhereOperatorRegistry.operators().filter((op) => !pinned.has(op))).toEqual([]);
    });

    it.each(table)('%s %s %j', async (field, operator, value, expected) => {
        expect(await kinds({ [field]: { [operator]: value } })).toEqual(expected);
    });

    it('empty lists: $in matches nothing, $notIn matches everything', async () => {
        expect(await kinds({ kind: { $in: [] } })).toEqual([]);
        expect(await kinds({ kind: { $notIn: [] } })).toEqual(ALL);
        expect(await kinds({ kind: { $inL: [] } })).toEqual([]);
        expect(await kinds({ kind: { $notinL: [] } })).toEqual(ALL);
    });

    it('several operators on one field, and nested $and / $or', async () => {
        expect(await kinds({ qty: { $gte: 2, $lt: 3 } })).toEqual(['apricot']);
        expect(await kinds({ $or: [{ kind: 'Apple' }, { $and: [{ active: false }, { qty: { $gte: 2 } }] }] })).toEqual(['Apple', 'apricot']);
        expect(await kinds([{ active: true }, { $or: [{ qty: 1 }, { qty: 3 }] }])).toEqual(['Apple', 'Banana']);
    });

    it('$exists / $notExists on a relation', async () => {
        const names = async (where: any) => (await owners.findMany({ where: JSON.stringify(where) } as any)).items.map((o) => o.name).sort();
        expect(await names({ things: { $exists: true } })).toEqual(['Ann']);
        expect(await names({ things: { $notExists: true } })).toEqual(['Bob']);
        expect(await names({ things: { $exists: false } })).toEqual(['Bob']);
    });

    it('wrong use of an operator is a 400', async () => {
        expect(await status(kinds({ kind: { $nope: 1 } }))).toBe(400);
        expect(await status(kinds({ kind: { $in: 'Apple' } }))).toBe(400);
        expect(await status(kinds({ qty: { $between: [1] } }))).toBe(400);
        expect(await status(kinds({ kind: { $exists: true } }))).toBe(400);
        if (database !== 'postgres') {
            expect(await status(kinds({ kind: { $contArr: ['a'] } }))).toBe(400);
            expect(await status(kinds({ kind: { $intersectsArr: ['a'] } }))).toBe(400);
        }
    });
});
