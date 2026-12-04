# Decisions

| # | Decision | Evidence | Reversible |
|---|---|---|---|
| 1 | FEATURE, Full depth; plan and architecture in one `implementation-plan.md` | Scope is fixed by the request; one boundary chain (store -> RPC -> renderer, MCP tool) | yes |
| 2 | No separate `design`/prototype phase or Gate 1.7: the new section reuses the approval-prompt row pattern and the shared `ptah-install-scope-field`; completion adds before/after screenshots (dark + light) | `mcp-stdio-approval.component.ts`, `install-scope-field.component.ts` | yes |
| 3 | Restore keeps the retired entry and marks it restored per scope | `record()` keeps retired entries; `InstallScopeMigrationService.retire()` reads `listRetired()` | yes |
| 4 | Restore keeps the recorded targets unchanged, also home targets in workspace scope | Request: "configs unchanged"; the gateway ignores targets (server-sources.ts:362-398); no file is written | yes |
| 5 | "No automatic re-enable" = no restore without a click, and restore calls no capability toggle | Request text; `recordInstalledCapability` is the install path only | yes |
| 6 | Env and header values of retired servers never leave the host | `InstalledMcpServer.approval` security contract; `withoutSecretValues` | yes |
| 7 | MCP tool rows use `source: 'retired'` | Request: "List retired servers as `retired`" | yes |
| 8 | **USER**: cancel Restore; remove all v1 (old-format) support. Supersedes decisions 2-7 | AskUserQuestion 2026-12-03: "there is no old usage so far so lets completely delete it" -> "All old-format support" | user decision |
| 9 | Writes keep an empty `retired: {}` key | `electron-v2.0.0` v2 schema requires it (`git show electron-v2.0.0:.../mcp-intent-store.ts:158`); `~/.ptah` is shared | yes |
| 10 | A v1 file fails loud as an unknown version and is not touched | Existing policy (file header, decisions #79/#84); silent overwrite would destroy configs | yes |
| 11 | Existing migration ledgers keep `kind: 'mcp'` | A schema change would set the ledger aside and re-run the migration | yes |
| 12 | The removal plan needs no second document review; the user decided at the escalated gate | agent-lanes §6 (removals go to the user); code review still runs on the diff | yes |
| 13 | Review B1: an unreadable intent file no longer rejects `listDeclarations`; harness rows load as not Ptah-managed | `code-logic-review.md`; the store still fails loud and keeps the file | yes |
| 14 | Review S1: `mcpDirectory:listInstalled` reports `intent-unreadable` with no rows (existing coded-failure contract); the copy names the file | existing RPC contract: `servers` is empty when `code` is set | yes |
| 15 | Re-review: Sentry gets the intent error without its cause on list and uninstall; the plugin collision probe is skipped while the record is unreadable | re-review section of `code-logic-review.md` | yes |
