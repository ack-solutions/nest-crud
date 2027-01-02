import 'reflect-metadata';
import { readFileSync, writeFileSync } from 'fs';
import { Controller, Injectable, Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { InjectRepository, TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import { IsBoolean, IsInt, IsOptional, IsString } from 'class-validator';
import { Column, Entity, JoinColumn, ManyToOne, OneToMany, Repository, SelectQueryBuilder } from 'typeorm';
import { BaseEntity, BaseEntityWithOrder, Crud, CrudService } from '@ackplus/nest-crud';

// ---- An application as someone would have written it for 2.6.x ----
@Entity('ca_user')
class User extends BaseEntity {
    @Column() email: string;
    @Column({ nullable: true }) name: string;
    @Column({ type: 'int', nullable: true }) age: number;
    @Column({ default: 'user' }) role: string;
    @Column({ default: true }) isActive: boolean;
    @Column({ nullable: true }) code: string;
    @Column({ nullable: true }) password: string;
    @OneToMany(() => Post, (p: any) => p.author) posts: any[];
}
@Entity('ca_post')
class Post extends BaseEntity {
    @Column() title: string;
    @Column({ default: 'draft' }) status: string;
    @Column({ type: 'int', default: 0 }) likes: number;
    @Column({ nullable: true }) authorId: string;
    @ManyToOne(() => User, (u) => u.posts) @JoinColumn({ name: 'authorId' }) author: any;
    @OneToMany(() => Comment, (c: any) => c.post) comments: any[];
}
@Entity('ca_comment')
class Comment extends BaseEntity {
    @Column() text: string;
    @Column({ nullable: true }) postId: string;
    @ManyToOne(() => Post, (p) => p.comments) @JoinColumn({ name: 'postId' }) post: any;
}
@Entity('ca_task')
class Task extends BaseEntityWithOrder { @Column() title: string; }

class CreateUserDto {
    @IsString() email: string;
    @IsOptional() @IsString() name?: string;
    @IsOptional() @IsInt() age?: number;
    @IsOptional() @IsString() role?: string;
    @IsOptional() @IsBoolean() isActive?: boolean;
    @IsOptional() @IsString() code?: string;
    @IsOptional() @IsString() password?: string;
}
class UpdateUserDto {
    @IsOptional() @IsString() name?: string;
    @IsOptional() @IsInt() age?: number;
    @IsOptional() @IsString() role?: string;
    @IsOptional() @IsBoolean() isActive?: boolean;
}

@Injectable() class UserService extends CrudService<User> { constructor(@InjectRepository(User) r: Repository<User>) { super(r); } }
@Injectable() class PostService extends CrudService<Post> {
    constructor(@InjectRepository(Post) r: Repository<Post>) { super(r); }
    // a typical read hook: hide one kind of row
    protected async beforeFindMany(qb: SelectQueryBuilder<Post>) { return qb.andWhere(`${qb.alias}.status != :hidden`, { hidden: 'secret' }); }
}
@Injectable() class TaskService extends CrudService<Task> { constructor(@InjectRepository(Task) r: Repository<Task>) { super(r); } }

@Crud({ entity: User, path: 'users', softDelete: true, hiddenFields: ['password'], maxPerPage: 50, dto: { create: CreateUserDto, update: UpdateUserDto } } as any)
@Controller('users') class UserController { constructor(public service: UserService) {} }
@Crud({ entity: Post, path: 'posts' } as any)
@Controller('posts') class PostController { constructor(public service: PostService) {} }
@Crud({ entity: Task, path: 'tasks' } as any)
@Controller('tasks') class TaskController { constructor(public service: TaskService) {} }

const [, , dbName = 'sqljs', pipeMode = 'nopipe', outFile = 'out.json', queriesDir = '.'] = process.argv;
const db: any = dbName === 'mysql' ? { type: 'mysql', url: process.env.TEST_MYSQL_URL }
    : dbName === 'postgres' ? { type: 'postgres', url: process.env.TEST_PG_URL } : { type: 'sqljs' };

@Module({
    imports: [TypeOrmModule.forRoot({ ...db, entities: [User, Post, Comment, Task], synchronize: true, dropSchema: true }), TypeOrmModule.forFeature([User, Post, Comment, Task])],
    controllers: [UserController, PostController, TaskController], providers: [UserService, PostService, TaskService],
})
class AppModule {}

const U = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const P = (n: number) => `00000000-0000-4000-8000-0000000000a${n}`;
const T = (n: number) => `00000000-0000-4000-8000-0000000000c${n}`;
const MISSING = '00000000-0000-4000-8000-0000000000ff';
const KNOWN = new Set([1, 2, 3, 4, 5].flatMap((n) => [U(n), P(n), T(n)]).concat(MISSING));

/** Ids created during the run and timestamps differ between runs: replace them. */
function normalize(value: any): any {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v)]));
    if (typeof value === 'string') {
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return KNOWN.has(value) ? value : '<new-id>';
        if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)) return '<date>';
    }
    return value;
}

