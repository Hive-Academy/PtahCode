export default {
  displayName: 'knowledge-ingestion',
  preset: '../../../jest.preset.js',
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }],
  },
  moduleFileExtensions: ['ts', 'js'],
  moduleNameMapper: { '^vscode$': '<rootDir>/../../../__mocks__/vscode.ts' },
  coverageDirectory: '../../../coverage/libs/backend/knowledge-ingestion',
};
