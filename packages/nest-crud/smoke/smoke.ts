/**
 * Smoke test of the BUILT package in plain Node (no Jest): boots a real Nest app with
 * generated CRUD routes, builds the Swagger document and calls the routes over HTTP.
 *
 *   pnpm -C packages/nest-crud build && pnpm -C packages/nest-crud smoke
 *   SMOKE_DB=mysql TEST_MYSQL_URL=... pnpm -C packages/nest-crud smoke     (or postgres + TEST_PG_URL)
 *
 * CI also runs it against the newest NestJS / TypeORM / class-validator. Jest can't do
 * that part: NestJS 12 ships as ES modules, which this CommonJS build loads through
 * Node's require() (Node >= 20.19), but Jest's own module loader does not.
 */
import 'reflect-metadata';
import { Controller, Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { IsOptional, IsString } from 'class-validator';
import { Column, Entity, JoinColumn, ManyToOne, OneToMany, Repository } from 'typeorm';
import { BaseEntity, Crud, CrudHidden, CrudService } from '../dist';

@Entity('s_owner') class Owner extends BaseEntity {
    @Column() name: string;
    @OneToMany(() => Item, (i: any) => i.owner) items: any[];
}
@Entity('s_item') class Item extends BaseEntity {
    @Column({ name: 'item_code' }) code: string;
    @Column({ default: 0 }) qty: number;
    @CrudHidden() @Column({ nullable: true }) secret: string;
    @Column({ name: 'owner_id', nullable: true }) ownerId: string;
    @ManyToOne(() => Owner, (o) => o.items) @JoinColumn({ name: 'owner_id' }) owner: Owner;
}
class CreateItemDto { @IsString() code: string; @IsOptional() qty?: number; @IsOptional() ownerId?: string; @IsOptional() secret?: string; }
class OwnerDto { @IsString() name: string; }
class UpdateItemDto { @IsOptional() @IsString() code?: string; @IsOptional() qty?: number; }

class ItemService extends CrudService<Item> { constructor(@InjectRepository(Item) repo: Repository<Item>) { super(repo); } }
class OwnerService extends CrudService<Owner> { constructor(@InjectRepository(Owner) repo: Repository<Owner>) { super(repo); } }

@Crud({ entity: Item, path: 'items', softDelete: true, dto: { create: CreateItemDto, update: UpdateItemDto } } as any)
@Controller('items') class ItemController { constructor(public service: ItemService) {} }
@Crud({ entity: Owner, path: 'owners', dto: { create: OwnerDto, update: OwnerDto } } as any)
@Controller('owners') class OwnerController { constructor(public service: OwnerService) {} }

const db: any = process.env.SMOKE_DB === 'mysql' ? { type: 'mysql', url: process.env.TEST_MYSQL_URL }
    : process.env.SMOKE_DB === 'postgres' ? { type: 'postgres', url: process.env.TEST_PG_URL } : { type: 'sqljs' };
@Module({
    imports: [TypeOrmModule.forRoot({ ...db, entities: [Owner, Item], synchronize: true, dropSchema: true }), TypeOrmModule.forFeature([Owner, Item])],
    controllers: [ItemController, OwnerController], providers: [ItemService, OwnerService],
}) class AppModule {}

(async () => {
    const results: Array<[string, boolean, string]> = [];
    const check = (label: string, ok: boolean, detail: any = '') => results.push([label, ok, ok ? '' : JSON.stringify(detail).slice(0, 200)]);
    const app = await NestFactory.create(AppModule, { logger: ['error'] });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('t').build());
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const call = async (method: string, path: string, body?: any) => {
        const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { json = text; }
        return { status: res.status, body: json };
    };
    const q = (o: Record<string, any>) => '?' + Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(typeof v === 'string' ? v : JSON.stringify(v))}`).join('&');
    try {
        check('swagger document has the generated routes', !!doc.paths['/items'] && !!doc.paths['/items/{id}'] && !!doc.paths['/items/bulk'], Object.keys(doc.paths));
        const owner = await call('POST', '/owners', { name: 'Ann' });
        check('POST create', owner.status === 201 && !!owner.body.id, owner);
        const bulk = await call('POST', '/items/bulk', { bulk: [{ code: '007', qty: 1, ownerId: owner.body.id, secret: 's' }, { code: '7', qty: 2, ownerId: owner.body.id }, { code: 'abc', qty: 3 }] });
        check('POST bulk create', bulk.status === 201 && bulk.body.length === 3, bulk);
        check('validation rejects an unknown property', (await call('POST', '/items', { code: 'x', nope: 1 })).status === 400);
        const list = await call('GET', '/items' + q({ where: { code: '7' } }));
        check('filter on a renamed text column matches exactly', list.status === 200 && list.body.total === 1 && list.body.items[0].code === '7', list);
        check('hidden column is not returned', !('secret' in list.body.items[0]), list.body.items[0]);
        const rel = await call('GET', '/items' + q({ relations: ['owner'], where: { 'owner.name': 'Ann' }, order: { qty: 'DESC' }, take: '1' }));
        check('relation join + filter + order + page', rel.status === 200 && rel.body.total === 2 && rel.body.items.length === 1 && rel.body.items[0].owner.name === 'Ann', rel);
        const agg = await call('GET', '/owners' + q({ aggregates: [{ fn: 'sum', field: 'items.qty', as: 'total' }], having: { total: { $gte: 3 } }, order: { total: 'DESC' } }));
        check('aggregate + having', agg.status === 200 && agg.body.items[0].total === 3, agg);
        const exists = await call('GET', '/owners' + q({ where: { items: { $exists: true } } }));
        check('$exists', exists.status === 200 && exists.body.total === 1, exists);
        const counts = await call('GET', '/items/get/counts' + q({ groupByKey: 'ownerId', sum: 'qty' }));
        check('counts grouped + sum', counts.status === 200 && counts.body.total === 3 && counts.body.sum.qty === 6, counts);
        check('counts by a hidden column is refused', (await call('GET', '/items/get/counts?groupByKey=secret')).status === 400);
        const id = bulk.body[0].id;
        const one = await call('GET', `/items/${id}` + q({ relations: ['owner'] }));
        check('GET one with relation', one.status === 200 && one.body.owner.name === 'Ann', one);
        const upd = await call('PUT', `/items/${id}`, { qty: 9 });
        check('PUT update', upd.status === 200 && upd.body.qty === 9, upd);
        const bupd = await call('PUT', '/items/bulk', { bulk: [{ id, qty: 10 }] });
        check('PUT bulk update under a strict whitelist pipe', bupd.status === 200 && bupd.body[0]?.qty === 10, bupd);
        check('bad relation is a 400', (await call('GET', '/items' + q({ relations: ['nope'] }))).status === 400);
        const del = await call('DELETE', `/items/${id}`);
        check('DELETE soft delete', del.status === 200 && del.body.success === true, del);
        const trash = await call('GET', '/items' + q({ onlyDeleted: 'true' }));
        check('trash list', trash.status === 200 && trash.body.total === 1, trash);
        const restore = await call('PUT', `/items/${id}/restore`);
        check('restore', restore.status === 200, restore);
        const gone = await call('DELETE', '/items/3f0e1a52-0000-4000-8000-000000000000');
        check('404 text', gone.status === 404 && gone.body.message === 'Record not found', gone);
        const delMany = await call('DELETE', '/items/delete/bulk', { ids: [bulk.body[1].id] });
        check('bulk delete', delMany.status === 200, delMany);
    } catch (e: any) { check('smoke ran to the end', false, String(e?.stack ?? e)); }
    await app.close();
    const v = (n: string) => { try { return JSON.parse(require('fs').readFileSync(require('path').join(process.cwd(), 'node_modules', n, 'package.json'), 'utf8')).version; } catch { return '?'; } };
    console.log(`nest ${v('@nestjs/common')} | swagger ${v('@nestjs/swagger')} | nest-typeorm ${v('@nestjs/typeorm')} | typeorm ${v('typeorm')} | class-validator ${v('class-validator')} | node ${process.version} | db ${db.type}`);
    for (const [label, ok, detail] of results) console.log((ok ? '  ok    ' : '  FAIL  ') + label + (detail ? '  ' + detail : ''));
    console.log(results.every((r) => r[1]) ? 'ALL PASSED' : 'FAILURES: ' + results.filter((r) => !r[1]).length);
    process.exit(results.every((r) => r[1]) ? 0 : 1);
})();
