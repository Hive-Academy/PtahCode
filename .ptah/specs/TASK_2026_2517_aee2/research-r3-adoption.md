# R3 - Why the router is not the orchestrator's second brain

Scope: read-only. Paths relative to the worktree root. Data: `~/.ptah/state/ptah.sqlite`, opened read-only
(no `sqlite3` binary; Python `sqlite3` with `mode=ro`). Window in the table: rows ended in the last 30 days,
but the oldest row is 2026-12-10, so it is effectively 7 days (1085 rows).

## Verdict

The router is optional by construction. The pin path (`cli` given) is the cheapest, never refused under the
default policy, and never overridden. The prompt text that exists teaches "discover from `ptah_agent_list`" and
"skip `ptah_route_decide` silently if not listed". The hook roster is a fixed 6-phase template that does not
match the phases the orchestrator runs. Failure feedback is mostly wired to the wrong signal: the Grok limit text
the user saw matches no classifier, and ptah-cli connection failures are recorded as capability failures.

## 1. The hook roster

- Text built in `libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts:79-98`
  (`formatRoutingReminder`): `Routing: taskType=...; depth=.... Use this roster directly: pass route
  {routeId:"...", phaseId} to ptah_agent_spawn. Roster: p1 plan=...; p2 implement=...`. Capped at 600 chars (`:11`).
- The nudge "the engineering scope does not look settled yet..." is `ROUTING_NUDGE_TEXT` (`:44-45`). It is queued at
  `host-routing.coordinator.ts:656` when the scope revision is not `settled` and not yet nudged. It tells the agent
  to ask the user; it carries no routing.
- The roster comes from `RouteDecideService.rankReminderRoster` (`libs/backend/lane-routing/src/lib/route-decide.service.ts:284-312`),
  called from `host-routing.coordinator.ts:797`. It runs a real `gate-0.1` ranking, but over a hardcoded phase list:
  `REMINDER_PHASES` (`libs/backend/lane-routing/src/lib/route-spawn.types.ts:44-51`) =
  p1 plan, p2 implement, p3 review, p4 research, p5 tests, p6 docs. Line 292 feeds that list to the ranker; the
  formatter at `routing-reminder.format.ts:82` prints the same six.
- Mismatch with real phases:
  - Orchestration runs phase kinds such as `architecture`, `batch`, `document-review`, and a per-batch re-key
    (`.claude/skills/orchestration/references/lane-assignment.md:28-30`, `:167-173`). `architecture`/`batch` have no
    reminder row. The reminder ids `p1..p6` are not the ids the agent later uses.
  - The roster is built from the user's prompt only (`request`, taskType, depth) before any plan or `batches.md`
    exists, so `phaseId` is a placeholder. The agent has to map "my batch 3" onto "p2 implement" itself.
  - Only the first 32 chars of each lane label survive, and `route.phases[...]` shows a lane id, not model/effort.
    A spawn with `route` does resolve model/effort from stored facts (`spawn-route-resolver.ts:199-225`), but the
    agent cannot see that from the reminder.
- Expiry: roster refreshed only past `ROSTER_TTL_MS` on a settled turn (`host-routing.coordinator.ts:628-641`).
  A stale `routeId` makes spawn throw "Unknown or expired route ... spawn without route"
  (`spawn-route-resolver.ts:203-205`), which teaches the agent to drop `route`.
- `gate01-plan.ts:121` falls back to the same `REMINDER_PHASES` when a plan cannot be parsed.

## 2. Spawn without route: what actually happens

Source: `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts`.

- Policy default: `agentOrchestration.spawnRoutingPolicy` = `'advise'`
  (`libs/backend/platform-core/src/file-settings-keys.ts:400`; resolver fallback `spawn-route-resolver.ts:130-136`).
  Also `hostRouting` = true (`:399`).
- No route, no `cli`/`ptahCliId` (unpinned): the resolver already auto-ranks (`:344-353`) with
  `phaseKind = phase.kind ?? taskKind ?? 'implement'` and returns `laneSelectedBy: 'ranking'`. If ranking is
  unavailable it throws on HTTP (`:346`) or falls to `native-fallback` on stdio (`:347`). So "auto-route inside
  spawn" exists, but only for unpinned spawns. Its inputs are weak: `taskType` defaults to FEATURE and depth to
  Partial when no calibration (`route-decide.service.ts:333-334`), one phase, no review-independence context.
- Native default when ranking is unavailable: `AgentSpawnEnvironment.preferredCli()`
  (`libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts:441-505`): first
  installed, non-disabled entry of `agentOrchestration.preferredAgentOrder`, else first installed CLI from detection.
  Tool schema text "omit for the configured default" (`mcp-core/tool-description.builder.ts:831`).
  I did not read `~/.ptah/settings.json` values.
