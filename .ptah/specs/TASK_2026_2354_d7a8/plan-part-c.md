# Plan part C (CE-1): classifier, coordinator, reminder - TASK_2026_2354_d7a8

Scope: R9-R12, R30, AC4 (task-description.md:40-44, 78). The decision guard and the badge
stay in part CE (plan-part-ce.md). The route reference is owned by part AB.
Paths are relative to the worktree `D:/projects/PtahCode/.claude-worktrees/auto-lane-routing`.

## Classifier (R30)

File: CREATE `libs/backend/lane-routing/src/lib/scope/rule-classifier.ts`, exported from
`libs/backend/lane-routing/src/index.ts` next to the scope exports (index.ts:117-124, from the
handoff notes). It is pure: no DI, no I/O, no skill execution.

```ts
import type { TASK_TYPES } from '@ptah-extension/shared';      // Verified: route-decide-args.schema.ts:2
import type { DEPTHS } from '../contracts/route-decide-args.schema'; // Verified: :7
export type RuleTaskType = (typeof TASK_TYPES)[number];
export type RuleDepth = (typeof DEPTHS)[number];
export interface RuleMentionCounts { readonly files?: number | null; readonly libraries?: number | null }
export interface RuleClassification {
  readonly engineering: 'yes' | 'no';
  readonly taskType: RuleTaskType | null; // null exactly when engineering === 'no'
  readonly depth: RuleDepth | null;       // null exactly when engineering === 'no'
  readonly matchedKeyword: string | null; // null = no row matched (broader-flow fallback)
  readonly source: 'rules';
}
export function classifyByRules(text: string, counts?: RuleMentionCounts): RuleClassification;
```

Rule table (ported from `.claude/skills/orchestration/SKILL.md:16-25`, same precedence: the
first row with a match wins). Matching is case-insensitive on whole words (`\b...\b`), listed
inflections only, so `address` never matches `add` and `prefix` never matches `fix`.

```ts
export const TYPE_RULES: ReadonlyArray<{ type: RuleTaskType; words: readonly string[] }> = [
  { type: 'SAAS_INIT', words: ['new saas', 'multi-tenant', 'multitenant', 'scaffold workspace'] },
  { type: 'DEVOPS', words: ['ci/cd', 'pipeline', 'pipelines', 'docker', 'kubernetes', 'k8s',
      'deploy', 'deploys', 'deployed', 'deploying', 'deployment'] },
  { type: 'CREATIVE', words: ['landing page', 'marketing', 'brand', 'branding', 'visual', 'visuals'] },
  { type: 'FEATURE', words: ['implement', 'implements', 'implementing', 'implementation', 'add',
      'adds', 'added', 'adding', 'create', 'creates', 'creating', 'build', 'builds', 'building'] },
  { type: 'BUGFIX', words: ['fix', 'fixes', 'fixed', 'fixing', 'bug', 'bugs', 'error', 'errors',
      'issue', 'issues', 'crash', 'crashes'] },
  { type: 'REFACTORING', words: ['refactor', 'refactors', 'refactoring', 'improve', 'improves',
      'improving', 'optimize', 'optimise', 'optimizing'] },
  { type: 'DOCUMENTATION', words: ['document', 'documents', 'documented', 'documentation',
      'readme', 'guide', 'guides'] },
  { type: 'RESEARCH', words: ['research', 'investigate', 'investigating', 'analyze', 'analyse',
      'analysis'] },
];
// No row matched on an engineering turn: SKILL.md:28-29 "none fits -> pick the broader flow".
export const FALLBACK_TYPE: RuleTaskType = 'FEATURE';
// Depth when no file/library count decides (SKILL.md:31-35: new features/unclear -> Full,
// refactoring/known -> Partial, simple fixes -> Minimal).
export const DEFAULT_DEPTH: Readonly<Record<RuleTaskType, RuleDepth>> = {
  SAAS_INIT: 'Full', CREATIVE: 'Full', FEATURE: 'Full', DEVOPS: 'Partial', REFACTORING: 'Partial',
  DOCUMENTATION: 'Partial', RESEARCH: 'Partial', BUGFIX: 'Minimal',
};
```

