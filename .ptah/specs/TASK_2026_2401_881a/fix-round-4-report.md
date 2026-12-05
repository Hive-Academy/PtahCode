# Fix round 4 for TASK_2026_2401_881a

## Changes

| Item | Implementation and files |
| --- | --- |
| Kimi disk usage | Added 'libs/backend/usage-analytics/src/lib/sources/kimi.source.ts' and 'kimi.source.spec.ts'. The injectable reader walks the Kimi Code session store, validates state/index identity and wire version, sums authoritative 'usage.record' buckets by native turn and exact model, and handles incomplete data, range, workspace and cancellation. Added 'nativePromptId' in 'usage-source.types.ts' and registered 'kimi-cli' in 'usage-summary.service.ts'. 'session-stats-repository.ts' checks the native session and prompt against billable ledger usage. Coverage markers allow the matching disk fact through. |
| G1 stored Antigravity usage | 'session-stats-repository.ts' reads eligible event/model records before aggregation. 'usage-summary.service.ts' values them through 'UsagePricingService' and passes revision-scoped in-memory overrides back into the existing SQL for daily breakdowns, headline inputs, top sessions and repository totals across worktrees. The ledger preserves stored cost, including provider-reported zero, and unknown models or incomplete counters remain unpriced. The SQL interface is exported through 'libs/backend/persistence-sqlite/src/index.ts'. Tests extend 'usage-summary.service.spec.ts' and the repository fixture in 'repository-usage.spec.ts'. |
| G2 Codex model attribution | 'libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-events.ts' carries the runtime's observed model through to final turn usage, including usage arriving after terminal. The existing 'lane-completion-outcome.ts' writer uses this field for durable attribution. Specs are 'codex-lane-events.spec.ts' and 'agent-process-manager.service.spec.ts'. For legacy rows the analytics reader borrows one unambiguous disk model for the same native session, without adding the duplicate Codex disk spend. With missing or conflicting evidence the stored model remains unattributed. Codex CLI lane input is gross, unlike the Antigravity ledger buckets and Codex checkpoints. SQL separates cache reads and writes from Codex lane input in the analytics aggregates and pricing input. |
| G4 Claude Fable | The shared 'formatClaudeModelDisplayName' in 'libs/shared/src/lib/utils/pricing.utils.ts' now handles Fable, including namespaced IDs. Usage already calls the shared formatter. Coverage is in 'pricing.utils.spec.ts' and the dashboard 'usage-summary.view-model.spec.ts'. |
| G5 Claude plan limits | 'plan-owner.model.ts' detects unresolved Claude owners without account or reading. 'provider-account-grouping.model.ts' excludes those owners from selection while keeping their cards visible. 'provider-limit-card.view-model.ts' and 'provider-limit-card.component.ts' show neutral 'No recent reading' once. 'plan-limits-panel.component.spec.ts' exercises the existing rendered card with no other account, an Anthropic reading, and a reading from another provider. |
| D11 Kimi valuation | The shared catalog lookup in 'pricing.utils.ts' resolves the four Kimi Code aliases to 'moonshotai/kimi-k2.7-code'. 'pricing-model-inventory.ts' removes those aliases from 'KNOWN_UNPRICED_MODELS'. The native provider-session ledger uses covered-by-subscription and analytics uses model-priced for its estimate. Both reuse the published $0.63 input, $3.50 output and $0.15 cache-read per million tokens from 'openrouter-rate-card.ts'. Tests cover all aliases in 'pricing-coverage.spec.ts', 'provider-session-usage-ledger.spec.ts' and 'usage-pricing.service.spec.ts'. |

The Antigravity and Codex input conventions were checked against production SQLite with a read-only connection. Fourteen sampled legacy Codex native sessions for the PtahCode workspace matched rollout files. Thirteen carried 'gpt-6.2-sol' and one carried 'gpt-6-luna'. The bundled Codex card covers gpt-6-luna. The observed gpt-6.2-sol ID has no bundled rate and can gain a USD estimate only if a matching runtime catalog rate is available.

