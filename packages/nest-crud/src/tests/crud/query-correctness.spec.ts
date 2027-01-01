import { Column, DataSource, Entity, JoinColumn, ManyToOne, OneToMany } from 'typeorm';

import { BaseEntity } from '../../lib/base-entity';
import { CrudHidden } from '../../lib/decorator/crud-hidden.decorator';
import { CrudService } from '../../lib/service/crud-service';
import { RequestQueryParser } from '../../lib/helper/request-query-parser';

// Database column names differ from the property names, as they do with
// `@Column({ name })` or a snake_case naming strategy.
@Entity('qc_owner')
class Owner extends BaseEntity {
    @Column({ name: 'full_name' }) fullName: string;
    @OneToMany(() => Item, (i: any) => i.owner) items: any[];
}

@Entity('qc_part')
class Part extends BaseEntity {
    @Column({ name: 'unit_weight', default: 0 }) weight: number;
    @Column({ name: 'item_id', nullable: true }) itemId: string;
    @ManyToOne(() => Item, (i) => i.parts) @JoinColumn({ name: 'item_id' }) item: any;
}

@Entity('qc_item')
class Item extends BaseEntity {
    @Column({ name: 'item_code' }) code: string;
    @Column({ nullable: true }) note: string;
    @Column({ default: 0 }) qty: number;
    @Column({ name: 'is_active', default: true }) isActive: boolean;
    @CrudHidden() @Column({ name: 'secret_key', nullable: true }) secret: string;
    @Column({ name: 'owner_id', nullable: true }) ownerId: string;
    @ManyToOne(() => Owner, (o) => o.items) @JoinColumn({ name: 'owner_id' }) owner: Owner;
    @OneToMany(() => Part, (p) => p.item) parts: Part[];
}

/**
 * Runs on sql.js always, and on real databases when a URL is given (it creates and
 * empties its own `qc_*` tables there):
 *   TEST_MYSQL_URL=mysql://root:pw@localhost:3306/db   (needs the `mysql2` driver)
 *   TEST_PG_URL=postgres://postgres:pw@localhost:5432/db
 */
const targets: Array<[string, Record<string, any>]> = [['sqljs', { type: 'sqljs' }]];
if (process.env.TEST_MYSQL_URL) targets.push(['mysql', { type: 'mysql', url: process.env.TEST_MYSQL_URL }]);
if (process.env.TEST_PG_URL) targets.push(['postgres', { type: 'postgres', url: process.env.TEST_PG_URL }]);

