# Decisions

| # | Decision | Evidence |
| --- | --- | --- |
| D1 | Type FEATURE, depth Partial; no plan/architecture document gate (scope fixed by the issue). | Issue #1731 lists three concrete items. |
| D2 | 1M-context beta: KEEP the current gate for both routes, but make it explicit and logged. API-key route (first-party base URL + credential in AuthEnv) sends `context-1m-2025-08-07`. Subscription route (ambient `claudeCli`, empty AuthEnv) and named-account route send no beta. Third-party endpoints send no beta. | Implemented in `buildBetas` (doc comment) and logged as `betaDecision` in the per-build 'Claude route' line. Sources: TASK_2026_349 measurement quoted in `sdk-query-options-builder.betas.spec.ts` header (CLI stderr: "Custom betas are only available for API key users. Ignoring provided betas."); installed SDK `sdk.d.ts` (`Options.betas`, `SDKSystemMessage.apiKeySource`/`betas`). |
| D3 | UI note is id-free: it shows when the main-agent provider is not the Claude CLI route and a Claude account exists. No provider id is read, so #1758 cannot conflict. | `claudeCliDraft` in main-agent-reassign-popover.component.ts uses `connectionKind`, not ids. |
| D4 | `hasApiCredential` now delegates to `credentialKind` (same rule: key or token, blank = absent). One rule, no drift between the log and the gate. | claude-route-summary.ts |
| D5 | Route log carries credential KIND only, never a value; named runs add the profile id (already an internal id), not the account email. | claude-route-summary.spec.ts asserts a fake key is absent from the serialized log. |