Depth rules, first match wins (SKILL.md:33-35): `libraries >= 2` or `files >= 5` -> Full;
`files` 2-4 -> Partial; `files === 1` -> Minimal; otherwise `DEFAULT_DEPTH[type]`.
Counts: a non-null value in `counts` wins; otherwise the classifier counts distinct
path-like tokens (`[\w./-]+\.(ts|tsx|js|mjs|json|md|html|scss|css|py|yml|yaml)`) as files
and distinct `libs/<a>/<b>` or `apps/<a>` prefixes as libraries.

Engineering rule: `yes` when a type row matched, or files/libraries > 0, or the text is
not a question and holds a code token (`snake_case`, `camelCase`, a backtick span, a path) or
an engineering noun (`code, repo, host, api, rpc, test, tests, spec, component, service,
library, module, function, endpoint, config, schema, routing, lane, lanes, model, ui`).
A question is trimmed text ending in `?` or starting with `what|why|how|who|when|where|which|
is|are|does|do|can|could|should`. Otherwise `no`, with `taskType` and `depth` null.

Fixtures (`rule-classifier.spec.ts`, `it.each`):

| # | Input | engineering | taskType | depth | Why |
| - | ----- | ----------- | -------- | ----- | --- |
| 1 | The context request (task brief: "Make host lane routing automatic ... start a local model load.") | yes | FEATURE | Full | no row; code token `ptah_agent_spawn`; fallback FEATURE, default Full (decisions.md:5) |
| 2 | `hi there!` | no | null | null | no signal |
| 3 | `thanks, that works` | no | null | null | no signal |
| 4 | `What is the difference between a mutex and a semaphore?` | no | null | null | pure question, no row |
| 5 | `Scaffold workspace for a new SaaS with multi-tenant billing and add auth` | yes | SAAS_INIT | Full | beats FEATURE `add` |
| 6 | `Fix the Docker deploy pipeline that fails on arm64` | yes | DEVOPS | Partial | beats BUGFIX `fix` |
| 7 | `Build a landing page for the marketing site` | yes | CREATIVE | Full | beats FEATURE `build` |
| 8 | `Add a retry option to the session export` | yes | FEATURE | Full | default depth |
| 9 | `Fix the null error in libs/backend/lane-routing/src/lib/scope/scope-check.service.ts` | yes | BUGFIX | Minimal | 1 file |
| 10 | `Refactor routing-reminder.format.ts, routing-reminder.format.spec.ts and host-routing.coordinator.ts` | yes | REFACTORING | Partial | 3 files |
| 11 | `Fix the crash in a.ts b.ts c.ts d.ts e.ts` | yes | BUGFIX | Full | 5 files |
| 12 | `Optimize startup in apps/ptah-electron and libs/backend/agent-sdk` | yes | REFACTORING | Full | 2 libraries |
| 13 | `Update the readme guide for the CLI lanes` | yes | DOCUMENTATION | Partial | default depth |
| 14 | `Investigate why lane spawns are slow` | yes | RESEARCH | Partial | not a question form |
| 15 | `Please address the prefix handling in the host config` | yes | FEATURE | Full | `address`/`prefix` do not match; nouns |
| 16 | `Rename the helper` with `counts = { files: 1 }` | yes | FEATURE | Minimal | count overrides |

## Coordinator changes (R9)

File: MODIFY `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts`.
Delivery stays next-turn through the existing queue (`this.queue.put(state.latestSessionKey,
reminder, REMINDER_OWNER, configGeneration)`, coordinator.ts:482-487); nothing awaits on the
admitting turn (R12). Every async step re-runs the guards of `settlePreflight` (coordinator.ts:
437-454: tab identity, epoch, configuration generation, enabled, revision/generation).

