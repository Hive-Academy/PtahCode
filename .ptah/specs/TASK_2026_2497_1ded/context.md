# Context — TASK_2026_2497_1ded

Hardening of the Ptah MCP tool surface. A static review named three items. This
file records the scope, the decisions and the caller inventory. It states the
defects at the level of "which check was missing", not how to use them.

## Scope

| # | Item | Decision |
| - | ---- | -------- |
| 1 | `MCP_LEGACY_UNTOKENED_READ_ONLY` accepts a caller without a token as read-only (`mcp-caller-policy.ts`, `mcp-caller-token-registry.ts`) | Keep the switch this release. See "Item 1". |
| 2 | `ptah_context_enrich_file` and `ptah_ast_analyze` resolve a tool-supplied path without a workspace-containment check | Fix: confine both to the host-recorded workspace roots. |
| 3 | `ptah_json_validate` is in `READ_TOOLS` but rewrites the file it reads | Fix: classify it as `file-mutation`. |

## Item 1 — ownership and decision

No live task owns the switch.

- `.ptah/specs` holds no task whose carrier or plan names
  `MCP_LEGACY_UNTOKENED_READ_ONLY`. TASK_2026_979_9e1f introduced the switch and
  is `done`. TASK_2026_MCP_AUTH_REJECT (`in-review`) covers session credential
  expiry, not the switch.
- No open pull request and no local or remote branch except the release branches
  changes `mcp-caller-policy.ts` or `mcp-http/`.

Caller inventory. Every caller Ptah itself starts sends a credential, and each
attachment site omits the whole server when no token is available:

| Caller | Site | Credential |
| ------ | ---- | ---------- |
| Chat session (Claude SDK) | `sdk-query-options-builder.ts` | `Authorization: Bearer` |
| Claude CLI lane, Ptah CLI lane | `ptah-cli-spawn-options.service.ts` | `Authorization: Bearer`, omitted without a token |
| Cursor lane | `cursor-cli.adapter.ts` | `Authorization: Bearer`, gated on `mcpPort && mcpToken` |
| OpenCode lane | `opencode-cli.adapter.ts` | token in the URL (`laneMcpAuthUrl`) |
| Codex lane | `codex-lane-profile.ts` | `authReference`, attached only when a token exists |
| Codex background run | `codex-background-runner.ts` | `authReference` |
| Provider-session and ACP lanes (Antigravity, Grok) | `provider-session/lane-mcp-attachments.ts` | `Authorization: Bearer`, empty list without a token |
| Benchmark lanes | the same adapters | as above |

`issueLaneMcpToken` returns `undefined` when credentials are unavailable, and
each caller then starts without the `ptah` server. Ptah writes no MCP config
file any more (TASK_2026_979 decision row 10; `ptah-mcp-url.ts` header), and the
registry mints no persistent token, so no Ptah-written file carries one either.

Conclusion: the only callers that send no token are config files a user wrote by
hand and stale files from an earlier release. Such a user has no supported way to
obtain a token today, so turning the switch off would end external-caller support
outright. `apps/ptah-docs/src/content/docs/mcp-and-skills/external-callers.md`
still documents that support and the `mcp.externalCallerAccess` setting. That is
a release decision, not part of this task. Items 2 and 3 remove what made the
untokened path dangerous: a read of a file outside the workspace, and a write.

Reported to the parent session as a follow-up, with two further observations:

- Items 2 and 3 do not change `ptah_session_read` and `ptah_agent_read`, which
  return conversation text for a caller at read-only level.
- The two docs pages above describe config files with tokens that Ptah no longer
  writes.

## Item 2 — containment

`resolveWorkspaceFilePath` (`analysis-namespace.builders.ts`) and
`resolveFilePath` (`ast-namespace.builder.ts`) returned an absolute path
unchanged and joined a relative path without a containment check.
`ContextEnrichmentService.generateStructuralSummary` answers with the whole file
when the language has no `enrichSummary` capability, so the content of any file
the host process can read could leave through `ptah_context_enrich_file`.

Fix: one guard module, `workspace-read-guard.ts`, used by both namespaces. It
follows the rules the navigation tools already use
(`mcp-core/nav/nav-workspace-path.ts`):

1. The allowed roots are the host-recorded roots: the open workspace folders,
   plus the session root when it lies inside one of them. A root the caller
   declared in its MCP URL never widens the set.
2. The target is resolved, then `realpath`-ed, then checked with
   `canonicalPathInsideRoot`, so `..` segments and symlinks cannot escape.
3. A path outside every root is refused by name. No file content is read.

The other read tools were audited for the same gap; see
`read-tool-path-audit.md`.

## Item 3 — classification

`ptah_json_validate` writes the repaired JSON back (`json-namespace.builder.ts`).
It now has class `file-mutation`, so `isToolPermitted` refuses it for a
`read-only` and a `lane-report` caller. It is not on `PLAN_LANE_PTAH_TOOLS`, so
no Plan lane changes behavior.

## Verification

Focused Jest runs for the touched projects, `eslint` on the changed files and
`tsc --noEmit`. Pull-request CI is the full gate.

## Independent reviews

A logic review and a security review read the whole change set. Both reported
before the first push. The items that led to a code change:

| # | Review | Finding | Change |
| - | ------ | ------- | ------ |
| 1 | security | The guard judged the canonical form of a path whose `..` segments were already collapsed, but returned the caller's own string, so the judged path and the opened path could differ. | The returned path is collapsed as well, so both are the same string. Two specs pin it. |
| 2 | security | With no open folder, the session root was the only root, and that root can be the caller's own MCP URL segment. | An empty folder list leaves no root, as `resolveNavCallerRoot` already refuses one. Test stubs now report their root as an open folder, as every real host does. |
| 3 | security | `ptah_search_files` validated the pattern, but its walk base was the caller-declared root with no check. | The case now takes the same `resolveNavCallerRoot` gate as `ptah_grep`, `ptah_read_symbol` and `ptah_inspect`. |
| 4 | security | `ptah_harness_search_skills` and `ptah_harness_search_mcp_registry` sat in the read class, yet each sends a caller-chosen string to an outside service. | Both moved to the `network` class, where `ptah_web_search` already sits. |
| 5 | logic | Electron `cursorFilePath` judged containment against the active folder alone, so a file in a second open folder was refused. | It now accepts any open folder, with the same canonical check per folder. |

Accepted without a change, with a reason in the code:

- Check-then-open race on the guarded read. The canonical form is read before
  the caller opens the file. `readContainedWorkspaceFile` closes that race for
  the browser surface; the namespaces keep their own providers. Stated in the
  module header.
- The VS Code `resolveFilePath` check stays lexical for the LSP reads, as
  `path-containment.ts` documents. The write commands of that file are not part
  of this change.
- A refusal from `enrichFile` reaches the caller as `read-failed` with the
  explicit message. No new `reason` value was added.

Smaller review notes that led to a change: the guard refuses a path with a NUL
byte, and it ignores an `explicitRoot` that is not absolute.

## Budgets raised

`EAGER_TOOL_CHAR_BUDGET` moved from 21,225 to 22,531. The schema properties of
the eager read tools now state the containment rule, which measures 21,458
characters for the eager set; the budget is that size plus five percent, as the
spec requires.
