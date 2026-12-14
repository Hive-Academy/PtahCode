# PR #1769 review fixes

Electron now resolves the confirmed launch home through the same registry and usage resolver as rollout imports (`codex-lane-composition.ts:171`). The adapter catches failures, warns without error details and leaves the reference unset (`codex-app-server-lane.adapter.ts:484,1410`). The optional SDK handle field (`cli-adapter.interface.ts:274`) carries the reference to the usage recorder (`agent-process-manager.service.ts:4879`). Hosts without the port retain ambient behavior.

Fallback analytics keeps the first account per physical sessions directory. It uses the normalized path if realpath fails (`codex.source.ts:57`).

## Focused verification

- `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>` passed 578 tests. Electron composition (21) covers lazy resolution and legacy eligibility. The adapter and process manager (536) cover launch, failure and ledger attribution. Codex source (21) covers a directory symlink and cached ownership changes.
- `npx tsc --noEmit -p <tsconfig>` passed all six configs, lib and spec for cli-agent-runtime and usage-analytics, app and spec for ptah-electron.
- `npx eslint <nine changed TypeScript files>` passed with four existing warnings, two file lengths, one explicit any and one empty function.

No open items for these findings. Changes remain uncommitted.
