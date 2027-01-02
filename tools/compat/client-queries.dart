import 'dart:convert';
import 'package:nest_crud_request/nest_crud_request.dart';

void main() {
  final cases = <String, QueryBuilder Function()>{
    'eq + paging': () => QueryBuilder()..where('role', 'admin')..setTake(2)..setSkip(0)..addOrder('email', OrderDirection.asc),
    'operators gte/lt on number': () => QueryBuilder()..whereOp('age', WhereOperator.gte, 25)..whereOp('age', WhereOperator.lt, 40)..addOrder('email', OrderDirection.asc),
    'in + notIn': () => QueryBuilder()..whereOp('role', WhereOperator.inList, ['admin', 'editor'])..whereOp('email', WhereOperator.notIn, ['x@x.com'])..addOrder('email', OrderDirection.asc),
    'iLike + startsWith': () => QueryBuilder()..whereOp('name', WhereOperator.iLike, '%a%')..whereOp('email', WhereOperator.startsWith, 'a')..addOrder('email', OrderDirection.asc),
    'isNull flag form': () => QueryBuilder()..where('age', r'$isNull')..addOrder('email', OrderDirection.asc),
    'boolean value': () => QueryBuilder()..where('isActive', false)..addOrder('email', OrderDirection.asc),
    'or / and groups': () => QueryBuilder()..where('isActive', true)..orWhere('role', 'admin')..orWhereOp('age', WhereOperator.gt, 39)..addOrder('email', OrderDirection.asc),
    'relation with where + inner': () => QueryBuilder()..addRelation('posts', select: ['id', 'title'], where: {'status': 'published'}, joinType: 'inner')..addOrder('email', OrderDirection.asc),
    'aggregate + having + order': () => QueryBuilder()..addAggregate(fn: AggregateFn.count, field: 'posts.id', as: 'postCount')..havingOp('postCount', WhereOperator.gte, 1)..addOrder('postCount', OrderDirection.desc)..addOrder('email', OrderDirection.asc),
    'text column with digits': () => QueryBuilder()..where('code', '007'),
    'null value': () => QueryBuilder()..where('age', null)..addOrder('email', OrderDirection.asc),
    'string starting with \$': () => QueryBuilder()..where('code', r'$100'),
    'date value': () => QueryBuilder()..whereOp('createdAt', WhereOperator.lte, DateTime.utc(2099, 1, 1))..addOrder('email', OrderDirection.asc),
    'mergeOptions after where': () => QueryBuilder()..where('role', 'admin')..mergeOptions({'take': 1})..addOrder('email', OrderDirection.asc),
  };
  final out = <String, dynamic>{};
  cases.forEach((name, build) {
    try {
      out[name] = {'params': build().toObject()};
    } catch (e) {
      final text = e.toString();
      out[name] = {'error': text.length > 110 ? text.substring(0, 110) : text};
    }
  });
  print(const JsonEncoder.withIndent(' ').convert(out));
}
