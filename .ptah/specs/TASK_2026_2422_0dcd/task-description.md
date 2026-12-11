# Requirements - TASK_2026_2422_0dcd

## Context

The Usage dashboard (Electron renderer `apps/ptah-extension-webview`, lib `libs/frontend/dashboard`)
is fed by `UsageAnalyticsService.summarize`
(`libs/backend/usage-analytics/src/lib/usage-summary.service.ts:47`). It reads the persisted usage
record (`session_usage_turns`, via `SessionStatsRepository`) in hour slices (lines 202-237) and
reports it as source `claude-ledger` with a `coverageStart` taken from
`session_usage_coverage.first_captured_at_ms` (lines 262-265; repository
`session-stats-repository.ts:1066`). In parallel it scans provider files live on every request:
Codex, OpenCode, Grok, Kimi, plus stub sources for Antigravity and Ollama Cloud (line 41). Each
live read gets `SOURCE_BUDGET_MS = 10_000` plus `SOURCE_ABORT_GRACE_MS = 1_000` (lines 19, 22);
an overrun marks the source `partial` / `time-budget` and its usage is under-counted
(line 423). Live rows the record already holds are skipped by per-row lookups: Grok
(`findWorkspaceGrokTurn`, lines 326-338), Codex (`hasWorkspaceCodexRun`, 339-346), Kimi
(`hasWorkspaceKimiTurn`, 347-358). Ptah-launched runs of every provider are already written live
by `SqliteSessionUsageSink.recordUsage` (producers `sdk-owner`, `codex-checkpoint`, `cli-lane`,
`provider-session`). Outside-Ptah usage is persisted only for Claude and Codex, by
`UsageReconciliationService` (`usage-reconciliation.service.ts:67`), which imports
`claude-jsonl` and `codex-rollout` logs as `source = 'replay'` rows with persisted cursors
(`usage_source_cursor`), byte/file budgets (lines 47-54) and idle timers. Replay rows that a
live row covers are excluded at read time by `overlappingLiveUsageSql`
(`session-stats-repository.ts:38-57`; `billableAnalyticsUsageSql` at `:60-62`). That overlap
check matches `native_thread_id` only for `codex-checkpoint` and Codex `cli-lane` rows; for other
providers it matches `live.session_id = replay.session_id`, while Ptah `provider-session` /
`cli-lane` rows carry Ptah's own session UUID and keep the provider's session id in
`native_thread_id` or `sessions.detail_json` (`session-stats-repository.ts:897-900,931`). Coverage
is one row per workspace in `session_usage_coverage` (`workspace_key` PK,
`session-store-migrations.ts:95-99`), widened with `MIN(first_captured_at_ms, ...)` on every
billable write, replay included (`session-stats-repository.ts:673-683`). The `claude-ledger`
status is always `partial` (`usage-summary.service.ts:262-265`), and the summary always appends
`CliSessionSource('antigravity')` and `CliSessionSource('ollama-cloud')`, which always report
`unavailable` (`usage-summary.service.ts:41`, `cli-session.source.ts:11-12`). Reconciliation runs
on idle timers of 15 min (active) / 60 min (quiet) (`usage-reconciliation.service.ts:53-54`);
`enqueue` is deliberately a no-op (`:115-118`, TASK_2026_2254_b94b). `SessionStatsRepository` is
an optional dependency of the summary service (`usage-summary.service.ts:39-44`).

