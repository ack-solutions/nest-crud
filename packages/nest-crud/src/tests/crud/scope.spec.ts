import { Controller, Get, INestApplication, Injectable, NestMiddleware, MiddlewareConsumer, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Column, DataSource, Entity, JoinColumn, ManyToOne, OneToMany, Repository, SelectQueryBuilder, type Relation } from 'typeorm';
import request from 'supertest';

import { BaseEntity, BaseEntityWithOrder } from '../../lib/base-entity';
import { Crud } from '../../lib/decorator/crud.decorator';
import { CrudHidden } from '../../lib/decorator/crud-hidden.decorator';
import { CrudContext } from '../../lib/helper/crud-context';
import { CrudActionsEnum, CrudScope, CrudScopeContext } from '../../lib/interface/crud';
import { CrudService } from '../../lib/service/crud-service';

/**
 * `CrudService.crudScope()`: one developer-written rule for every read and write. Runs on
 * sql.js always, and on real databases when a URL is given (own `sc_*` tables).
 */
@Entity('sc_project')
class Project extends BaseEntityWithOrder {
    @Column() name: string;
    @CrudHidden() @Column() orgId: number;       // hidden from clients, usable by the scope
    @Column({ nullable: true }) ownerId: number;
    @OneToMany(() => Task, (t: any) => t.project) tasks: any[];
}

@Entity('sc_task')
class Task extends BaseEntity {
    @Column() title: string;
    @Column({ nullable: true }) projectId: string;
    @ManyToOne(() => Project, (p) => p.tasks) @JoinColumn({ name: 'projectId' }) project: Relation<Project>;
}

type User = { id: number; orgIds: number[]; admin?: boolean };
const userOf = (req: any): User | undefined => req?.user;

@Injectable()
class ProjectService extends CrudService<Project> {
    /** Set by a test to return something unusable from crudScope(). */
    broken: { value: any } | null = null;
    hook: ((qb: SelectQueryBuilder<Project>) => SelectQueryBuilder<Project>) | null = null;

    constructor(@InjectRepository(Project) repo: Repository<Project>) { super(repo); }

    protected crudScope({ request, action }: CrudScopeContext): any {
        if (this.broken) return this.broken.value;
        const user = userOf(request);
        if (!user) return CrudScope.none;
        if (user.admin) return CrudScope.all;
        if (action === CrudActionsEnum.DELETE_FROM_TRASH) return { ownerId: user.id, orgId: { $in: user.orgIds } };
        return user.orgIds.length === 1 ? { orgId: user.orgIds[0] } : { orgId: { $in: user.orgIds } };
    }

    protected async beforeFindMany(qb: SelectQueryBuilder<Project>) { return this.hook ? this.hook(qb) : qb; }
    protected async beforeCounts(qb: SelectQueryBuilder<Project>) { return this.hook ? this.hook(qb) : qb; }
    protected async beforeFindOne(qb: SelectQueryBuilder<Project>) { return this.hook ? this.hook(qb) : qb; }
}

@Injectable()
class TaskService extends CrudService<Task> {
    toMany = false;
    constructor(@InjectRepository(Task) repo: Repository<Task>) { super(repo); }
    protected crudScope({ request }: CrudScopeContext): any {
        const user = userOf(request);
        if (!user) return CrudScope.none;
        if (this.toMany) return { 'project.tasks.title': 'x' };
        return { 'project.orgId': { $in: user.orgIds } };
    }
}

@Crud({ entity: Project, path: 'projects', softDelete: true } as any)
@Controller('projects')
class ProjectController {
    constructor(public service: ProjectService) {}
    /** A custom route on the same controller sees the same request. */
    @Get('mine/names')
    async names() { return (await this.service.findMany({} as any)).items.map((p) => p.name).sort(); }
}

/** Stands in for an auth guard: the user comes from a header. */
@Injectable()
class FakeAuth implements NestMiddleware {
    use(req: any, _res: any, next: () => void) {
        if (req.headers['x-user']) req.user = JSON.parse(req.headers['x-user']);
        next();
    }
}

const targets: Array<[string, Record<string, any>]> = [['sqljs', { type: 'sqljs' }]];
if (process.env.TEST_MYSQL_URL) targets.push(['mysql', { type: 'mysql', url: process.env.TEST_MYSQL_URL }]);
if (process.env.TEST_PG_URL) targets.push(['postgres', { type: 'postgres', url: process.env.TEST_PG_URL }]);

