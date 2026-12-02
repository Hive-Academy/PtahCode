export default {
  displayName: 'ptah-electron',
  preset: '../../jest.preset.js',
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }],
  },
  moduleFileExtensions: ['ts', 'js', 'html', 'cjs'],
  // The ACP SDK ships ESM only. Transpile it for the CommonJS Jest runtime.
  transformIgnorePatterns: [
    'node_modules/(?!@agentclientprotocol/)',
    '/worker-host/tunnel-key-core\\.cjs$',
  ],
  coverageDirectory: '../../coverage/apps/ptah-electron',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  moduleNameMapper: {
    '^vscode$': '<rootDir>/../../__mocks__/vscode.ts',
    '^electron$': '<rootDir>/__mocks__/electron.ts',
    '(^|/)wasm-bundle-dir(\\.js)?$': '<rootDir>/__mocks__/wasm-bundle-dir.ts',
  },
};
