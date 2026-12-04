## Changes

The coordinator classifies missing answers with the rule classifier and ranks the six reminder phases through the public lane-routing service. The formatter uses the shared route id and shortens the eligible lane list when necessary. Scope admission stays synchronous. The coordinator subscribes to the SDK session-end callback registry and clears session-pinned records at teardown. Routing configuration generation changes clear all route records. The SDK session id replaces the provisional tab key on resolution.

## Reminder cases

| Condition | Handling | Coordinator fixture |
| --- | --- | --- |
| Unavailable scope | applyAssessment sends the turn text directly to queueReminder | queues a next-turn rule reminder for unavailable |
| Unknown engineering | Same path, with no warning or pre-flight | queues a next-turn rule reminder for unknown engineering |
| Model cold | settlePreflight passes the scoped request to queueReminder and retains the raw cache result | fills missing model-cold answers with rules |
| Low confidence | reminderLabels replaces the affected answer and retains the confident model depth | fills missing low-confidence answers with rules |

## Example reminders

312 characters

`Routing: taskType=FEATURE (rules); depth=Full (rules). Use this roster directly: pass route {routeId:"rt_7f3a9c", phaseId} to ptah_agent_spawn. Roster: p1 plan=codex; p2 implement=opencode; p3 review=copilot; p4 research=glm-local; p5 tests=codex; p6 docs=unavailable. Lanes: codex, opencode, copilot, glm-local.`

345 characters

`Routing: taskType=BUGFIX (model, 0.82); depth=Minimal (rules). Use this roster directly: pass route {routeId:"rt_0c21e4", phaseId} to ptah_agent_spawn. Roster: p1 plan=subagent:software-architect; p2 implement=codex; p3 review=subagent:code-logic-reviewer; p4 research=unavailable; p5 tests=opencode; p6 docs=unavailable. Lanes: codex, opencode.`

## Changed expectations

- R9 replaces fallback-only suppression and undetermined skill-table labels with rule values.
- R10-R11 replace the old candidate and subagent lists, pre-flight prefix, and executor deferral with the six-phase roster and spawn instruction. Coordinator continuation, reset and supersession tests now match the new prefix.
- R10-R12 retain labels on a null roster. Length checks preserve the full mandatory text and verify lane-tail truncation.

## Multi-turn spec changes

The route-decide double supplies a deterministic six-phase roster from `rankReminderRoster` and a `clearRouteRecords` mock. The first run with the updated double compiled and identified one obsolete text expectation.

**Test:** vague &rarr; one nudge &rarr; agreed &rarr; routed &rarr; reminder on the next turn

**Old:** `Routing: pre-flight taskType=FEATURE (model, 0.86); depth=Partial (model, 0.74). Available lanes: codex. Available subagents: backend-developer. Executor choice stays with gate-0.1 at plan approval.`

**New:** `Routing: taskType=FEATURE (model, 0.86); depth=Partial (model, 0.74). Use this roster directly: pass route {routeId:"rt_test", phaseId} to ptah_agent_spawn. Roster: p1 plan=codex; p2 implement=codex; p3 review=codex; p4 research=codex; p5 tests=codex; p6 docs=codex. Lanes: codex.`

**Requirements:** R10-R11 specify the roster and spawn instruction. The test still checks R12 by draining exactly one reminder on the next turn.

## Verification

**Scoped Jest, exit 0**

```text
Test Suites: 3 passed, 3 total
Tests:       58 passed, 58 total
Snapshots:   0 total
Time:        14.585 s, estimated 24 s
```

**TypeScript, exit 0**

`npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` produced no output.

**ESLint, exit 0**

`npx eslint` on the five assigned TypeScript files produced no output.

**Encoding check**

```text
libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts head non-ascii lines 2 missing now 0 new non-ascii lines 0
libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts head non-ascii lines 2 missing now 0 new non-ascii lines 0
libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts head non-ascii lines 3 missing now 0 new non-ascii lines 0
.ptah/specs/TASK_2026_2354_d7a8/batch-C2-report.md head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Exports needed

None identified.

## Decisions

The explicit C2 requirement for a null roster takes precedence over the earlier plan. The reminder reads `No roster available.` The roster service owns eligible-lane filtering.

## Not done

A reset can precede the roster service storing a record from an already-running rank. The coordinator suppresses delivery, but atomic invalidation of such a late record requires service-side support. Ptah tools and skill discovery were unavailable. Used native workspace tools.
