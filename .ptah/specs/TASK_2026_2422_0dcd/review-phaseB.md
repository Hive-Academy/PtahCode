VERDICT: REVISE

Scope: commits 19b17782f7, 9cbc3644fb, 2731d058f6. I read the view-model, the worktree list, the formatting helpers, the chart geometry and component diff, the dashboard template diff and the contract.
Checks run: the four dashboard specs pass (117 tests). eslint reports 0 errors; the warnings are non-null assertions in files this task did not add. tsc reported nothing for the lib.
Visual and accessibility findings are not repeated (see review-visual.md).

## Findings

1. **Serious** - `usage-summary.view-model.ts:~420-440 (classifySources)`, `:369 (isPartial)`, spec `usage-summary.view-model.spec.ts:791`
   - Problem: a coverage gap alone ("recorded since X") is pushed into `actionable`, so `isPartial` becomes true, the header "partial" warning badge appears, and the tooltip lists it. A healthy user whose ledger started 10 days ago and who views 30 days sees a warning badge, a prominent note and chart hatching, although nothing is degraded and the user can do nothing about it.
   - AC 3.6 literally only guarantees the quiet state when the range lies within coverage, so this is not a strict AC break. It does break the user's goal of "no warnings in a healthy state". It will hit every new or young install on the 30 and 90 day ranges.
   - The note is also wrong for providers whose `coverageStart` is simply their first imported fact, because they had no earlier usage to record.
   - Fix:
     - Keep the gap text, but route it to a third non-warning bucket, such as a muted "coverage" line, or to `info`.
     - Compute `isPartial` only from severity-actionable sources.
     - Keep the chart markers; they already convey the gap.
     - Update `usage-dashboard.component.html:215` and the empty-state condition (`vm.isPartial ? ...`) to use `emptyPartialMessage !== ''`, so the empty-state text keeps its ledger-gap explanation.
     - Rewrite the spec at `:791` and the component specs at `:492` and `:622`.
   - Ruling on (a): confirmed. Do not treat a complete or merely young source as actionable.

2. **Moderate** - `usage-summary.view-model.ts` (`notRecordedByDay`, `recording` filter)
   - Problem: any non-`unavailable` source without `coverageStart` counts as recording every day. That includes `partial` info sources that recorded nothing, such as `ollama-cloud`, or `no-dated-source`. Such a source turns a `full` day marker into `partial` and weakens the "not recorded" signal. The `coverageGapStart` doc says a source that "recorded nothing" is excluded, but only `unavailable` is excluded.
   - Fix: also exclude `severity === 'info'` sources that carry no `coverageStart`, or base recording on a coverage presence signal. Add a test.

3. **Minor** - `usage-summary.view-model.ts:194, 370`
   - Problem: `coverageStartDay` is no longer read by any template or component. Only a spec asserts it (`spec:381`).
   - Fix: remove the field, its assignment and the assertion. Ruling on (b): remove it, because it is dead.

4. **Minor** - `usage-formatting.ts:261-279 (PROVIDER_DISPLAY_NAMES)`
   - Problem: `claude-ledger` falls through to the slug fallback and reads "Claude Ledger". This is an internal source name shown in notes, the badge tooltip and the chart's "Not yet recorded: ..." text. The provider rows say "Anthropic".
   - Fix: add an explicit map entry, for example `'claude-ledger': 'Claude'`. Update the specs at `view-model.spec:793` and `component.spec:622`. Ruling on (c): change it.

5. **Minor** - `usage-worktree-list.component.ts:42`
   - Problem: "Worktree totals unavailable: {{reason}}" repeats wording when the reason starts with "worktree totals". The backend does not emit this field yet. The only example in the fixtures is 'the query stopped after its time budget'.
   - Fix: pick one wording and pin it to the contract. Either keep the prefix and document that the reason is a clause with no leading "worktree totals", or drop the prefix. Do not add runtime string stripping. Ruling on (d): do not strip; document the contract in `rpc-analytics.types.ts` and keep the prefix.

6. **Minor** - `usage-worktree-list.component.ts:125-132`
   - Problem: `pageIndex` is kept when `rows` shrinks, and `currentPage` falls back to 0. If the rows grow again, the list jumps back to the old page without a user action.
   - Fix: clamp `pageIndex` through a linked signal, or reset it when the rows identity changes.

7. **Minor** - `usage-summary.view-model.ts:306`
   - Problem: `worktreeCount` comes from the backend and the rows are re-merged by key. If the backend count is smaller than `rows.length`, the label and the "Showing x of y" disagree. `worktreeCapped` is then false, so nothing explains the difference.
   - Fix: use `Math.max(worktreeCount, rows.length)`.
   - Also: `(b.tokens ?? 0)` at `:483` is dead, because `tokens` is a number there.

8. **Minor** - `usage-dashboard.component.html:188`
   - Problem: `repositoryDisplayName` reduces two repositories with the same folder name to identical labels. The id is only in the `title`.
   - Fix: append the parent folder when display names collide.

9. **Minor (test gap)**
   - No test covers a complete source with a young coverage start without a badge (finding 1).
   - No test covers a recording-nothing info source's effect on markers (finding 2).
   - No test covers `pageIndex` restoration after the rows shrink and grow (finding 6).

## Verified OK
- Sorting: cost descending, with unpriced rows last, then tokens, then key. It is deterministic.
- Path de-duplication: Windows paths fold `\` and case; POSIX paths keep case. The merge sums tokens and cost and takes the smaller path.
- Paging: `goToPage` clamps, and the prev and next buttons are disabled at the ends.
- Contract use: optional fields are handled, with a paths-only fallback for older backends.
- Angular: OnPush, signals and `computed`; no effects.
- Dead or mock code: no stubs found.
- Repository display name: the `.git` folder resolves to its parent.
