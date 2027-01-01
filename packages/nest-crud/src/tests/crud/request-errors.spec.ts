import { INestApplication, ValidationPipe } from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';
import { DataSource, Repository, SelectQueryBuilder } from 'typeorm';
import request from 'supertest';

import { createCrudTestingModule } from '../helper/testing-module';
import { seedTestData } from '../helper/seed-data';
import { User } from '../helper/entities/user-test.entity';
import { CrudService } from '../../lib/service/crud-service';
import { CrudConfigService } from '../../lib/service/crud-config.service';

class UpdateUserDto { @IsOptional() @IsString() name?: string; }
class CreateUserDto { @IsString() name: string; }

const MISSING = '3f0e1a52-0000-4000-8000-000000000000';

async function boot(pipe: ValidationPipe): Promise<INestApplication> {
    const moduleRef = await createCrudTestingModule({
        entity: User, path: 'users', softDelete: true,
        dto: { create: CreateUserDto, update: UpdateUserDto },
    });
    const app = moduleRef.createNestApplication();
    app.useGlobalPipes(pipe);
    // 127.0.0.1 only: see createCrudTestApp.
    await app.listen(0, '127.0.0.1');
    await app.get(DataSource).synchronize(true);
    return app;
}

describe('bulk update with a whitelist validation pipe (update DTO has no id)', () => {
    for (const [label, pipe] of [
        ['whitelist + forbidNonWhitelisted', { whitelist: true, forbidNonWhitelisted: true, transform: true }],
        ['whitelist only', { whitelist: true, transform: true }],
    ] as const) {
        describe(label, () => {
            let app: INestApplication;
            let users: Repository<User>;
            let a: User;
            beforeAll(async () => {
                app = await boot(new ValidationPipe(pipe));
                users = app.get(DataSource).getRepository(User);
                a = await users.save(users.create({ name: 'A' }));
            });
            afterAll(async () => { await app.close(); });

            it('PUT /bulk updates the row its item id names', async () => {
                const res = await request(app.getHttpServer()).put('/users/bulk').send({ bulk: [{ id: a.id, name: 'B' }] }).expect(200);
                expect(res.body.map((u: any) => u.id)).toEqual([a.id]);
                expect((await users.findOneBy({ id: a.id }))!.name).toBe('B');
            });

            it('an item without an id is a 400', async () => {
                await request(app.getHttpServer()).put('/users/bulk').send({ bulk: [{ name: 'X' }] }).expect(400);
            });
        });
    }

    it('the single PUT /:id still refuses an id in its body', async () => {
        const app = await boot(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
        const users = app.get(DataSource).getRepository(User);
        const a = await users.save(users.create({ name: 'A' }));
        await request(app.getHttpServer()).put(`/users/${a.id}`).send({ id: a.id, name: 'B' }).expect(400);
        await app.close();
    });
});

describe('mistakes in the request answer 400, and 404s say nothing about the query', () => {
    let app: INestApplication;
    let users: Repository<User>;
    const get = (q: Record<string, string>) => request(app.getHttpServer()).get('/users').query(q);

    beforeAll(async () => {
        app = await boot(new ValidationPipe({ transform: true }));
        users = app.get(DataSource).getRepository(User);
        await seedTestData(app.get(DataSource), users);
    });
    afterAll(async () => { await app.close(); });

    it('unknown relation (top level or nested) → 400', async () => {
        expect((await get({ relations: '["nope"]' }).expect(400)).body.message).toContain("'nope'");
        await get({ relations: '["profile.nope"]' }).expect(400);
    });

    it('unknown order field → 400', async () => {
        expect((await get({ order: '{"nope":"ASC"}' }).expect(400)).body.message).toContain("'nope'");
        await get({ order: '{"nope.x":"ASC"}' }).expect(400);
        await get({ relations: '["profile"]', order: '{"profile.nope":"ASC"}' }).expect(400);
    });

    it('ordering by a relation column that is not loaded → 400 saying which relation to add', async () => {
        const res = await get({ order: '{"profile.bio":"ASC"}' }).expect(400);
        expect(res.body.message).toContain("add 'profile' to relations");
    });

    it('valid orders still work: column, loaded relation column, aggregate alias', async () => {
        await get({ order: '{"name":"DESC"}' }).expect(200);
        await get({ relations: '["profile"]', order: '{"profile.bio":"ASC"}' }).expect(200);
        const agg = await get({
            aggregates: '[{"fn":"count","field":"posts.id","as":"postCount"}]', order: '{"postCount":"DESC"}',
        }).expect(200);
        expect(agg.body.items.map((u: any) => u.postCount)).toEqual([2, 1]);
    });

    it('a read hook can still add a computed column or a join and sort by it', async () => {
        class HookService extends CrudService<User> {
            protected async beforeFindMany(qb: SelectQueryBuilder<User>) {
                return qb.addSelect(`LENGTH(${qb.alias}.name)`, 'nameLength').leftJoinAndSelect(`${qb.alias}.profile`, 'profile');
            }
        }
        const svc = new HookService(users);
        await expect(svc.findMany({ order: { nameLength: 'ASC' } } as any)).resolves.toBeTruthy();
        await expect(svc.findMany({ order: { 'profile.bio': 'ASC' } } as any)).resolves.toBeTruthy();
    });

    it('404 of delete, restore and trash has no class name and no criteria', async () => {
        const http = request(app.getHttpServer());
        for (const res of [
            await http.delete(`/users/${MISSING}`),
            await http.put(`/users/${MISSING}/restore`),
            await http.delete(`/users/${MISSING}/trash`),
        ]) {
            expect(res.status).toBe(404);
            expect(res.body.message).toBe('Record not found');
        }
    });

    it('messages.notFound sets the text of every 404', async () => {
        const original = CrudConfigService.config;
        CrudConfigService.load({ messages: { notFound: 'Nothing here' } });
        const http = request(app.getHttpServer());
        expect((await http.get(`/users/${MISSING}`)).body.message).toBe('Nothing here');
        expect((await http.delete(`/users/${MISSING}`)).body.message).toBe('Nothing here');
        CrudConfigService.config = original;
    });
});
