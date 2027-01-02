import { BeforeInsert, BeforeUpdate, Column, DataSource, Entity, JoinColumn, ManyToOne, type Relation } from 'typeorm';

import { BaseEntity } from '../../lib/base-entity';
import { CrudService } from '../../lib/service/crud-service';

/**
 * A scope such as `{ orgId: 1 }` is written onto every saved row, but the column is not
 * the only way to set it: TypeORM prefers a loaded relation object over its foreign-key
 * column, and an entity listener runs after the service. Neither may move a row out.
 */
@Entity('pw_org')
class Org extends BaseEntity {
    @Column() name: string;
}
@Entity('pw_doc')
class Doc extends BaseEntity {
    @Column() title: string;
    @Column({ nullable: true }) orgId: string;
    @ManyToOne(() => Org) @JoinColumn({ name: 'orgId' }) org: Relation<Org>;

    @BeforeInsert() @BeforeUpdate()
    listener() { if (this.title?.startsWith('move:')) this.orgId = this.title.slice(5); }
}

describe('a pinned scope and the other ways to set its column', () => {
    let ds: DataSource;
    let mine: string;
    let theirs: string;
    let service: CrudService<Doc>;

    beforeEach(async () => {
        ds = await new DataSource({ type: 'sqljs', entities: [Org, Doc], synchronize: true } as any).initialize();
        const orgs = await ds.getRepository(Org).save([{ name: 'mine' }, { name: 'theirs' }]);
        mine = orgs[0].id as string;
        theirs = orgs[1].id as string;
        class Scoped extends CrudService<Doc> { protected crudScope(): any { return { orgId: mine }; } }
        service = new Scoped(ds.getRepository(Doc));
    });
    afterEach(() => ds.destroy());

    const outside = () => ds.getRepository(Doc).countBy({ orgId: theirs });
    const attempt = (run: () => Promise<unknown>) => run().catch((error) => error);

    for (const [name, body] of [
        ['a relation object', () => ({ title: 'x', org: { id: theirs } })],
        ['an entity listener', () => ({ title: `move:${theirs}` })],
    ] as Array<[string, () => any]>) {
        it(`create / createMany: ${name} cannot place a row outside`, async () => {
            await attempt(() => service.create(body()));
            await attempt(() => service.createMany({ bulk: [body()] }));
            expect(await outside()).toBe(0);
        });

        it(`update / updateMany: ${name} cannot move a row outside`, async () => {
            const row = await service.create({ title: 'a' } as any);
            await attempt(() => service.update(row.id, body()));
            await attempt(() => service.updateMany({ bulk: [{ id: row.id, ...body() }] }));
            expect(await outside()).toBe(0);
        });
    }

    it('the relation object of the own organisation is accepted', async () => {
        const row = await service.create({ title: 'a', org: { id: mine } } as any);
        expect(row.orgId).toBe(mine);
        expect((await service.update(row.id, { title: 'b', org: { id: mine } } as any)).title).toBe('b');
    });
});
