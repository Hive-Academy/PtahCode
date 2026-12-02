export default {
  displayName: 'remote-machines',
  preset: '../../../jest.preset.js',
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]s$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.spec.json',
        diagnostics: { ignoreCodes: [151002] },
      },
    ],
  },
  moduleFileExtensions: ['ts', 'js', 'html'],
  testPathIgnorePatterns: [
    '/node_modules/',
    '/ssh-security\\.integration\\.spec\\.ts$',
  ],
  coverageDirectory: '../../../coverage/libs/backend/remote-machines',
};
