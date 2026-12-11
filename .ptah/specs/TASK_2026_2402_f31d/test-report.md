# Verification

- `node scripts/verify.mjs --exec --task tool-adherence-cli-tests -- node node_modules/jest/bin/jest.js --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --runTestsByPath ...`: 2 suites, 227 tests passed.
- `node scripts/verify.mjs --exec --task tool-adherence-mcp-final -- node node_modules/jest/bin/jest.js --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --runTestsByPath ...`: 2 suites, 93 tests passed after the abort and port-close cases were added.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime,@ptah-extension/vscode-lm-tools`: exit 0 under the repository lock.
- `npm run electron:build:dev` through `verify --exec`: exit 0. `nx copy-renderer-dev ptah-electron` through the same lock: exit 0. The new worktree contains `dist/apps/ptah-electron/main.mjs` and `renderer/index.html`.
- `git diff --check`: exit 0.

The first full two-project Jest wrapper and a later `--related` wrapper both acquired the lock but did not print a test header or result after several minutes, so they were stopped with exit 130. The four changed Jest files were then run directly through the same verify lock. This is a verification wrapper startup limitation, not a failed test assertion.

One intermediate policy test failed because the revised sentence dropped an assertion's required phrase, `name the Ptah tool that failed`. The wording was restored and both runtime suites then passed again: 227/227 tests. Final changed-file total: 320/320 tests.

The running Ptah Dev app has not loaded this worktree revision. Its single-instance profile is shared with this chat host, so launching the new build concurrently would take over or exit against the active instance. The live first-turn outcome remains to be checked after an intentional restart from this worktree build.

## Cross-provider continuation (5 December)

- Native chat host focused Jest: `codex-chat-host-ports.spec.ts` and `provider-session-open-request.spec.ts`, 101/101 passed under `verify --exec` after review fixes. The added credential-failure negative test then passed in the Codex suite, 90/90; the combined final test count is 102.
- ACP lane focused Jest: `provider-session-lane-handle.spec.ts`, 104/104 passed under `verify --exec` after review fixes.
- The temporary guidance-root experiment was tested (143/143), then removed after independent review found it would drop inherited guidance for worktrees without saved state. No production guidance code from that experiment remains.
- Final scoped lint and typecheck: 6/6 tasks succeeded for `cli-agent-runtime`, `rpc-handlers`, and `vscode-lm-tools` under the repository lock. The guidance experiment was removed afterward; the remaining source diff is in the first two projects.
- `git diff --check`: passed after the guidance experiment was removed; rerun before commit.
- No new Ptah Dev instance was launched. Vendor behavior on the revised build remains untested live.
- `npm run electron:build:dev` through `verify --exec`: 1/1 task succeeded after the three cross-provider commits. The built revision is in this worktree only; the active Ptah Dev process has not been restarted onto it.
