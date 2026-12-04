# Re-review of the live fixes (decisions rows 21–25), `TASK_2026_2391_6671`

Scope: the uncommitted diff on HEAD `fc7aa8cfd8`, checked against each finding in `review-live-fixes.md`. I made no source edits and ran no jest. The orchestrator reports related tests at 4/4 and lint plus typecheck at 16/16.

**Verdict: APPROVED.** There are 0 blocking, 0 serious, 0 moderate and 2 minor findings. The minors are informational and need no change.

## Row 21 / S1: `PTAH_MCP_INTENT_PATH`. Fixed.
- `mcp-intent-store.ts:347-349`: a trimmed, non-blank value is passed through `resolve()` and returned. Otherwise the function falls back to `~/.ptah/mcp-installed.json`. The constructor default at `:387` calls `defaultMcpIntentPath()` on every construction, so the value is never cached at module load.
- I listed every production construction with `grep "new McpIntentStore("` and with `defaultMcpIntentPath`, excluding specs:
  - `cli-agent-runtime/.../di/register.ts:627` uses the default constructor.
  - `mcp-install.service.ts:223` uses the default constructor.
  - `install-scope-migration.service.ts:343` calls `defaultMcpIntentPath(this.homeDir)`, and the result reaches `new McpIntentStore(intentPath)` at `:1284`.
  - No production code joins `'mcp-installed.json'` by itself. The other hits are comments only.
- The variable is set only through the process environment. No production file reads it except the resolver. The only code that writes `process.env[dynamic]` sits in `auth-providers` (`provider-models.service.ts:1159,1366`, `api-key.strategy.ts:603,648`), and those keys come from the fixed maps `TIER_ENV_VAR_MAP`, `TIER_METADATA_ENV_VAR_MAP` and `authEnvVar`. I found no dotenv or `Object.assign(process.env, …)` in `libs/backend` or `apps/ptah-electron/src`. A workspace file or an MCP caller therefore cannot set it.
- Evidence spec `lane-mcp-parity-evidence.spec.ts`:
  - `:320-321` hashes the real file before launch, and treats an absent file as `undefined`.
  - `:329` and `:358` put the intent store in scratch and pass that path through the launch env.
  - `:495` asserts the SHA-256 is unchanged inside the final `finally`.
  - The spec only reads the real path. It never writes it, so a timeout or Ctrl-C can no longer leave it changed. The old backup and restore code is gone.
- Unit test `mcp-intent-store.spec.ts:93-124` covers three cases: a padded relative override resolved to an absolute path, a write through the default constructor that lands in the override file, and the unset or blank fallback. It also restores the env afterwards. This is a meaningful test.
- Changing the fixture marker from `.git` to `.ptah` at `:69` only isolates the tests. The production resolver is unchanged.

## Row 22 / M1: agy matcher. Fixed.
- `antigravity-acp-profile.ts:170,172` is back to `\w+` and matches HEAD byte for byte, so the profile source has no diff.
- The spec adds positive rows for an underscore alias (by name) and an underscore tool part (by title only). It also adds a refused row, `mcp_ptah_lane-x__tool`, with both name and title set.

## Row 23 / M2: collisions. Fixed.
- `gateway-tool-list.ts:48-60` first maps each candidate bare name to the upstream names that produce it. A candidate reached by two or more distinct upstream names is flagged, and `gatewayToolName(..., collision=true)` (`gateway-tool-naming.ts:~185`) then hashes every member of the group. The hash depends only on `upstreamTool`, so the result is the same in any list order.
- When a sibling arrives, the bare name drops out of `routes` and `callTool` returns `Unknown gateway tool`, so stored rules fail closed. `mcp-gateway.service.spec.ts` (sibling-arrival `it.each`, both spellings first) asserts the new list, the unknown-tool error and that the upstream `callTool` count stays at 1. Both list orders route to distinct upstreams.
- The naming doc comment now says names are "deterministic for a given set", which states the trade-off honestly.

## Row 25: minors. Fixed.
- m1: `cli-adapter.utils.ts:480` now reads "under the reporting rules" with no positional word. It is pinned in `cli-adapter.utils.spec.ts:141` and `lane-policy-sync.spec.ts:128`.
- m2: the execute row now carries a matching `name` and `title` and is still refused (spec `:184-193`).
- m3: line `:297` turns `preview` into a reason code before the record is kept. The schema field at `:84` is parse-only.

## Minor (informational, no change needed)
- n1, `gateway-tool-list.ts:60-62`: a suffixed name such as `x__query_docs_ab12cd` could equal an upstream tool that is literally named that way. The `routes.has` check then skips one of the two, depending on list order. This is pathological and only logged at debug level.
- n2: the PR note should state that an exported `PTAH_MCP_INTENT_PATH` is inherited by child lanes and by any shell-launched Ptah. That inheritance is the intended isolation, but it is undocumented outside the resolver's JSDoc.

No regression found in the files above.
