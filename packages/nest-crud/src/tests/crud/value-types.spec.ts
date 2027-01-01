import { Column, DataSource, Entity, JoinColumn, ManyToOne, OneToMany } from 'typeorm';

import { BaseEntity } from '../../lib/base-entity';
import { CrudService } from '../../lib/service/crud-service';

/**
 * A filter value is converted by the type of the column it is compared with, not by
 * how it looks. Runs on sql.js always, and on real databases when a URL is given (it
 * creates and empties its own `vt_*` tables there).
 */
@Entity('vt_shop')
class Shop extends BaseEntity {
    @Column() name: string;
    @OneToMany(() => Product, (p: any) => p.shop) products: any[];
}

@Entity('vt_product')
class Product extends BaseEntity {
    @Column() code: string;
    @Column({ type: 'int', nullable: true }) qty: number;
    @Column({ type: 'decimal', precision: 12, scale: 2, default: 0 }) price: number;
    @Column({ type: 'bigint', nullable: true }) serial: string;
    @Column({ default: true }) active: boolean;
    @Column({ nullable: true }) releasedAt: Date;
    @Column({ type: 'simple-json', nullable: true }) meta: any;
    @Column({ type: 'uuid', nullable: true }) shopId: string;
    @ManyToOne(() => Shop, (s) => s.products) @JoinColumn({ name: 'shopId' }) shop: Shop;
}

const targets: Array<[string, Record<string, any>]> = [['sqljs', { type: 'sqljs' }]];
if (process.env.TEST_MYSQL_URL) targets.push(['mysql', { type: 'mysql', url: process.env.TEST_MYSQL_URL }]);
if (process.env.TEST_PG_URL) targets.push(['postgres', { type: 'postgres', url: process.env.TEST_PG_URL }]);

