/** Unit tests only. They mock the database, so no PostgreSQL server or .env file is needed. */
export default {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/src/modules/*/tests/**/*.test.ts', '<rootDir>/tests/unit/**/*.test.ts'],
  globalSetup: '<rootDir>/tests/unit/helpers/global-setup.mjs',
  globalTeardown: '<rootDir>/tests/unit/helpers/global-teardown.mjs',
  setupFiles: ['<rootDir>/tests/unit/helpers/env.ts'],
  transform: {
    '^.+\\.ts$': ['@swc/jest', {
      jsc: { parser: { syntax: 'typescript' }, target: 'es2022' },
      module: { type: 'commonjs' },
    }],
  },
  // Source files import each other with the .js extension that NodeNext requires.
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  clearMocks: true,
  collectCoverageFrom: ['src/**/*.ts', 'prisma/*.ts', '!src/**/*.test.ts', '!src/types/**'],
};
