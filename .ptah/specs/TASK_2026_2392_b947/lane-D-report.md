# Lane D · Codex background text selection

## Changes

- `codex-background-runner.ts:393` scans backward for the last passing agent message when the request supplies a text validator and neither JSON option. Validator exceptions invalidate individual candidates. If every candidate fails, the final item still goes to the correction loop.
- `codex-background-runner.ts:408` applies the existing bearer check to the selected answer before returning it or emitting the single text delta for a nonempty answer.
- `codex-background-runner.spec.ts:557` covers valid Markdown followed by a closing note, a throwing validator, last-item fallback across correction turns, both JSON item orderings, and bearer rejection for a selected earlier answer.

## Risks

The runner can call the text validator once per candidate until it finds a match. The shared correction loop then validates the selected or fallback answer again. A stateful validator can therefore return a different result on that second call. Byte accounting and receipt filtering still run before selection.

## Verification

PowerShell blocked the `npx.ps1` launcher, so the checks used `npx.cmd`.

| Command | Output |
| --- | --- |
| `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts libs/backend/cli-agent-runtime/src/lib/background-run/background-json.spec.ts` | Exit 0. Two suites passed, 45 tests passed, zero snapshots. Node warned about loading the TypeScript Jest config as an ES module. |
| `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` | Exit 0, no diagnostics. |
| `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` | Exit 0, no diagnostics. |
| `npx.cmd eslint libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts` | Exit 0, no diagnostics. |

All requested focused cases are complete. Verification used scripted Codex runtime events. Live Electron execution, workspace-wide verification, and Git publication were outside this lane's scope. The workspace skill search found no CLI-specific skill.