describe.each(targets)('scope (%s)', (_database, connection) => {
    @Module({
        imports: [TypeOrmModule.forRoot({ ...connection, entities: [Project, Task], synchronize: true } as any), TypeOrmModule.forFeature([Project, Task])],
        controllers: [ProjectController], providers: [ProjectService, TaskService],
    })
    class AppModule { configure(consumer: MiddlewareConsumer) { consumer.apply(FakeAuth).forRoutes('*'); } }

    let app: INestApplication;
    let projects: ProjectService;
    let tasks: TaskService;
    let repo: Repository<Project>;
    let taskRepo: Repository<Task>;
    let a1: Project, a2: Project, b1: Project, c1: Project;

    const ann: User = { id: 1, orgIds: [1] };
    const bob: User = { id: 2, orgIds: [2] };
    const both: User = { id: 3, orgIds: [1, 2] };
    const admin: User = { id: 9, orgIds: [], admin: true };

    /** Run service calls as a user, the way a route would. */
    const as = <R>(user: User | undefined, fn: () => Promise<R>) => CrudContext.run({ request: { user } }, fn);
    const names = async (user: User | undefined, query: any = {}) =>
        (await as(user, () => projects.findMany(query))).items.map((p) => p.name).sort();
    const status = (p: Promise<any>) => p.then(() => 200, (e) => e.status ?? 500);
    const http = (user?: User) => {
        const agent = request(app.getHttpServer());
        const header = user ? { 'x-user': JSON.stringify(user) } : {};
        return {
            get: (url: string) => agent.get(url).set(header),
            post: (url: string, body: any) => agent.post(url).set(header).send(body),
            put: (url: string, body?: any) => agent.put(url).set(header).send(body),
            delete: (url: string) => agent.delete(url).set(header),
        };
    };

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.listen(0, '127.0.0.1');
        projects = app.get(ProjectService);
        tasks = app.get(TaskService);
        repo = app.get(DataSource).getRepository(Project);
        taskRepo = app.get(DataSource).getRepository(Task);
    });
    afterAll(() => app.close());

    beforeEach(async () => {
        projects.broken = null; projects.hook = null; tasks.toMany = false;
        await taskRepo.createQueryBuilder().delete().execute();
        await repo.createQueryBuilder().delete().execute();
        [a1, a2, b1, c1] = await repo.save([
            { name: 'a1', orgId: 1, ownerId: 1, order: 0 }, { name: 'a2', orgId: 1, ownerId: 5, order: 1 },
            { name: 'b1', orgId: 2, ownerId: 2, order: 0 }, { name: 'c1', orgId: 3, ownerId: 7, order: 0 },
        ] as any);
        await taskRepo.save([{ title: 'ta', projectId: a1.id }, { title: 'tb', projectId: b1.id }] as any);
    });

    describe('reads', () => {
        it('one organisation, several organisations, an explicit "everything", and nobody', async () => {
            expect(await names(ann)).toEqual(['a1', 'a2']);
            expect(await names(both)).toEqual(['a1', 'a2', 'b1']);
            expect(await names(admin)).toEqual(['a1', 'a2', 'b1', 'c1']);
            expect(await names(undefined)).toEqual([]);
        });

        it('find-one, counts and aggregate lists follow the same rule', async () => {
            expect((await as(ann, () => projects.findOne(a1.id))).name).toBe('a1');
            expect(await status(as(ann, () => projects.findOne(b1.id)))).toBe(404);
            expect((await as(ann, () => projects.counts({} as any))).total).toBe(2);
            expect((await as(both, () => projects.counts({ groupByKey: 'ownerId' } as any))).total).toBe(3);
            const agg = await as(ann, () => projects.findMany({ aggregates: '[{"fn":"count","field":"tasks.id","as":"n"}]', order: '{"n":"DESC"}' } as any));
            expect(agg.items.map((p: any) => [p.name, p.n])).toEqual([['a1', 1], ['a2', 0]]);
            expect(agg.total).toBe(2);
            expect((await as(ann, () => projects.findAll({} as any))).length).toBe(2);
        });

        it('a client filter cannot widen it', async () => {
            expect(await names(ann, { where: JSON.stringify({ $or: [{ name: 'b1' }, { name: 'a1' }] }) })).toEqual(['a1']);
            expect(await names(ann, { where: JSON.stringify({ name: { $in: ['b1', 'c1'] } }) })).toEqual([]);
            // the scope column is hidden: a client cannot even name it
            expect(await status(as(ann, () => projects.findMany({ where: JSON.stringify({ orgId: 2 }) } as any)))).toBe(400);
        });

        it('a read hook cannot widen it, even with where() or orWhere()', async () => {
            for (const hook of [
                (qb: SelectQueryBuilder<Project>) => qb.orWhere('1 = 1'),
                (qb: SelectQueryBuilder<Project>) => qb.where('1 = 1'),
                (qb: SelectQueryBuilder<Project>) => qb.andWhere('1 = 1').orWhere(`${qb.alias}.name = :n`, { n: 'c1' }),
            ]) {
                projects.hook = hook;
                expect(await names(ann)).toEqual(['a1', 'a2']);
                expect((await as(ann, () => projects.counts({} as any))).total).toBe(2);
                // The hook's own OR can defeat the id filter, but never the scope: the
                // result is a row of Ann's organisation, or nothing.
                const found = await as(ann, () => projects.findOne(b1.id)).catch(() => null);
                const orgId = found ? (await repo.findOneByOrFail({ id: found.id })).orgId : 1;
                expect(orgId).toBe(1);
            }
        });

        it('the trash is scoped too', async () => {
            await repo.softDelete([a1.id, b1.id]);
            expect(await names(ann, { onlyDeleted: 'true' })).toEqual(['a1']);
            expect(await names(ann, { withDeleted: 'true' })).toEqual(['a1', 'a2']);
        });
    });

    describe('a scope that cannot be used denies access', () => {
        it.each([
            ['nothing returned', undefined],
            ['null', null],
            ['an empty filter', {}],
            ['a filter with a missing value', { orgId: undefined }],
            ['a missing value inside $in', { orgId: { $in: [1, undefined] } }],
            ['an empty $or', { $or: [] }],
            ['a nested empty condition', { $and: [{ orgId: 1 }, {}] }],
            ['not a filter', 'all'],
        ])('%s → 403 on reads and writes, and nothing is written', async (_label, value) => {
            projects.broken = { value };
            expect(await status(as(ann, () => projects.findMany({} as any)))).toBe(403);
            expect(await status(as(ann, () => projects.findOne(a1.id)))).toBe(403);
            expect(await status(as(ann, () => projects.counts({} as any)))).toBe(403);
            expect(await status(as(ann, () => projects.create({ name: 'x', orgId: 1 } as any)))).toBe(403);
            expect(await status(as(ann, () => projects.update(a1.id, { name: 'x' } as any)))).toBe(403);
            expect(await status(as(ann, () => projects.delete(a1.id)))).toBe(403);
            expect(await status(as(ann, () => projects.deleteMany({ ids: [a1.id] } as any)))).toBe(403);
            expect(await repo.count()).toBe(4);
            expect((await repo.findOneByOrFail({ id: a1.id })).name).toBe('a1');
        });
    });

    describe('writes by id', () => {
        it('a row outside the scope is not there: 404, and it is not changed', async () => {
            expect(await status(as(ann, () => projects.update(b1.id, { name: 'hacked' } as any)))).toBe(404);
            expect(await status(as(ann, () => projects.delete(b1.id, true)))).toBe(404);
            await repo.softDelete(b1.id);
            expect(await status(as(ann, () => projects.restore(b1.id)))).toBe(404);
            expect(await status(as(ann, () => projects.deleteFromTrash(b1.id)))).toBe(404);
            const row = await repo.findOne({ where: { id: b1.id }, withDeleted: true });
            expect([row!.name, !!row!.deletedAt]).toEqual(['b1', true]);
        });

        it('a row inside the scope is written', async () => {
            expect((await as(ann, () => projects.update(a1.id, { name: 'A1' } as any))).name).toBe('A1');
            await as(ann, () => projects.delete(a2.id, true));
            await as(ann, () => projects.restore(a2.id));
            expect(await names(ann)).toEqual(['A1', 'a2']);
        });

        it('bulk writes skip rows outside the scope', async () => {
            const updated = await as(ann, () => projects.updateMany({ bulk: [{ id: a1.id, name: 'x' }, { id: b1.id, name: 'x' }] } as any));
            expect(updated.map((p) => p.id)).toEqual([a1.id]);
            await as(ann, () => projects.deleteMany({ ids: [a2.id, b1.id, c1.id] } as any, true));
            expect((await repo.find()).map((p) => p.name).sort()).toEqual(['b1', 'c1', 'x']);
            await as(ann, () => projects.restoreMany({ ids: [a2.id] }));
            await as(ann, () => projects.reorder([b1.id, a2.id, a1.id]));
            const order = Object.fromEntries((await repo.find()).map((p) => [p.name, p.order]));
            expect(order).toMatchObject({ a2: 1, x: 2, b1: 0 }); // b1 (position 0 in the request) untouched
        });

        it('the rule can differ by action', async () => {
            await taskRepo.createQueryBuilder().delete().execute(); // no child rows in the way of a hard delete
            await repo.softDelete([a1.id, a2.id]);
            expect(await status(as(ann, () => projects.deleteFromTrash(a2.id)))).toBe(404); // owner 5, not Ann
            expect(await status(as(ann, () => projects.deleteFromTrash(a1.id)))).toBe(200);
        });
    });

    describe('create and update', () => {
        it('the value the scope pins is written, whatever the body says', async () => {
            const created = await as(ann, () => projects.create({ name: 'n', orgId: 2 } as any));
            expect((await repo.findOneByOrFail({ id: created.id })).orgId).toBe(1);
            const many = await as(bob, () => projects.createMany({ bulk: [{ name: 'm1', orgId: 1 }, { name: 'm2' }] } as any));
            expect((await repo.findBy(many.map((m) => ({ id: m.id })))).map((p) => p.orgId)).toEqual([2, 2]);
        });

        it('with several allowed values the body chooses, inside the scope only', async () => {
            const ok = await as(both, () => projects.create({ name: 'n', orgId: 2 } as any));
            expect((await repo.findOneByOrFail({ id: ok.id })).orgId).toBe(2);
            expect(await status(as(both, () => projects.create({ name: 'out', orgId: 3 } as any)))).toBe(403);
            expect(await status(as(both, () => projects.createMany({ bulk: [{ name: 'in', orgId: 1 }, { name: 'out', orgId: 3 }] } as any)))).toBe(403);
            expect(await repo.countBy({ name: 'out' })).toBe(0);
            expect(await repo.countBy({ name: 'in' })).toBe(0); // the whole bulk rolled back
        });

        it('a row cannot be moved out of the scope', async () => {
            await as(ann, () => projects.update(a1.id, { orgId: 2, name: 'stay' } as any));
            expect(await repo.findOneByOrFail({ id: a1.id })).toMatchObject({ orgId: 1, name: 'stay' });
            expect(await status(as(both, () => projects.update(a2.id, { orgId: 3, name: 'gone' } as any)))).toBe(403);
            expect(await status(as(both, () => projects.updateMany({ bulk: [{ id: a2.id, orgId: 3, name: 'gone' }] } as any)))).toBe(403);
            expect(await repo.findOneByOrFail({ id: a2.id })).toMatchObject({ orgId: 1, name: 'a2' });
            await as(both, () => projects.update(a2.id, { orgId: 2 } as any)); // inside the scope: allowed
            expect((await repo.findOneByOrFail({ id: a2.id })).orgId).toBe(2);
        });

        it('nobody cannot create', async () => {
            expect(await status(as(undefined, () => projects.create({ name: 'x', orgId: 1 } as any)))).toBe(403);
        });
    });

    describe('a scope on a column of a to-one relation', () => {
        const titles = async (user: User) => (await as(user, () => tasks.findMany({} as any))).items.map((t) => t.title).sort();

        it('restricts reads and writes', async () => {
            expect(await titles(ann)).toEqual(['ta']);
            expect(await titles(both)).toEqual(['ta', 'tb']);
            expect((await as(ann, () => tasks.counts({} as any))).total).toBe(1);
            const tb = await taskRepo.findOneByOrFail({ title: 'tb' });
            expect(await status(as(ann, () => tasks.update(tb.id, { title: 'x' } as any)))).toBe(404);
            expect(await status(as(ann, () => tasks.delete(tb.id)))).toBe(404);
            expect(await status(as(bob, () => tasks.delete(tb.id)))).toBe(200);
        });

        it('a new row must point inside the scope', async () => {
            expect(await status(as(ann, () => tasks.create({ title: 'n', projectId: b1.id } as any)))).toBe(403);
            expect(await status(as(ann, () => tasks.create({ title: 'n', projectId: a1.id } as any)))).toBe(200);
            expect(await taskRepo.countBy({ title: 'n' })).toBe(1);
        });

        it('a to-many relation behind another relation is a clear developer error, not an open door', async () => {
            tasks.toMany = true;
            await expect(as(ann, () => tasks.findMany({} as any))).rejects.toThrow('only a direct to-many relation is supported');
        });
    });

    describe('where the request comes from', () => {
        it('generated routes and custom routes of a @Crud controller see the request', async () => {
            expect((await http(ann).get('/projects').expect(200)).body.total).toBe(2);
            expect((await http(bob).get('/projects/mine/names').expect(200)).body).toEqual(['b1']);
            expect((await http().get('/projects').expect(200)).body.total).toBe(0);
            await http(ann).get(`/projects/${b1.id}`).expect(404);
            await http(ann).delete(`/projects/${b1.id}`).expect(404);
            expect((await http(ann).post('/projects', { name: 'via-http', orgId: 2 }).expect(201)).body.name).toBe('via-http');
            expect((await repo.findOneByOrFail({ name: 'via-http' })).orgId).toBe(1);
            expect((await http(ann).get('/projects/get/counts').expect(200)).body.total).toBe(3);
        });

        it('requests running at the same time keep their own user', async () => {
            const results = await Promise.all([ann, bob, both, admin, ann, bob].map((u) => http(u).get('/projects').then((r) => r.body.total)));
            expect(results).toEqual([2, 1, 3, 4, 2, 1]);
        });

        it('a call with no request gets what the rule gives a missing user', async () => {
            expect((await projects.findMany({} as any)).total).toBe(0);
            expect(await status(projects.create({ name: 'x', orgId: 1 } as any))).toBe(403);
        });
    });
});