- Pinned (`cli` or `ptahCliId`), no route, policy `advise` (`:255-342`): ranks only to annotate. If policy is
  `enforce` and no `pinReason`, refusal `policy-unjustified-pin` (`:324-330`); under `advise` it never refuses
  except `unknown-lane`. It returns `routingBypass {policy, pinnedLane, ranking, pinHeld, reason, pinReason,
  alternative}` (`:331-334`) and, for a lane at its limit, a `pinned-at-limit` warning (`:336-338`).
  Confirmed: the pin holds (`selected(pin, {...ranked.facts, source:'pin'}, ...)` at `:340`). `off`: returns
  immediately, no ranking (`:254`).
- Consequence: `cli:'codex'` is the zero-friction call. Neither a route nor a reason is required.

## 3. Prompt and skill text

No text says route_decide is required. Several say or imply the opposite.

- `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.ts:80`: "**Discovery:** call `ptah_agent_list`;
  never rank the results or carry a vendor list across sessions." The system prompt (always loaded) mentions no
  `ptah_route_decide` anywhere in the lane section (`:76-85`). A golden copy exists in
  `libs/backend/agent-sdk/src/lib/helpers/__fixtures__/sdk-query-options-builder.golden.json:520` and
  `vendor-roster-drift.spec.ts:127` asserts "never rank the results", so the sentence is test-locked.
  "Never rank" is aimed at vendor lists, but it also removes the agent's reason to prefer a ranking tool.
- `.claude/skills/agent-lanes/SKILL.md:15-16`: "call `ptah_agent_list` before choosing. Its rows are the only
  lanes that exist." Lines `:57-63`: "the orchestrator **may** call `ptah_route_decide` ... If `ptah_route_decide`
  is not listed, skip it silently." (optional wording).
- `.claude/skills/orchestration/references/lane-assignment.md:28`: "If `ptah_route_decide` is listed, make the
  initial `stage:'gate-0.1'` call" (conditional on being listed, i.e. mandatory only inside a full orchestration
  run). But `:175-189` ("Live phase-kind roster") says: pinned phase -> use the named lane; "Not pinned -> choose a
  live row by capability and availability ... Fill this roster from current `ptah_agent_list` rows". That is a
  second, competing path to a lane that never touches the router.
- `.claude/skills/orchestration/SKILL.md:37-44`: when a `Routing:` reminder is present, take taskType/depth from it
  and do not call pre-flight. It reads the reminder as a classification hint, and nothing there tells the agent
  that the roster in the same reminder is the spawn source for every lane delegation. Phase routing at `:62` is
  tied to Gate 0.1 only.
- `agent-lanes/SKILL.md:206-209`: ad-hoc delegations (one-off review, test, research lane) are outside Gate 0.1,
  so no skill step triggers the router for them. These are most of the volume (see section 5).
- Net: the system prompt is the only text present in every session, and it says "discover via list". The router
  guidance lives in two skills that load only when orchestration or lanes are in play, and is worded "may" /
  "if listed".

## 4. Limit and failure feedback

### 4a. Grok "Weekly usage limit reached"

- Plan-limit owner discovery: `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`.
  Usage reads come from `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts`, which returns
  `statusOnly('no-usage-source')` when no reader exists for the owner (`:546-576`). Readers I saw: Ollama Cloud
  (`quota/readers/ollama-cloud-plan-usage.reader.ts`). The router showing grok `unknown/no-usage-source` is
  consistent with that: there is no proactive Grok usage source, so the only Grok signal is a failure text.
- Failure-text classifier: `.../limits/lane-limit-classifier.ts`. The Grok matcher is
  `GROK_LIMIT_REGEX = /subscription:free-usage-exhausted|reached your free Grok Build usage limit/i` (`:77-78`)
  plus a 402 balance pattern (`:86-90`). The observed text "Grok is rate limited: Weekly usage limit reached"
  matches neither. Also `classifyLaneLimit` only runs on a failed exit (`agent-process-manager.service.ts:4582-4614`,
  "Runs once per failed exit"). This is inference from the regex source; I did not replay the text through it.
- The generic rate-limit matcher (`lane-rate-limit-classifier.ts:23-30`) needs "429" on the same line, and its
  header says it never feeds quota or limit state (`:13-14`). Not matched either.
- Data confirms it: all 16 Grok failures in the DB are `failed / crash`; the latest at 2026-12-17 18:50 UTC
  and today's seven are `crash`, none `usage-limit`. The column `limit_window_kind` is NULL on all 1085 rows.
  So the lane never became at-limit for routing; `crash` is not in the capacity set (below), so each Grok failure
  also lowered Grok's score.
