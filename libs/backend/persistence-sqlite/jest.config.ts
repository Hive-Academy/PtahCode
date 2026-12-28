export default {
  displayName: 'persistence-sqlite',
  preset: '../../../jest.preset.js',
  testEnvironment: 'node',
  /**
   * These suites open real SQLite files and run real migrations, so their time
   * depends on the disk of the machine. On a slow Windows runner a test exceeded
   * the 5 s Jest default and failed the publish build, although it asserts
   * nothing about time.
   *
   * A hung async test still fails, after 30 s by default.
   */
  testTimeout: 30_000,
  transform: {
    '^.+\\.[tj]s$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.spec.json',
        diagnostics: { ignoreCodes: [151002] },
      },
    ],
  },
  setupFiles: ['<rootDir>/jest.setup-home.cjs'],
  moduleFileExtensions: ['ts', 'js', 'html'],
  coverageDirectory: '../../../coverage/libs/backend/persistence-sqlite',
  moduleNameMapper: {
    '^vscode$': '<rootDir>/../../../__mocks__/vscode.ts',
  },
};
