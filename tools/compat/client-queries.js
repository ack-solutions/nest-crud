// Builds the same queries with whichever @ackplus/nest-crud-request is installed next to it.
const { QueryBuilder } = require('@ackplus/nest-crud-request');
const q = () => new QueryBuilder({});
const cases = {
  'eq + paging': () => q().where('role', 'admin').setTake(2).setSkip(0).addOrder('email', 'ASC'),
  'operators gte/lt on number': () => q().where('age', '$gte', 25).where('age', '$lt', 40).addOrder('email', 'ASC'),
  'in + notIn': () => q().where('role', '$in', ['admin', 'editor']).where('email', '$notIn', ['x@x.com']).addOrder('email', 'ASC'),
  'iLike + startsWith': () => q().where('name', '$iLike', '%a%').where('email', '$startsWith', 'a').addOrder('email', 'ASC'),
  'between': () => q().where('age', '$between', [20, 30]).addOrder('email', 'ASC'),
  'isNull flag form': () => q().where('age', '$isNull').addOrder('email', 'ASC'),
  'isNull 3-arg true': () => q().where('age', '$isNull', true).addOrder('email', 'ASC'),
  'boolean value': () => q().where('isActive', false).addOrder('email', 'ASC'),
  'or / and groups': () => q().where('isActive', true).orWhere('role', 'admin').orWhere('age', '$gt', 39).addOrder('email', 'ASC'),
  'nested callback group': () => q().where((b) => b.where('role', 'user').orWhere('age', '$lt', 21)).addOrder('email', 'ASC'),
  'relation + select': () => q().addRelation('posts', ['id', 'title']).addOrder('email', 'ASC'),
  'relation with where + inner': () => q().addRelation('posts', ['id', 'title'], { status: 'published' }, 'inner').addOrder('email', 'ASC'),
  'select columns': () => q().addSelect(['email', 'name']).addOrder('email', 'ASC'),
  'aggregate + having + order': () => q().addAggregate({ fn: 'count', field: 'posts.id', as: 'postCount' }).having('postCount', '$gte', 1).addOrder('postCount', 'DESC').addOrder('email', 'ASC'),
  'exists': () => q().where('posts', '$exists', true).addOrder('email', 'ASC'),
  'soft delete flags': () => q().setOnlyDeleted(true),
  'text column with digits': () => q().where('code', '007'),
  'text column with word true': () => q().where('code', 'true'),
  'null value': () => q().where('age', null).addOrder('email', 'ASC'),
  'undefined value (optional filter)': () => q().where('role', undefined).addOrder('email', 'ASC'),
  'string starting with $': () => q().where('code', '$100'),
  'date value': () => q().where('createdAt', '$lte', new Date('2099-01-01T00:00:00.000Z')).addOrder('email', 'ASC'),
  'mergeOptions after where': () => q().where('role', 'admin').mergeOptions({ take: 1 }).addOrder('email', 'ASC'),
};
const out = {};
for (const [name, build] of Object.entries(cases)) {
  try { out[name] = { params: build().toObject() }; } catch (e) { out[name] = { error: `${e.constructor.name}: ${e.message}`.slice(0, 120) }; }
}
process.stdout.write(JSON.stringify(out, null, 1));
