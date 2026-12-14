# Electron visual check, TASK_2026_2444_0645 (PR 1769)

Verdict: PASS WITH NOTES

## Scope and honesty statement

Smoke check of two surfaces in the real Electron app (Playwright-Electron, isolated profile), with renderer RPC data mocked by the repository's own design-preview fixtures. No real account, credential or Codex home was touched or shown. The backend change (`rootListedProviderStatus`, `PARTIAL_COVERAGE_REASON`, the durable-status merge in `usage-summary.service.ts`) was NOT exercised end to end: the isolated profile has no Codex history, so the real service could not produce a partial state. The partial state was injected through the mocked `analytics:spendSummary` response. This verifies renderer handling of the data shape, not the backend logic (the Jest specs cover that).

## Commands (all under the verify lock)

1. Build: `node scripts/verify.mjs --exec --task visual-1733 -- npx nx run-many -t build-dev,copy-renderer-dev -p ptah-electron --parallel=1 --skip-nx-cache` (succeeded, 2 tasks, log `.ptah/tmp/visual-1733-build.log`).
2. Capture: `node scripts/verify.mjs --exec --task visual-1733 -- node node_modules/@playwright/test/cli.js test --config .ptah/tmp/visual-1733/cfg.ts` (2 passed, log `.ptah/tmp/visual-1733-run.log`).
   The spec `.ptah/tmp/visual-1733/v.shot.ts` (git-ignored, outside source) reuses the harness launcher and the fixtures `usage-dashboard.fixtures.ts` and `settings-lanes.fixtures.ts`. It overrides the Codex source in the usage summary with `{status:'partial', severity:'actionable', reasonCode:'importing', reason:<PARTIAL_COVERAGE_REASON text>}`.
No source file was changed; nothing committed or pushed.

Profile: the launcher's per-launch `mkdtemp` directory under the OS temp dir (`ptah-e2e-udd-*`, with `ptah-e2e-db-*` for the database), `PTAH_E2E=1`. Fresh and isolated; deleted by the harness.

## Captures (`.ptah/specs/TASK_2026_2444_0645/impl/visual/`)

| Surface | Theme | Image |
| --- | --- | --- |
| Usage dashboard (1300 px wide, full page) | dark | `usage-dark.png` |
| Usage dashboard | light | `usage-light.png` |
| Settings > Providers (connections and lanes) | dark | `settings-providers-dark.png` |
| Settings > Providers | light | `settings-providers-light.png` |
| Settings > Providers, Codex lane detail expanded | dark | `settings-codex-detail-dark.png` |
| Settings > Providers, Codex lane detail expanded | light | `settings-codex-detail-light.png` |

Console capture: `console-usage.txt`, `console-settings.txt`. Images contain only fixture data (demo workspace, fictional sessions); no real account label.

## Observations

- Usage, both themes: the header line shows the `partial` badge and a coverage line for each partial source, including "Codex (subscription): still importing history; earlier days may be incomplete", with an "Notes (2)" disclosure. Text is readable, no overlap or clipping, charts, plan-limit cards and tables render in both themes.
- Partial-coverage text: I observed the renderer's partial state for Codex (`reasonCode: importing`). I did NOT observe the literal `PARTIAL_COVERAGE_REASON` string ("Some local histories were not scanned..."): the dashboard composes its own wording from the reason code for actionable sources, and my DOM probe for the literal string was false in both themes (`console-usage.txt`). Whether the literal reason is shown anywhere (for example in the collapsed Notes) was not checked. The real backend could not produce this state in the isolated profile.
- Settings > Providers, both themes: connections grid, lanes table and the expanded Codex lane detail render legibly with no clipping. The Codex connection shows as "Codex (subscription)" and "Codex (API)".
- Named versus ambient Codex accounts: the Accounts tab component in the repository (`accounts-tab.component.ts`, `PROVIDER = 'claude'`) is Claude-specific. I did not find a Codex named-account surface reachable from the existing fixtures, and I did not open the connection drawer. That distinction was therefore not visually verified.

## Console errors and warnings

All appear in both runs and trace to RPC methods that the fixture mocks do not answer (the harness returns undefined), not to this branch's data shapes:

- `[ModelStateService] Failed to load models: undefined` (error) and `config:pricing-get failed` (warning), repeated.
- `AutopilotStateService: invalid permission level: undefined` (warning).
- `PlanLimitsStore: provider:getPlanLimits returned a malformed snapshot` (warning, settings run only; the settings fixture does not mock plan limits).
- `UsageVitalsCache: Usage summary result is invalid` (error, settings run only; `analytics:spendSummary` is not mocked there).
- `ChatAttentionHostMessageHandler: Invalid attention snapshot dropped` (warning).
- `Angular Error: TypeError ... reading 'state'` in `UpdateDialogComponent` (unmocked update status).
- `Angular Error: TypeError: receipts.value.data.receipts is not iterable` in `AgentDeliveryStore.hydrate` and `RecentSessionsStore: Session list RPC rejected` (unmocked).
- Electron main stderr: a Wayland/Vulkan ozone warning (environment only).

None are on the usage-summary parse path in the usage run (the usage summary rendered fine). They are mock-coverage artifacts, but I did not verify that against a real host, so treat them as unconfirmed noise rather than proven benign.

## Defects

None found on these surfaces. Severity of the notes above: moderate (coverage gap in what was verified), no visual defects.

## Not covered

Real backend-produced partial coverage, the literal reason string, a Codex named-account UI, narrow widths (only 1300 and 1440 px opened), and keyboard or contrast measurements.
