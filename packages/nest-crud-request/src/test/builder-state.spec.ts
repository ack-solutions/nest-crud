import { QueryBuilder } from '../lib/query-builder';
import { OrderDirectionEnum } from '../lib/types';

describe('QueryBuilder keeps and reloads its state', () => {
    it('where(field, undefined) adds no condition; null still means "is empty"', () => {
        const qb = new QueryBuilder({}).where('status', undefined).where('deletedAt', null).where('role', 'admin');
        expect(qb.toObject(true).where).toEqual({ deletedAt: { $eq: null }, role: { $eq: 'admin' } });
        expect(new QueryBuilder({}).where('status', undefined).toObject(true).where).toBeUndefined();
    });

    it('a string that starts with $ is a value unless it is a known operator', () => {
        const qb = new QueryBuilder({}).where('price', '$100').where('deletedAt', '$isNull');
        expect(qb.toObject(true).where).toEqual({ price: { $eq: '$100' }, deletedAt: { $isNull: true } });
    });

    it('mergeOptions keeps what was built so far', () => {
        const qb = new QueryBuilder({}).where('a', 1).addRelation('posts').having('n', 2).mergeOptions({ take: 5 });
        expect(qb.toObject(true)).toEqual({ take: 5, where: { a: { $eq: 1 } }, relations: { posts: true }, having: { n: { $eq: 2 } } });
    });

    it('mergeOptions: shallow replaces a key, deep merges objects and replaces arrays', () => {
        const base = () => new QueryBuilder({ select: ['a', 'b'], order: { a: OrderDirectionEnum.ASC } }).where('a', 1);
        expect(base().mergeOptions({ where: { b: 2 } }).toObject(true).where).toEqual({ b: 2 });
        const deep = base().mergeOptions({ where: { b: 2 }, select: ['c'], order: { b: OrderDirectionEnum.DESC } }, true).toObject(true);
        expect(deep).toEqual({ where: { a: { $eq: 1 }, b: 2 }, select: ['c'], order: { a: 'ASC', b: 'DESC' } });
    });

    it('a query saved with toObject() or toJson() loads again unchanged', () => {
        const original = new QueryBuilder({})
            .addSelect(['id', 'name']).addOrder('name', OrderDirectionEnum.ASC).where('a', 1)
            .addRelation('posts', ['id']).addAggregate({ fn: 'count', field: 'posts.id', as: 'n' } as any)
            .having('n', 1).setTake(10);
        const nested = original.toObject(true);
        expect(new QueryBuilder(original.toObject() as any).toObject(true)).toEqual(nested);
        expect(new QueryBuilder(JSON.parse(original.toJson())).toObject(true)).toEqual(nested);
        expect(new QueryBuilder(original.toObject() as any).toObject()).toEqual(original.toObject());
    });

    it('options are copied, never changed', () => {
        const options = { where: { a: 1 }, relations: { posts: true }, select: ['id'] } as any;
        const snapshot = JSON.stringify(options);
        new QueryBuilder(options).where('b', 2).addRelation('profile').addSelect('name');
        expect(JSON.stringify(options)).toBe(snapshot);
    });

    it('relations may be a single name; where may be a list of conditions', () => {
        expect(new QueryBuilder({ relations: 'posts' } as any).toObject(true).relations).toEqual({ posts: true });
        const qb = new QueryBuilder({ where: [{ a: 1 }] } as any).where('b', 2);
        expect(qb.toObject(true).where).toEqual({ $and: [{ a: 1 }], b: { $eq: 2 } });
    });
});
