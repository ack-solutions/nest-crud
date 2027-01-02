import { Column, DataSource, Entity, OneToMany, ManyToOne, JoinColumn, type Relation } from 'typeorm';

import { BaseEntity } from '../../lib/base-entity';
import { CrudScope } from '../../lib/interface/crud';
import { CrudService } from '../../lib/service/crud-service';

/**
 * How many SQL statements an operation costs. A regression here is a performance
 * regression for every application, so the numbers are pinned.
 */
@Entity('qn_doc')
class Doc extends BaseEntity {
    @Column() title: string;
    @Column() orgId: number;
    @OneToMany(() => Line, (l: any) => l.doc) lines: any[];
}
@Entity('qn_line')
class Line extends BaseEntity {
    @Column() text: string;
    @Column({ nullable: true }) docId: string;
    @ManyToOne(() => Doc, (d) => d.lines) @JoinColumn({ name: 'docId' }) doc: Relation<Doc>;
}

class Plain extends CrudService<Doc> {}
class Pinned extends CrudService<Doc> { protected crudScope(): any { return { orgId: 1 }; } }
class Ranged extends CrudService<Doc> { protected crudScope(): any { return { orgId: { $in: [1, 2] } }; } }
class Open extends CrudService<Doc> { protected crudScope(): any { return CrudScope.all; } }

describe('statements per operation', () => {
    let ds: DataSource;
    let statements: string[] = [];
    const count = async (run: () => Promise<unknown>) => {
        statements = [];
        await run();
        // Transaction control is not a query against the data.
        return statements.filter((sql) => !/^(BEGIN|COMMIT|ROLLBACK|START TRANSACTION|SAVEPOINT|RELEASE)/i.test(sql)).length;
    };

    beforeAll(async () => {
        ds = await new DataSource({
            type: 'sqljs', entities: [Doc, Line], synchronize: true, logging: ['query'],
            logger: { logQuery: (sql: string) => { statements.push(sql); }, logQueryError() {}, logQuerySlow() {}, logSchemaBuild() {}, logMigration() {}, log() {} } as any,
        } as any).initialize();
        const docs = await ds.getRepository(Doc).save([{ title: 'a', orgId: 1 }, { title: 'b', orgId: 1 }, { title: 'c', orgId: 2 }]);
        await ds.getRepository(Line).save([{ text: 'x', docId: docs[0].id }, { text: 'y', docId: docs[0].id }]);
    });
    afterAll(() => ds.destroy());

    const services = () => {
        const repo = ds.getRepository(Doc);
        return { plain: new Plain(repo), pinned: new Pinned(repo), ranged: new Ranged(repo), open: new Open(repo) };
    };
    const first = async () => (await ds.getRepository(Doc).findOneByOrFail({ title: 'a' })).id;

    it('reads cost the same with and without a scope', async () => {
        const { plain, pinned, ranged } = services();
        const id = await first();
        const cost = async (svc: CrudService<Doc>) => [
            await count(() => svc.findMany({} as any)),
            await count(() => svc.findMany({ take: '1', skip: '1' } as any)),
            await count(() => svc.findOne(id)),
            await count(() => svc.counts({} as any)),
            await count(() => svc.counts({ groupByKey: 'orgId' } as any)),
        ];
        const base = await cost(plain);
        expect(base[2]).toBe(1);
        expect(base[3]).toBe(1);
        expect(await cost(pinned)).toEqual(base);
        expect(await cost(ranged)).toEqual(base);
    });

    it('counts use DISTINCT only when a relation is joined', async () => {
        const { plain } = services();
        await count(() => plain.counts({} as any));
        expect(statements.join(' ')).not.toMatch(/COUNT\(DISTINCT/i);
        await count(() => plain.counts({ filter: { relations: ['lines'] } } as any));
        expect(statements.join(' ')).toMatch(/COUNT\(DISTINCT/i);
        expect((await plain.counts({ filter: { relations: ['lines'] } } as any)).total).toBe(3);
    });

    it('a scope adds no statement to a write', async () => {
        const { plain, pinned, ranged, open } = services();
        const id = await first();
        const cost = async (svc: CrudService<Doc>) => [
            await count(() => svc.create({ title: 'n', orgId: 1 } as any)),
            await count(() => svc.createMany({ bulk: [{ title: 'n', orgId: 1 }, { title: 'm', orgId: 1 }] } as any)),
            await count(() => svc.update(id, { title: 'a' } as any)),
            await count(() => svc.updateMany({ bulk: [{ id, title: 'a' }] } as any)),
        ];
        const base = await cost(plain);
        for (const svc of [open, pinned, ranged]) {
            expect(await cost(svc)).toEqual(base);
        }
    });

    it('a scoped bulk delete needs no query to find the ids first', async () => {
        const { plain, pinned } = services();
        const rows = await ds.getRepository(Doc).save([{ title: 'd1', orgId: 1 }, { title: 'd2', orgId: 1 }, { title: 'd3', orgId: 1 }, { title: 'd4', orgId: 1 }]);
        const a = await count(() => plain.deleteMany({ ids: [rows[0].id, rows[1].id] } as any, true));
        const b = await count(() => pinned.deleteMany({ ids: [rows[2].id, rows[3].id] } as any, true));
        expect(b).toBe(a);
    });

    it('the scope subquery of a write is limited to the ids being written', async () => {
        // MySQL builds that subquery first: without the ids it reads every row of the scope.
        const { ranged } = services();
        const rows = await ds.getRepository(Doc).save([{ title: 'e1', orgId: 1 }, { title: 'e2', orgId: 1 }, { title: 'e3', orgId: 3 }]);
        await count(() => ranged.delete(rows[0].id));
        const scoped = statements.filter((sql) => /in_scope/.test(sql));
        expect(scoped.length).toBeGreaterThan(0);
        for (const sql of scoped) expect(sql).toMatch(/SELECT "scoped_id" FROM \(.*"id" IN \(.*\) "in_scope"/);
        await ranged.deleteMany({ ids: [rows[1].id, rows[2].id] } as any);
        expect((await ds.getRepository(Doc).findBy({ title: 'e2' })).length).toBe(0);
        expect((await ds.getRepository(Doc).findBy({ title: 'e3' })).length).toBe(1);
    });
});
