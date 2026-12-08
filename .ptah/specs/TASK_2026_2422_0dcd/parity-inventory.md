# Parity Inventory - TASK_2026_2422_0dcd

Surface replaced/rebuilt: "Repository usage" card in the Usage dashboard —
`libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.html:150-203`,
view-model `usage-summary.view-model.ts:299-312`, label `usage-formatting.ts:135-140`, backed by
`UsageAnalyticsService.summarize` (`libs/backend/usage-analytics/src/lib/usage-summary.service.ts:275-298`)
and `SessionStatsRepository.getRepositoryUsageTotals`
(`libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:363-392`);
contract `UsageRepositoryTotalsSchema` (`libs/shared/src/lib/types/rpc/rpc-analytics.types.ts:51-60`).
Also the source-status / coverage meta row (`usage-dashboard.component.html:2-24`), which area 3
extends.

| Capability | Where today (file:line) | Backing RPC / API | Decision (keep / move / remove-proposed) | New location | Test that proves it |
| ---------- | ----------------------- | ----------------- | ---------------------------------------- | ------------ | ------------------- |
| Section shown only when repositories exist — including when the range has no usage (`vm.hasUsage` false) | usage-dashboard.component.html:149-150 | usage summary RPC `repositories` | keep (also in empty-usage states) | same card | usage-dashboard.component.spec.ts:114 (extend); usage-dashboard.component.spec.ts:122-125 |
| One card per repository (max 100), multi-column grid when >1 | usage-dashboard.component.html:153-155; rpc-analytics.types.ts:70 | `repositories[]` | keep | same | usage-dashboard.component.spec.ts:114 |
| Repository heading with icon and display name, full id as `title` | usage-dashboard.component.html:159-162; usage-formatting.ts:135 | `repositoryId` | keep, fix label for `<repo>/.git` ids (AC 2.1) | same | usage-formatting.spec.ts:49 (add `.git` common-dir cases) |
| Raw repository id printed under the name | usage-dashboard.component.html:163 | `repositoryId` | move — full id stays available as heading `title`/tooltip, not a second always-visible line | heading `title` | usage-dashboard.component.spec.ts (new assertion: id reachable via title) |
| "Coverage incomplete" badge + text for unknown tokens | usage-dashboard.component.html:166-172 | `hasUnknownTokens` | keep | same | usage-dashboard.component.spec.ts:114; usage-summary.view-model.spec.ts:542 |
| Compact + exact token totals | usage-dashboard.component.html:174-178; usage-summary.view-model.ts:306-307 | input/output/cache token fields | keep | same | usage-summary.view-model.spec.ts:542 |
| Known cost label / "No priced cost recorded" + "partial" cost badge | usage-dashboard.component.html:179-184; usage-summary.view-model.ts:301-309 | `knownCostMicroUsd` | keep | same | usage-dashboard.component.spec.ts:143; usage-summary.view-model.spec.ts:578 |
| Other-worktree valuation partial reason | usage-dashboard.component.html:185-187; usage-summary.service.ts:284-287 | `valuationPartialReason` | keep | same | usage-dashboard.component.spec.ts:143 |
| Worktree section hidden when a repository has 0 worktrees | usage-dashboard.component.html:190 | `worktreePaths.length === 0` | keep (AC 2.2) | same | usage-dashboard.component.spec.ts:146, 159 |
| Worktree count label "Worktrees (N)" | usage-dashboard.component.html:192 | `worktreePaths.length` | keep, count de-duplicated paths (AC 2.3) and state true total above cap (AC 2.7) | collapsed header of worktree section | new component + view-model specs |
| Always-expanded list of every worktree path, sorted by path | usage-dashboard.component.html:193-197; session-stats-repository.ts:385-387 | `worktreePaths[]` | move — behind an expand control, de-duplicated, sorted by cost then tokens (unpriced last), paged, short label with full path on hover (AC 2.2-2.6, 2.8) | expandable worktree section | new component spec; update existing usage-dashboard.component.spec.ts:137-140 (asserts no `<details>`; superseded by AC 2.2); repository-usage.spec.ts:44 (extend for per-worktree totals and dedupe) |
| Path list cap 1000 | usage-summary.service.ts:286; rpc-analytics.types.ts:53 | contract | keep cap; add true-total signal (AC 2.7) | same | usage-summary.service.spec.ts:67 (extend) |
| Repository totals scoped to workspace's repository ids and range | usage-summary.service.ts:146, 279-283; session-stats-repository.ts:395-402 | `getWorkspaceRepositoryIds` | keep | same | usage-summary.service.spec.ts:67; session-stats-repository.spec.ts:1122, 1140 |
| Event-loop yield between repository queries | usage-summary.service.ts:289-293 | — | keep (also for per-worktree totals) | same | usage-summary.service.spec.ts:97 |
| Older summary without `repositories` renders | usage-summary.view-model.ts:300 | — | keep; also older summary without per-worktree totals (AC 2.9) | same | usage-summary.view-model.spec.ts:627 (extend) |
| Header "partial" badge with source tooltip (all non-complete sources) | usage-dashboard.component.html:6-18; usage-dashboard.component.ts:112-116 | `sources[]` | keep for actionable degradations only; uninstalled / no-history sources and permanent caveats move to a secondary info area (AC 3.3, 3.6); add visible per-source list with plain-language reasons (AC 3.3-3.4) | meta row + new status list + secondary info area | usage-dashboard.component.spec.ts (new) |
| Antigravity source status "No dated local model usage history is available" | cli-session.source.ts:4-15; usage-summary.service.ts:41 | `sources[]` (`antigravity`) | move — replaced by imported Antigravity usage and the shared provider status rules (AC 1.13) | usage record + area 3 status list | usage-summary.service.spec.ts (new Antigravity status cases) |
| Ollama Cloud source status (always unavailable) | cli-session.source.ts:11-12; usage-summary.service.ts:41 | `sources[]` (`ollama-cloud`) | keep status; shown in secondary info area (AC 3.3) | same source, secondary info area | usage-dashboard.component.spec.ts (new) |
| "Ledger captured since <day>" text | usage-dashboard.component.html:20-24; usage-summary.view-model.ts:329 | `claude-ledger.coverageStart` | keep; generalise to per-provider coverage (AC 3.1-3.2) | meta row + chart markers | usage-summary.view-model.spec.ts (new) |
| Empty-range message "Usage before <day> was not captured" | usage-summary.view-model.ts:330-333 | `sources[].coverageStart` | keep | same | usage-summary.view-model.spec.ts (existing empty-partial cases) |
| Chart unpriced-day marker (`unknownDays`) | stacked-bar-chart.component.ts:92; usage-dashboard.component.ts:165-169 | `dayCostUnknown` | keep, distinct from new "not recorded" marker | same | stacked-bar-chart.geometry.spec.ts; usage-dashboard.component.spec.ts |
| Design-preview fixture for repositories | apps/ptah-electron-e2e/src/design-preview/usage-dashboard.fixtures.ts:124-150 | — | keep, extend with many worktrees, duplicate separators and a `.git` repository id | same | Electron design-preview visual review |

## Proposed Removals

- None. The behaviours not kept as-is are the always-visible raw repository id line, the
  always-expanded path list, the prominent listing of uninstalled/no-history sources, and the
  permanent Antigravity "no dated history" status; all are moved (to the heading tooltip, the
  expandable section, the secondary info area, and imported Antigravity usage), not removed.
