REQUEST CHANGES

| Severity | File | Line | Failure case | Smallest fix |
|---|---|---|---|---|
| Critical | `chat-session.service.ts` | 518–523, 1829–1846 | The host can supply tab T before init (adapter lines 202–207). After captureLineage copies the pending entry (780–788) but while root validation awaits (791–815), the resolution handler at 682–691 moves both role entries to SDK ID S. Looking up T now yields T again from the lifecycle record. Both maps miss and the successor starts with every tool. The latest lookup fixes the reverse direction only. | Capture the admitted Claude query’s `config.sessionRole` before asynchronous work and pass it with the launch. At minimum resolve the real ID as well as the tab ID and test resolution during admission. |
| Major | `chat-session.service.ts` | 523, 1846, 3147–3152, 3959 | A handoff admitted for a live query rereads mutable recovery intent later. An exit followed by tab close can erase both entries during preflight. An idle switch writes the requested role before resume succeeds, so failed replacement can leave recovery describing a role the source never ran under. This matters for an already admitted handoff, not a fresh request from a dead caller. | Bind the handoff to the query token and its actual role at admission. Keep recovery intent for watchdogs only. Refuse a changed source if no snapshot is available. |
| Major | `chat-session.service.ts` | 1847–1854 | The existing info log still serializes absolute `workspaceRoot` and `cwd`. Either can include an account identifier. Logger inlines objects at `logger.ts` 227–232. | Omit both fields and test with distinct private directory markers. |
| Major | `tab-manager.service.ts` | 1450–1458 | A native Command Center tab with enforcement unavailable hands off. The successor copies origin and Hands-on but drops `commandCenterRoleUnenforced`. The new tab looks restricted until a later RPC updates it. Handoff returns success alone and supplies no Command Center system prompt (`chat-session.service.ts` 1865–1874). | Preserve known unenforced state for the same runtime. Send actual launch evidence to the tab and retain the prompt-only instruction on unsupported runtimes. |
| Minor | `chat-session.service.ts` | 500–505, 3015–3016 | Activating an already live restricted query from a different tab before role migration can return false. The SDK binds S before awaiting metadata and notifying listeners (`sdk-agent-adapter.ts` 2046–2094). Evidence looks under S and the requesting tab, missing the owning tab. Continue normally takes the pending branch here. Resume has no such branch. | Consult the live Claude query config or its owning tab before declaring enforcement absent. Never use recovery as proof. |
| Minor | `chat-session.service.ts` | 1973–1977, 2390–2394 | Outside the pickers, sending a selected attachment still logs the absolute paths when debug logging is enabled. `composer-attachments.service.ts` 264 forwards file paths. | Keep the count and remove the two `files` log properties. |
| Minor | `file-rpc.handlers.ts` | 180–183, 229–232, 257–269 | Basenames can contain personal details. A newly constructed Error also gives the logger a fresh stack, which can contain local installation paths (`logger.ts` 255, 321–323). Neither exposes the selected directory in ordinary native picker use. | For logs shared in bug reports omit names and pass a plain error category in context to avoid stack paths. |
| Major | `chat-session-agent-child.spec.ts` | 1083–1104, 1123–1142 | The recovery test fails before role carry. End removes pending lineage and missing metadata blocks the successor at service lines 751–785. The catch hides an unstubbed registry call. In the reuse case two source launches already satisfy the call-count check, so a failed handoff could pass. | Seed source metadata, stub hydration, interrupted agents and resume-state writes, await the callback, then assert success and the expected successor tab on the last launch. |
| Minor | `file-rpc.handlers.picker-privacy.spec.ts` | 45–46, 99–100, 164 | JSON serialization skips standard Error message and stack fields. The negative string checks would pass even with the original rejection carrying a path in those fields. | Inspect the actual logger arguments including message and stack, or assert an exact category-only context. |

## Checks and evidence

**Silent failure and user action.** A successful handoff can lose restrictions on its first turn. The renderer change now preserves the origin and Hands-on preference for subsequent sends. Without the origin, `command-center-persona.ts` 16–19 and `message-sender.service.ts` 1209–1217 would omit the role and trigger an idle Hands-on restart. The distinction between an applied role and a pending user switch matters.

**Input and lifecycle.** Applied evidence takes precedence. An explicit unsupported result correctly stops fallback. `recordQueryRole` (467–476) clears the recovery entry for ordinary and unsupported queries. Resolution migrates tab or previous-ID evidence. Stream end (934–946) removes live evidence and normally leaves resolved recovery available. The SDK deregisters before notifying (`session-control.service.ts` 504–540), so the lifecycle lookup at end can already be empty. Tab close retains a different active SDK ID but clears inactive recovery and the tab key. The SDK registry stores the launch config (`session-query-executor.service.ts` 1615–1624). The handoff service already checks the predecessor token at 989–1002. These give a way to capture the role without guessing from later recovery state.