New private `queueRuleReminder(tabId, state, epoch, configGeneration, generation, text,
preflight: PreflightResult | null)`: runs `classifyByRules(text)`; returns when `engineering
=== 'no'`; builds labels with `reminderLabels(preflight, rules)`; asks part AB for the
`RouteRef` (async); re-checks the guards; calls `formatRoutingReminder`; queues. At most one
rule reminder per `state.generation` (new field `ruleReminderGeneration`), so one turn yields
one reminder.

| Case | Line today | New behaviour | Fixture (coordinator spec) |
| ---- | ---------- | ------------- | -------------------------- |
| unavailable scope | 298-307: `markUnknown`, warn, `return` | keep `markUnknown` and the warn, then `queueRuleReminder(..., snapshot.turnText, null)`, then `return` (revision unchanged) | scope stub returns `{kind:'unavailable'}`; next-turn queue holds a reminder tagged `(rules)`; no pre-flight call |
| `engineering === null` | 298-299, same branch | same as above, no warn | scope `answered` with `engineering: null`; reminder tagged `(rules)` |
| model-cold pre-flight | 467-474: `formatRoutingReminder` returns `null` for fallback-only, then `discarded('fallback-only')` | answers with `source !== 'model'` take the classifier values over `outcome.request`; reminder queued; `discarded('fallback-only')` is removed | pre-flight result with both answers `source:'skill-table', fallbackCause:'model-cold'` |
| low-confidence | same lines; today kept only when the other answer is model | `fallbackCause:'low-confidence'` (preflight-answer.ts:148-153 sets `source:'skill-table'`) uses the classifier value for that answer; the other answer keeps its model value | taskType `low-confidence` + depth model 0.9 -> `taskType=... (rules); depth=... (model, 0.90)` |

Unchanged: `'error' in outcome` (455-458) and `outcome.result === null` (459-466) still
report and return. `routedRevision`, `routedScope` and the cache put (475-481) run for the
model-cold and low-confidence cases too. Cache entries keep the raw `PreflightResult`; rule
values are not cached. A `null` from the formatter (no route ref) logs
`discarded(tabId, 'pre-flight', 'no-route')`.

## Reminder (R10-R12)

File: REWRITE `libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts`.
`ROUTING_REMINDER_MAX_LENGTH = 600` stays (format.ts:11). `CLOSING` (format.ts:18) and the
fallback-only drop (format.ts:37-39) are deleted; `RoutingCandidates` (21-24) is replaced by
the route ref. `ROUTING_NUDGE_TEXT` and `formatSurfaceRouteReminder` stay as they are.

```ts
// RouteRef is a B0 type owned by part AB (`libs/backend/lane-routing/src/lib/route-spawn.types.ts`,
// exported from `@ptah-extension/lane-routing`). Import it; do not declare a local copy.
// Produced by `RouteDecideService.rankReminderRoster` (AB2b). At-limit lanes are already excluded.
import type { RouteRef } from '@ptah-extension/lane-routing';
export interface ReminderLabel { readonly value: string; readonly source: 'model' | 'rules'; readonly confidence: number | null }
export interface ReminderLabels { readonly taskType: ReminderLabel; readonly depth: ReminderLabel }
export function reminderLabels(result: PreflightResult | null, rules: RuleClassification): ReminderLabels | null;
export function formatRoutingReminder(labels: ReminderLabels, route: RouteRef | null): string | null;
```

`reminderLabels`: per answer, the model value when `source === 'model'` and `value !== null`,
otherwise the rule value with `source: 'rules'`; `null` when rules say `engineering: 'no'` and
no model value exists. `formatRoutingReminder` returns `null` only for `route === null`.

Template (one line; `{label}` per phase in order p1 plan, p2 implement, p3 review,
p4 research, p5 tests, p6 docs; `laneLabel === null` prints `unavailable`):

```
Routing: taskType={T} ({src}[, {conf}]); depth={D} ({src}[, {conf}]). Use this roster directly: pass route {routeId:"{routeId}", phaseId} to ptah_agent_spawn. Roster: p1 plan={l1}; p2 implement={l2}; p3 review={l3}; p4 research={l4}; p5 tests={l5}; p6 docs={l6}. Lanes: {lanes}.
```

