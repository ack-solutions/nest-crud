import { readFileSync } from 'fs';
import { join } from 'path';

import { QueryBuilder } from '../lib/query-builder';

/**
 * The contract shared with the Dart client: clients/fixtures/query-cases.json.
 * Add a case there, not here, so both builders are held to it.
 */
const { cases } = JSON.parse(readFileSync(join(__dirname, '../../../../clients/fixtures/query-cases.json'), 'utf8'));

/** `{ "$date": "…" }` in the fixture stands for a Date. */
const revive = (value: any): any => {
    if (Array.isArray(value)) return value.map(revive);
    if (value && typeof value === 'object') {
        const keys = Object.keys(value);
        if (keys.length === 1 && keys[0] === '$date') return new Date(value.$date);
        return Object.fromEntries(keys.map((key) => [key, revive(value[key])]));
    }
    return value;
};

function build(ops: any[]): QueryBuilder {
    const first = ops[0]?.op === 'options' ? ops[0] : undefined;
    const qb: any = new QueryBuilder(first ? revive(first.value) : {});
    for (const step of first ? ops.slice(1) : ops) {
        const value = revive(step.value);
        switch (step.op) {
            case 'where': qb.where(step.field, value); break;
            case 'andWhere': qb.andWhere(step.field, value); break;
            case 'orWhere': qb.orWhere(step.field, value); break;
            case 'whereOp': qb.where(step.field, step.operator, value); break;
            case 'andWhereOp': qb.andWhere(step.field, step.operator, value); break;
            case 'orWhereOp': qb.orWhere(step.field, step.operator, value); break;
            case 'whereRaw': qb.where(value); break;
            case 'relation': qb.addRelation(step.name, step.select, step.where, step.joinType); break;
            case 'select': qb.addSelect(step.fields); break;
            case 'order': qb.addOrder(step.field, step.direction); break;
            case 'aggregate': { const { op: _op, ...spec } = step; qb.addAggregate(spec); break; }
            case 'having': qb.having(step.field, value); break;
            case 'havingOp': qb.having(step.field, step.operator, value); break;
            case 'take': qb.setTake(value); break;
            case 'skip': qb.setSkip(value); break;
            case 'withDeleted': qb.setWithDeleted(value); break;
            case 'onlyDeleted': qb.setOnlyDeleted(value); break;
            case 'merge': qb.mergeOptions(value, step.deep === true); break;
            default: throw new Error(`Unknown op in fixture: ${step.op}`);
        }
    }
    return qb;
}

/** Compare as the server would receive it: through JSON. */
const wire = (value: any) => JSON.parse(JSON.stringify(value));

describe('shared query cases (same file as the Dart client)', () => {
    it.each(cases.map((c: any) => [c.name, c]))('%s', (_name, c: any) => {
        const qb = build(c.ops);
        expect(wire(qb.toObject(true))).toEqual(c.expect);
        expect(JSON.parse(qb.toJson())).toEqual(c.expect);
        // The flat form (what goes in a query string) loads back to the same query.
        expect(wire(new QueryBuilder(qb.toObject() as any).toObject(true))).toEqual(c.expect);
    });
});
