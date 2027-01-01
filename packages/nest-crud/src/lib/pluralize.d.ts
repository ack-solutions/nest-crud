// `pluralize` ships no types; this is the one function the package uses.
declare module 'pluralize' {
    const pluralize: (word: string, count?: number, inclusive?: boolean) => string;
    export default pluralize;
}
