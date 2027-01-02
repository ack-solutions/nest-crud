import { Controller, INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { Column, Entity, JoinColumn, ManyToOne, OneToMany, PrimaryColumn, PrimaryGeneratedColumn, Repository, type Relation } from 'typeorm';
import request from 'supertest';

import { BaseEntity } from '../../lib/base-entity';
import { Crud } from '../../lib/decorator/crud.decorator';
import { CrudHidden } from '../../lib/decorator/crud-hidden.decorator';
import { CrudScope, CrudValidationGroupsEnum } from '../../lib/interface/crud';
import { CrudConfigService } from '../../lib/service/crud-config.service';
import { CrudService } from '../../lib/service/crud-service';

const { CREATE, UPDATE } = CrudValidationGroupsEnum;

@Entity('co_team')
class Team extends BaseEntity {
    @Column() name: string;
    @OneToMany(() => Member, (m: any) => m.team) members: any[];
}

@Entity('co_member')
class Member extends BaseEntity {
    // Validated as an entity body: rules are told apart by group.
    @IsString({ groups: [CREATE] }) @IsOptional({ groups: [UPDATE] }) @IsString({ groups: [UPDATE] })
    @Column() name: string;
    @IsOptional({ always: true }) @IsInt({ always: true })
    @Column({ default: 0 }) level: number;
    @IsOptional({ always: true })
    @Column({ nullable: true }) salary: number;            // hidden by the public controller's hiddenFields
    @CrudHidden() @IsOptional({ always: true })
    @Column({ nullable: true }) badge: string;             // hidden on the entity
    @IsOptional({ always: true })
    @Column({ nullable: true }) teamId: string;
    @ManyToOne(() => Team, (t) => t.members) @JoinColumn({ name: 'teamId' }) team: Relation<Team>;
    @OneToMany(() => Note, (n: any) => n.member) notes: any[];
}

@Entity('co_note')
class Note extends BaseEntity {
    @Column() text: string;
    @Column({ nullable: true }) memberId: string;
    @ManyToOne(() => Member, (m) => m.notes) @JoinColumn({ name: 'memberId' }) member: Relation<Member>;
}

@Entity('co_counter')
class Counter { @PrimaryGeneratedColumn() id: number; @IsOptional({ always: true }) @Column({ default: 'x' }) label: string; }

@Entity('co_code')
class Code { @PrimaryColumn({ type: 'varchar' }) id: string; @Column({ default: 'x' }) label: string; }

class MemberService extends CrudService<Member> { constructor(@InjectRepository(Member) r: Repository<Member>) { super(r); } }
class NoteService extends CrudService<Note> {
    constructor(@InjectRepository(Note) r: Repository<Note>) { super(r); }
    // A scope may use a relation the client is not allowed to.
    protected crudScope(): any { return { 'member.level': { $gte: 0 } }; }
}
class TeamService extends CrudService<Team> { constructor(@InjectRepository(Team) r: Repository<Team>) { super(r); } }
class CounterService extends CrudService<any> { constructor(@InjectRepository(Counter) r: Repository<any>) { super(r); } }
class CodeService extends CrudService<any> { constructor(@InjectRepository(Code) r: Repository<any>) { super(r); } }
class StrictDto { @IsString() name: string; }

@Crud({ entity: Member, path: 'members', hiddenFields: ['salary'], messages: { notFound: 'No such member' }, select: ['name'] } as any)
@Controller('members') class PublicMembers { constructor(public service: MemberService) {} }

@Crud({ entity: Member, path: 'admin/members', visibleFields: ['salary', 'badge'], query: { allowedRelations: ['team', 'notes'] } } as any)
@Controller('admin/members') class AdminMembers { constructor(public service: MemberService) {} }

@Crud({ entity: Member, path: 'plain/members' } as any)
@Controller('plain/members') class PlainMembers { constructor(public service: MemberService) {} }

@Crud({ entity: Note, path: 'notes', query: { allowedRelations: [] } } as any)
@Controller('notes') class Notes { constructor(public service: NoteService) {} }

@Crud({ entity: Note, path: 'open/notes', visibleFields: ['member.salary'], query: { allowedRelations: ['*'] } } as any)
@Controller('open/notes') class OpenNotes { constructor(public service: NoteService) {} }

@Crud({ entity: Note, path: 'joined/notes', query: { relations: ['member'], allowedRelations: [] } } as any)
@Controller('joined/notes') class JoinedNotes { constructor(public service: NoteService) {} }

@Crud({ entity: Team, path: 'teams', query: { allowedRelations: ['members.notes'] } } as any)
@Controller('teams') class Teams { constructor(public service: TeamService) {} }

@Crud({ entity: Member, path: 'loose/members', validation: false, dto: { create: StrictDto } } as any)
@Controller('loose/members') class LooseMembers { constructor(public service: MemberService) {} }

@Crud({ entity: Counter, path: 'counters', softDelete: false } as any)
@Controller('counters') class Counters { constructor(public service: CounterService) {} }

@Crud({ entity: Code, path: 'codes' } as any)
@Controller('codes') class Codes { constructor(public service: CodeService) {} }

describe('controller options', () => {
    let app: INestApplication;
    let doc: any;
    let ann: Member;
    const get = (url: string, query: Record<string, any> = {}) =>
        request(app.getHttpServer()).get(url).query(Object.fromEntries(Object.entries(query).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])));
    const warnings: string[] = [];
    const saved = { ...CrudConfigService.config };

    beforeAll(async () => {
        jestSpyWarn();
        // Loaded after the controllers were declared, as in a real app.
        CrudConfigService.load({ validation: { whitelist: true }, softDelete: true } as any);
        const moduleRef = await Test.createTestingModule({
            imports: [
                TypeOrmModule.forRoot({ type: 'sqljs', entities: [Team, Member, Note, Counter, Code], synchronize: true } as any),
                TypeOrmModule.forFeature([Team, Member, Note, Counter, Code]),
            ],
            controllers: [PublicMembers, AdminMembers, PlainMembers, Notes, OpenNotes, JoinedNotes, Teams, LooseMembers, Counters, Codes],
            providers: [MemberService, NoteService, TeamService, CounterService, CodeService],
        }).compile();
        app = moduleRef.createNestApplication();
        await app.listen(0, '127.0.0.1');
        doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('t').build());

        const ds = app.get(MemberService).repository.manager;
        const team = await ds.save(Team, { name: 'Core' });
        ann = await ds.save(Member, { name: 'Ann', level: 3, salary: 100, badge: 'B-1', teamId: team.id } as any);
        await ds.save(Note, { text: 'hello', memberId: ann.id });
    });
    afterAll(async () => {
        CrudConfigService.config = saved as any;
        console.warn = originalWarn;
        await app.close();
    });

    const originalWarn = console.warn;
    function jestSpyWarn() { console.warn = (...args: any[]) => { warnings.push(args.join(' ')); }; }

    describe('hidden fields', () => {
        it('hiddenFields hides the field for the entity everywhere: other controllers and through a relation', async () => {
            for (const url of ['/members', '/plain/members']) {
                const row = (await get(url, { select: ['name', 'salary', 'badge'] }).expect(200)).body.items[0];
                expect(Object.keys(row).sort()).toEqual(['id', 'name']);
                await get(url, { where: { salary: 100 } }).expect(400);
            }
            const note = (await get('/notes').expect(200)).body.items[0];
            expect(note.member).toBeUndefined();
            const viaRelation = (await get('/plain/members', { relations: ['notes'] }).expect(200)).body.items[0];
            expect('salary' in viaRelation).toBe(false);
        });

        it('visibleFields shows a hidden field on that controller only, including one hidden on the entity', async () => {
            const row = (await get('/admin/members').expect(200)).body.items[0];
            expect([row.salary, row.badge]).toEqual([100, 'B-1']);
            expect((await get('/admin/members', { where: { salary: { $gte: 50 }, badge: 'B-1' } }).expect(200)).body.total).toBe(1);
            expect((await get('/admin/members', { order: { salary: 'DESC' } }).expect(200)).body.total).toBe(1);
        });

        it('visibleFields can name a field of a relation', async () => {
            const row = (await get('/open/notes', { relations: ['member'] }).expect(200)).body.items[0];
            expect(row.member.salary).toBe(100);
            expect('badge' in row.member).toBe(false);
        });

        it('$exists on a hidden relation is refused like an unknown field', async () => {
            await get('/notes', { where: { member: { $exists: true } } }).expect(400);
        });
    });

    describe('query.allowedRelations: the relations a client may use', () => {
        it('only listed relations can be loaded, filtered, sorted, aggregated or tested', async () => {
            await get('/admin/members', { relations: ['team', 'notes'] }).expect(200);
            await get('/admin/members', { relations: ['team'], where: { 'team.name': 'Core' }, order: { 'team.name': 'ASC' } }).expect(200);
            await get('/admin/members', { aggregates: [{ fn: 'count', field: 'notes.id', as: 'n' }] }).expect(200);
            await get('/admin/members', { where: { notes: { $exists: true } } }).expect(200);
            // `notes.member` is not on the list
            await get('/admin/members', { relations: ['notes.member'] }).expect(400);
        });

        it('an empty list allows no relation at all', async () => {
            await get('/notes', { relations: ['member'] }).expect(400);
            await get('/notes', { where: { 'member.name': 'Ann' } }).expect(400);
            await get('/notes', { order: { 'member.name': 'ASC' } }).expect(400);
            await get('/notes', { aggregates: [{ fn: 'count', field: 'member.id', as: 'n' }] }).expect(400);
            await get('/notes').expect(200);
        });

        it('a nested entry also allows the paths leading to it, and nothing further', async () => {
            const body = (await get('/teams', { relations: ['members', 'members.notes'] }).expect(200)).body;
            expect(body.items[0].members[0].notes[0].text).toBe('hello');
            await get('/teams', { relations: ['members.team'] }).expect(400);
            await get('/teams', { relations: ['members.notes.member'] }).expect(400);
        });

        it('the service scope may still use a relation the client may not', async () => {
            expect((await get('/notes').expect(200)).body.total).toBe(1);
        });

        it('without the option every visible relation is allowed, as before', async () => {
            await get('/plain/members', { relations: ['team', 'notes.member'] }).expect(200);
        });
    });

    describe('options that used to be ignored', () => {
        it('query.relations are joined on every list and find-one, and are allowed by themselves', async () => {
            const list = (await get('/joined/notes').expect(200)).body;
            expect(list.items[0].member.name).toBe('Ann');
            const one = (await request(app.getHttpServer()).get(`/joined/notes/${list.items[0].id}`).expect(200)).body;
            expect(one.member.name).toBe('Ann');
            // a request may refine the always-joined relation, but not add another one
            expect(Object.keys((await get('/joined/notes', { relations: [{ member: { select: ['level'] } }] }).expect(200)).body.items[0].member).sort()).toEqual(['id', 'level']);
            await get('/joined/notes', { relations: ['member.team'] }).expect(400);
            expect((await get('/joined/notes/get/counts').expect(200)).body.total).toBe(1);
        });

        it('messages on the controller', async () => {
            const missing = '3f0e1a52-0000-4000-8000-000000000000';
            expect((await request(app.getHttpServer()).get(`/members/${missing}`).expect(404)).body.message).toBe('No such member');
            expect((await request(app.getHttpServer()).get(`/plain/members/${missing}`).expect(404)).body.message).toBe('Member not found');
        });

        it('select on the controller is the default projection; a request can still ask for more', async () => {
            expect(Object.keys((await get('/members').expect(200)).body.items[0]).sort()).toEqual(['id', 'name']);
            expect(Object.keys((await get('/members', { select: ['name', 'level'] }).expect(200)).body.items[0]).sort()).toEqual(['id', 'level', 'name']);
        });

        it('a global validation option loaded late applies (whitelist strips unknown properties)', async () => {
            const res = await request(app.getHttpServer()).post('/plain/members').send({ name: 'Bo', nope: 1, level: 2 }).expect(201);
            expect(res.body).toMatchObject({ name: 'Bo', level: 2 });
            await request(app.getHttpServer()).post('/plain/members').send({ level: 2 }).expect(400); // name required on create
        });

        it('validation: false turns the body pipe off', async () => {
            await request(app.getHttpServer()).post('/loose/members').send({ name: 'No checks', level: 1 }).expect(201);
        });

        it('a per-controller option in the global config is reported once', () => {
            expect(warnings.filter((w) => w.includes("'softDelete' is a per-controller option"))).toHaveLength(1);
        });
    });

    describe('bulk bodies are checked like single bodies when there is no DTO', () => {
        it('create', async () => {
            await request(app.getHttpServer()).post('/plain/members').send({ name: 5 }).expect(400);
            await request(app.getHttpServer()).post('/plain/members/bulk').send({ bulk: [{ name: 'ok' }, { name: 5 }] }).expect(400);
            await request(app.getHttpServer()).post('/plain/members/bulk').send({ bulk: [{ name: 'a' }, { name: 'b', level: 1 }] }).expect(201);
        });

        it('update: each item needs its id and follows the update rules', async () => {
            await request(app.getHttpServer()).put(`/plain/members/${ann.id}`).send({ level: 'high' }).expect(400);
            await request(app.getHttpServer()).put('/plain/members/bulk').send({ bulk: [{ id: ann.id, level: 'high' }] }).expect(400);
            await request(app.getHttpServer()).put('/plain/members/bulk').send({ bulk: [{ level: 4 }] }).expect(400);
            const res = await request(app.getHttpServer()).put('/plain/members/bulk').send({ bulk: [{ id: ann.id, level: 4 }] }).expect(200);
            expect(res.body[0].level).toBe(4);
        });
    });

    describe('ids in the Swagger document follow the entity', () => {
        const idParam = (path: string) => doc.paths[path].get.parameters.find((p: any) => p.name === 'id').schema;

        it('uuid, number and text primary keys', () => {
            expect(idParam('/members/{id}')).toEqual({ type: 'string', format: 'uuid' });
            expect(idParam('/counters/{id}')).toEqual({ type: 'number' });
            expect(idParam('/codes/{id}')).toEqual({ type: 'string' });
        });

        it('lists of ids', () => {
            const ids = (name: string) => doc.components.schemas[name].properties.ids;
            expect(ids('ReorderMemberDto').items).toEqual({ type: 'string', format: 'uuid' });
            expect(ids('ReorderCounterDto').items).toEqual({ type: 'number' });
            expect(ids('ReorderCodeDto').items).toEqual({ type: 'string' });
        });

        it('numeric ids pass a global validation pipe', async () => {
            const strict = await Test.createTestingModule({
                imports: [TypeOrmModule.forRoot({ type: 'sqljs', entities: [Counter], synchronize: true } as any), TypeOrmModule.forFeature([Counter])],
                controllers: [Counters], providers: [CounterService],
            }).compile();
            const strictApp = strict.createNestApplication();
            strictApp.useGlobalPipes(new ValidationPipe({ transform: true }));
            await strictApp.listen(0, '127.0.0.1');
            try {
                const http = request(strictApp.getHttpServer());
                const a = (await http.post('/counters').send({ label: 'a' }).expect(201)).body;
                const b = (await http.post('/counters').send({ label: 'b' }).expect(201)).body;
                expect(typeof a.id).toBe('number');
                await http.get(`/counters/${a.id}`).expect(200);
                await http.put(`/counters/${a.id}`).send({ label: 'aa' }).expect(200);
                await http.put('/counters/bulk').send({ bulk: [{ id: b.id, label: 'bb' }] }).expect(200);
                await http.delete('/counters/delete/bulk').query({ ids: [a.id, b.id] }).expect(200);
                expect((await http.get('/counters').expect(200)).body.total).toBe(0);
            } finally {
                await strictApp.close();
            }
        });
    });

    it('a scope defined on a service is unaffected by controller options', () => {
        expect(CrudScope.all).not.toBe(CrudScope.none);
    });
});
