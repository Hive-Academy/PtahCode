# Independent review: Codex chat limits

Head reviewed: 5c6472de94 against origin/main (whitespace ignored).
Result: no Blocking or Serious finding. Two Moderate and three Minor findings.

## Findings

### 1. Moderate: no test covers the production wiring

File: apps/ptah-electron/src/di/codex-runtime-composition.ts:1210-1222

The specs test the resolver, the adapter and the runtime separately. No spec
checks that the `profile` wrapper connects them: `threadLimits` occurs in no
Electron spec, and codex-runtime-composition.spec.ts does not mention it.

Failure scenario: a later edit drops `threadLimits` from the wrapper, or does
not pass `sessionId`. No spec asserts either one. In the first case every Codex
chat is unlimited again, which is the original incident. In the second case a
child resumed after a restart gets its native sub-agents back.

Fix: add wrapper tests in codex-runtime-composition.spec.ts:
- a start returns the limits;
- a resume with only a stored `childLimit` returns `nativeSubagents: false`;
- a resolver failure happens before `ports.profile` is called;
- `releasePtahCredential` is still on the returned object.

### 2. Moderate: the help text and docs are wrong for Codex

Files:
- libs/shared/src/lib/types/advanced-settings.types.ts:234 (help), :163 and
  :240 (`apply: 'live'`)
- apps/ptah-docs/src/content/docs/settings/context-management.md:65, :73

a) "Use the model's own limit (Codex: 127,500 tokens)" is false. 127,500 is a
   Ptah value that replaces the limit of the Codex model.
b) "These values apply right away" is false for Codex chats. The limits are
   sent only on thread/start and thread/resume. Lines 77 and 93 say so for the
   compaction size, but nothing says so for Tool output size.

Failure scenario: a user sees high usage in an open Codex chat and lowers
"Compact a chat at" or "Tool output size". The page says that it applies right
away. The open thread keeps the old limits until it is closed and resumed.

Fix: write "Leave empty to let Claude use its model's limit; Codex chats then
compact at 127,500 tokens." State near line 65 that an open Codex chat takes
both values when it next starts or resumes.

### 3. Minor: the Ptah default replaces a lower limit in the user's Codex config

File: apps/ptah-electron/src/di/codex-chat-thread-limits.ts:44-52

The limits are sent even when the user set nothing in Ptah. Thread config takes
precedence over ~/.codex/config.toml.

Failure scenario: config.toml has `model_auto_compact_token_limit = 80000`, and
the Ptah size is unset. Before this change the chat compacted at 80,000. Now it
compacts at 127,500, so usage goes up for this user. In the same way, a
`tool_output_token_limit` in config.toml has no effect. I derived this from the
config precedence; I did not run it against a Codex executable.

Fix: state the precedence in providers/codex.md, or read the user's value and
keep the lower one. The documentation is enough for this fix.

### 4. Minor: the docs do not mention the sub-agent rule

File: apps/ptah-docs/src/content/docs/providers/codex.md:39

This line describes limits for CLI lanes only. No text says that chats now have
limits, or that a child session has no native Codex sub-agents.

Failure scenario: a user asks a Codex child session for sub-agents. The tools
are missing, and no page explains why.

Fix: add two sentences: chats use the compaction settings, and child sessions
have no native sub-agents but can start Ptah lanes.

### 5. Minor: two paths have no limits test

File: libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts:1044-1057

The only new adapter test is a ChatGPT-login chat resume. No test passes limits
with `apiLaunch`, and the runtime tests open only a `codex` chat profile. The
gateway consumer is tested only with limits that send no key.

Failure scenario: someone removes `...limits` from the `apiLaunch` branch.
codex-api chats lose the limits and all tests pass.

Fix: add one adapter test with `apiLaunch`, and one runtime test for a codex-api
profile that expects both the limits and `model_providers`.

## Checked, no defect found

- New child: the spawner adds the registry record under the tab ID before it
  starts the host (session-spawner.service.ts:1762), so detection is in time.
- Full-auto child: detection uses the registry first, not the permission policy.
  After a restart it uses the stored `childLimit`, which the spawner writes for
  every level, including `unlimited`. If all writes fail for an unlimited child,
  it is not stopped and looks top-level after a restart. That is a narrow,
  existing gap.
- Resumed child: both the tab ID and the session ID are checked, then the stored
  record. Ended children remain known.
- Top-level chat: gets the two size limits and keeps its sub-agents.
- Open paths: start, resume, skill lookup, codex-api, the fallback inside `open`
  and the first-turn retry on the bundled executable all carry the limits. The
  Electron runtime guard forwards all arguments.
- Fingerprint: the limits are not in the profile, so it does not change.
- Credentials: the limits resolve before `ports.profile`, and nothing that can
  fail runs between the credential and the return. The shallow copy keeps the
  release function, and `preparedTabs` uses the returned object. The limits hold
  only numbers and a flag.
- Config keys: the names and the `agents: { enabled: false }` shape match the
  tested lane config. D4 records a check on Codex 0.180.0; I did not repeat it.
- codex-api: the merge keeps the new keys and does not reject them.
- Gateway: it uses the same wrapper and is accepted by the limits function.

Note: a saved size wins, as the acceptance text requires. It is shared with
Claude, so a saved 500,000 also applies to Codex and gives little protection.

## Tests run

- codex-thread-limits.spec.ts: 12 passed
- codex-chat-adapter.spec.ts: 211 passed
- codex-chat-thread-limits.spec.ts and codex-runtime-composition.spec.ts: 40 passed

Not run: type check, lint, a live Codex executable.

## Verdict

The product logic is correct. Fix findings 1 and 2 before the merge. Findings 3
to 5 are small and can go in the same commit.

REVISE