**Evidence.** The equality test preserves the old true condition. I found no new false true. Successful direct continues check pending first, skip queued or already evidenced results, and handle slash results separately (2163–2182). Resume only emits evidence on activation. An ordinary live Claude query activated with a role can legitimately yield false, although the header’s claim that the provider cannot block tools is too broad (`command-center-header.component.ts` 55–58).

**Dependency and malformed input.** The gate at `command-center-tools.ts` 46–69 returns no decision on missing names. Background enforcement, main browser guidance, exact denials for either caller and main-only lookup accounting run in that order. The generic child denial accurately describes unavailable tools. The common prefix describes the parent policy. The delegation routes remain allowed. The persona at `command-center-persona.ts` 12 reserves SDK subagents for read-only research. No listed capability is required for that delegation. Missing background flags still pass as before (spec line 25).

Both pickers catch dialog failures. File stat failure returns size zero and still attaches the path. Image stat/read failures return an empty list. Neither class directly reports to Sentry or rethrows normal filesystem errors. The allowlist in `loggable-error-name.ts` 21–40 excludes arbitrary names and messages. Basename meets the narrower native-path requirement. The new handoff log field itself is a fixed role literal validated by `chat-rpc.schema.ts` 77, 123, 196. No prompt or separate email field reaches that log.

**Regression sensitivity and missing cases.** Compared with main by inspection, without reverting files. Both native rows at `chat-continue-slash-before-resume.spec.ts` 928–944 force the streamless-router predicate false and start without a role. Main returned no evidence. The new false assertion catches that omission. The pre-existing absence-of-pending assertion alone cannot catch it. The positive carry test inspects the second SDK call and fails on main. The reuse, no-role and missing-source controls pass on main. They protect against unconditional role injection. The main browser reason, permitted child status and successful picker results also pass on main. Child browser denial, Edit denial, missing tool name, both skip payloads and direct error-message assertions distinguish the change. The new frontend origin and enabled Hands-on checks fail on main. The ordinary-tab checks pass on main and optional chaining allows them to pass even if no tab is found. Assert that the tab exists. Add an interleaving test that blocks admission, resolves the tab, then checks the successor’s actual SDK config.

## Decisions

I reviewed the evolving uncommitted worktree including the renderer change. I treated the live source query as authoritative over recovery intent because the latter can precede a failed launch. That choice is reversible by separating recovery and handoff state. Score 5/10. The common paths and targeted regressions work, but incomplete identity handling prevents a sound security verdict. The fixes are localized and the core gate works.

## Commands and results

`git status` via ptah_inspect showed six modified backend files, the untracked picker spec and task folder, then two frontend changes. Its diff_stat returned no output. The hidden folder listing returned no matches in ptah_inspect. Other reads used Ptah source, structure and search tools.

```text
ls -A .ptah/specs/TASK_2026_2470_ae80
context.md
follow-ups.md
lane-agent-sdk.md
task.md

git diff main
6 tracked backend files initially, 8 tracked files on recheck including tab adoption and its tests

npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/command-center-tools.spec.ts
Test Suites: 1 passed, 1 total
Tests:       8 passed, 8 total

npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts
Test Suites: 1 passed, 1 total
Tests:       68 passed, 68 total

npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-session-agent-child.spec.ts
Test Suites: 1 passed, 1 total
Tests:       65 passed, 65 total
After test additions
    TypeError: this.subagentRegistry.isResumeStateHydrated is not a function
Test Suites: 1 failed, 1 total
Tests:       2 failed, 65 passed, 67 total
After the callback catch
Test Suites: 1 failed, 1 total
Tests:       1 failed, 66 passed, 67 total

npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/file-rpc.handlers.picker-privacy.spec.ts
Test Suites: 1 passed, 1 total
Tests:       6 passed, 6 total

npx jest --config libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-state/src/lib/tab-manager.handoff-adoption.spec.ts
Test Suites: 1 passed, 1 total
Tests:       21 passed, 21 total
After test additions
Test Suites: 1 passed, 1 total
Tests:       24 passed, 24 total
```

Repeated commands are grouped above. The two session suites initially passed twice. Ptah diagnostics hit the 1024 MB limit across all seven backend files and again for RPC subsets, including the service alone. The SDK pair returned zero errors and warnings. The tab manager had no direct diagnostics, with 27 errors reported in sibling files. No full type-check or runtime UI verification is claimed.

