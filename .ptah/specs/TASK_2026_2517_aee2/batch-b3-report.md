# PR1 Batch B3 — Failure detection and lane completion

## Files changed

Paths are relative to `libs/backend/cli-agent-runtime/src/lib/cli-agents/`.

| Files | Change |
| --- | --- |
| `limits/lane-limit-classifier.ts`, `limits/lane-limit-classifier.spec.ts` | Classify the anchored Grok weekly provider wording as `grok-weekly`. Test provider isolation, bounded resets, and rejection of unrelated text. |
| `agent-process-manager.service.ts`, `agent-process-manager.service.spec.ts`, `tracked-agent.ts` | Check bounded current-turn output for the weekly error and for zero-call provider transport evidence. Forward a boolean to completion and clear it and the stdout boundary on continuation. |
| `limits/lane-failure-class.ts`, `limits/lane-failure-class.spec.ts` | Resolve transport evidence after stop, usage, timeout and auth precedence and before crash or bad output. |
| `lane-completion-notifier.service.ts`, `lane-completion-notifier.service.spec.ts`, `lane-completion-outcome.ts`, `lane-completion-outcome.spec.ts` | Forward failure evidence to the outcome recorder and test the resulting class, verdict, window and reset fields. |

## Observed cases

| Case | Verified behavior |
| --- | --- |
| Grok prints `[Grok] Grok is rate limited: Weekly usage limit reached. It resets in 1 day.: Buy credits to keep going now, or upgrade your plan for more weekly usage.` | With exit 1 or exit 0, the lane reports a quota failure with stop reason `usage-limit` and window kind `weekly`. The owner ledger receives weekly window evidence without requiring a usage reader. Outcome recording keeps the weekly window and a null reset. Structured provider output on exit 0 also works for Grok. |
| Ptah CLI prints `API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)` with zero tool calls and exit 0 | The lane reports status `completed` and the outcome records verdict `no-deliverable` and class `infrastructure`. Quota and cooldown fields stay empty. The transport signal also works for a failed exit. |

Coverage also checks that normal output discussing ECONNREFUSED, quoted text, and tool errors leave transport evidence unset. Delivered and unverified evidence take precedence over provider failure evidence. Caller stop, quota and HTTP 429, timeout, auth, crash, and bad output remain distinct.

## Decisions

- Use the existing compact-duration parser. It accepts a confident future reset such as `1d` within eight days and cannot interpret `1 day`. Extending the shared parser would affect other providers, so the observed Grok case leaves the timestamp absent. This is reversible within the Grok matcher.
- Carry a boolean and a numeric stdout boundary. The process manager already buffers operator-visible output, so the matcher reuses bounded current-turn data without storing additional error bodies. The completion path can drop the optional evidence field without changing the row schema.
- Forward the existing structured auth match on exit 0 so it retains precedence when transport also matches. The outcome classifier still gives delivery and caller stops first priority.

## Verification

Commands ran from the assigned worktree under the repository's verification lock.

```bash
node scripts/verify.mjs --exec --task batch-b3-jest -- \
  npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-failure-class.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts
```

```bash
node scripts/verify.mjs --exec --task batch-b3-tsc -- \
  npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
```

```bash
node scripts/verify.mjs --exec --task batch-b3-eslint -- \
  npx eslint \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-failure-class.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-failure-class.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/tracked-agent.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts
```

### Results

Jest passed. Node printed a Jest configuration module-format warning during startup.

```text
Test Suites: 5 passed, 5 total
Tests:       696 passed, 696 total
Snapshots:   0 total
Time:        16.755 s, estimated 18 s
B3 jest exit code 0
```

TypeScript passed with no diagnostics.

```text
[verify 2026-12-17T19:45:19.351Z] lock released after 26.4s, exit code 0
B3 tsc exit code 0
```

ESLint passed with five warnings on existing code. It skipped `@nx/enforce-module-boundaries` because no cached project graph was available.

```text
✖ 5 problems (0 errors, 5 warnings)
[verify 2026-12-17T19:45:23.815Z] lock released after 4.4s, exit code 0
B3 eslint exit code 0
```

Ptah diagnostics exceeded the compiler tool's 1,024 MB memory limit. The focused library `tsc --noEmit` check passed.

