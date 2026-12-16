# Pinned background cron job vs main-selection SDK health

GitHub issue #1596, upstream Hive-Academy/PtahCode. Worktree
`.claude-worktrees/pinned-cron-health`, branch `fix/pinned-cron-health`, based on
`main`.

## Reported behaviour

Ptah Desktop 2.0.0, Linux. Native Codex chat was the main provider. A paused,
file-only scheduled job pinned `ollama-cloud` with the `sonnet` tier alias. A
manual run failed before creating a session or executing the prompt:

```
SDK not available (status: error). Codex chat requires a host with the native Codex runtime.
```

No production side effects. This is the pinned-provider path, distinct from an
unpinned job being skipped under #1530.

## Expected (from the issue)

A valid pin supplies both the dispatch provider and the readiness decision. If
the pinned provider cannot run, the run reports its own error. A regression case
should cover: main-selection SDK health unavailable because Codex is
interactive-only, but an explicit background route is available.

## Source lead (verified against the tree)

`JobRunner.dispatch` (`libs/backend/cron-scheduler/src/lib/job-runner.ts`)
resolves a pinned job through `WorkspaceLlmResolver.resolveForProvider` and
passes the snapshot's `auth` to `InternalQueryService.execute`. `SdkQueryRunner
.runOneShot` (`libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts`)
consulted the process-wide adapter health before using that auth. Health is one
verdict about the MAIN chat selection: when Codex is main, the adapter records
its native-runtime refusal there.

The tree already special-cased that one message (from the Setup-path fix
7ac6321372). The gate still inherited the main selection for every other error
verdict, and the special case keyed on a message string rather than on the pin,
so the design did not match the issue's expectation.

## Scope

- `libs/backend/agent-sdk`: make an explicit one-shot auth selection decide its
  own readiness when the adapter recorded an error verdict.
- Regression specs in `sdk-query-runner.service.spec.ts`.
- No change to `cron-scheduler`: it already passes the pinned snapshot through.
- `initializing` health stays gated for every caller (no verdict means nothing
  has proven the SDK can launch in this process).

## Verification

Focused agent-sdk spec, then the scoped gate:
`npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk` and
`npm run verify -- --related -p @ptah-extension/agent-sdk`.
