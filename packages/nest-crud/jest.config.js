module.exports = {
  displayName: 'nest-crud',
  preset: '../../jest.preset.js',
  coverageDirectory: '../../coverage/packages/nest-crud',
  // sql.js + a Nest app per file is slow on a busy machine; a real hang still fails.
  testTimeout: 20000,
};
