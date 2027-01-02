import { getHiddenFields } from '../decorator/crud-hidden.decorator';

/** An object made from a class (an entity, an embedded object), not a plain object or a Date. */
function isInstance(value: any): boolean {
    if (!value || typeof value !== 'object' || value instanceof Date || Buffer.isBuffer(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype !== null && prototype !== Object.prototype;
}

const copyOf = (value: any) => Object.assign(Object.create(Object.getPrototypeOf(value)), value);

function omit(value: any, path: string[]): any {
    if (!value || typeof value !== 'object' || !(path[0] in value)) return value;
    const copy = copyOf(value);
    if (path.length === 1) delete copy[path[0]];
    else copy[path[0]] = omit(copy[path[0]], path.slice(1));
    return copy;
}

/**
 * The rows a write returns, without the fields hidden by `@CrudHidden()` /
 * `hiddenFields`: reads never select them, but a saved row is loaded whole, for the
 * hooks. Related rows are cleaned too. Objects that are not entities are left alone,
 * and the service's own objects are not changed.
 *
 * @param visible The controller's `visibleFields`.
 */
export function withoutHiddenFields(value: any, visible: readonly string[] = [], path = '', parents: any[] = []): any {
    if (Array.isArray(value)) {
        return value.map((item) => withoutHiddenFields(item, visible, path, parents));
    }
    if (!isInstance(value) || parents.includes(value)) {
        return value;
    }
    let result = value;
    for (const field of getHiddenFields(value.constructor)) {
        if (!visible.includes(path + field)) {
            result = omit(result, field.split('.'));
        }
    }
    for (const key of Object.keys(result)) {
        const before = result[key];
        if (!before || typeof before !== 'object') continue;
        const after = withoutHiddenFields(before, visible, `${path}${key}.`, [...parents, value]);
        if (after !== before) {
            if (result === value) result = copyOf(value);
            result[key] = after;
        }
    }
    return result;
}
