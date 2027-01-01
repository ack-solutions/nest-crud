import { Controller, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { IsInt, IsOptional, IsString } from 'class-validator';
import { Column, Entity, Repository, SelectQueryBuilder } from 'typeorm';
import request from 'supertest';

import { BaseEntity } from '../../lib/base-entity';
import { Crud } from '../../lib/decorator/crud.decorator';
import { CrudValidationGroupsEnum } from '../../lib/interface/crud';
import { CrudConfigService } from '../../lib/service/crud-config.service';
import { CrudService } from '../../lib/service/crud-service';

@Entity('vl_note')
class Note extends BaseEntity {
    @Column({ nullable: true }) name: string;
    @Column({ default: 0 }) rank: number;
}

class CreateNoteDto { @IsString() name: string; @IsOptional() @IsInt() rank?: number; }
class UpdateNoteDto { @IsOptional() @IsString() name?: string; @IsOptional() @IsInt() rank?: number; }
/** One class for both actions, told apart by groups (class-validator's own rules). */
class GroupedNoteDto {
    @IsString({ groups: [CrudValidationGroupsEnum.CREATE] }) @IsOptional({ groups: [CrudValidationGroupsEnum.UPDATE] }) name?: string;
    @IsOptional({ always: true }) @IsInt({ always: true }) rank?: number;
}

class NoteService extends CrudService<Note> {
    countsRequests: any[] = [];
    constructor(@InjectRepository(Note) repo: Repository<Note>) { super(repo); }
    protected async beforeCounts(qb: SelectQueryBuilder<Note>, req?: any) { this.countsRequests.push(req); return qb; }
}

// Declared before any global config is loaded: the order a real app imports them in.
@Crud({ entity: Note, path: 'notes', dto: { create: CreateNoteDto, update: UpdateNoteDto } } as any)
@Controller('notes') class NoteController { constructor(public service: NoteService) {} }

@Crud({ entity: Note, path: 'strict-notes', dto: { create: CreateNoteDto, update: UpdateNoteDto }, validation: { whitelist: true, forbidNonWhitelisted: true, transform: true } } as any)
@Controller('strict-notes') class StrictNoteController { constructor(public service: NoteService) {} }

@Crud({ entity: Note, path: 'grouped-notes', dto: { create: GroupedNoteDto, update: GroupedNoteDto } } as any)
@Controller('grouped-notes') class GroupedNoteController { constructor(public service: NoteService) {} }

@Crud({ entity: Note, path: 'wide-notes', maxPerPage: 200 } as any)
@Controller('wide-notes') class WideNoteController { constructor(public service: NoteService) {} }

describe('validation of custom DTOs and the global page limit', () => {
    let app: INestApplication;
    let service: NoteService;
    const http = () => request(app.getHttpServer());
    const before = CrudConfigService.config.maxPerPage;

    beforeAll(async () => {
        CrudConfigService.load({ maxPerPage: 50 } as any); // after the decorators above ran
        const moduleRef = await Test.createTestingModule({
            imports: [
                TypeOrmModule.forRoot({ type: 'sqljs', entities: [Note], synchronize: true } as any),
                TypeOrmModule.forFeature([Note]),
            ],
            controllers: [NoteController, StrictNoteController, GroupedNoteController, WideNoteController],
            providers: [NoteService],
        }).compile();
        app = moduleRef.createNestApplication(); // no global ValidationPipe on purpose
        await app.listen(0, '127.0.0.1');
        service = app.get(NoteService);
    });
    afterAll(async () => {
        CrudConfigService.config.maxPerPage = before;
        await app.close();
    });

    describe('a custom DTO is validated by the package itself (no global pipe)', () => {
        it('create and bulk create', async () => {
            await http().post('/notes').send({ name: 123 }).expect(400);
            await http().post('/notes/bulk').send({ bulk: [{ name: 'ok' }, { name: 123 }] }).expect(400);
            await http().post('/notes').send({ name: 'a' }).expect(201);
            await http().post('/notes/bulk').send({ bulk: [{ name: 'b' }, { name: 'c', rank: 2 }] }).expect(201);
        });

        it('update and bulk update', async () => {
            const { body: note } = await http().post('/notes').send({ name: 'u' }).expect(201);
            await http().put(`/notes/${note.id}`).send({ rank: 'high' }).expect(400);
            await http().put('/notes/bulk').send({ bulk: [{ id: note.id, rank: 'high' }] }).expect(400);
            expect((await http().put(`/notes/${note.id}`).send({ rank: 5 }).expect(200)).body.rank).toBe(5);
            expect((await http().put('/notes/bulk').send({ bulk: [{ id: note.id, rank: 6 }] }).expect(200)).body[0].rank).toBe(6);
        });

        it('with whitelist + forbidNonWhitelisted (the README example): valid bodies pass, unknown properties are refused', async () => {
            const { body: note } = await http().post('/strict-notes').send({ name: 'a', rank: 1 }).expect(201);
            expect(note).toMatchObject({ name: 'a', rank: 1 });
            await http().post('/strict-notes').send({ name: 'a', nope: 1 }).expect(400);
            await http().post('/strict-notes/bulk').send({ bulk: [{ name: 'b' }] }).expect(201);
            await http().put(`/strict-notes/${note.id}`).send({ name: 'z' }).expect(200);
            await http().put('/strict-notes/bulk').send({ bulk: [{ id: note.id, name: 'y' }] }).expect(200);
        });

        it('a DTO that uses validation groups keeps the group rules', async () => {
            await http().post('/grouped-notes').send({}).expect(400);              // name required on create
            const { body: note } = await http().post('/grouped-notes').send({ name: 'g' }).expect(201);
            await http().put(`/grouped-notes/${note.id}`).send({ rank: 3 }).expect(200); // name optional on update
            await http().put(`/grouped-notes/${note.id}`).send({ rank: 'x' }).expect(400); // `always` rule
        });
    });

    describe('a global maxPerPage loaded after the controllers were declared', () => {
        it('applies', async () => {
            await http().get('/notes').query({ take: '100' }).expect(400);
            await http().get('/notes').query({ take: '50' }).expect(200);
        });

        it('a limit set on the controller wins', async () => {
            await http().get('/wide-notes').query({ take: '100' }).expect(200);
            await http().get('/wide-notes').query({ take: '201' }).expect(400);
        });
    });

    it('beforeCounts receives the counts request', async () => {
        service.countsRequests = [];
        await http().get('/notes/get/counts').query({ groupByKey: 'rank' }).expect(200);
        expect(service.countsRequests[0]).toMatchObject({ groupByKey: 'rank' });
    });
});
