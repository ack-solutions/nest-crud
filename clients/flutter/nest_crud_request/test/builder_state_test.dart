import 'dart:convert';

import 'package:nest_crud_request/nest_crud_request.dart';
import 'package:test/test.dart';

void main() {
  group('QueryBuilder keeps and reloads its state', () {
    test(r'a string that starts with $ is a value unless it is a known operator', () {
      final qb = QueryBuilder()
        ..where('price', r'$100')
        ..where('deletedAt', r'$isNull');
      expect(qb.toObject(nested: true)['where'], {
        'price': {r'$eq': r'$100'},
        'deletedAt': {r'$isNull': true},
      });
    });

    test('a DateTime is sent as an ISO 8601 UTC string', () {
      final at = DateTime.utc(2026, 1, 2, 3, 4, 5);
      final qb = QueryBuilder()..where('createdAt', at);
      expect(qb.toObject()['where'], r'{"createdAt":{"$eq":"2026-01-02T03:04:05.000Z"}}');
      expect(jsonDecode(qb.toJson())['where']['createdAt'][r'$eq'], '2026-01-02T03:04:05.000Z');
    });

    test('mergeOptions keeps what was built so far', () {
      final qb = QueryBuilder()
        ..where('a', 1)
        ..addRelation('posts')
        ..having('n', 2)
        ..mergeOptions({'take': 5});
      expect(qb.toObject(nested: true), {
        'take': 5,
        'where': {'a': {r'$eq': 1}},
        'relations': {'posts': true},
        'having': {'n': {r'$eq': 2}},
      });
    });

    test('mergeOptions: shallow replaces a key, deep merges maps and replaces lists', () {
      QueryBuilder base() => QueryBuilder({'select': ['a', 'b'], 'order': {'a': 'ASC'}})..where('a', 1);
      expect((base()..mergeOptions({'where': {'b': 2}})).toObject(nested: true)['where'], {'b': 2});
      final deep = (base()
            ..mergeOptions({
              'where': {'b': 2},
              'select': ['c'],
              'order': {'b': 'DESC'}
            }, deep: true))
          .toObject(nested: true);
      expect(deep, {
        'where': {'a': {r'$eq': 1}, 'b': 2},
        'select': ['c'],
        'order': {'a': 'ASC', 'b': 'DESC'},
      });
    });

    test('a query saved with toObject() or toJson() loads again unchanged', () {
      final original = QueryBuilder()
        ..addSelect(['id', 'name'])
        ..addOrder('name', OrderDirection.asc)
        ..where('a', 1)
        ..addRelation('posts', select: ['id'])
        ..addAggregate(fn: AggregateFn.count, field: 'posts.id', as: 'n')
        ..having('n', 1)
        ..setTake(10);
      final nested = original.toObject(nested: true);
      expect(QueryBuilder(original.toObject()).toObject(nested: true), nested);
      expect(QueryBuilder(Map<String, dynamic>.from(jsonDecode(original.toJson()) as Map)).toObject(nested: true), nested);
      expect(QueryBuilder(original.toObject()).toObject(), original.toObject());
    });

    test('relations may be a single name; where may be a list of conditions', () {
      expect(QueryBuilder({'relations': 'posts'}).toObject(nested: true)['relations'], {'posts': true});
      final qb = QueryBuilder({
        'where': [
          {'a': 1}
        ]
      })
        ..where('b', 2);
      expect(qb.toObject(nested: true)['where'], {
        r'$and': [
          {'a': 1}
        ],
        'b': {r'$eq': 2}
      });
    });

    test('toQueryParameters encodes lists and maps as JSON', () {
      final qb = QueryBuilder()..set('ids', [1, 2]);
      expect(qb.toQueryParameters()['ids'], '[1,2]');
    });
  });
}
