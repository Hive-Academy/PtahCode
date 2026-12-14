# Context — TASK_2026_2462_5686

## Request

Fix three regressions in the Electron "PLAN LIMITS" panel. The panel was redesigned in merged
pull request #1789 and in related plan-limit work.

User report. The screenshot shows "PLAN LIMITS - 3 providers":

- Claude `#227d`, Weekly 32%, Official
- Claude `#721c`, 5 hours, "No reading", "Updated 49m ago"
- Codex `#a5f4`, Weekly 37%, Official

1. **Ollama**: usage no longer shows unless the user adds an Ollama CLI, although Ollama is the
   decision model. Ollama usage must show when Ollama is a configured provider or the decision
   model, with no CLI needed.
2. **Grok**: usage no longer shows at all. Find the cause (provider list, gating on CLI install,
   missing reader, or filtering) and restore it.
3. **Second Claude account** (`#721c`): shows "No reading" with stale data instead of real
   values. Find why the second account does not refresh or read, and fix it so every connected
   account shows its own live plan limits, or a clear specific reason state when a reading is
   truly impossible.

## Constraints

- Electron first (`apps/ptah-electron`, renderer `apps/ptah-extension-webview`).
- Worktree: `<repo>/.claude-worktrees/fix-plan-limits-ollama-grok-account2-e400af0d8fea`.
- Branch: `fix/plan-limits-ollama-grok-account2`. No force push. No merge.
- Agents never read, print or copy real keys or token files. Use only official surfaces and
  test fixtures.
- Do not touch the user's running application.
- Privacy guard: `scripts/check-home-paths.mjs`.
- Lanes never run `npm run verify` or `nx`. Lanes run focused `jest`, `tsc --noEmit`, `eslint`
  only. The coordinator runs the inner loop and reads CI.
- Commit identity: one-time `-c user.name` / `-c user.email` from `git log -1 origin/main`.

## Gate 0.1 — CLI lanes

- Preference source: user request ("lanes run yolo", "independent review by a different model
  family"). `ptah_memory_search` returned no stored preference, so the no-preference default
  `enabled` applies and the user request confirms it.
- Mode: **enabled**. Approval mode: **lane-review**.
- Route id `c4cf6d42-5de2-4aa8-9a26-ec768d478bfe`, issued 2026-12-13T15:35:13Z.
- `ptah_agent_list` rows at Gate 0.1:
  - `codex` (codex family) installed, confirmed room, Weekly 37%.
  - `claude` (claude family) installed, limits not tracked.
  - `llama code` (`pc-23b5bd72-c44b-4422-ad71-b647c96e3bbd`, ollama-cloud) available,
    confirmed room.
  - `grok` installed, no usage source. `antigravity` AT LIMIT (Claude and GPT).
    `kimi` AT LIMIT (Monthly). `copilot`, `cursor`, `opencode`, `pi` not installed.
- Phase assignment from the route: `research` → codex, `implement` → codex, `review` → claude
  (author family codex excluded), `tests` → `llama code`, `visual-review` → `visual-review`
  subagent.

## Early code map (orchestrator, before the research phase)

Backend discovery decides which owners the panel shows:

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`
  - `discoverTargets` runs the sources: `selected-provider`, `cli-store`, `named-account`,
    `session`, `lane`, `codex-api`, `ptah-cli`, `owner-key`, `active-evidence`.
  - `CLI_STORE_CLIS = ['opencode', 'antigravity']` (line 141). `cliStores` adds `grok` and
    `kimi` separately, each behind `isInstalled(detected, cli)`.
  - `ptahCliLanes` lists only `agent.enabled && agent.providerId === 'ollama-cloud'` Ptah CLI
    agents. No source lists `ollama-cloud` from the provider configuration or from the
    decision model, so Ollama has no card without a Ptah CLI agent.
  - `STORED_KEY_PROVIDERS` holds `ollama-cloud`, but only the **selected** provider reaches it.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts`
  - `planOwnerRead` returns a read plan for `grok` and for `ollama-cloud`, so the reader exists.
  - `NO_USAGE_SOURCE` and `NO_OPEN_SESSION` are the window-less states.
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts` builds the
  snapshot the renderer receives.
- `libs/frontend/core/src/lib/services/plan-limits.store.ts` and
  `plan-limits-snapshot-carry.ts` hold the renderer state and carry stale values.
- `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts` and
  `provider-limit-card.view-model.ts` build the cards.

Named Claude accounts come from `namedAccounts()`, which reads
`ClaudeUsageProfileRoots.listSignedInAccounts()` and attaches
`claudeUsageDir: { kind: 'stored-profile-usage', profileId, canonicalConfigDir }`.
`planOwnerRead` turns that into a `claudeUsageDir` read only when
`owner.identityKind === 'account'`. Regression 3 most probably sits in that path, in the
reader behind `claudeUsageDir`, or in the per-account refresh schedule.
