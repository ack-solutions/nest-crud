export const objKeys = (val: any): string[] => Object.keys(val);
export const isArrayFull = (val: any): boolean => Array.isArray(val) && val.length > 0;
export const isObjectFull = (val: any) => typeof val === 'object' && val !== null && objKeys(val).length > 0;
export const isFalse = (val: any): boolean => val === false;
/** The distinct values of a list, in first-seen order. */
export const uniq = <T>(values: T[]): T[] => Array.from(new Set(values));
/** The sum of `pick(item)` over a list. */
export const sumBy = <T>(values: T[], pick: (item: T) => number): number => values.reduce((total, item) => total + pick(item), 0);
export const isFunction = (val: any): boolean => typeof val === 'function';

export const checkService = (_this: any) => {
    if (!_this.service) {
        throw new Error('Service is not defined, Make Sure Controller is must have defined property name with service example: service: UserService');
    }
};