describe.each(targets)('filter values by column type (%s)', (database, connection) => {
    let ds: DataSource;
    let products: CrudService<Product>;
    let shops: CrudService<Shop>;
    let shopId: string;

    /** `where` as an object: what a bracket-style query string becomes (every value is text). */
    const codes = async (where: any) => (await products.findMany({ where } as any)).items.map((p) => p.code).sort();
    /** `where` as a JSON string: what the client builders send (values keep their JSON type). */
    const json = (where: any) => codes(JSON.stringify(where));
    const status = (p: Promise<any>) => p.then(() => 200, (e) => e.status ?? 500);
    const message = (p: Promise<any>) => p.then(() => 'ok', (e) => String(e.message));

    beforeAll(async () => {
        ds = await new DataSource({ ...connection, entities: [Shop, Product], synchronize: true } as any).initialize();
        await ds.getRepository(Product).createQueryBuilder().delete().execute();
        await ds.getRepository(Shop).createQueryBuilder().delete().execute();
        shopId = (await ds.getRepository(Shop).save({ name: 'Main' })).id;
        await ds.getRepository(Product).save([
            { code: '12', qty: 1, price: 9.5, serial: '9007199254740993', active: true, releasedAt: new Date('2026-01-10T00:00:00Z'), shopId },
            { code: '012', qty: 2, price: 20, serial: '5', active: false, releasedAt: new Date('2026-03-10T00:00:00Z'), shopId },
            { code: 'true', qty: 3, price: 30.25, active: true },
            { code: 'null', qty: null as any, price: 0, active: false },
        ] as any);
        products = new CrudService(ds.getRepository(Product));
        shops = new CrudService(ds.getRepository(Shop));
    });
    afterAll(() => ds.destroy());

    describe('a text column keeps text', () => {
        it('digits stay text, so 12 is not 012', async () => {
            expect(await json({ code: '12' })).toEqual(['12']);
            expect(await json({ code: 12 })).toEqual(['12']);
            expect(await codes({ code: '12' })).toEqual(['12']);
            expect(await json({ code: { $in: ['12', 12] } })).toEqual(['12']);
        });

        it('the words true and null are ordinary text', async () => {
            expect(await json({ code: 'true' })).toEqual(['true']);
            expect(await json({ code: 'null' })).toEqual(['null']);
            expect(await codes({ code: 'null' })).toEqual(['null']);
        });

        it('a structure is refused', async () => {
            expect(await status(json({ code: { $eq: { a: 1 } } }))).toBe(400);
        });
    });

    describe('a number column', () => {
        it('takes numbers and numeric text', async () => {
            expect(await json({ qty: 2 })).toEqual(['012']);
            expect(await json({ qty: '2' })).toEqual(['012']);
            expect(await codes({ qty: { $gte: '2' } })).toEqual(['012', 'true']);
            expect(await codes({ qty: { $between: ['1', '2'] } })).toEqual(['012', '12']);
            expect(await codes({ qty: { $in: ['1', '3'] } })).toEqual(['12', 'true']);
            expect(await json({ price: '9.50' })).toEqual(['12']);
            expect(await json({ price: { $gt: 20 } })).toEqual(['true']);
        });

        it('keeps every digit of a value too large for a JavaScript number', async () => {
            expect(await json({ serial: '9007199254740993' })).toEqual(['12']);
            expect(await json({ serial: '9007199254740992' })).toEqual([]);
        });

        it('refuses text that is not a number', async () => {
            expect(await status(json({ qty: 'abc' }))).toBe(400);
            expect(await status(json({ qty: { $in: [1, 'x'] } }))).toBe(400);
            expect(await message(json({ qty: 'abc' }))).toBe("Invalid value for 'qty': expected a number");
        });
    });

    describe('a boolean column', () => {
        it('takes true / false in any of the usual spellings', async () => {
            for (const value of [false, 'false', 'FALSE', 0, '0']) {
                expect(await json({ active: value })).toEqual(['012', 'null']);
            }
            expect(await codes({ active: 'true' })).toEqual(['12', 'true']);
        });

        it('refuses anything else', async () => {
            expect(await status(json({ active: 'maybe' }))).toBe(400);
        });
    });

    describe('a date column', () => {
        it('takes an ISO date', async () => {
            expect(await json({ releasedAt: { $gte: '2026-02-01T00:00:00.000Z' } })).toEqual(['012']);
            expect(await json({ releasedAt: { $between: ['2026-01-01T00:00:00.000Z', '2026-12-31T00:00:00.000Z'] } })).toEqual(['012', '12']);
        });

        it('refuses text that is not a date', async () => {
            expect(await status(json({ releasedAt: { $gte: 'soon' } }))).toBe(400);
        });
    });

    describe('null', () => {
        it('null means empty for every type', async () => {
            expect(await json({ qty: null })).toEqual(['null']);
            expect(await json({ releasedAt: null })).toEqual(['null', 'true']);
            expect(await json({ shopId: { $ne: null } })).toEqual(['012', '12']);
        });

        it('the text "null" means empty where the column cannot hold that text', async () => {
            expect(await codes({ qty: 'null' })).toEqual(['null']);
            expect(await codes({ shopId: 'null' })).toEqual(['null', 'true']);
        });
    });

    describe('a uuid column', () => {
        it('matches a uuid', async () => {
            expect(await json({ shopId })).toEqual(['012', '12']);
            expect(await json({ shopId: { $in: [shopId] } })).toEqual(['012', '12']);
        });

        it('text that is not a uuid: a 400 where the database has a uuid type, no match elsewhere', async () => {
            expect(await status(json({ shopId: 'abc' }))).toBe(database === 'postgres' ? 400 : 200);
        });
    });

    it('flag operators read "false" as false', async () => {
        expect(await codes({ qty: { $isNull: 'false' } })).toEqual(['012', '12', 'true']);
        expect(await codes({ qty: { $isNull: 'true' } })).toEqual(['null']);
        expect(await codes({ active: { $isTrue: 'false' } })).toEqual(['012', 'null']);
    });

    it('patterns are text on any column', async () => {
        expect(await json({ code: { $startsWith: '01' } })).toEqual(['012']);
        expect(await json({ qty: { $like: '3%' } })).toEqual(['true']);
    });

    it('a column reached through a relation follows the same rules', async () => {
        expect((await products.findMany({ relations: '["shop"]', where: JSON.stringify({ 'shop.name': 'Main' }) } as any)).total).toBe(2);
        expect(await status(products.findMany({ relations: '["shop"]', where: JSON.stringify({ 'shop.createdAt': { $gte: 'soon' } }) } as any))).toBe(400);
    });

    it('having and a per-aggregate filter', async () => {
        const list = await shops.findMany({
            aggregates: [{ fn: 'count', field: 'products.id', as: 'n', where: { qty: { $gte: '2' } } }],
            having: { n: { $gte: '1' } },
        } as any);
        expect(list.items.map((s: any) => [s.name, s.n])).toEqual([['Main', 1]]);
        expect(await status(shops.findMany({ aggregates: '[{"fn":"count","field":"products.id","as":"n"}]', having: '{"n":{"$gte":"many"}}' } as any))).toBe(400);
    });

    it('a json column is passed through untouched', async () => {
        expect(await status(json({ meta: { $isNull: true } }))).toBe(200);
    });
});