Bounds: labels capped at 32 chars, `routeId` at 16, confidence `toFixed(2)`. Worst-case
mandatory part (everything before ` Lanes:`) is 443 chars (counted with `node -e`), so it is
never truncated. ` Lanes: ...` is dropped from the tail with `+N more` until the text fits
600; with no lanes left the section is omitted. No `.slice` of mandatory text.

Example 1 (all rules, 312 chars, `node -e` count):
`Routing: taskType=FEATURE (rules); depth=Full (rules). Use this roster directly: pass route {routeId:"rt_7f3a9c", phaseId} to ptah_agent_spawn. Roster: p1 plan=codex; p2 implement=opencode; p3 review=copilot; p4 research=glm-local; p5 tests=codex; p6 docs=unavailable. Lanes: codex, opencode, copilot, glm-local.`

Example 2 (mixed, 345 chars, `node -e` count):
`Routing: taskType=BUGFIX (model, 0.82); depth=Minimal (rules). Use this roster directly: pass route {routeId:"rt_0c21e4", phaseId} to ptah_agent_spawn. Roster: p1 plan=subagent:software-architect; p2 implement=codex; p3 review=subagent:code-logic-reviewer; p4 research=unavailable; p5 tests=opencode; p6 docs=unavailable. Lanes: codex, opencode.`

## Files and tests

Write set:
- CREATE `libs/backend/lane-routing/src/lib/scope/rule-classifier.ts`
- CREATE `libs/backend/lane-routing/src/lib/scope/rule-classifier.spec.ts` - fixtures 1-16
- MODIFY `libs/backend/lane-routing/src/index.ts` - export `classifyByRules`, `RuleClassification`, `RuleMentionCounts`
- REWRITE `libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts`
- MODIFY its spec `routing-reminder.format.spec.ts` (same folder; Assumption: exists, check with
  `ptah_search_files`) - examples 1 and 2 verbatim with length asserts; six roster entries;
  no `gate-0.1` substring; lane-tail trimming at 600 with 32-char labels; `route === null` -> null
- MODIFY `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts`
- MODIFY `host-routing.coordinator.spec.ts` (same folder; Assumption: exists) - the four R9
  fixtures above; plus "reminder is queued after the admitting turn resolves" and "a Disable
  or epoch change during the route-ref await queues nothing".

Projects: `lane-routing`, `rpc-handlers`. Inner loop: `npm run verify -- --related -p
lane-routing,rpc-handlers` and `npm run verify -- -t lint,typecheck -p lane-routing,rpc-handlers`.

## Decisions

- D-C1 No-match engineering turn -> FEATURE/Full. Options: null, FEATURE, RESEARCH. Evidence:
  SKILL.md:28-29 (broader flow), decisions.md:5 expects FEATURE/Full for the context request,
  which matches no row. Reversible.
- D-C2 Per-answer source tags, not one tag. Options: one tag, per answer. Evidence: preflight-
  answer.ts:148 decides `source` per answer, so a mixed result exists. Reversible.
- D-C3 Mention counts come from the optional parameter, else from the text. Evidence: R30
  "when available"; the coordinator has no count source in the read ranges. Reversible.
- D-C4 Rule values are not cached; the cache keeps the model result (coordinator.ts:477-481).
  Reversible.
- D-C5 The formatter trusts part AB to exclude at-limit lanes from `lanes` and `laneLabel`.

## Open questions

- Part AB: the async entry point that returns `RouteRef` for `(taskType, depth)` and its
  timeout; `null` on failure is assumed. Also confirm `PHASE_KINDS` order matches p1-p6.
- Should `'error' in outcome` (coordinator.ts:455) also queue a rule reminder? R9 lists four
  cases only, so this plan leaves it unchanged.
- Assumption: `queue.put` with the same `REMINDER_OWNER` replaces an older entry; check the
  queue implementation before relying on it for dedup.
