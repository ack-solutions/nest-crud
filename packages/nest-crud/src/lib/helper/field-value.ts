import { BadRequestException } from '@nestjs/common';

import type { FieldValueType } from './query-builder-helper';

/**
 * Converts a filter value to what its column holds, using the column's declared type
 * instead of guessing from how the value looks. A query string can only carry text, so
 * `age=12` must become a number for a number column, while `code=12` on a text column
 * must stay text (MySQL compares text with a number numerically: `'007' = 7` is true).
 *
 * A value the column cannot hold is a `400`, not a database error.
 */

const FLAG_OPERATORS = new Set(['$isNull', '$isNotNull', '$isTrue', '$isFalse', '$exists', '$notExists']);
const PATTERN_OPERATORS = new Set([
    '$like', '$notLike', '$iLike', '$notIlike', '$startsWith', '$endsWith', '$iStartsWith', '$iEndsWith',
]);
const VALUE_OPERATORS = new Set([
    '$eq', '$ne', '$ieq', '$gt', '$gte', '$lt', '$lte', '$in', '$notIn', '$inL', '$notinL', '$between', '$notBetween',
]);

const UUID = /^\{?[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\}?$/i;
const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

const invalid = (field: string, expected: string) =>
    new BadRequestException(`Invalid value for '${field}': expected ${expected}`);

function toBoolean(value: any): boolean | undefined {
    if (typeof value === 'boolean') return value;
    if (value === 1 || value === 0) return value === 1;
    if (typeof value === 'string') {
        const text = value.toLowerCase();
        if (text === 'true' || text === '1') return true;
        if (text === 'false' || text === '0') return false;
    }
    return undefined;
}

function one(value: any, type: FieldValueType, field: string, dbType: string): any {
    if (value === null || value === undefined) {
        return null;
    }
    // The text `null` can only mean "empty" where the column cannot hold that text.
    // (A bracket-style query string has no other way to write null.)
    if (type !== 'text' && type !== 'other' && typeof value === 'string' && value.toLowerCase() === 'null') {
        return null;
    }
    if (typeof value === 'object' && !(value instanceof Date) && type !== 'other') {
        throw invalid(field, 'a single value');
    }

    switch (type) {
        case 'text':
            return typeof value === 'string' ? value : String(value);

        case 'uuid':
            // A real `uuid` column raises an error on any other text; elsewhere it is
            // stored as text and may hold other ids.
            if ((dbType === 'postgres' || dbType === 'cockroachdb') && !(typeof value === 'string' && UUID.test(value))) {
                throw invalid(field, 'a UUID');
            }
            return String(value);

        case 'number': {
            if (typeof value === 'number') {
                if (!Number.isFinite(value)) throw invalid(field, 'a number');
                return value;
            }
            if (typeof value === 'boolean') return value ? 1 : 0;
            if (typeof value === 'string' && NUMERIC.test(value.trim())) {
                const text = value.trim();
                const parsed = Number(text);
                // Keep the text when a JS number would lose digits (bigint, long decimals):
                // the database reads it exactly.
                return String(parsed) === text ? parsed : text;
            }
            throw invalid(field, 'a number');
        }

        case 'boolean': {
            const parsed = toBoolean(value);
            if (parsed === undefined) throw invalid(field, 'true or false');
            return parsed;
        }

        case 'date':
            if (value instanceof Date || typeof value === 'number') return value;
            if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return value;
            throw invalid(field, 'a date');

        default:
            return value;
    }
}

/**
 * @param type     The column's value type; `undefined` for a key that is not a column
 *                 (then the value is passed through untouched).
 * @param operator The operator the value belongs to (`$eq` for a bare value).
 */
export function coerceFilterValue(
    value: any,
    type: FieldValueType | undefined,
    operator: string,
    field: string,
    dbType: string,
): any {
    if (FLAG_OPERATORS.has(operator)) {
        return toBoolean(value) ?? value;
    }
    // LIKE patterns are text whatever the column is; custom operators define their own values.
    if (!type || PATTERN_OPERATORS.has(operator) || !VALUE_OPERATORS.has(operator)) {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item) => one(item, type, field, dbType));
    }
    return one(value, type, field, dbType);
}
