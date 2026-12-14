# Webview E2E fix · PR #1791 · TASK_2026_2443_4054 · #1732

Fresh-context Claude `frontend-developer` subagent; webview rebuilt and the failing Playwright specs
run locally under the verify lock (`--retries=0 --workers=2`). Main passes Webview E2E at
`cbebb27f31` (contained in the branch), so all 46 CI failures came from the branch.

## Settings orchestration (14), providers (6), visual (4): product bug

`ProvidersSettingsStateService.refresh()` awaited `planLimits.load()` (`provider:getPlanLimits`),
added in `28b6f4c9a1`. A save is marked `saved` only after refresh, so with no reply (the harness,
or a slow host waiting on CLI probes) every Settings save stayed "Saving..." until the 30 s RPC
timeout: no toast/Undo, focus not returned, the add-instance modal stuck, 8 busy elements after a
reorder. Fix: start the usage read without awaiting it (`load()` records its own failure and
never rejects; the usage section keeps its own status). Regression spec: "confirms a save without
waiting for an unanswered plan-limits read". The missing `codexHome` hypothesis was checked and
not confirmed (no busy elements without it).

## Onboarding ready visual (24): intended wording (D-65)

Banner action "Fix Claude (subscription)"; Codex panel "Sign in to Codex" with "Sign in with
ChatGPT". Expectations updated as literal strings (no value import of `@ptah-extension/shared`).

## Results

- settings-orchestration + settings-providers: 63 passed, 2 skipped, 0 failed.
- onboarding-ready-visual + settings-visual: 192 passed, 0 failed.
- Core specs providers-settings-state.service (+ new test) and plan-limits.store pass.
- `npm run verify -- -t lint,typecheck -p core,webview-e2e-harness`: exit 0.
- Degradation audit 0; ui-class audit 0 over baseline.

Left: the harness has no `provider:getPlanLimits` reply, so the "API usage" block shows
"Loading usage..." for 30 s in those scenes (not a settle condition).
