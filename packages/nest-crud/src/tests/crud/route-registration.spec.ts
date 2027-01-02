import { CanActivate, Controller, Injectable, INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Column, Entity, Repository } from 'typeorm';
import request from 'supertest';

import { BaseEntity } from '../../lib/base-entity';
import { Crud } from '../../lib/decorator/crud.decorator';
import { CrudService } from '../../lib/service/crud-service';

@Entity('rr_thing') class Thing extends BaseEntity { @Column({ nullable: true }) name: string; }
@Injectable() class Deny implements CanActivate { canActivate() { return false; } }
class ThingService extends CrudService<Thing> { constructor(@InjectRepository(Thing) r: Repository<Thing>) { super(r); } }

/** A handler written once on a base class and inherited by several controllers. */
class SharedList {
    constructor(public service: ThingService) {}
    async findMany(query: any) { return { ...(await this.service.findMany(query)), via: 'shared' }; }
}

@Crud({ entity: Thing, path: 'guarded', routes: { findMany: { guards: [Deny] } } } as any)
@Controller('guarded') class Guarded extends SharedList { constructor(s: ThingService) { super(s); } }

@Crud({ entity: Thing, path: 'open' } as any)
@Controller('open') class Open extends SharedList { constructor(s: ThingService) { super(s); } }

@Crud({ entity: Thing, path: 'no-trash', softDelete: false } as any)
@Controller('no-trash') class NoTrash {
    constructor(public service: ThingService) {}
    /** Not a route: soft delete is off, so nothing asked for a restore endpoint. */
    async restore() { return 'internal'; }
    async deleteFromTrashMany() { return 'internal'; }
}

@Crud({ entity: Thing, path: 'trash', softDelete: true } as any)
@Controller('trash') class WithTrash {
    constructor(public service: ThingService) {}
    async restore(id: string) { return { overridden: id }; }
}

describe('route registration', () => {
    let app: INestApplication;
    const http = () => request(app.getHttpServer());
    const id = '3f0e1a52-0000-4000-8000-000000000000';

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
            imports: [TypeOrmModule.forRoot({ type: 'sqljs', entities: [Thing], synchronize: true } as any), TypeOrmModule.forFeature([Thing])],
            controllers: [Guarded, Open, NoTrash, WithTrash], providers: [ThingService, Deny],
        }).compile();
        app = moduleRef.createNestApplication();
        await app.listen(0, '127.0.0.1');
    });
    afterAll(() => app.close());

    it('a handler inherited from a base class is a route of every controller that inherits it, each with its own guards', async () => {
        await http().get('/guarded').expect(403);
        expect((await http().get('/open').expect(200)).body.via).toBe('shared');
    });

    it('each of those controllers has its own Swagger operation', () => {
        const doc: any = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('t').build());
        expect(doc.paths['/guarded'].get.operationId).not.toBe(doc.paths['/open'].get.operationId);
    });

    it('with soft delete off, a method named like a trash route is not a route', async () => {
        await http().put(`/no-trash/${id}/restore`).expect(404);
        await http().delete('/no-trash/trash/bulk').query({ ids: id }).expect(404);
    });

    it('with soft delete on, a method of that name still overrides the generated route', async () => {
        expect((await http().put(`/trash/${id}/restore`).expect(200)).body).toEqual({ overridden: id });
    });
});