describe.each(targets)('query correctness (%s)', (_name, connection) => {
    let ds: DataSource;
    let svc: CrudService<Item>;
    let ann: Owner;

    const codes = async (query: Record<string, any>) =>
        (await svc.findMany(Object.fromEntries(Object.entries(query).map(([k, v]) =>
            [k, typeof v === 'string' ? v : JSON.stringify(v)])) as any)).items.map((i) => i.code).sort();
    const status = (p: Promise<any>) => p.then(() => 200, (e) => e.status ?? 500);

    beforeAll(async () => {
        ds = await new DataSource({ ...connection, entities: [Owner, Part, Item], synchronize: true } as any).initialize();
        // Only this file's tables: other database specs run at the same time.
        for (const entity of [Part, Item, Owner]) {
            await ds.getRepository(entity).createQueryBuilder().delete().execute();
        }
        ann = await ds.getRepository(Owner).save({ fullName: 'Ann' });
        const items: Item[] = await ds.getRepository(Item).save([
            { code: '007', qty: 1, note: 'a', ownerId: ann.id, secret: 's1' },
            { code: '7', qty: 2, note: null as any, ownerId: ann.id, secret: 's2' },
            { code: '0123456789', qty: 3, note: 'c', isActive: false },
        ] as any);
        await ds.getRepository(Part).save([
            { itemId: items[0].id, weight: 5 }, { itemId: items[0].id, weight: 7 },
        ]);
        svc = new CrudService(ds.getRepository(Item));
    });
    afterAll(() => ds.destroy());

    describe('columns whose database name differs from the property name', () => {
        it('filter, operators and $or', async () => {
            expect(await codes({ where: { code: '7' } })).toEqual(['7']);
            expect(await codes({ where: { code: { $iLike: '0%' } } })).toEqual(['007', '0123456789']);
            expect(await codes({ where: { isActive: { $isFalse: true } } })).toEqual(['0123456789']);
            expect(await codes({ where: { $or: [{ code: '7' }, { isActive: false }] } })).toEqual(['0123456789', '7']);
        });

        it('filter on a joined relation column, and a relation-scoped where', async () => {
            expect(await codes({ relations: ['owner'], where: { 'owner.fullName': 'Ann' } })).toEqual(['007', '7']);
            expect(await codes({ relations: [{ owner: { where: { fullName: 'Ann' }, joinType: 'inner' } }] })).toEqual(['007', '7']);
        });

        it('counts: grouped, summed and filtered', async () => {
            const grouped = await svc.counts({ groupByKey: 'isActive', sum: 'qty' } as any);
            expect(grouped.total).toBe(3);
            expect(grouped.data!.map((r) => [Boolean(r.isActive), r.count, r.qty]).sort()).toEqual([[false, 1, 3], [true, 2, 3]]);
            expect((await svc.counts({ filter: JSON.stringify({ where: { code: '007' } }) } as any)).total).toBe(1);
        });

        it('aggregates: aggregated column, per-aggregate where, order by a root column', async () => {
            const res = await svc.findMany({
                aggregates: JSON.stringify([{ fn: 'sum', field: 'parts.weight', as: 'w', where: { weight: { $gt: 5 } } }]),
                order: JSON.stringify({ code: 'ASC' }),
            } as any);
            expect(res.items.map((i: any) => [i.code, i.w])).toEqual([['007', 7], ['0123456789', 0], ['7', 0]]);
        });
    });

    describe('values', () => {
        it('numeric strings keep leading zeros and long digits', async () => {
            expect(await codes({ where: { code: '007' } })).toEqual(['007']);
            expect(await codes({ where: { code: { $in: ['007'] } } })).toEqual(['007']);
            expect(await codes({ where: { code: { $startsWith: '01' } } })).toEqual(['0123456789']);
            // The parser leaves filter values as they arrive; they are converted by column type.
            const parsed = RequestQueryParser.parse({ where: '{"a":"12","c":"007","d":"12345678901234567890","t":"true","n":"null"}' });
            expect(parsed.where).toEqual({ a: '12', c: '007', d: '12345678901234567890', t: 'true', n: 'null' });
        });

        it('a text column is compared as text (MySQL would match 007 for 7)', async () => {
            expect(await codes({ where: { code: '7' } })).toEqual(['7']);
            expect(await codes({ where: { code: 7 } })).toEqual(['7']);
            expect(await codes({ where: { code: { $in: [7] } } })).toEqual(['7']);
            expect(await codes({ where: { qty: '2' } })).toEqual(['7']);
            expect(await codes({ relations: ['owner'], where: { 'owner.fullName': 7 } })).toEqual([]);
        });

        it('null means IS NULL / IS NOT NULL', async () => {
            expect(await codes({ where: { note: null } })).toEqual(['7']);
            expect(await codes({ where: { note: { $eq: null } } })).toEqual(['7']);
            expect(await codes({ where: { note: { $ne: null } } })).toEqual(['007', '0123456789']);
        });

        it('an array means IN / NOT IN', async () => {
            expect(await codes({ where: { code: ['7', '007'] } })).toEqual(['007', '7']);
            expect(await codes({ where: { code: { $ne: ['7', '007'] } } })).toEqual(['0123456789']);
        });

        it('false on a flag operator asks for the opposite', async () => {
            expect(await codes({ where: { note: { $isNull: true } } })).toEqual(['7']);
            expect(await codes({ where: { note: { $isNull: false } } })).toEqual(['007', '0123456789']);
            expect(await codes({ where: { note: { $isNotNull: false } } })).toEqual(['7']);
            expect(await codes({ where: { isActive: { $isTrue: false } } })).toEqual(['0123456789']);
        });

        it('a negative skip is treated as 0', async () => {
            expect(RequestQueryParser.parse({ skip: '-5' }).skip).toBe(0);
        });
    });

    describe('counts', () => {
        it('a joined to-many relation does not count a row twice', async () => {
            const res = await svc.counts({ filter: JSON.stringify({ relations: ['parts'] }) } as any);
            expect(res.total).toBe(3);
        });

        it('a hidden column cannot be a group key', async () => {
            expect(await status(svc.counts({ groupByKey: 'secret' } as any))).toBe(400);
        });
    });

    describe('mistakes in the request are a 400', () => {
        it.each([
            ['filter on a relation that is not loaded', { where: '{"owner.fullName":"Ann"}' }],
            ['unknown select field', { select: '["nope"]' }],
            ['select that is not an array', { select: '"code"' }],
            ['order that is not an object', { order: '["code"]' }],
            ['order direction that is not ASC or DESC', { order: '{"code":"sideways"}' }],
        ])('%s', async (_label, query) => {
            expect(await status(svc.findMany(query as any))).toBe(400);
        });

        it('names the relation to add', async () => {
            await expect(svc.findMany({ where: '{"owner.fullName":"Ann"}' } as any))
                .rejects.toThrow("add 'owner' to relations");
        });

        it('lower-case directions and hidden select fields still work', async () => {
            expect(await status(svc.findMany({ order: '{"code":"desc"}', select: '["code","secret"]' } as any))).toBe(200);
        });
    });
});

// A sorted list ends with the primary key, so rows that tie keep one order across pages.
describe('stable order for sorted lists', () => {
    @Entity('so_row')
    class Row extends BaseEntity { @Column() grp: string; }

    let ds: DataSource;
    let svc: CrudService<Row>;
    beforeAll(async () => {
        ds = await new DataSource({ type: 'sqljs', entities: [Row], synchronize: true } as any).initialize();
        await ds.getRepository(Row).save(Array.from({ length: 12 }, () => ({ grp: 'same' })) as any);
        svc = new CrudService(ds.getRepository(Row));
    });
    afterAll(() => ds.destroy());

    it('pages of rows that all tie on the sort key cover every row once', async () => {
        const seen: string[] = [];
        for (let skip = 0; skip < 12; skip += 5) {
            const page = await svc.findMany({ order: '{"grp":"ASC"}', take: '5', skip: String(skip) } as any);
            seen.push(...page.items.map((r) => r.id));
        }
        expect(new Set(seen).size).toBe(12);
        expect(seen).toEqual([...seen].sort());
    });

    it('a list with no order is left as it is', async () => {
        const qb = (svc as any).createFindQueryBuilder();
        const builder = qb.build({});
        qb.finalize(builder);
        expect(builder.expressionMap.orderBys).toEqual({});
    });
});
