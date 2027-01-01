const isPlainObject = (value: any): value is Record<string, any> =>
    value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);

/** A copy of plain objects and arrays (dates and other values are kept as they are). */
export function clone<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map((item) => clone(item)) as unknown as T;
    }
    if (isPlainObject(value)) {
        const out: Record<string, any> = {};
        for (const key of Object.keys(value)) {
            out[key] = clone(value[key]);
        }
        return out as T;
    }
    return value;
}

/**
 * Merge `source` into a copy of `target`: plain objects are merged key by key, every
 * other value (arrays included) replaces the old one. Neither argument is changed.
 */
export function deepMerge(target: any, source: any): any {
    const out: Record<string, any> = isPlainObject(target) ? clone(target) : {};
    for (const key of Object.keys(source ?? {})) {
        out[key] = isPlainObject(source[key]) && isPlainObject(out[key])
            ? deepMerge(out[key], source[key])
            : clone(source[key]);
    }
    return out;
}

/** Read a value that may arrive as a JSON string (the flat query form) or already parsed. */
export function parseMaybeJson(value: any): any {
    if (typeof value !== 'string') {
        return value;
    }
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}
