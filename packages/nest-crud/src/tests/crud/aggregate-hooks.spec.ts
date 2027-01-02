import { Column, DataSource, Entity, Index, JoinColumn, ManyToOne, OneToMany, type Relation } from 'typeorm';

import { BaseEntity } from '../../lib/base-entity';
import { CrudService } from '../../lib/service/crud-service';

/**
 * A `beforeFindMany` hook may limit which related rows are loaded (by narrowing a join).
 * A list with aggregates loads its entities in a second query: the hook must apply there
 * too, or adding `aggregates` to a request would switch the rule off.
 */
@Entity('ah_unit')
class Unit extends BaseEntity {
    @Column() code: string;
    @OneToMany(() => Person, (p: any) => p.unit) people: any[];
}
@Entity('ah_person')
class Person extends BaseEntity {
    @Column() name: string;
    @Column() secret: boolean;
    @Column({ nullable: true }) unitId: string;
    @ManyToOne(() => Unit, (u) => u.people) @JoinColumn({ name: 'unitId' }) unit: Relation<Unit>;
}

describe('read hooks on a list with aggregates', () => {
    let ds: DataSource;
    let service: CrudService<Unit>;
    beforeAll(async () => {
        ds = await new DataSource({ type: 'sqljs', entities: [Unit, Person], synchronize: true } as any).initialize();
        const [unit] = await ds.getRepository(Unit).save([{ code: 'A' }, { code: 'B' }]);
        await ds.getRepository(Person).save([{ name: 'open', secret: false, unitId: unit.id }, { name: 'hidden', secret: true, unitId: unit.id }]);
        class Units extends CrudService<Unit> {
            protected override async beforeFindMany(qb: any) {
                for (const join of qb.expressionMap.joinAttributes) join.condition = `${join.alias.name}.secret = false`;
                return qb;
            }
        }
        service = new Units(ds.getRepository(Unit));
    });
    afterAll(() => ds.destroy());

    const names = (items: any[]) => items.flatMap((unit) => unit.people.map((p: any) => p.name));
    const aggregates = [{ fn: 'count', field: 'people.id', as: 'n' }];

    it('a narrowed join stays narrowed', async () => {
        expect(names((await service.findMany({ relations: ['people'] } as any)).items)).toEqual(['open']);
        const result = await service.findMany({ relations: ['people'], aggregates, order: { code: 'ASC' } } as any);
        expect(names(result.items)).toEqual(['open']);
        expect(result.total).toBe(2);
        expect(names(await service.findAll({ relations: ['people'], aggregates } as any) as any)).toEqual(['open']);
    });
});

@Entity('ap_team')
class Team extends BaseEntity {
    @Column() teamName: string;
    @Column() sortRank: number;
    @OneToMany(() => Player, (p: any) => p.team) players: any[];
    @Column({ nullable: true }) ownerId: string;
    @ManyToOne(() => Unit) @JoinColumn({ name: 'ownerId' }) owner: Relation<Unit>;
}
@Entity('ap_player')
class Player extends BaseEntity {
    @Column() score: number;
    @Index() @Column({ nullable: true }) teamId: string;
    @ManyToOne(() => Team, (t) => t.players) @JoinColumn({ name: 'teamId' }) team: Relation<Team>;
}

const databases: Array<[string, any]> = [['sql.js', { type: 'sqljs' }]];
if (process.env.TEST_PG_URL) databases.push(['postgres', { type: 'postgres', url: process.env.TEST_PG_URL }]);
if (process.env.TEST_MYSQL_URL) databases.push(['mysql', { type: 'mysql', url: process.env.TEST_MYSQL_URL }]);