- Which CLIs have a quota wording: codex, claude (via `ptah-cli`/anthropic), antigravity, opencode, ollama-cloud,
  grok (two patterns), kimi (`:193-202`). No wording for copilot via this path (copilot uses its own
  `copilotLimit`, `agent-process-manager.service.ts:4628`) or Cursor.

### 4b. ptah-cli "API Error: Connection refused (ECONNREFUSED)", 0 tool calls, exit 0

- Failure class function: `limits/lane-failure-class.ts:22-36`. Precedence: delivered/unverified -> null;
  stopped -> `user-stop`; quota -> `usage-limit`; rate-limited -> `usage-limit`; timeout; auth; `failed` ->
  `crash`; `completed` + `no-deliverable` -> `bad-output`. Classes: usage-limit, auth, crash, timeout, bad-output
  (`libs/shared/src/lib/types/lane-outcome.types.ts:45-51`). There is no `connection`/`infrastructure` class.
- Exit 0 + status completed + verdict no-deliverable => `bad-output` (`lane-failure-class.ts:33-34`). Nothing
  reads "ECONNREFUSED" for lane failure classification. The ECONNREFUSED hits in the repo are in unrelated
  code (provider probes, MCP backoff, `safe-error-kind.ts:40`), not in the lane-outcome path.
- Scoring: only `usage-limit`, `auth`, `timeout` are excluded from delivery rates
  (`libs/backend/lane-routing/src/lib/matrix/local-derivation.ts:46-57`, `CAPACITY_FAILURE_CLASSES`).
  `bad-output` and `crash` count against the lane as capability failures. So the ECONNREFUSED run lowers the
  routing score of that lane/model. Confirmed in the ledger: `pc-23b5bd72-...` has 13 `no-deliverable/bad-output`
  rows, 0 delivered in the window; recent rows show 0 input and 0 output tokens at ~175-181 s duration
  (`lane_outcome_records`). `pc-1f6b20e0-...`: 11 delivered, 3 bad-output.
- Store: `libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.ts` (table `lane_outcome_records`,
  columns `verdict`, `failure_class`, `routing_source`, `route_id`, `phase_id`, `limit_window_kind`).
- Gap summary: (1) an infra failure with exit 0 is typed as the lane's output quality; (2) Grok's current
  wording is unclassified, so it falls into `crash`; (3) no failure class ever sets limit state without a
  matched wording.

## 5. Data (read-only SQLite)

DB: `~/.ptah/state/ptah.sqlite`, tables `lane_outcome_records` (1085 rows), `routing_bypass_events` (792),
`lane_outcome_report_receipts`. Not split into a separate `outcomes.sqlite`/`audit.sqlite` here (those names appear
only in specs). Range: 2026-12-10 to 2026-12-17.

Spawns per lane and `routing_source` (`ended_at` in the last 30 days):

| lane_id | pin | ranking | model | not-routed |
| --- | --- | --- | --- | --- |
| codex | 374 | 65 | 7 | 11 |
| claude | 112 | 23 | 0 | 0 |
| antigravity | 58 | 1 | 0 | 0 |
| grok | 22 | 7 | 0 | 0 |
| pc-1f6b... (ptah-cli) | 15 | 0 | 0 | 0 |
| pc-23b5... (ptah-cli) | 13 | 2 | 0 | 0 |
| subagent | 1 | 6 | 0 | 368 |

Totals across all rows: pin 595, not-routed 379 (mostly subagents), ranking 104, model 7.

With vs without a route (`route_id` not null): 2 of 1085 rows (both codex; phase kinds `review` and `tests`).
So `routing_source = 'ranking'` (104 rows) is the auto-rank of unpinned spawns, not `ptah_route_decide` cards.
`routing_source = 'model'` (7) is the decision model.

Bypass events (`routing_bypass_events`, kind x policy): pinned 435 (159 without a `pinReason`, 276 with), routed 91,
subagent 266. All policy `advise`. By lane: pinned codex 252, claude 99, antigravity 40, grok 22; routed codex 62,
claude 21, grok 5.

Takeaway: about 82% of non-subagent lane runs (595 of ~710) are explicit pins, and `routed` events are 91 vs
435 pinned.

Failure mix: codex 424 delivered, 13 bad-output; grok 13 delivered, 16 crash, 0 usage-limit; ptah-cli lanes as in 4b.

## 6. Ranked causes and design directions (no code)

