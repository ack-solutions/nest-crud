import { Controller, INestApplication, Injectable, MiddlewareConsumer, Module, NestMiddleware } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Column, DataSource, Entity, JoinColumn, JoinTable, ManyToMany, ManyToOne, OneToMany, Repository, type Relation } from 'typeorm';
import request from 'supertest';

import { BaseEntity } from '../../lib/base-entity';
import { Crud } from '../../lib/decorator/crud.decorator';
import { CrudContext } from '../../lib/helper/crud-context';
import { CrudActionsEnum, CrudScope, CrudScopeContext } from '../../lib/interface/crud';
import { CrudService } from '../../lib/service/crud-service';

/**
 * Scope rules that go through a to-many relation ("I am a member of it"), writes that
 * carry the scope in their own statement, and relations of a scoped service. Runs on
 * sql.js always, and on real databases when a URL is given (own `sr_*` tables).
 */
@Entity('sr_person')
class Person extends BaseEntity {
    @Column() name: string;
    @ManyToMany(() => Board, (b: any) => b.watchers) watching: any[];   // inverse side
}

@Entity('sr_board')
class Board extends BaseEntity {
    @Column() title: string;
    @Column({ default: false }) archived: boolean;
    @OneToMany(() => Membership, (m: any) => m.board) memberships: any[];
    @ManyToMany(() => Person, (p) => p.watching) @JoinTable({ name: 'sr_board_watchers' }) watchers: Person[];  // owning side
    @OneToMany(() => Card, (c: any) => c.board) cards: any[];
}

@Entity('sr_membership')
class Membership extends BaseEntity {
    @Column() userId: number;
    @Column() role: string;
    @Column({ nullable: true }) boardId: string;
    @ManyToOne(() => Board, (b) => b.memberships) @JoinColumn({ name: 'boardId' }) board: Relation<Board>;
}

@Entity('sr_card')
class Card extends BaseEntity {
    @Column() text: string;
    @Column({ nullable: true }) boardId: string;
    @ManyToOne(() => Board, (b) => b.cards) @JoinColumn({ name: 'boardId' }) board: Relation<Board>;
}

type User = { id: number; personId?: string; mode?: 'member' | 'admin-member' | 'watcher' | 'either' };

@Injectable()
class BoardService extends CrudService<Board> {
    constructor(@InjectRepository(Board) r: Repository<Board>) { super(r); }
    protected crudScope({ request, action }: CrudScopeContext): any {
        const user: User | undefined = request?.user;
        if (!user) return CrudScope.none;
        switch (user.mode) {
            case 'watcher': return { 'watchers.id': user.personId };                       // many-to-many, owning side
            case 'admin-member': return { 'memberships.userId': user.id, 'memberships.role': 'admin' }; // same membership row
            case 'either': return { $or: [{ 'memberships.userId': user.id }, { 'watchers.id': user.personId }] };
            default:
                return action === CrudActionsEnum.DELETE
                    ? { 'memberships.userId': user.id, 'memberships.role': 'admin', archived: false }
                    : { 'memberships.userId': user.id };                                  // one-to-many
        }
    }
    /** For the test of what the write statement itself checks. */
    whereFor(id: string, action: CrudActionsEnum) { return this.resolveMutateWhere(id, action); }
}

@Injectable()
class PersonService extends CrudService<Person> {
    constructor(@InjectRepository(Person) r: Repository<Person>) { super(r); }
    protected crudScope(): any { return { 'watching.archived': false }; }                     // many-to-many, inverse side
}

@Crud({ entity: Board, path: 'boards' } as any)
@Controller('boards') class Boards { constructor(public service: BoardService) {} }

@Crud({ entity: Board, path: 'listed/boards', query: { allowedRelations: ['cards'] } } as any)
@Controller('listed/boards') class ListedBoards { constructor(public service: BoardService) {} }

@Crud({ entity: Board, path: 'wide/boards', query: { allowedRelations: ['*'] } } as any)
@Controller('wide/boards') class WideBoards { constructor(public service: BoardService) {} }

@Injectable()
class FakeAuth implements NestMiddleware {
    use(req: any, _res: any, next: () => void) { if (req.headers['x-user']) req.user = JSON.parse(req.headers['x-user']); next(); }
}

const targets: Array<[string, Record<string, any>]> = [['sqljs', { type: 'sqljs' }]];
if (process.env.TEST_MYSQL_URL) targets.push(['mysql', { type: 'mysql', url: process.env.TEST_MYSQL_URL }]);
if (process.env.TEST_PG_URL) targets.push(['postgres', { type: 'postgres', url: process.env.TEST_PG_URL }]);