Provider log layouts read today: Grok `$GROK_HOME|~/.grok/sessions/<encoded-workspace>/<session>/updates.jsonl`
(`sources/grok.source.ts:17-36`; dedupe key `session:prompt_id:model` built at `:72`, falling
back to `${timestampMs}:${index}`); Kimi
`~/.kimi-code/session_index.jsonl` plus `sessions/<ws>/<session>/agents/main/wire.jsonl` and
`state.json` (`sources/kimi.source.ts:26-116`); OpenCode SQLite
`$XDG_DATA_HOME|~/.local/share/opencode/opencode.db`, table `message` joined to `session`,
key = message id (`sources/opencode.source.ts:16-81`). Antigravity today has no reader in the
summary: `CliSessionSource('antigravity')` always returns `unavailable` with "No dated local model
usage history is available" (`cli-session.source.ts:4-15`); the only Antigravity reader is a
quota reader that runs `agy -p /usage` (`libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts`),
which returns plan quota, not dated per-model usage. Orchestrator research (`context.md`,
"Antigravity dated usage source") found that agy does write a dated per-step log:
`~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl`,
whose `MODEL` / `PLANNER_RESPONSE` steps carry `created_at`, `model`, `input_tokens`,
`cache_read_tokens`, `output_tokens` and `step_index` (127 of 144 conversations on the developer
machine carry token fields), with chunk copies under `logs/chunks/transcript_full/`, and a
workspace mapping in SQLite `~/.gemini/antigravity-cli/conversation_summaries.db`
(`conversation_summaries.workspace_uris`), plus `history.jsonl`. Antigravity is therefore importable
like Grok, Kimi and OpenCode.

