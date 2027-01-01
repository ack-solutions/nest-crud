import { BadRequestException } from '@nestjs/common';
import { IFindManyOptions } from '../interface/crud';
import qs from 'qs';

/**
 * RequestQueryParser transforms HTTP query parameters into structured FindQueryBuilder options.
 */
export class RequestQueryParser {

    /**
     * Parse HTTP query parameters into IFindManyOptions format
     */
    static parse(query: Record<string, any>): IFindManyOptions {
        const options: IFindManyOptions = {};

        // First, try to parse the entire query using qs to handle bracket notation
        const parsedQuery = qs.parse(query, {
            depth: 10,
            parameterLimit: 1000,
            parseArrays: true,
            allowDots: true
        });


        // Handle pagination
        if (parsedQuery.limit !== undefined) {
            options.take = this.parseInteger(parsedQuery.limit);
            delete parsedQuery.limit;
        } else if (parsedQuery.take !== undefined) {
            options.take = this.parseInteger(parsedQuery.take);
            delete parsedQuery.take;
        }

        if (parsedQuery.offset !== undefined) {
            options.skip = Math.max(0, this.parseInteger(parsedQuery.offset));
            delete parsedQuery.offset;
        } else if (parsedQuery.skip !== undefined) {
            options.skip = Math.max(0, this.parseInteger(parsedQuery.skip));
            delete parsedQuery.skip;
        }

        // Handle soft delete options (independent flags; strip from the leftover query)
        if (parsedQuery.withDeleted !== undefined) {
            options.withDeleted = this.parseBoolean(parsedQuery.withDeleted);
            delete parsedQuery.withDeleted;
        }
        if (parsedQuery.onlyDeleted !== undefined) {
            options.onlyDeleted = this.parseBoolean(parsedQuery.onlyDeleted);
            delete parsedQuery.onlyDeleted;
        }

        // Handle JSON-serialized parameters with security validation
        if (parsedQuery.where !== undefined) {
            const whereClause = this.parseJSON(parsedQuery.where, true);
            options.where = whereClause;
            delete parsedQuery.where;
        }
        if (parsedQuery.relations !== undefined) {
            options.relations = this.parseJSON(parsedQuery.relations);
            delete parsedQuery.relations;
        }
        if (parsedQuery.order !== undefined) {
            options.order = this.parseJSON(parsedQuery.order);
            delete parsedQuery.order;
        }
        if (parsedQuery.select !== undefined) {
            options.select = this.parseJSON(parsedQuery.select);
            delete parsedQuery.select;
        }
        // Advanced querying (v2.1): per-row aggregates + HAVING filter on their aliases.
        if (parsedQuery.aggregates !== undefined) {
            options.aggregates = this.parseJSON(parsedQuery.aggregates);
            delete parsedQuery.aggregates;
        }
        if (parsedQuery.having !== undefined) {
            options.having = this.parseJSON(parsedQuery.having, true);
            delete parsedQuery.having;
        }

        return { ...parsedQuery, ...options };
    }

    /**
     * Parse a parameter that may arrive as a JSON string or as nested bracket keys.
     *
     * Values inside a filter (`where`, `having`, and any nested `where`) are left as
     * they arrive: they are converted later, by the type of the column they are
     * compared with (see field-value.ts). Elsewhere (`distinct: "true"`, …) the usual
     * tokens are read: `true` / `false` / `null` and whole numbers.
     */
    private static parseJSON(value: any, filter = false): any {
        let parsed = value;
        if (typeof value === 'string') {
            try {
                parsed = JSON.parse(value);
            } catch (error) {
                throw new BadRequestException(error, 'Invalid JSON value');
            }
        }
        return filter ? parsed : this.convertObjectValues(parsed);
    }

    private static convertObjectValues(obj: any): any {
        if (Array.isArray(obj)) {
            return obj.map(item => this.convertObjectValues(item));
        }

        if (typeof obj === 'object' && obj !== null) {
            const converted: any = {};
            for (const [key, value] of Object.entries(obj)) {
                converted[key] = key === 'where' ? value : this.convertObjectValues(value);
            }
            return converted;
        }

        if (typeof obj === 'string') {
            const text = obj.toLowerCase();
            if (text === 'null' || text === 'undefined' || text === 'nan') return null;
            if (text === 'true') return true;
            if (text === 'false') return false;
            // Only when nothing is lost: '007' or a 20-digit code stays text.
            if (/^\d+$/.test(obj) || /^\d*\.\d+$/.test(obj)) {
                const num = Number(obj);
                return String(num) === obj ? num : obj;
            }
        }

        return obj;
    }


    private static parseInteger(value: any): number {
        if (typeof value === 'number') return Math.floor(value);
        if (typeof value === 'string') {
            const parsed = parseInt(value, 10);
            return isNaN(parsed) ? 0 : parsed;
        }

        return 0;
    }

    /**
     * Parse boolean values from query parameters
     */
    private static parseBoolean(value: any): boolean {
        if (typeof value === 'boolean') return value;
        if (typeof value === 'string') {
            return value.toLowerCase() === 'true' || value === '1';
        }
        if (typeof value === 'number') {
            return value === 1;
        }
        return false;
    }
}
