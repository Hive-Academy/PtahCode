# Batch 1 — explicit one-shot provider admission

Write set: libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts and its adjacent sdk-query-runner.service.spec.ts, plus implementation-report.md in this task folder. No other implementation files without reporting the concrete dependency first.

Read set: runner lines430–530,620–795; test fixtures1–220, one-shot admission/options tests near800–1145 and1540–1585. Additional read-only inputs: SdkModuleLoader (same directory), SdkRuntimeStateService, SdkAgentAdapter initialization709–785, OAuthProxyStrategy55–77, MultiPhaseAnalysisService287–340 and997–1011. Read relevant imports/helpers as needed; avoid reading whole large spec unnecessarily. Estimated lane context ~7,000 source tokens plus framing; hard limit16,000. Max10 focused tool calls before handoff.

Required behavior: explicitly selected compatible Setup auth must reach the SDK launch seam independently of a main Codex legacy-auth failure. Default/no-override health admission and intentional stale Codex-token refusal remain intact. Actual missing SDK/CLI/launch failures must still surface. Keep credential isolation and selected-provider submission provenance. Do not weaken admission globally or use success stubs.

Regression evidence: add a behavioral test that fails on current code with shared health error carrying the observed Codex message and explicit Anthropic Setup auth; show selected credentials reach the mocked query after the fix. Cover default health rejection and actual module/launch failure retention with appropriate existing or new tests.

Lane focused check only: PATH=<node24>/bin:$PATH node node_modules/.bin/jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts. No Nx or verify command in lanes. No broad suite, install, build, commit, push or settings changes.

Acceptance: coordinator verifies the diff, relevant tests, scoped lint/typecheck and independent different-family review. Actual package/runtime checks follow authorized rebuild. A later provider quota rejection is reported as a separate constraint; do not fake successful analysis output.
