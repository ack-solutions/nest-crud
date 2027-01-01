import 'dart:convert';
import 'dart:io';

import 'package:nest_crud_request/nest_crud_request.dart';
import 'package:test/test.dart';

/// The contract shared with the JavaScript client: clients/fixtures/query-cases.json.
/// Add a case there, not here, so both builders are held to it.
dynamic _revive(dynamic value) {
  if (value is List) return value.map(_revive).toList();
  if (value is Map) {
    if (value.length == 1 && value.containsKey(r'$date')) return DateTime.parse(value[r'$date'] as String);
    return value.map((key, v) => MapEntry(key as String, _revive(v)));
  }
  return value;
}

WhereOperator _op(String token) => WhereOperator.values.firstWhere((o) => o.value == token);
Map<String, dynamic> _map(dynamic value) => Map<String, dynamic>.from(value as Map);

QueryBuilder _build(List<dynamic> ops) {
  final hasOptions = ops.isNotEmpty && ops.first['op'] == 'options';
  final qb = QueryBuilder(hasOptions ? _map(_revive(ops.first['value'])) : null);
  for (final step in hasOptions ? ops.skip(1) : ops) {
    final value = _revive(step['value']);
    final field = step['field'] as String?;
    switch (step['op'] as String) {
      case 'where':
        qb.where(field!, value);
      case 'andWhere':
        qb.andWhere(field!, value);
      case 'orWhere':
        qb.orWhere(field!, value);
      case 'whereOp':
        qb.whereOp(field!, _op(step['operator'] as String), value);
      case 'andWhereOp':
        qb.andWhereOp(field!, _op(step['operator'] as String), value);
      case 'orWhereOp':
        qb.orWhereOp(field!, _op(step['operator'] as String), value);
      case 'whereRaw':
        qb.whereRaw(_map(value));
      case 'relation':
        qb.addRelation(step['name'] as String,
            select: (step['select'] as List?)?.cast<String>(),
            where: step['where'] == null ? null : _map(step['where']),
            joinType: step['joinType'] as String?);
      case 'select':
        qb.addSelect(step['fields']);
      case 'order':
        qb.addOrder(field!, OrderDirection.values.firstWhere((d) => d.value == step['direction']));
      case 'aggregate':
        qb.addAggregate(
            fn: AggregateFn.values.firstWhere((f) => f.value == step['fn']),
            field: field!,
            as: step['as'] as String);
      case 'having':
        qb.having(field!, value);
      case 'havingOp':
        qb.havingOp(field!, _op(step['operator'] as String), value);
      case 'take':
        qb.setTake(value as int);
      case 'skip':
        qb.setSkip(value as int);
      case 'withDeleted':
        qb.setWithDeleted(value as bool);
      case 'onlyDeleted':
        qb.setOnlyDeleted(value as bool);
      case 'merge':
        qb.mergeOptions(_map(value), deep: step['deep'] == true);
      default:
        throw StateError('Unknown op in fixture: ${step['op']}');
    }
  }
  return qb;
}

void main() {
  final file = File('../../fixtures/query-cases.json');
  final cases = (jsonDecode(file.readAsStringSync()) as Map)['cases'] as List;

  group('shared query cases (same file as the JavaScript client)', () {
    for (final c in cases) {
      test(c['name'] as String, () {
        final qb = _build(c['ops'] as List);
        expect(jsonDecode(qb.toJson()), c['expect']);
        // The flat form (what goes in a query string) loads back to the same query.
        expect(jsonDecode(QueryBuilder(qb.toObject()).toJson()), c['expect']);
      });
    }
  });
}
