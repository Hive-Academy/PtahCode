# Backend review — provider usage limits

**Verdict: REQUEST_CHANGES**

Read-only review of the backend and shared files named in `backend-fix-report.md` (worktree `fix/provider-usage-limits` vs `main`), plus the untracked Kimi wire readers. Plan-limit UI, `provider-account-card`, and `chat-ui` were left out. No source edits. Focused Jest, `tsc`, and eslint were not re-run; the implementer's 965-test claim was not repeated here. No Electron pass.

Skills: `ui-ux-designer` and `angular-frontend-patterns` are present under `.claude/skills`. This review is backend correctness, so they were not loaded. No missing skill for this task.

## Findings

### 1. Medium — Grok disk dedupe drops every prompt in the native session

`libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:890-898`
`libs/backend/usage-analytics/src/lib/usage-summary.service.ts:300-306`

`hasWorkspaceGrokRun` returns true when any billable Grok row exists for the workspace, the summary window, and `COALESCE(native_thread_id, session_id)`. The summary then `continue`s every disk fact for that session id. Kimi matches one turn: both timestamps must sit in the window, and coverage must contain the usage-record time (`session-stats-repository.ts:863-887`). Grok does not. One ledgered Ptah turn hides every other `updates.jsonl` prompt in that session for the whole period, including prompts the ledger never stored. A billable row with no token columns still matches.

The live double count (disk `grok-4.5-build` plus ledger `grok-4.5` on session `01a2471a-…`) is suppressed when the ids match. The match is broader than that turn.

**Fix:** Suppress a disk fact only when a ledger row for that native session has coverage containing the fact's `timestampMs` (same shape as `hasWorkspaceKimiTurn`). Require at least one token column. Add a fixture with two disk prompts and one ledgered turn, and expect the unledgered prompt to remain.

### 2. Medium — S0011 labels existing Claude and Codex estimates `unknown`

`libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.ts:207-212`
`libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:501-503`
`libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:979-992`

The migration is additive and version-gated. The column is nullable, the CHECK allows NULL, NULL-cost rows stay NULL, `provider-reported` becomes `reported`, and model-priced `antigravity`, `antigravity-cli`, `grok`, `kimi`, and `kimi-cli` become `covered-by-subscription`. That part is safe and matches the new write for those providers.

The `ELSE` branch sets every other known-cost row to `unknown`, including model-priced Claude and Codex. New writes use `estimated` for model-priced providers outside `subscriptionUsageProvider` (`session-stats-repository.ts:501-503`). `getWorkspaceUsageGroups` groups by `cost_basis` (`:992`), so the same model splits across `unknown` and `estimated`. Dollar amounts stay: `known_cost_micro_usd` is not cleared, and `analyticsCostSql` (`:75`) still prefers the stored cost.

`session-stats-repository.spec.ts:1142-1162` inserts only Antigravity, Grok, and an unpriced Kimi row. The test name says chat and CLI subscription estimates. It never inserts a model-priced Claude or Codex row, so it does not catch the `ELSE`.

RPC `costBasis` / `totalCostBasis` stay optional. Old payloads still parse.

**Fix:** `ELSE WHEN cost_authority = 'model-priced' THEN 'estimated' ELSE 'unknown'`. Extend the v10 fixture with a model-priced `anthropic` row and expect `estimated`.

### 3. Medium — Disabled Antigravity windows without a reset do not survive restart

`libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.persistence.ts:143-160`
`libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.persistence.ts:130-132`
`libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.spec.ts:1245-1258`

In memory the parser is right: `disabled: true` carries no fabricated percent and no reset, and `carryExhaustion` does not copy a previous hit onto a disabled window. The live 5h bucket is that shape (`disabled: true`, remaining 1, no reset).

`persistedOwner` keeps a window only when `heldExhaustion` has `resetsAt > now`. A disabled window with no exhaustion is omitted. `restoreLedger` then keeps only windows whose stored exhaustion is still in the future. After restart the disabled flag is gone until the next CLI read. The report's claim that restored quota state preserves the distinction is unmet for the live shape.

The test at `plan-limit-ledger.service.spec.ts:1258` expects `snapshotFor(...).toBeUndefined()` after that reading. That locks the loss in. The round-trip at `:1234` only covers disabled plus a future exhaustion, which the live bucket does not have. Stale exhaustion is not restored as a fake 0%, which is why this is Medium.

**Fix:** Persist `disabled: true` windows even when they have no exhaustion, and restore them without inventing a percent or a reset. Change the `:1245` test so the restarted snapshot is the disabled window with `exhaustion` undefined.

## Low

- **Grok id coupling.** Disk session id is the `updates.jsonl` parent directory (`grok.source.ts:69`). The lane stores `nativeThreadId` from `session.getSessionId()` (`provider-session-lane-handle.ts:755`, passed at `agent-process-manager.service.ts:4793`) and `sessionId` from `cliSessionId ?? runId` (`lane-completion-outcome.ts:215`). Dedupe uses `COALESCE(native_thread_id, session_id)` (`session-stats-repository.ts:895`). The live session used the same UUID for both, so that double count is covered. If `getSessionId()` is set and is not the directory name, a matching `cliSessionId` is ignored and disk plus ledger both count. **Fix:** Match the disk id against both `native_thread_id` and `session_id`.