1. Pin path has no cost and no signal. Under `advise`, `cli:'codex'` returns immediately with only an
   advisory `routingBypass` the agent can ignore; 82% of spawns are pins. Direction: make the cheap path the
   routed one. Options: (a) default to `enforce` with a one-line `pinReason`, which creates a conscious choice
   (435 pins already carry a reason in 276 cases, so the friction is small); (b) in `advise`, when the ranker's
   alternative differs and the pinned lane is held or weaker, return the alternative and require a second call
   with `force`/`pinReason` to proceed. (a) is cheaper and reversible by setting. Fixed decision needed from the
   architect: whether a pin from the current user must stay free (the skills say a user pin wins).
2. The only always-loaded prompt says "discover via `ptah_agent_list`, never rank". Direction: add one sentence
   to `ptah-core-prompt.ts:80` that the roster in a `Routing:` reminder, or `ptah_route_decide`, is the source
   for lane choice, and that `ptah_agent_list` is availability evidence. Update the drift test
   (`vendor-roster-drift.spec.ts:127`) and golden fixture. In `lane-assignment.md:179-189`, make "Not pinned"
   read "use the Decision Brief card or the `Routing:` roster", with the list-row fallback only when the router is
   not listed. Change "may" in `agent-lanes/SKILL.md:58` to a rule.
3. Hook roster is a fixed p1..p6 template. Direction: build the roster from the phases the orchestrator will
   run: the plan from `gate01-plan.ts` (it already extracts phases from an approved plan, `:121` is only the
   fallback), the pack's phase flow (software/research/content/operations), and include `architecture`, `batch`,
   `document-review`. Name the phase kind in the text the agent will use when it spawns, and add `phase.kind` to
   the spawn args so unpinned auto-ranking (`spawn-route-resolver.ts:344`) uses the right kind. Also pass the
   true taskType/depth into auto-ranking, since it defaults to FEATURE/Partial.
4. Failure classification cannot see infrastructure faults. Direction: add a failure class (for example
   `infrastructure` or `provider-unavailable`) for connection refused/reset/DNS and 5xx patterns, and add it to
   `CAPACITY_FAILURE_CLASSES` (`local-derivation.ts:46`) so it is excluded from rates like `auth`/`timeout`. Detect
   it where `matchLaneRateLimit` runs, reading error segments even on exit 0 (`agent-process-manager.service.ts:4623-4646`
   already does this for 429). Also decide whether 0 tool calls plus 0 tokens with exit 0 is `crash` or the new
   class rather than `bad-output`. Schema change: `LANE_FAILURE_CLASSES` plus stored-column validation and the
   decision-model classifier prompt (`failure-class/decision-model-failure-classifier.ts:303-304`).
5. Grok wording is unmatched and there is no proactive source. Direction: add "Grok is rate limited" /
   "Weekly usage limit reached" (and a window of `weekly`, via the existing `WEEKLY_REGEX` at `:112`) to
   `GROK_LIMIT_REGEX`, with the exact CLI text captured from the failed lane's output as a spec fixture. Make
   `classifyLaneLimit` run on completed-with-error as well as failed exits for CLIs known to print limits and exit
   0. This feeds `limit_window_kind`/`limit_reset_at` (both NULL on every row now), so the roster marks Grok
   at-limit until reset. A weekly limit has no reset instant in the text, so the lane needs a fallback expiry
   (for example the same skip-for-run rule in `agent-lanes/SKILL.md:222`).
6. Stale roster drops the agent back to unrouted spawns. Direction: when an expired or unknown `routeId` is
   passed, fall back to ranking (as an unpinned spawn) and warn, rather than throw (`spawn-route-resolver.ts:203-205`).
   Lower priority than 1-5.
7. (Measure) Add a metric: share of spawns with `route_id`, now 2/1085, and a CI-free query using the SQL in
   section 5 so the effect of 1-3 is visible in a week.

Not recommended as stated: "auto-route inside `ptah_agent_spawn` when no route is given". It already exists for
unpinned spawns (`:344-353`); the gap is pinned spawns and weak inputs, covered by 1 and 3.

## Unknowns

- Whether the user's `~/.ptah/settings.json` sets `preferredAgentOrder` with codex first, which would explain
  unpinned spawns defaulting to codex when ranking falls back. Not read.
- Whether the Grok text arrives as an error segment, stdout or a stopReason; the exact wording needed for the
  regex is not in the repo. Smallest experiment: replay the failed Grok lane's output through `classifyLaneLimit`.
- Whether the orchestrator received the `Routing:` reminder at all on those spawns. The bypass table has no
  reminder-delivery flag; only 91 `routed` events exist against 435 pins. `host-routing.coordinator.ts` metrics
  (`host-routing.metrics.spec.ts`) may hold reminder-delivery counts; not inspected.
- The ptah-cli lane's 175-181 s duration with 0 tokens suggests a timeout-like wait, not an instant refusal. I did not
  read that lane's output, so "connection refused" is taken from the task description.
