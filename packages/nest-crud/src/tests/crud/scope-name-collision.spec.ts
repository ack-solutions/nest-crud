import { Column, DataSource, Entity, SelectQueryBuilder } from 'typeorm';

import { BaseEntity } from '../../lib/base-entity';
import { CrudService } from '../../lib/service/crud-service';

/**
 * Applications written before `crudScope()` existed often have their own helper called
 * `scope` on a base service (a tenant filter applied from the read hooks). The package
 * must never call it, replace it, or treat the service as having a `crudScope()`.
 * Found by auditing real applications against 2.7.0-beta.1, where the hook was named
 * `scope` and such an application answered 500 / 403 on every request.
 */
@Entity('snc_unit')
class Unit extends BaseEntity {
    @Column({ nullable: true }) tenantId: string;
    @Column({ nullable: true }) name: string;
}

class AppBaseService<T extends BaseEntity> extends CrudService<T> {
    tenant: string | null = 't1';
    calls = 0;

    /** The application's own helper, with its own signature. */
    protected scope(qb: SelectQueryBuilder<T>): SelectQueryBuilder<T> {
        this.calls++;
        if (this.tenant) qb.andWhere(`${qb.alias}.tenantId = :tenantId`, { tenantId: this.tenant });
        return qb;
    }
    protected async beforeFindMany(qb: SelectQueryBuilder<T>) { return this.scope(qb); }
    protected async beforeFindOne(qb: SelectQueryBuilder<T>) { return this.scope(qb); }
}

describe("an application's own method named scope", () => {
    let ds: DataSource;
    let service: AppBaseService<Unit>;
    let mine: Unit;
    let theirs: Unit;

    beforeAll(async () => {
        ds = await new DataSource({ type: 'sqljs', entities: [Unit], synchronize: true } as any).initialize();
        [mine, theirs] = await ds.getRepository(Unit).save([{ tenantId: 't1', name: 'mine' }, { tenantId: 't2', name: 'theirs' }]);
        service = new AppBaseService(ds.getRepository(Unit));
    });
    afterAll(() => ds.destroy());

    it('keeps working exactly as the application wrote it', async () => {
        expect((await service.findMany({} as any)).items.map((u) => u.name)).toEqual(['mine']);
        expect((await service.findOne(mine.id)).name).toBe('mine');
        await expect(service.findOne(theirs.id)).rejects.toMatchObject({ status: 404 });
        service.tenant = null;
        expect((await service.findMany({} as any)).total).toBe(2);
        service.tenant = 't1';
    });

    it('is never called by the package', async () => {
        service.calls = 0;
        await service.create({ name: 'new', tenantId: 't1' } as any);
        await service.update(mine.id, { name: 'mine2' } as any);
        await service.counts({} as any);
        await service.delete(theirs.id);
        expect(service.calls).toBe(0); // only the application's own read hooks call it
    });

    it('does not make the package treat the service as scoped', async () => {
        // Relations stay open and writes are not wrapped: nothing of the new rule applies.
        expect((CrudService.prototype as any).crudScope).toBe((service as any).crudScope);
    });
});