- **Unmarked swallows in the rewritten Kimi disk reader.** `kimi.source.ts:52` clears the session index on any read error. `:71`, `:89`, `:126`, and `:171` swallow readdir, state, and wire failures with no `// degradation-audit: reported - ...` marker. `:71` does return `unavailable`; the others only set `partial` or drop the index. `usage-pricing.service.ts:92` still swallows an OpenRouter failure with a comment and no marker (non-subscription offline fallback). **Fix:** Add the marker on each catch. On the index failure, keep the partial status explicit instead of clearing every directory entry silently.

- **Model alias does not merge distinct Grok models.** `canonicalUsageModelId` (`usage-attribution.ts:40-41`) maps only `providerId === 'grok'` and `grok-4.5-build` to `grok-4.5`. Disk parse (`grok.source.ts:66`), ledger write (`session-stats-repository.ts:416`), and summary read (`usage-summary.service.ts:188` and `:226`) all use it. `grok-4` and `grok-4.5` stay distinct. No backfill is required for the summary because the read path maps the stored build id.

## Checked, no change requested

1. **Grok buckets and ticks.** Per-call `input_tokens` stay exclusive. Turn `_meta.usage` input includes cache read and cache creation; `grokUsageSchema` (`acp-session-helpers.ts:27-37`) subtracts both with `Math.max(0, …)` and sets `costUsd = ticks / 1e10`. Disk parse does the same and rejects `cached > input` (`grok.source.ts:10`, `:67-69`). `TICKS_PER_USD` is `10_000_000_000`. Provider-reported cost wins in `UsagePricingService.price` (`usage-pricing.service.ts:21-30`) before the table. Message-scoped progress plus a final turn total does not persist both when the shapes match. The synthetic 19,250 case (cache creation 4) is a stronger disjointness check, not a wrong assertion. Live creation was 0, so live uncached input is 19,254.

2. **Grok model id.** See the Low note above. Scope of the dedupe query is the defect in finding 1, not the alias.

3. **Kimi fallback.** On exit 0 the runtime keeps response usage, else the latest complete `usage_update`, else one native wire turn (`acp-session-runtime.ts:1968-1982`). A context-only USD amount fills a missing `costUsd` and does not become token usage. Wire is not read when ACP already supplied tokens. The 4 MiB cap, inode/device check, newline boundaries, session-id charset, and `file.close()` in `finally` (`kimi-native-turn-usage.ts:63-99`) are sound. `prompts !== 1` or any malformed record drops the append. This machine's session dir hash is `5f675dd69534`, matching `wd_provider-usage-limits_5f675dd69534`. The recorded wire (381,749 bytes, two `usageScope:"turn"` records, `turn.ended`, `prompt.completed`) is inside the reader. `hasWorkspaceKimiTurn` is workspace-, period-, and native-session-scoped, and coverage must contain `kimiUsageRecordedAtMs` because disk completion can follow the ledger. `kimi` maps to `kimi-cli` in `USAGE_PROVIDER_ALIASES` (`usage-attribution.ts:29`), and the SQL CASE is built from that map.

4. **Migration and RPC.** Safe and idempotent via the version table, with the basis bug in finding 2. Optional RPC basis fields are backward compatible.

5. **Pricing parity.** `subscriptionUsageProvider` (Grok, Antigravity, Antigravity CLI, Kimi, Kimi CLI) short-circuits Analytics `price` and the sidebar `priceTurn` through `subscriptionUsagePrice` on the shared hydrated table. Reported cost wins on both sides. Claude and Codex stay on the OpenRouter-then-bundled path; the dollar math is unchanged and only gains `costBasis`. Stored known cost stays authoritative: `needsPrice` requires a null known cost (`session-stats-repository.ts:841-843`), conflict updates keep the existing known cost when the new cost is null (`:468-472`), and `analyticsCostSql` is `COALESCE(known_cost, unpriced override)`.

6. **Kimi monthly dedupe.** `kimiWindows` skips `monthCode` when the ratio matches `monthTotal` and the reset strings or parsed instants match (`kimi-cli-usage.source.ts:227-228`). A later distinct Code ratio is kept. `windowSetEstablished` is true on the available reading (`kimi-cli-usage.source.ts:534`). `plan-usage.service.ts:619-623` clears a stale `other:monthCode` provider-api window, including a restored exhaustion-only stamp (`plan-limit-ledger.service.spec.ts:1261-1274`). The cutoff blocks re-recording that old window while the source is `provider-api`.

## Tests that assert the wrong behaviour

`plan-limit-ledger.service.spec.ts:1245-1258` treats loss of a disabled, no-reset window after restart as success. That is finding 3.

`session-stats-repository.spec.ts:1142-1162` does not assert the wrong `ELSE` value. It never inserts the Claude/Codex row that would show it.