describe.each(targets)('scope through relations (%s)', (_database, connection) => {
    @Module({
        imports: [
            TypeOrmModule.forRoot({ ...connection, entities: [Person, Board, Membership, Card], synchronize: true } as any),
            TypeOrmModule.forFeature([Person, Board, Membership, Card]),
        ],
        controllers: [Boards, ListedBoards, WideBoards], providers: [BoardService, PersonService],
    })
    class AppModule { configure(consumer: MiddlewareConsumer) { consumer.apply(FakeAuth).forRoutes('*'); } }

    let app: INestApplication;
    let ds: DataSource;
    let boards: BoardService;
    let people: PersonService;
    let b1: Board, b2: Board, b3: Board;
    let zoe: Person, yan: Person;

    const ann: User = { id: 1 };
    const bob: User = { id: 2 };
    const as = <R>(user: User | undefined, fn: () => Promise<R>) => CrudContext.run({ request: { user } }, fn);
    const titles = async (user: User) => (await as(user, () => boards.findMany({} as any))).items.map((b) => b.title).sort();
    const status = (p: Promise<any>) => p.then(() => 200, (e) => e.status ?? 500);
    const get = (url: string, user: User, query: Record<string, any> = {}) =>
        request(app.getHttpServer()).get(url).set('x-user', JSON.stringify(user))
            .query(Object.fromEntries(Object.entries(query).map(([k, v]) => [k, JSON.stringify(v)])));

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.listen(0, '127.0.0.1');
        ds = app.get(DataSource);
        boards = app.get(BoardService);
        people = app.get(PersonService);
    });
    afterAll(() => app.close());

    beforeEach(async () => {
        for (const entity of [Card, Membership]) await ds.getRepository(entity).createQueryBuilder().delete().execute();
        for (const board of await ds.getRepository(Board).find({ relations: { watchers: true } })) {
            board.watchers = [];
            await ds.getRepository(Board).save(board);
        }
        await ds.getRepository(Board).createQueryBuilder().delete().execute();
        await ds.getRepository(Person).createQueryBuilder().delete().execute();

        [zoe, yan] = await ds.getRepository(Person).save([{ name: 'Zoe' }, { name: 'Yan' }]);
        [b1, b2, b3] = await ds.getRepository(Board).save([
            { title: 'b1', watchers: [zoe] }, { title: 'b2', watchers: [zoe, yan] }, { title: 'b3', archived: true, watchers: [yan] },
        ] as any);
        await ds.getRepository(Membership).save([
            { boardId: b1.id, userId: 1, role: 'admin' }, { boardId: b1.id, userId: 2, role: 'viewer' },
            { boardId: b2.id, userId: 1, role: 'viewer' }, { boardId: b2.id, userId: 3, role: 'admin' },
            { boardId: b3.id, userId: 2, role: 'admin' },
        ]);
        await ds.getRepository(Card).save([{ boardId: b1.id, text: 'c1' }, { boardId: b1.id, text: 'c2' }, { boardId: b3.id, text: 'c3' }]);
    });

    describe('a rule through a one-to-many relation', () => {
        it('shows a row when a related row matches, once, with a correct total', async () => {
            expect(await titles(ann)).toEqual(['b1', 'b2']);
            expect(await titles(bob)).toEqual(['b1', 'b3']);
            expect((await as(ann, () => boards.findMany({} as any))).total).toBe(2);
            expect((await as(ann, () => boards.counts({} as any))).total).toBe(2);
        });

        it('conditions on the same relation must be met by the same related row', async () => {
            // Ann is a viewer of b2, and b2 has an admin (someone else): that is not "Ann is admin of b2".
            expect(await titles({ id: 1, mode: 'admin-member' })).toEqual(['b1']);
        });

        it('applies to writes, and can differ by action', async () => {
            expect(await status(as(ann, () => boards.update(b3.id, { title: 'x' } as any)))).toBe(404);
            expect((await as(ann, () => boards.update(b2.id, { title: 'B2' } as any))).title).toBe('B2');
            expect(await status(as(ann, () => boards.delete(b2.id)))).toBe(404);   // a viewer cannot delete
            await ds.getRepository(Card).createQueryBuilder().delete().execute();
            await ds.getRepository(Membership).delete({ boardId: b1.id, userId: 2 });
            expect(await status(as(bob, () => boards.delete(b1.id)))).toBe(404);   // no longer a member
        });
    });

    describe('a rule through a many-to-many relation', () => {
        it('from the owning side', async () => {
            expect(await titles({ id: 0, personId: zoe.id, mode: 'watcher' })).toEqual(['b1', 'b2']);
            expect(await titles({ id: 0, personId: yan.id, mode: 'watcher' })).toEqual(['b2', 'b3']);
        });

        it('from the inverse side', async () => {
            // Yan watches b2 (live) and b3 (archived); Zoe watches b1 and b2.
            expect((await people.findMany({} as any)).items.map((p) => p.name).sort()).toEqual(['Yan', 'Zoe']);
            await ds.getRepository(Board).createQueryBuilder().update().set({ archived: true }).execute();
            expect((await people.findMany({} as any)).total).toBe(0);
        });

        it('combined with another relation by $or', async () => {
            expect(await titles({ id: 2, personId: zoe.id, mode: 'either' })).toEqual(['b1', 'b2', 'b3']);
        });
    });

    describe('many-to-many in client queries (was refused before)', () => {
        it('$exists and an aggregate over a many-to-many relation', async () => {
            const watched = await get('/wide/boards', { id: 9, personId: zoe.id, mode: 'watcher' }, {
                where: { watchers: { $exists: true } },
                aggregates: [{ fn: 'count', field: 'watchers.id', as: 'n' }],
                order: { title: 'ASC' },
            }).expect(200);
            expect(watched.body.items.map((b: any) => [b.title, b.n])).toEqual([['b1', 1], ['b2', 2]]);
        });
    });

    describe('the write statement itself carries the scope', () => {
        it('a row that leaves the scope after the check is not written', async () => {
            const repo = ds.getRepository(Board);
            // What a delete would use, computed while Bob is still the admin member of b3…
            const where = await as(bob, () => boards.whereFor(b3.id, CrudActionsEnum.UPDATE));
            expect(await repo.countBy(where)).toBe(1);
            // …then, before the write runs, another request removes his membership.
            await ds.getRepository(Membership).delete({ boardId: b3.id, userId: 2 });
            const result = await repo.update(where, { title: 'too late' });
            expect(result.affected).toBe(0);
            expect((await repo.findOneByOrFail({ id: b3.id })).title).toBe('b3');
        });

        it('bulk writes work with the scope in the statement', async () => {
            // Bob is a member of b1 and b3, not of b2.
            await as(bob, () => boards.deleteMany({ ids: [b1.id, b2.id, b3.id] } as any, true));
            const live = (await ds.getRepository(Board).find()).map((b) => b.title).sort();
            expect(live).toEqual(['b2']);
            await as(bob, () => boards.restoreMany({ ids: [b1.id, b2.id, b3.id] }));
            await as(bob, () => boards.updateMany({ bulk: [{ id: b1.id, title: 'B1' }, { id: b2.id, title: 'B2' }] } as any));
            expect((await ds.getRepository(Board).find()).map((b) => b.title).sort()).toEqual(['B1', 'b2', 'b3']);
        });
    });

    describe('relations of a service that has a scope', () => {
        it('are closed to clients until the controller lists them', async () => {
            await get('/boards', ann).expect(200);
            await get('/boards', ann, { relations: ['cards'] }).expect(400);
            await get('/boards', ann, { where: { 'cards.text': 'c1' } }).expect(400);
            await get('/boards', ann, { aggregates: [{ fn: 'count', field: 'cards.id', as: 'n' }] }).expect(400);
            await get('/boards', ann, { where: { cards: { $exists: true } } }).expect(400);
        });

        it('a listed relation is open; the others stay closed', async () => {
            const body = (await get('/listed/boards', ann, { relations: ['cards'] }).expect(200)).body;
            expect(body.items.find((b: any) => b.title === 'b1').cards).toHaveLength(2);
            await get('/listed/boards', ann, { relations: ['memberships'] }).expect(400);
            await get('/listed/boards', ann, { relations: ['cards.board'] }).expect(400);
        });

        it("['*'] opens every relation", async () => {
            await get('/wide/boards', ann, { relations: ['cards', 'memberships', 'cards.board'] }).expect(200);
        });

        it('code that calls the service outside a controller is not restricted', async () => {
            const list = await as(ann, () => boards.findMany({ relations: '["cards"]' } as any));
            expect(list.items.find((b) => b.title === 'b1')!.cards).toHaveLength(2);
        });
    });
});
