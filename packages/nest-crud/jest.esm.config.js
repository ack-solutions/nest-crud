// Jest in native ES-module mode, for stacks whose dependencies are ESM-only (NestJS 12).
// Run with: NODE_OPTIONS=--experimental-vm-modules jest -c jest.esm.config.js
module.exports = {
  displayName: 'nest-crud (esm)',
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'js', 'mjs', 'json'],
  testMatch: ['**/?(*.)+(spec|test).ts'],
  extensionsToTreatAsEsm: ['.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.esm-spec.json', useESM: true, diagnostics: false }] },
  testTimeout: 20000,
};
