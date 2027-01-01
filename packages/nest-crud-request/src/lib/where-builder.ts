import { WhereLogicalOperatorEnum, WhereOperatorEnum } from './types';


export type WhereBuilderCondition = [string, any] | [string, WhereOperatorEnum, any] | [Record<string, any>] | [(builder: WhereBuilder) => void];

export class WhereBuilder {

    private whereObject: Record<string, any> = {};

    constructor(where?: Record<string, any> | Record<string, any>[] | string) {
        const parsed = typeof where === 'string' ? JSON.parse(where) : where;
        // A list of conditions means "all of them" (the server reads it the same way).
        this.whereObject = Array.isArray(parsed) ? { $and: parsed } : parsed || {};
    }

    /**
     * `where('deletedAt', '$isNull')` is the short form of an operator that takes no
     * value. Only the known operator names count: any other string that starts with
     * `$` (`'$100'`) is an ordinary value.
     */
    private isOperator(value: any): boolean {
        return typeof value === 'string' && (Object.values(WhereOperatorEnum) as string[]).includes(value);
    }

    clear(): this {
        this.whereObject = {};
        return this;
    }

    where(...args: WhereBuilderCondition): this {
        this.parseCondition(null, ...args);
        return this;
    }

    andWhere(...args: WhereBuilderCondition): this {
        this.parseCondition(WhereLogicalOperatorEnum.AND, ...args);
        return this;
    }

    orWhere(...args: WhereBuilderCondition): this {
        this.parseCondition(WhereLogicalOperatorEnum.OR, ...args);
        return this;
    }

    removeWhere(field: string): this {
        const keys = field.split('.');
        let current = this.whereObject;

        for (let i = 0; i < keys.length - 1; i++) {
            if (!current[keys[i]]) {
                return this; // If the path doesn't exist, do nothing
            }
            current = current[keys[i]];
        }

        delete current[keys[keys.length - 1]];
        return this;
    }

    hasConditions(): boolean {
        return Object.keys(this.whereObject).length > 0;
    }

    toObject(): Record<string, any> {
        return this.whereObject;
    }

    toJson(): string {
        return JSON.stringify(this.whereObject);
    }

    private parseCondition(type: WhereLogicalOperatorEnum | null, ...args: any[]): Record<string, any> {
        let field: string;
        let operator: WhereOperatorEnum;
        let value: any;

        if (args.length === 0) {
            // Do nothing
        } else if (args.length === 1) {
            const condition = args[0];
            if (typeof condition === 'function') {
                // If the condition is a function, create a new WhereBuilder and call the function with it
                const builder = new WhereBuilder();
                condition(builder);
                this.updateCondition(builder.toObject(), type);
            } else if (condition instanceof WhereBuilder) {
                // If the condition is a WhereBuilder
                this.updateCondition(condition.toObject(), type);
            } else {
                // If the condition is a simple object
                this.updateCondition(condition, type);
            }
        } else if (args.length === 2 || args.length === 3) {
            if (args.length === 2) {
                // if there are only two arguments, the operator is EQ
                field = args[0];
                value = args[1];

                // `undefined` means "no filter": where('status', filter.status) adds
                // nothing while the filter is unset. Use `null` to match empty values.
                if (value === undefined) {
                    return this;
                }

                // An operator object ({ $gt: 5 }) is used as is; null, a Date, an array
                // or any other value is compared with $eq.
                if (value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
                    const firstKey = Object.keys(value)[0];
                    // if the first key is a operator, update the value with the operator
                    if (firstKey?.startsWith('$')) {
                        this.updateCondition({ [field]: value }, type);
                    } else {
                        this.updateCondition({ [field]: { [WhereOperatorEnum.EQ]: value } }, type);
                    }
                } else if (this.isOperator(value)) {
                    this.updateCondition({ [field]: { [value]: true } }, type);
                } else {
                    this.updateCondition({ [field]: { [WhereOperatorEnum.EQ]: value } }, type);
                }
            } else {
                // if there are three arguments, the operator is the second argument
                field = args[0];
                operator = args[1];
                value = args[2];
                this.updateCondition({ [field]: { [operator]: value } }, type);
            }
        }
        return this;
    }

    private updateCondition(condition: Record<string, any>, type: WhereLogicalOperatorEnum | null): void {
        if (type === null) {
            // For direct where conditions, we need to merge intelligently
            this.mergeConditions(this.whereObject, condition);
        } else {
            // For logical operators ($and, $or), add to the array
            this.whereObject[type] = [...(this.whereObject[type] || []), condition].filter(Boolean);
        }
    }

    /**
     * Intelligently merge two condition objects, handling logical operators properly
     */
    private mergeConditions(target: Record<string, any>, source: Record<string, any>): void {
        for (const key in source) {
            const sourceValue = source[key];

            if (key === '$and' || key === '$or') {
                // Handle logical operators - merge arrays
                if (target[key]) {
                    // If target already has this logical operator, merge the arrays
                    target[key] = [...(target[key] || []), ...(Array.isArray(sourceValue) ? sourceValue : [sourceValue])];
                } else {
                    // If target doesn't have this logical operator, set it
                    target[key] = Array.isArray(sourceValue) ? sourceValue : [sourceValue];
                }
            } else {
                // Handle regular field conditions
                if (target[key] && typeof target[key] === 'object' && typeof sourceValue === 'object') {
                    // If both target and source have the same field with object values, merge them
                    target[key] = { ...target[key], ...sourceValue };
                } else {
                    // Otherwise, simply assign the value
                    target[key] = sourceValue;
                }
            }
        }
    }

}