(async () => {
    const app = await NestFactory.create(AppModule, { logger: false });
    if (pipeMode === 'pipe') app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    const doc: any = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('t').build());
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const users: Repository<User> = app.get(getRepositoryToken(User));
    const posts: Repository<Post> = app.get(getRepositoryToken(Post));
    const comments: Repository<Comment> = app.get(getRepositoryToken(Comment));
    const tasks: Repository<Task> = app.get(getRepositoryToken(Task));

    const seed = async () => {
        for (const r of [comments, posts, tasks, users]) await r.createQueryBuilder().delete().execute();
        await users.save([
            { id: U(1), email: 'alice@a.com', name: 'Alice', age: 30, role: 'admin', isActive: true, code: '007', password: 'h1' },
            { id: U(2), email: 'bob@a.com', name: 'Bob', age: 25, role: 'user', isActive: true, code: '7', password: 'h2' },
            { id: U(3), email: 'carol@a.com', name: 'Carol', age: 40, role: 'user', isActive: false, code: 'true', password: 'h3' },
            { id: U(4), email: 'dave@a.com', name: 'Dave', age: null as any, role: 'editor', isActive: true, code: 'null', password: 'h4' },
            { id: U(5), email: 'erin@a.com', name: 'erin', age: 25, role: 'user', isActive: true, code: '$100', password: 'h5' },
        ] as any);
        await users.softDelete(U(5));
        await posts.save([
            { id: P(1), title: 'a1', status: 'published', likes: 10, authorId: U(1) }, { id: P(2), title: 'a2', status: 'draft', likes: 5, authorId: U(1) },
            { id: P(3), title: 'b1', status: 'published', likes: 20, authorId: U(2) }, { id: P(4), title: 's1', status: 'secret', likes: 1, authorId: U(2) },
        ] as any);
        await comments.save([{ id: '00000000-0000-4000-8000-0000000000b1', text: 'c', postId: P(1) }] as any);
        await tasks.save([{ id: T(1), title: 't1', order: 0 }, { id: T(2), title: 't2', order: 1 }, { id: T(3), title: 't3', order: 2 }] as any);
    };

    const results: Record<string, any> = {};
    const call = async (name: string, method: string, path: string, body?: any) => {
        try {
            const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
            const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { json = text; }
            results[name] = { status: res.status, body: normalize(json) };
        } catch (e: any) { results[name] = { status: 'network-error', body: String(e) }; }
    };
    const qs = (o: Record<string, any>) => '?' + Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(typeof v === 'string' ? v : JSON.stringify(v))}`).join('&');
    const W = (where: any, extra: any = {}) => '/users' + qs({ where, order: { email: 'ASC' }, ...extra });

    await seed();
    // ---------- reads ----------
    await call('list: plain', 'GET', '/users' + qs({ order: { email: 'ASC' } }));
    await call('list: no order (natural order)', 'GET', '/users');
    await call('list: take/skip', 'GET', '/users' + qs({ take: '2', skip: '1', order: { email: 'ASC' } }));
    await call('list: limit/offset aliases', 'GET', '/users?limit=2&offset=1&order=' + encodeURIComponent('{"email":"ASC"}'));
    await call('list: order with ties (role), page 1', 'GET', '/users' + qs({ order: { role: 'ASC' }, take: '2' }));
    await call('list: order with ties (role), page 2', 'GET', '/users' + qs({ order: { role: 'ASC' }, take: '2', skip: '2' }));
    await call('list: multi order', 'GET', '/users' + qs({ order: { role: 'DESC', email: 'ASC' } }));
    await call('list: select', 'GET', '/users' + qs({ select: ['email', 'age'], order: { email: 'ASC' } }));
    await call('list: select hidden column', 'GET', '/users' + qs({ select: ['email', 'password'], order: { email: 'ASC' } }));
    await call('list: relations array', 'GET', '/users' + qs({ relations: ['posts'], order: { email: 'ASC' } }));
    await call('list: relations nested', 'GET', '/users' + qs({ relations: ['posts.comments'], order: { email: 'ASC' } }));
    await call('list: relations object select/where/inner', 'GET', '/users' + qs({ relations: [{ posts: { select: ['title'], where: { status: 'published' }, joinType: 'inner' } }], order: { email: 'ASC' } }));
    await call('list: take above maxPerPage', 'GET', '/users?take=51');
    await call('list: take = maxPerPage', 'GET', '/users?take=50&order=' + encodeURIComponent('{"email":"ASC"}'));
    await call('list: negative skip', 'GET', '/users?skip=-3&order=' + encodeURIComponent('{"email":"ASC"}'));
    await call('list: withDeleted', 'GET', '/users' + qs({ withDeleted: 'true', order: { email: 'ASC' } }));
    await call('list: onlyDeleted', 'GET', '/users' + qs({ onlyDeleted: 'true' }));
    await call('list: read hook applies', 'GET', '/posts' + qs({ order: { title: 'ASC' } }));
    await call('findAll route', 'GET', '/users/all' + qs({ order: { email: 'ASC' } }));

    const ops: Array<[string, string, any]> = [
        ['role', '$eq', 'admin'], ['role', '$ne', 'user'], ['name', '$ieq', 'ALICE'], ['age', '$gt', 25], ['age', '$gte', 25], ['age', '$lt', 30], ['age', '$lte', 30],
        ['name', '$like', 'A%'], ['name', '$notLike', 'A%'], ['name', '$iLike', 'a%'], ['name', '$notIlike', 'a%'], ['name', '$startsWith', 'Al'], ['name', '$endsWith', 'e'],
        ['name', '$iStartsWith', 'AL'], ['name', '$iEndsWith', 'E'], ['role', '$in', ['admin', 'editor']], ['role', '$notIn', ['admin']], ['role', '$inL', ['ADMIN']], ['role', '$notinL', ['ADMIN']],
        ['age', '$isNull', true], ['age', '$isNotNull', true], ['age', '$between', [25, 30]], ['age', '$notBetween', [25, 30]], ['isActive', '$isTrue', true], ['isActive', '$isFalse', true],
        ['posts', '$exists', true], ['posts', '$notExists', true],
    ];
    for (const [field, op, value] of ops) await call(`where: ${field} ${op} ${JSON.stringify(value)}`, 'GET', W({ [field]: { [op]: value } }));
    await call('where: bare equality', 'GET', W({ role: 'admin' }));
    await call('where: $and/$or nesting', 'GET', W({ $or: [{ role: 'admin' }, { $and: [{ isActive: false }, { age: { $gte: 30 } }] }] }));
    await call('where: root array', 'GET', W([{ isActive: true }, { role: 'user' }]));
    await call('where: relation column, relation loaded', 'GET', W({ 'posts.status': 'published' }, { relations: ['posts'] }));
    await call('where: relation column, relation NOT loaded', 'GET', W({ 'posts.status': 'published' }));
    await call('where: unknown field', 'GET', W({ nope: 1 }));
    await call('where: hidden field', 'GET', W({ password: 'h1' }));
    await call('where: unknown operator', 'GET', W({ role: { $nope: 1 } }));
    await call('where: number as numeric string (JSON)', 'GET', W({ age: '25' }));
    await call('where: bracket notation number', 'GET', '/users?where[age][$gte]=30&order=' + encodeURIComponent('{"email":"ASC"}'));
    await call('where: bracket notation boolean', 'GET', '/users?where[isActive]=false');
    await call('where: bracket notation null', 'GET', '/users?where[age]=null');
    await call('where: text column digits "007"', 'GET', W({ code: '007' }));
    await call('where: text column digits "7"', 'GET', W({ code: '7' }));
    await call('where: text column number 7', 'GET', W({ code: 7 }));
    await call('where: text column word "true"', 'GET', W({ code: 'true' }));
    await call('where: text column word "null"', 'GET', W({ code: 'null' }));
    await call('where: text column "$100"', 'GET', W({ code: '$100' }, { withDeleted: 'true' }));
    await call('where: real null', 'GET', W({ age: null }));
    await call('where: $ne null', 'GET', W({ age: { $ne: null } }));
    await call('where: $isNull false', 'GET', W({ age: { $isNull: false } }));
    await call('where: array as value', 'GET', W({ role: ['admin', 'editor'] }));
    await call('where: empty condition {} (old clients, undefined filter)', 'GET', W({ role: {} }));
    await call('where: number column, not a number', 'GET', W({ age: 'abc' }));
    await call('where: boolean column, not a boolean', 'GET', W({ isActive: 'maybe' }));
    await call('where: date column, not a date', 'GET', W({ createdAt: { $gte: 'soon' } }));
    await call('where: date column ISO', 'GET', W({ createdAt: { $lte: '2099-01-01T00:00:00.000Z' } }));
    await call('where: id not a uuid', 'GET', W({ id: 'abc' }));
    await call('where: object as value on text column', 'GET', W({ role: { $eq: { a: 1 } } }));
    await call('order: unknown field', 'GET', '/users' + qs({ order: { nope: 'ASC' } }));
    await call('order: bad direction', 'GET', '/users' + qs({ order: { email: 'sideways' } }));
    await call('order: lower-case direction', 'GET', '/users' + qs({ order: { email: 'desc' } }));
    await call('order: relation column, relation loaded', 'GET', '/posts' + qs({ relations: ['author'], order: { 'author.email': 'ASC', title: 'ASC' } }));
    await call('relations: unknown', 'GET', '/users' + qs({ relations: ['nope'] }));
    await call('select: unknown field', 'GET', '/users' + qs({ select: ['nope'] }));
    await call('malformed JSON in where', 'GET', '/users?where=' + encodeURIComponent('{bad'));
    await call('aggregate: count + sum, order by alias', 'GET', '/users' + qs({ aggregates: [{ fn: 'count', field: 'posts.id', as: 'n' }, { fn: 'sum', field: 'posts.likes', as: 'likes' }], order: { n: 'DESC', email: 'ASC' } }));
    await call('aggregate: having', 'GET', '/users' + qs({ aggregates: [{ fn: 'count', field: 'posts.id', as: 'n' }], having: { n: { $gte: 2 } } }));
    await call('aggregate: per-aggregate where', 'GET', '/users' + qs({ aggregates: [{ fn: 'count', field: 'posts.id', as: 'n', where: { status: 'published' } }], order: { email: 'ASC' } }));
    await call('aggregate: order by to-one column', 'GET', '/posts' + qs({ aggregates: [{ fn: 'count', field: 'comments.id', as: 'n' }], order: { 'author.email': 'ASC', title: 'ASC' } }));
    await call('counts: total', 'GET', '/users/get/counts');
    await call('counts: groupByKey', 'GET', '/users/get/counts?groupByKey=role');
    await call('counts: groupByKey + sum', 'GET', '/posts/get/counts?groupByKey=status&sum=likes');
    await call('counts: filter as JSON string', 'GET', '/users/get/counts' + qs({ filter: { where: { role: 'user' }, withDeleted: true } }));
    await call('counts: group by hidden column', 'GET', '/users/get/counts?groupByKey=password');
    await call('counts: filter joining to-many', 'GET', '/users/get/counts' + qs({ filter: { relations: ['posts'] } }));
    await call('findOne', 'GET', `/users/${U(1)}`);
    await call('findOne: with relations', 'GET', `/users/${U(1)}` + qs({ relations: ['posts'] }));
    await call('findOne: missing', 'GET', `/users/${MISSING}`);
    await call('findOne: not a uuid', 'GET', '/users/abc');
    await call('findOne: soft-deleted', 'GET', `/users/${U(5)}`);
    await call('findOne: soft-deleted withDeleted', 'GET', `/users/${U(5)}?withDeleted=true`);

    // ---------- queries built by each client version ----------
    for (const kind of ['js', 'dart']) for (const v of ['2.5.2', '2.6.2', 'new']) {
        const file = `${queriesDir}/queries-${kind}-${v}.json`;
        const queries = JSON.parse(readFileSync(file, 'utf8'));
        for (const [name, q] of Object.entries<any>(queries)) {
            if (q.error) { results[`client ${kind} ${v}: ${name}`] = { status: 'client-threw', body: q.error }; continue; }
            await call(`client ${kind} ${v}: ${name}`, 'GET', '/users' + qs(q.params));
        }
    }

    // ---------- writes (each group starts from the same data) ----------
    await call('create: valid (DTO)', 'POST', '/users', { email: 'new@a.com', name: 'New', age: 20 });
    await call('create: invalid type (DTO)', 'POST', '/users', { email: 'x@a.com', age: 'old' });
    await call('create: missing required (DTO)', 'POST', '/users', { name: 'No email' });
    await call('create: unknown property (DTO)', 'POST', '/users', { email: 'u@a.com', nope: 1 });
    await call('create: body id of an existing row (DTO)', 'POST', '/users', { id: U(1), email: 'dup@a.com' });
    await call('create: no DTO', 'POST', '/posts', { title: 'p-new', likes: 3, authorId: U(1) });
    await call('create: no DTO, wrong type', 'POST', '/posts', { title: 'p-bad', likes: 'many' });
    await call('create: empty body', 'POST', '/posts', {});
    await call('createMany: valid (DTO)', 'POST', '/users/bulk', { bulk: [{ email: 'b1@a.com' }, { email: 'b2@a.com', age: 9 }] });
    await call('createMany: one invalid item (DTO)', 'POST', '/users/bulk', { bulk: [{ email: 'b3@a.com' }, { email: 5 }] });
    await call('createMany: no DTO', 'POST', '/posts/bulk', { bulk: [{ title: 'pb1' }, { title: 'pb2', likes: 2 }] });
    await call('createMany: empty', 'POST', '/users/bulk', { bulk: [] });
    await seed();
    await call('update: valid (DTO)', 'PUT', `/users/${U(2)}`, { name: 'Bobby', age: 26 });
    await call('update: invalid type (DTO)', 'PUT', `/users/${U(2)}`, { age: 'old' });
    await call('update: id in body (DTO)', 'PUT', `/users/${U(2)}`, { id: U(1), name: 'Swap' });
    await call('update: missing row', 'PUT', `/users/${MISSING}`, { name: 'x' });
    await call('update: no DTO', 'PUT', `/posts/${P(1)}`, { likes: 11 });
    await call('updateMany: with ids (DTO)', 'PUT', '/users/bulk', { bulk: [{ id: U(1), name: 'A1' }, { id: U(2), name: 'B1' }] });
    await call('updateMany: unknown id is skipped (DTO)', 'PUT', '/users/bulk', { bulk: [{ id: MISSING, name: 'x' }, { id: U(3), name: 'C1' }] });
    await call('updateMany: item without id (DTO)', 'PUT', '/users/bulk', { bulk: [{ name: 'no id' }] });
    await call('updateMany: invalid item (DTO)', 'PUT', '/users/bulk', { bulk: [{ id: U(1), age: 'old' }] });
    await call('updateMany: no DTO', 'PUT', '/posts/bulk', { bulk: [{ id: P(1), likes: 12 }, { id: P(2), likes: 6 }] });
    await call('updateMany: no DTO, item without id', 'PUT', '/posts/bulk', { bulk: [{ likes: 1 }] });
    await call('reorder', 'PUT', '/tasks/reorder', { ids: [T(3), T(1), T(2)] });
    await call('reorder: result', 'GET', '/tasks' + qs({ order: { order: 'ASC' } }));
    await seed();
    await call('delete: soft', 'DELETE', `/users/${U(2)}`);
    await call('delete: missing (message)', 'DELETE', `/users/${MISSING}`);
    await call('delete: not a uuid', 'DELETE', '/users/abc');
    await call('restore', 'PUT', `/users/${U(2)}/restore`);
    await call('restore: missing (message)', 'PUT', `/users/${MISSING}/restore`);
    await call('deleteFromTrash: missing (message)', 'DELETE', `/users/${MISSING}/trash`);
    await call('deleteMany: one id', 'DELETE', `/users/delete/bulk?ids=${U(3)}`);
    await call('deleteMany: several ids', 'DELETE', `/users/delete/bulk?ids=${U(1)}&ids=${U(4)}`);
    await call('deleteMany: no ids', 'DELETE', '/users/delete/bulk');
    await call('restoreMany', 'PUT', '/users/restore/bulk', { ids: [U(1), U(3)] });
    await call('deleteFromTrashMany', 'DELETE', `/users/trash/bulk?ids=${U(5)}`);
    await call('after deletes: list withDeleted', 'GET', '/users' + qs({ withDeleted: 'true', order: { email: 'ASC' } }));
    await call('hard delete (softDelete off)', 'DELETE', `/posts/${P(4)}`);
    await call('trash route without softDelete', 'PUT', `/posts/${P(1)}/restore`);

    // ---------- the API surface ----------
    const routes: string[] = [];
    for (const [path, methods] of Object.entries<any>(doc.paths)) for (const m of Object.keys(methods)) routes.push(`${m.toUpperCase()} ${path}`);
    results['surface: routes'] = { status: 'n/a', body: routes.sort() };
    results['surface: list query parameters'] = { status: 'n/a', body: (doc.paths['/users'].get.parameters || []).map((p: any) => p.name).sort() };
    results['surface: id parameter'] = { status: 'n/a', body: doc.paths['/users/{id}'].get.parameters.find((p: any) => p.name === 'id')?.schema };
    results['surface: take parameter'] = { status: 'n/a', body: (doc.paths['/users'].get.parameters || []).find((p: any) => p.name === 'take')?.schema };
    results['surface: schemas'] = { status: 'n/a', body: Object.keys(doc.components?.schemas || {}).sort() };
    const pkg = require('@ackplus/nest-crud');
    results['surface: package exports'] = { status: 'n/a', body: Object.keys(pkg).sort() };

    await app.close();
    writeFileSync(outFile, JSON.stringify(results, null, 1));
    console.log(`${dbName}/${pipeMode}: ${Object.keys(results).length} results -> ${outFile}`);
    process.exit(0);
})();