describe.each(databases)('pages of a list with aggregates (%s)', (_name, connection) => {
    let ds: DataSource;
    let teams: CrudService<Team>;
    let statements: string[] = [];
    const drop = async () => { for (const table of ['ap_player', 'ap_team', 'ah_person', 'ah_unit']) await ds.query(`DROP TABLE IF EXISTS ${table}`); };

    beforeAll(async () => {
        ds = await new DataSource({
            ...connection, entities: [Team, Player, Unit, Person], logging: ['query'],
            logger: { logQuery: (sql: string) => { statements.push(sql); }, logQueryError() {}, logQuerySlow() {}, logSchemaBuild() {}, logMigration() {}, log() {} },
        }).initialize();
        await drop();
        await ds.synchronize();
        const owner = await ds.getRepository(Unit).save({ code: 'own' });
        // sortRank ties on purpose; team i has i players scoring 1..i.
        const rows = await ds.getRepository(Team).save(Array.from({ length: 9 }, (_, i) => ({ teamName: `t${i}`, sortRank: Math.floor(i / 3), ownerId: owner.id })));
        await ds.getRepository(Player).save(rows.flatMap((team, i) => Array.from({ length: i }, (_, n) => ({ teamId: team.id, score: n + 1 }))));
        teams = new CrudService(ds.getRepository(Team));
    });
    afterAll(async () => { await drop(); await ds.destroy(); });

    const aggregates = [{ fn: 'count', field: 'players.id', as: 'n' }, { fn: 'sum', field: 'players.score', as: 'points', where: { score: { $gt: 1 } } }];
    const expected = (name: string) => { const i = Number(name.slice(1)); return [name, i, i ? (i * (i + 1)) / 2 - 1 : 0]; };
    const pages = async (query: any) => {
        const all: any[] = [];
        for (let skip = 0; skip < 9; skip += 2) {
            const page = await teams.findMany({ ...query, aggregates, take: 2, skip });
            expect(page.total).toBe(9);
            all.push(...page.items);
        }
        return all;
    };

    it.each([
        ['a column', { order: { sortRank: 'DESC' } }],
        ['a to-one relation column', { order: { 'owner.code': 'ASC' } }],
        ['an aggregate', { order: { n: 'DESC' } }],
        ['a column, with joined relations filtered', { order: { teamName: 'ASC' }, relations: ['owner'], where: { 'owner.code': 'own' } }],
    ])('ordered by %s: every row once, with its own values', async (_label, query) => {
        const rows = await pages(query);
        expect(rows.map((row) => row.teamName).sort()).toEqual(Array.from({ length: 9 }, (_, i) => `t${i}`));
        for (const row of rows) expect([row.teamName, row.n, row.points]).toEqual(expected(row.teamName));
        const order = Object.keys(query.order)[0];
        if (order === 'sortRank') expect(rows.map((row) => row.sortRank)).toEqual([2, 2, 2, 1, 1, 1, 0, 0, 0]);
        if (order === 'n') expect(rows.map((row) => row.n)).toEqual([8, 7, 6, 5, 4, 3, 2, 1, 0]);
    });

    it('grouped counts come in the order of their key', async () => {
        const repo = ds.getRepository(Unit);
        await repo.save(['m', 'a', 'z', 'a', 'k', 'z', 'b'].map((code) => ({ code })));
        const result = await new CrudService(repo).counts({ groupByKey: 'code' } as any);
        expect(result.data!.map((row: any) => `${row.code}${row.count}`)).toEqual(['a2', 'b1', 'k1', 'm1', 'own1', 'z2']);
        const byRank = await teams.counts({ groupByKey: ['sortRank'], filter: { relations: ['players'] } } as any);
        expect(byRank.data!.map((row: any) => [Number(row.sortRank), row.count])).toEqual([[0, 3], [1, 3], [2, 3]]);
    });

    it('having still filters, and counts only what it keeps', async () => {
        const page = await teams.findMany({ aggregates, having: { n: { $gte: 6 } }, order: { teamName: 'ASC' }, take: 2 } as any);
        expect(page.total).toBe(3);
        expect(page.items.map((row: any) => row.teamName)).toEqual(['t6', 't7']);
    });

    it('the total does not compute aggregates it does not need', async () => {
        statements = [];
        await teams.findMany({ aggregates, order: { teamName: 'ASC' }, take: 2 } as any);
        expect(statements).toHaveLength(3);
        expect(statements[0]).not.toMatch(/SUM\(/);
    });
});

(process.env.TEST_PG_URL ? describe : describe.skip)('entities in another schema (postgres)', () => {
    @Entity('as_shop', { schema: 'nc_other' })
    class Shop extends BaseEntity { @Column() title: string; @OneToMany(() => Sale, (s: any) => s.shop) sales: any[]; }
    @Entity('as_sale', { schema: 'nc_other' })
    class Sale extends BaseEntity { @Column() amount: number; @Column({ nullable: true }) shopId: string; @ManyToOne(() => Shop, (s) => s.sales) @JoinColumn({ name: 'shopId' }) shop: Relation<Shop>; }

    it('aggregates and $exists find the related table', async () => {
        const ds = await new DataSource({ type: 'postgres', url: process.env.TEST_PG_URL, entities: [Shop, Sale] }).initialize();
        try {
            await ds.query('DROP SCHEMA IF EXISTS nc_other CASCADE');
            await ds.query('CREATE SCHEMA nc_other');
            await ds.synchronize();
            const [shop] = await ds.getRepository(Shop).save([{ title: 'a' }, { title: 'b' }]);
            await ds.getRepository(Sale).save({ amount: 5, shopId: shop.id });
            const shops = new CrudService(ds.getRepository(Shop));
            const page = await shops.findMany({ where: { sales: { $exists: true } }, aggregates: [{ fn: 'sum', field: 'sales.amount', as: 'sold' }] } as any);
            expect(page.items.map((row: any) => [row.title, row.sold])).toEqual([['a', 5]]);
        } finally {
            await ds.query('DROP SCHEMA IF EXISTS nc_other CASCADE');
            await ds.destroy();
        }
    });
});
