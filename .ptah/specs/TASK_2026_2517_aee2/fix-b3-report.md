# PR1 B3 review fixes

## Findings and regression coverage

| Finding | Change | Regression coverage |
| --- | --- | --- |
| #1 — MCP warnings mask provider stdout | The process manager keeps a bounded current-turn tail fed only by adapter stdout. It clears the tail at settlement and when a continuation starts. Grok’s exit-zero terminal-line check and failed-turn auth and limit checks read this tail. | With the attachment probe enabled, a Grok lane exits before the MCP handshake. The warning appears alongside the weekly quota result on exit 0 and the HTTP 401 auth result on exit 1. |
| #2 — Completion metadata masks Ptah CLI transport errors | The stream loop emits a fixed error segment when SDK error evidence accompanies the anchored provider wording. The process manager requires zero tool calls. For other system CLIs, it accepts an error segment or an exact match against the complete current-turn text, excluding informational segments. | The stream-loop fixture reproduces all three production stdout lines, including the completion footer. The manager receives the marker and sets `infrastructureMatched` on an exit-zero completion without quota or cooldown evidence. Prose ending in the same line stays unflagged, and the system CLI delivery still records plan success. Structured auth and tool-call regressions also pass. |
| #3 — Foreign Grok lines hide a CLI’s own quota | The limit classifier strips matching Grok lines from non-Grok output before applying the current provider’s matchers. | A Ptah CLI buffer quoting the Grok line and reporting its own five-hour limit still matches the five-hour quota. |
| #7 — Weekly reset punctuation | The bounded Grok reset group accepts commas and hyphens. The existing parser still controls whether a reset timestamp is available. | The weekly pattern matches `It resets in 1 day, 4 hours.` and hyphenated wording with an undefined reset. The compact-duration test still exercises the eight-day bound. |

## Files changed

Paths are relative to `libs/backend/cli-agent-runtime/src/lib/`.

- `cli-agents/agent-process-manager.service.ts`
- `cli-agents/tracked-agent.ts`
- `ptah-cli/helpers/ptah-cli-stream-loop.service.ts`
- `cli-agents/limits/lane-limit-classifier.ts`
- `cli-agents/limits/lane-failure-class.ts`
- `cli-agents/agent-process-manager.service.spec.ts`
- `ptah-cli/helpers/ptah-cli-stream-loop.service.spec.ts`
- `cli-agents/limits/lane-limit-classifier.spec.ts`

## Verification

Commands ran from the worktree root through the workspace verification lock in command passthrough mode.

**Focused Jest — pass**

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-stream-loop.service.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts
```

```text
Test Suites: 3 passed, 3 total
Tests:       589 passed, 589 total
Snapshots:   0 total
Time:        5.774 s, estimated 8 s
[verify 2026-12-17T20:06:53.257Z] lock released after 6.4s, exit code 0
```

Node emitted a module-loading warning for the TypeScript Jest configuration before the suites ran.

**Library TypeScript — pass**

```sh
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
```

```text
[verify 2026-12-17T20:07:35.121Z] lock released after 9.3s, exit code 0
```

The compiler emitted no diagnostics. Ptah’s changed-file diagnostic query reported zero errors and zero warnings.

**Changed-file ESLint — pass**

```sh
npx eslint \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/tracked-agent.ts \
  libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-stream-loop.service.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-failure-class.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-stream-loop.service.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts
```

```text
✖ 4 problems (0 errors, 4 warnings)
[verify 2026-12-17T20:07:38.826Z] lock released after 1.0s, exit code 0
```

Warnings were for file length in the two service files and existing explicit `any` and empty-function usages in the process manager.
