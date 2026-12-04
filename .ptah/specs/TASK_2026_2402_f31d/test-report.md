# Verification

- `node scripts/verify.mjs --exec --task tool-adherence-cli-tests -- node node_modules/jest/bin/jest.js --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --runTestsByPath ...`: 2 suites, 227 tests passed.
- `node scripts/verify.mjs --exec --task tool-adherence-mcp-final -- node node_modules/jest/bin/jest.js --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --runTestsByPath ...`: 2 suites, 93 tests passed after the abort and port-close cases were added.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime,@ptah-extension/vscode-lm-tools`: exit 0 under the repository lock.
- `git diff --check`: exit 0.

The first full two-project Jest wrapper and a later `--related` wrapper both acquired the lock but did not print a test header or result after several minutes, so they were stopped with exit 130. The four changed Jest files were then run directly through the same verify lock. This is a verification wrapper startup limitation, not a failed test assertion.

One intermediate policy test failed because the revised sentence dropped an assertion's required phrase, `name the Ptah tool that failed`. The wording was restored and both runtime suites then passed again: 227/227 tests. Final changed-file total: 320/320 tests.

The running Ptah Dev app has not loaded this worktree revision; the live first-turn outcome remains to be checked on a built copy of this branch.