## Checks

- Usage analytics focused Jest. 4 suites and 54 tests passed. A final Kimi-only run passed all 9 tests, including the added failed-prompt fixture, for 55 distinct analytics tests.
- Shared focused Jest, including the pricing inventory guard. 3 suites and 343 tests passed.
- Codex CLI lane focused Jest. 2 suites and 406 tests passed.
- Dashboard focused Jest. 4 suites and 77 tests passed.
- SQLite persistence focused Jest. 2 suites and 102 tests passed, including the time-index regression with the valuation SQL enabled.

- ESLint on the 20 files changed for this round completed with 0 errors and 73 warnings. Warnings were for an existing unused test import, repository length, an existing summary assignment and non-null assertions in an existing dashboard spec.
- The analytics integration suite passed again after the indexed Kimi overlap predicate change. 1 suite and 32 tests passed.

- TypeScript no-emit passed for the analytics and dashboard library projects. The scoped Ptah diagnostics call failed at its HTTP transport, so these checks used the permitted project-level tsc commands directly.

- D11 follow-up passed 347 shared tests across three suites, 16 analytics pricing tests, and 88 provider-session ledger tests. ESLint on all six D11 files completed with 0 errors and 0 warnings.

## Remaining limits

The Kimi Code values are subscription-equivalent estimates under D11. The Kimi k3.1-pro model remains in the known-unpriced inventory. The disk reader supplies measured usage to analytics. The Kimi ACP sidebar still depends on usage-bearing ACP replies or future live disk correlation. To participate in native prompt reconciliation, a future Kimi ledger writer must persist the CLI's native session ID and prompt ID, rather than only Ptah's runtime turn ID. The valuation pass is capped at 20,000 candidate rows and shares the summary's cancellation signal. Unresolved Codex model evidence stays unattributed.

The design reference was the existing Electron Plan limits card template. Rendered DOM behavior is covered in the focused Angular fixture. No live Electron visual comparison was performed. No commits, pushes, builds, serves, Nx targets, e2e or full verification runs were performed.

## PR #1670 CI follow-up

- **Webview E2E, run 47405927965.** Both host variants failed at the Sonnet field's enabled assertion. The failed SHA's Settings fixture answered only 'provider:listModels'. The current 'settings.fixtures.ts' answers 'ptahCli:listModels' with the same catalog for the requested CLI instance. 'settings-orchestration.e2e.spec.ts' now also checks that opening the tier dialog requested 'glm-instance-1' through that RPC. The enabled assertion and full three-tier update assertion remain.
- **UI class audit, job 145296593686.** CI identified one '<dynamic>' class binding over baseline at 'provider-limit-card.component.ts:145'. The current card uses explicit Tailwind color bindings for each tone. Running the script directly under Node passed across 1,603 files with zero control-class or spacing excesses. Baselines were untouched. The existing card template was the design reference.
- **Test shard 1/4, job 145296593670.** The sole failed suite was 'tools/mcp-bench/src/transport/host-launcher.spec.ts'. CI completed a probe sample before the fixture child opened the protected file, so the test released it before the guard observed it. The test now waits for a real sample that contains the child's specific file handle before releasing it. The expected 'BenchHeldRealStateError' assertion stays in place. GitHub's job logs API provided the shard output when 'gh run view --job --log' returned empty.


- **Verification.** Focused ESLint completed with zero errors and one existing fixture-length warning. The webview harness no-emit spec check returned six errors outside the changed files. Five were 'import.meta' under the CommonJS spec config, and one was a Playwright 'selectOption' RegExp label in 'preferences.e2e.spec.ts'. The bench suite passed all 64 tests on the focused retry with isolated ts-jest transforms. The normal typechecked transform reached the local Node heap limit before running the suite. Full Webview E2E and CI reruns remain unverified under the lane rules.