The user asked three things. (1) Record Grok, Kimi, OpenCode (and Antigravity where possible)
usage the same way Claude is recorded, so analytics stop depending on a 10 s live scan.
(2) The "Repository usage" card lists every distinct `worktree_path`
(`session-stats-repository.ts:385-387`, capped at 1000 in `usage-summary.service.ts:286` and the
contract `libs/shared/src/lib/types/rpc/rpc-analytics.types.ts:53`) as a flat list
(`usage-dashboard.component.html:190-199`): 91 entries in the user's screenshot, with duplicates
that differ only by `/` vs `\` (and possibly drive-letter case). The header shows
`C:\projects\PtahCode\.git` because `repositoryDisplayName`
(`usage-formatting.ts:135-140`) strips `.git` from the last segment, gets an empty string, and
falls back to the raw id; the raw id is also printed below (`usage-dashboard.component.html:163`).
(3) The daily chart shows empty days before recording began with no explanation, and a source cut
short by its budget is only listed inside the header "partial" tooltip
(`usage-dashboard.component.ts:112-116`, `usage-dashboard.component.html:6-18`); the only coverage
text is "Ledger captured since <day>" (`usage-dashboard.component.html:20-24`), based on the
`claude-ledger` source alone (`usage-summary.view-model.ts:329`).

## Classification

- Type: FEATURE — new background import for four providers, new worktree list behaviour, new
  coverage hints in the chart; no existing behaviour is reported broken except the repository
  label, which is fixed as part of area 2.
- Estimate: L — three functional areas. Projects changed: `usage-analytics`,
  `persistence-sqlite`, `shared` contract, `dashboard`. Projects that must stay compatible
  because they wire or consume the changed code: `apps/ptah-electron`
  (`src/di/phase-2-libraries.ts:300-318`) and `libs/backend/cli-engine`
  (`src/lib/container.ts:738-755`), which both register `USAGE_RECONCILIATION_TOKENS` /
  `UsageReconciliationService` (`surface-composition.spec.ts:65-75`), and `libs/frontend/chat`,
  whose `UsageVitalsCache` validates the same contract (`services/vitals/usage-vitals.cache.ts:95`).
  Four provider formats (Grok and Kimi JSONL, Antigravity JSONL plus a SQLite workspace map, and
  the OpenCode SQLite database) with distinct dedupe identities, per-provider coverage, a contract
  change and renderer UI. Upper end of L, not XL, because the import pipeline, cursor table and
  replay-vs-live exclusion already exist and are extended, not built.
- Priority: not defined here.

## Scope

In scope:

- Background import of Grok, Kimi, OpenCode and Antigravity usage made outside Ptah into the
  persisted usage record, with resumable cursors, budgets and idempotent re-import.
- Summary reads stored rows for those four providers instead of scanning their files live on
  every request, whenever the usage record is available (AC 1.2); live scanning remains only as
  the fallback when the record is absent.
- Freshness of imported usage after catch-up (AC 1.14).
- Per-provider coverage start that imports cannot corrupt (AC 1.6).
- Preserving Grok provider-reported cost for ledger turns (`priceLedgerGrokTurns`,
  `usage-summary.service.ts:462-519`) once the live Grok scan no longer runs per request.
- Antigravity: import of the dated per-step log (`transcript_full.jsonl`) with workspace
  attribution from `conversation_summaries.db` (AC 1.13), replacing the permanent
  `unavailable` stub for Antigravity.
- Worktree list: count collapsed by default, expandable list sorted by per-worktree cost with
  tokens, paging, path-duplicate collapsing, readable repository label.
- Coverage hints: mark days before each provider's coverage start in the daily chart; list each
  actionable degradation with a readable reason outside the hover-only tooltip, separate from
  informational "no history found" notes; show import catch-up state.
- Contract change to `UsageRepositoryTotalsSchema` / `UsageSourceStatusSchema` as needed, with
  the renderer still accepting an older summary (existing test
  `usage-summary.view-model.spec.ts:627`), and both contract consumers (dashboard view-model and
  `UsageVitalsCache` in `libs/frontend/chat`) still parsing it.

Out of scope:

- Retiring the live Codex scan (`CodexSource`) — Codex outside-Ptah usage is already imported by
  `codex-rollout`; changing its summary path is a separate decision (see Open questions).
- Ollama Cloud usage history — `CliSessionSource('ollama-cloud')` has no dated source either and
  the user did not name it; keep current `unavailable` status.
- Fabricating Antigravity history from quota readings (`agy -p /usage`) — quota is not dated
  per-model usage, and the reader is guarded to avoid billing turns; the dated step log is used
  instead (AC 1.13).
- Persisting Antigravity transcript content (prompts, responses, tool output) — only usage
  fields are stored (see Data handling NFR).
- Rewriting stored `worktree_path` values in existing rows (a data migration) — the outcome
  required is a de-duplicated display; whether storage is normalised is an architecture decision.
- VS Code host visuals — Electron first per `CLAUDE.md`.
- New range options beyond 7/30/90 days (`rpc-analytics.types.ts:13`).

## Requirements

### 1. Record all providers (Grok, Kimi, OpenCode, Antigravity)

Requirement: the usage record — imports Grok, Kimi, OpenCode and Antigravity usage found in each
provider's local logs in the background and persists it — so that the Usage dashboard counts that
usage from stored data, without a per-request 10 s scan that can under-count.

Acceptance criteria:

1. When a Grok, Kimi, OpenCode or Antigravity session exists in the provider's local logs for a
   workspace and the background import has processed it, the system shall hold one stored usage
   row set for that session's turns in `session_usage_turns`, attributed to the provider, model,
   workspace, occurred-at time and (when resolvable) repository and worktree, and the dashboard
   shall show its tokens and cost for that workspace and day.
2. When a summary is requested and `SessionStatsRepository` is present
   (`usage-summary.service.ts:39-44`), the system shall not scan Grok, Kimi, OpenCode or
   Antigravity log files during the request — including before import has caught up, in which
   case it shows stored rows plus the importing note of AC 3.5 — and shall report no
   `time-budget` status for those providers. When `SessionStatsRepository` is absent, the summary
   shall keep today's live scan for those providers as its fallback.
3. When the same turn was recorded live by a Ptah-launched run (producer `cli-lane` or
   `provider-session`, whose `session_id` is Ptah's session UUID and whose provider session id is
   in `native_thread_id` or `sessions.detail_json`) and is also present in the provider's logs,
   the system shall count its tokens and cost exactly once in every aggregate that reads billable
   usage: workspace daily/model facts, workspace top sessions and session/message counts
   (`session-stats-repository.ts:1086-1159`), and repository and per-worktree totals
   (`:372-391` and area 2). This shall hold in both write orders — live row first then import,
   and import first then live row (cf. `:590-620`). A test shall prove both orders for each of
   Grok, Kimi, OpenCode and Antigravity.
4. When the import runs again over files or database rows it has already imported (restart,
   repeated pass, unchanged file, file appended), the system shall add no duplicate rows and the
   summary totals for already-imported days shall not change.
5. When a log file is rewritten or truncated (its fingerprint or size no longer matches the
   stored cursor), the system shall re-read it without producing duplicate counts.
6. When the import first runs on a machine with existing provider history, the system shall
   import history at least as far back as the longest summary range (90 days,
   `rpc-analytics.types.ts:13`), and shall record per provider the earliest day it covers.
   That coverage start shall be the earliest day of the window the provider's completed import
   (or live capture) has examined, not the earliest turn found, so a zero-usage day inside a
   completed import window is shown as zero usage, not "not recorded". Writing imported
   (`source = 'replay'`) rows for one provider shall not move another provider's coverage start
   or the live-capture coverage start reported for `claude-ledger` (today a single
   `session_usage_coverage` row per workspace is widened by every billable write,
   `session-stats-repository.ts:673-683`). A test shall prove both: an import of old Grok history
   leaves the Claude coverage start unchanged, and a completed 90-day import with usage only on
   day 80 marks no day of that window "not recorded".
7. When a provider's log directory or database does not exist (`ENOENT`/`ENOTDIR`, or OpenCode
   "database missing"), the import shall skip that provider without error, keep other providers
   running, and the summary shall report that provider as `unavailable` with a reason that
   classifies it as "no local history found" (informational, AC 3.3) rather than a failure.
8. When a provider log contains malformed records, the import shall skip those records, continue
   with the rest of the file, and count them (`malformedRecords`) in that provider's status.
9. When the OpenCode database cannot be opened (locked, WAL metadata, native driver missing —
   `opencode.source.ts:90`), the import shall retry on a later pass and the summary shall report
   OpenCode as `partial` or `unavailable` with that reason; already-imported OpenCode rows shall
   still be shown.
10. When the app is busy (chat turn, lanes running), each import pass shall stay within budgets of
    the same kind as the existing reconciliation (`BYTE_BUDGET`, `PASS_FILE_BUDGET`,
    `PASS_DISCOVERY_BUDGET`, `PASS_BYTE_BUDGET`, `CONTINUATION_MS`,
    `usage-reconciliation.service.ts:47-54`) and shall yield between work units, so that a
    usage-summary RPC started during a pass still completes within Electron's RPC limit
    (24 s, comment at `usage-summary.service.ts:20`).
11. When the app is quit during an import pass, the next start shall resume from the last
    committed cursor without losing or duplicating rows.
12. When a Grok turn is stored without a price and Grok's own logs report a cost for every prompt
    it covers with matching token totals, the summary shall show that provider-reported cost, as
    `priceLedgerGrokTurns` does today (`usage-summary.service.ts:462-519`).
13. When Antigravity conversations exist under `~/.gemini/antigravity-cli/brain/`, the import
    shall store one usage row per `MODEL` step that carries token fields in
    `transcript_full.jsonl`, keyed so that the same `conversationId` + `step_index` is stored once
    even though chunk copies (`logs/chunks/transcript_full/*.jsonl`) hold the same steps; shall
    attribute each conversation to a workspace from `conversation_summaries.db`
    (`workspace_uris`) or `history.jsonl`; and shall skip, without error and without a row,
    steps lacking token fields and conversations with no resolvable workspace (counted in the
    Antigravity status). The summary shall then stop reporting Antigravity as permanently
    `unavailable` with "No dated local model usage history is available"
    (`cli-session.source.ts:4-15`); it reports Antigravity by the same rules as the other
    imported providers (AC 1.7-1.9, area 3). A locked or unreadable `conversation_summaries.db`
    shall be retried on a later pass, as for OpenCode (AC 1.9).
14. When a Grok, Kimi, OpenCode or Antigravity run made outside Ptah finishes after import has
    caught up, its usage shall appear in the summary no later than the next reconciliation pass,
    which today runs within the idle intervals `ACTIVE_IDLE_MS` (15 min) / `QUIET_IDLE_MS`
    (60 min) (`usage-reconciliation.service.ts:53-54`), without the summary request scanning the
    provider's files itself. Recommendation to the architect: let a dashboard refresh request a
    budget-bounded incremental pass (non-blocking for the RPC) so a refresh shows recent runs;
    this must not reintroduce scanning from completion notifications (`enqueue` is a no-op by
    decision, `:115-118`). The exact trigger is a design decision.

### 2. Compact worktree list

Requirement: a user viewing the "Repository usage" card — sees a readable repository name, a
worktree count, and on demand a de-duplicated, cost-sorted, paged list of worktrees with their
own tokens and cost — so that a repository with many worktrees does not flood the dashboard.
`parity-inventory.md` lists every existing capability of this card and its decision.

Acceptance criteria:

1. When a repository's id is a git common dir such as `C:\projects\PtahCode\.git` or
   `/home/u/repo/.git`, the card heading shall show the repository folder name (`PtahCode`,
   `repo`); when the id is a remote id or a path without `.git`, current naming
   (`usage-formatting.spec.ts:49`) shall be kept.
2. When the card first renders for a repository with one or more worktrees, the worktree section
   shall show only the worktree count and an expand control, collapsed; no path shall be rendered
   until the user expands it. When the repository has 0 worktrees, the worktree section shall not
   render at all (current behaviour, `usage-dashboard.component.html:190`). The existing assertion
   that the worktree list is not inside a `<details>` element
   (`usage-dashboard.component.spec.ts:137-140`) is superseded by this criterion and shall be
   updated.
3. When two stored worktree paths differ only by path separator (`/` vs `\`), trailing separator,
   or (on Windows paths) drive-letter or path case, the count and list shall treat them as one
   worktree and sum their tokens and cost.
4. When the user expands the section, the system shall list worktrees sorted by known cost
   descending, then tokens descending, then path, each row showing a short label (the worktree
   folder name, with the full path available on hover/title), its tokens and its known cost or
   "unpriced/partial" marker using the same cost conventions as the repository totals. Unpriced
   worktrees (`knownCostMicroUsd === null`) sort after all priced worktrees, so a `$0.00` priced
   worktree comes before an unpriced one (existing convention, `usage-summary.service.ts:449`,
   `session-stats-repository.ts:1120`).
5. When a repository has more worktrees than one page holds, the system shall show one page with
   controls to move to the next and previous page and a "showing X-Y of N" label; keyboard users
   shall reach and operate every control.
6. When the user collapses and re-expands, or the summary refreshes, the section shall keep its
   expand state and return to page 1 only if the current page no longer exists.
7. When a repository has more distinct worktrees than the contract cap (1000), the count shall
   state the true total and the list shall state that only the top entries by cost are shown.
8. When per-worktree totals cannot be computed (query error or time budget), the card shall still
   show repository totals and the worktree count, collapsed as in AC 2.2. On expand, the section
   shall show a one-line reason that totals are unavailable and, when `worktreePaths` are
   present, the de-duplicated path list without tokens or cost, paged as in AC 2.5 and sorted by
   path (the same fallback as AC 2.9); when no paths are present, only the reason.
9. When the summary comes from an older backend without per-worktree totals, the renderer shall
   still render the card with the count, the readable label, and the path list behind the expand
   control.
10. When the window is the narrow layout used by `usage-repo-grid` today, the collapsed card shall
    not grow with the number of worktrees.

### 3. Coverage hints

Requirement: a user reading the daily chart and source status — can tell which days have no
recorded data because recording had not started, and which sources were partial or unavailable
and why — so that an empty or low bar is not mistaken for zero usage.

Acceptance criteria:

1. When the selected range starts before a source's coverage start day, the daily chart shall mark
   the days before that day as "not recorded" (distinct from a zero-usage day and from the
   existing unpriced-day marker, `stacked-bar-chart.component.ts:92`), and the chart tooltip for
   such a day shall say which providers were not yet recorded.
2. When coverage start differs between providers (e.g. Claude live capture vs imported Grok
   history), the system shall use each provider's own coverage start as defined in AC 1.6 (the
   earliest day its completed import or live capture examined, unaffected by other providers'
   imports); a day is fully marked only when no provider covers it, and partially noted when some
   do.
3. When a source has an actionable degradation — `time-budget`, `fact-limit`, malformed records,
   a locked or unreadable provider database, import still catching up, or a selected range that
   starts before its coverage start — the dashboard shall list that source by display name with a
   readable reason in visible text (not only in the hover tooltip), e.g. "Grok: stopped after its
   10 s time budget; totals may be low". When a source is `unavailable` only because it has no
   local history (log directory or database missing, AC 1.7) or has no dated history source at
   all (`ollama-cloud`), or carries a permanent caveat that needs no action (e.g. "subagent counts
   unavailable" on `claude-ledger`, `usage-summary.service.ts:262-265`), the dashboard shall show
   it only in a secondary, collapsed-by-default "info" area, not in the prominent list and not as
   a warning badge.
4. When a source reason is the machine code `time-budget` or `fact-limit`, the dashboard shall
   render a plain-language sentence for it rather than the raw code.
5. When background import for a provider has not yet reached the start of the selected range, the
   dashboard shall show that the provider is still importing history and that earlier days may
   be incomplete; once caught up, that note shall disappear on the next refresh.
6. When no source has an actionable degradation (AC 3.3) and the range lies within coverage, the
   dashboard shall show no prominent coverage note, no header "partial" warning badge and no
   "not recorded" day markers, even if uninstalled providers, `ollama-cloud` or permanent caveats
   remain in the secondary info area. In particular, a healthy Claude-only workspace whose range
   lies within its capture coverage shall reach this state: `claude-ledger` shall not keep it
   from doing so solely because of its permanent caveats (today it is always `partial`,
   `usage-summary.service.ts:262-265`); whether that is done by a status change or a
   classification of its reason is a design decision.
7. When the summary carries no coverage information (older backend), the dashboard shall render
   as today, with no markers and no error.
8. When statuses or coverage notes are shown, they shall be exposed to assistive technology (text
   or `aria` description), as the existing partial badge is (`usage-dashboard.component.html:12-18`).

## Non-functional requirements

- Performance: the usage-summary RPC shall complete within Electron's 24 s RPC limit
  (`usage-summary.service.ts:20`) while an import pass runs; import passes use budgets of the same
  kind as `usage-reconciliation.service.ts:47-54` (exact values are a design decision).
- Compatibility: Electron is the priority host; the renderer is `apps/ptah-extension-webview`.
  Contract changes in `rpc-analytics.types.ts` shall be additive optional fields so an older
  summary still parses in the new renderer — checked in both consumers, the dashboard view-model
  and `UsageVitalsCache` (`libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.ts:95`).
  Because `UsageSourceStatusSchema`, `UsageRepositoryTotalsSchema` and `UsageSummarySchema` are
  `.strict()` (`rpc-analytics.types.ts:48,59,75`), an older renderer rejects a newer summary's
  unknown fields; that direction is not supported (renderer and backend ship together in
  Electron) and shall not be claimed. Both hosts that wire usage reconciliation —
  `apps/ptah-electron` (`src/di/phase-2-libraries.ts:300-318`) and `libs/backend/cli-engine`
  (`src/lib/container.ts:738-755`) — shall still resolve the service with any new collectors,
  proven by `surface-composition.spec.ts:65-75` (or its extension). Provider CLI lanes keep
  working unchanged.
- Data handling: imported rows stay in the local SQLite database; no provider log content beyond
  usage fields (ids, model, tokens, cost, timestamps, workspace path, title) is persisted.
- Accessibility: new controls (expand, paging) are keyboard-operable with accessible names, in line
  with existing `ptahBadge` / button patterns in `usage-dashboard.component.html`.

## Stakeholders

| Stakeholder | What they need from this change | How they will judge it |
| ----------- | ------------------------------- | ---------------------- |
| Ptah user running several CLIs | Complete, stable totals for Grok/Kimi/OpenCode/Antigravity outside Ptah | Same totals on repeated refresh; no "partial: time-budget" for those providers; no permanent warnings for CLIs they do not use |
| Ptah user with many worktrees | A compact repository card | Card shows name + count; expanding shows top worktrees by cost, paged, no duplicate paths |
| Ptah user reading the chart | Know whether empty days mean "no usage" or "not recorded" | Pre-coverage days visibly marked; partial sources listed with reasons |
| Maintainers of usage-analytics | No double counting, no new app stalls | Dedupe tests per provider; reconciliation budget tests pass |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| ---- | ---------- | ------ | ---------- |
| Imported Grok/Kimi/OpenCode/Antigravity rows double-count Ptah lane runs, because `overlappingLiveUsageSql` uses `native_thread_id` only for Codex and otherwise compares Ptah's session UUID with the provider's session id (`session-stats-repository.ts:38-57,897-900,931`) | HIGH | HIGH | Architect maps each provider's log id to the identity stored by `cli-lane`/`provider-session` rows (for Antigravity, the lane's native `conversationId`); tester adds both-write-order overlap tests per provider across facts, top sessions and repository totals (AC 1.3) |
| Imported history moves the shared per-workspace coverage start, so the Claude "captured since" day jumps back and pre-capture days are hidden or zero days are shown as "not recorded" (`session-stats-repository.ts:673-683`) | HIGH | MEDIUM | Architect designs per-provider coverage independent of replay writes; tester adds the two AC 1.6 tests |
| Antigravity lane runs do not record a native conversation id, so AC 1.3 cannot be met for Antigravity | MEDIUM | HIGH | Architect checks what the Antigravity `cli-lane` producer stores; if the id is missing, backend developer adds it to the lane's usage write in this task |
| `.strict()` contract schemas reject new fields in an older renderer (`rpc-analytics.types.ts:48,59,75`) | LOW | LOW | Ship renderer and backend together (Electron); tester keeps the older-summary-in-new-renderer tests for both consumers (Compatibility NFR) |
| CLI host DI (`cli-engine/src/lib/container.ts:738-755`) breaks when collectors gain dependencies only the Electron root registers | MEDIUM | MEDIUM | Backend developer registers new collector dependencies in both roots; tester runs `surface-composition.spec.ts` |
| Grok reported-cost pricing regresses once the live Grok scan stops | MEDIUM | MEDIUM | Architect keeps reported cost on imported/live rows; tester keeps or ports the `priceLedgerGrokTurns` specs (AC 1.12) |
| OpenCode DB is a foreign SQLite file under concurrent write (WAL), so a byte cursor does not apply | HIGH | MEDIUM | Architect designs a rowid/id cursor and read-only open; backend developer tests locked/missing DB paths (AC 1.9) |
| First-run history import competes with app startup | MEDIUM | MEDIUM | Reuse reconciliation scheduling (first pass on `setTimeout(0)` + `unref`, continuation delay); tester covers a summary RPC during an import pass (AC 1.10) |
| Path de-duplication merges two genuinely different POSIX paths that differ only by case | LOW | MEDIUM | Case folding applies only to Windows-style paths (AC 2.3); tester adds a POSIX case-distinct test |
| Contract change breaks the renderer against an older backend in a mixed build | LOW | MEDIUM | Additive optional fields; keep `usage-summary.view-model.spec.ts:627`-style older-summary test (AC 2.9, 3.7) and a matching `UsageVitalsCache` parse test |

## Open questions

- Antigravity (resolved by orchestrator research, `context.md`): agy writes a dated per-step log
  with model and tokens, and a workspace map in `conversation_summaries.db`; Antigravity is
  imported in this task (AC 1.13). Remaining question for the architect: is the format stable
  across agy versions (17 of 144 conversations lack token fields)? Recommendation: tolerate
  missing fields as skipped steps (AC 1.13) and do not block on it.
- Freshness trigger after catch-up (AC 1.14): idle pass only, or a refresh-requested bounded
  pass? Answerable by the architect. Recommendation: refresh-requested bounded pass.
- Codex live scan: should the summary also stop scanning Codex rollouts live, given
  `codex-rollout` already imports them? Answerable by the architect from the codex replay/live
  dedupe path. Recommendation: out of scope here; record as a follow-up.
- Worktree page size: no existing constant defines it. Recommendation: architect picks a value
  consistent with other paged lists in the renderer (none found in the dashboard lib) — 10 is a
  reasonable default to confirm in design.
- Backfill window: 90 days is the minimum (AC 1.6). 90 days already covers every current KPI
  delta (7-day and 30-day ranges compare against the previous 7/30 days); a 90-day range has no
  delta because there is no wider range (`analytics-usage.store.ts:78-85`,
  `rpc-analytics.types.ts:13`). Recommendation: 90 days; no reason to go further back today.
- Should stored `worktree_path` values be normalised at write time as well as merged at read time?
  Recommendation: architect decides; requirement is only the de-duplicated display (AC 2.3).

## Handoff

- Next specialist: software-architect.
- Why: the shape is the question — extending the reconciliation collector set to four new log
  formats, the dedupe identity between imported and live rows, per-provider coverage,
  per-worktree aggregation and the contract change all need one coherent design across four
  changed projects and two DI hosts.

## Revision log (round 1)

- Finding 1 (warning noise / unreachable clean state) → AC 1.7 (missing log = informational), AC
  1.13 (rewritten; no "selected as a source"), AC 3.3 (actionable vs secondary info area), AC 3.6
  (clean state defined; `claude-ledger` permanent caveats must not block it).
- Finding 2 (pre-catch-up scanning, freshness, no-ledger fallback) → AC 1.2 (no live scan whenever
  `SessionStatsRepository` is present; live fallback only when absent), new AC 1.14 (freshness
  bound by `usage-reconciliation.service.ts:53-54`, trigger left to architect with
  recommendation); Scope, Open questions.
- Finding 3 (replay corrupts shared coverage) → AC 1.6 (per-provider coverage = examined window,
  not earliest turn; replay may not move other providers' or live coverage; two tests), AC 3.2;
  Context; new risk row.
- Finding 4 (dedupe symmetry and aggregates) → AC 1.3 (all billable aggregates, both write orders,
  per provider incl. Antigravity); Context; risk row raised to HIGH likelihood.
- Finding 5 (zero worktrees, empty-usage card, spec update) → AC 2.2; parity-inventory rows 15,
  24 and new zero-worktree row.
- Finding 6 (DI roots, second consumer, `.strict()`) → Classification, Compatibility NFR, Scope
  contract bullet, two new risk rows, contract risk row.
- Finding 7 (unpriced sort, failure UX) → AC 2.4 (null after priced), AC 2.8 (collapsed, reason on
  expand, path fallback).
- Finding 8 (180-day rationale, citations) → Open question on backfill corrected to 90 days;
  Context citations `session-stats-repository.ts:38-57` / `:60-62` and `grok.source.ts:72`.
- Context addition (Antigravity dated source) → Context, Classification, Scope, AC 1.1-1.3, 1.13,
  1.14, Out of scope, Open questions, Handoff (researcher no longer needed).
