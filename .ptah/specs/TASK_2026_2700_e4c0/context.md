# Context: linear-time base64 check before image regex validation

Part of the workflow speed-up program (TASK_2026_2694_d5d6). That task is not on main yet, so the
carrier does not list it in `relates_to`.

## Cause (proven by a probe run that logged the error)

- A schema check on a base64 image string of about 7 million characters threw
  `RangeError: Maximum call stack size exceeded` at `RegExp.test` inside zod v4's regex check.
- zod v4 still runs `.regex(...)` after a failed `.max(...)`, so an over-size string reaches the
  regex. V8's backtracking for that pattern uses about one stack entry per character, close to
  its regexp stack limit, so the result depends on the JIT tier: the test fails only sometimes.
- The whole-quad pattern of the skill pipeline archive (`^(?:[A-Za-z0-9+/]{4})*...$`) throws on
  every run for a 7 million character value.
- Effect: a generic error instead of the intended size error, and valid values near the limit
  also pay for the regex.

## Sites (origin/main 0c503e9e56)

- `provider-session-chat-adapter.ts` (agent-sdk)
- `bot-avatar-validation.ts` (bots)
- `rpc-bots.schemas.ts` (shared)
- `lane-echo-images.ts` (frontend chat)
- `agent-message-rpc.handlers.ts` (rpc-handlers)
- `skill-pipeline-archive.ts` (persistence-sqlite)

## Decision (D72, option 1)

One small bugfix PR: a shared linear-time check, `isBase64Text(value, { requireData?, wholeQuads? })`
in `libs/shared/src/lib/utils/base64-text.ts`, used at the first five sites. The zod sites check
the size first with `{ abort: true }`, so the base64 check never runs on an over-size string. Each
site keeps its accepted set and its error codes.

`skill-pipeline-archive.ts` keeps a local loop with the same rule as its former pattern, because
`scripts/export-skill-pipeline-archive.ts` loads it through ts-node, which does not resolve
workspace aliases.

## Follow-up

- `agent:sendMessage` caps image text at 6,990,507 characters, but padded base64 of a 5 MiB image
  has 6,990,508, so a maximum-size image is refused. Behaviour kept here.

## Checks

- Focused Jest for the six projects, `npm run verify -- --related` and `-t lint,typecheck` for the
  six projects.
- `npx ts-node --project scripts/tsconfig.json scripts/export-skill-pipeline-archive.ts` loads and
  stops at "--db is required".
