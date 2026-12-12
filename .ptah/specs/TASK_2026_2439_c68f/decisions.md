# Decisions

| # | Decision | Evidence |
| - | -------- | -------- |
| 1 | Derive mode from the `auth:getApiKeyStatus` row `codex` (`hasApiKey`), one optional display-only field on `ProvidersConnection`. No new provider id, no backend change. | Drawer block uses the same row; #1758 says cards read the id/auth data, so label survives an id split. |
| 2 | `keyUnreadable` => mode unknown => keep old label (no guess). | Row semantics in rpc-auth.types.ts. |
| 3 | No design/prototype phase: change adds no surface. | Orchestration rule for label-only UI changes. |
