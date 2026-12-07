# TASK_2026_2424 — Round 2 report (both-must-agree)

## The new rule
`isPathWithinRoots` (libs/backend/platform-core/src/utils/path-containment.ts):
- **win32**: unchanged (path.win32, both separators, case fold).
- **POSIX**: a candidate is contained only if it is inside the root under BOTH readings:
  (a) legacy: `\` -> `/`, then `path.posix.resolve`; (b) host: `path.posix.resolve`, `\` is a file-name character.
  `/ws/a\b/../../private` -> host `/private` -> refused. `/ws/..\other/x.ts` -> legacy `/other/x.ts` -> refused.
  `/ws/root/sub\f.txt`, `/ws/root/a\b/../c` stay admitted (inside both).
- Inherent consequence: a fully backslashed absolute path (`\home\u\ws`) is refused on POSIX (host reading = relative path).

## Reverted / kept
| Round-1 change | Decision | Why |
|---|---|---|
| normalize-workspace-root.ts (+ task-specs spec lines) | **Reverted** to `HEAD~1` | persisted `workspace_key` values must not change; no migration |
| workspace-authorization `sameWorkspaceRoot` (path.posix + host-only trailing strip) | **Reverted** to tolerant original | it only returns equality / the open folder's own spelling (findOpenWorkspaceRoot returns the folder, not the request), so tolerance is not a traversal risk; the posix change would have broken `/ws/a\` == `/ws/a` drift |
| `isAuthorizedWorkspace` `platform` param | Kept | test seam only; needed for platform-driven tests |
| ptah-api-builder: refuse relative declared root | **Kept** | still needed: containment resolves a relative root against cwd while the outcome-key builder does not resolve; independent of the reading rule |
| type-script-diagnostics-provider: containment root = `path.resolve(workspaceRoot)` | **Kept** | `normRoot` is the `\`->`/` form; with a host-reading check it would reject files under a POSIX root with a literal `\`. New test: scope file `<root>/..\other/x.ts` is refused (`unavailable`, findFiles not called), so the worker (which rewrites `\`) never sees it |

## CI failures (Linux) — root cause and fix
All eight were Windows-path fixtures (`D:\...` with hard-coded `\`) running on Linux, where they only passed because `\` was rewritten to `/`. Under the host reading such a string is one file-name segment, so it is (correctly) not "inside" a sibling-named root. Fix: fixtures built with host separators (`path.join` / `path.sep`); production code is unchanged. These tests asserted the legacy-only reading, not a legitimate product behaviour.
| Spec | Test | Fix |
|---|---|---|
| vscode-lm-tools mcp-caller-workspace-resolver.spec | worktree case | `path.join(OPEN_A, '.claude-worktrees', 'native-loop')` |
| cli-agent-runtime agent-spawn-environment.service.spec | 5 validateWorkingDirectory tests (all `${ROOT}\x` in that describe) | `path.join(...)` (realpath outputs are host-native in production) |
| rpc-handlers resume-working-directory.spec | warns once | `path.join(root,'missing')` (was unauthorized -> warned every call) |
| session-rpc.handlers.spec | mixed separators | win32: unchanged full-backslash drift; POSIX: `${WORKSPACE}/sub\dir` (inside both readings) |
| tasks-rpc.handlers.spec | inside open folder; getArtifact normalizes; list normalizes | `INSIDE_APPS = path.join(...)`, `TRAILING_SEP_ROOT = 'D:\workspace' + path.sep` |
| agent-message-rpc.handlers.spec | image > MAX_IMAGE_SIZE_BYTES | **Unrelated**: no path/containment code in that test; passes locally here (558 rpc-handlers tests green). Likely flaky/timing/memory on CI. No change; re-run CI to confirm. |

## Tests added / changed
- path-containment.spec: renamed describe to "both readings must agree"; `/ws/root/..\` and `/ws/..\other/x.ts` now REFUSED (previously asserted admitted — that asserted host-only reading); new drift-tolerant admitted cases; existing refusal and win32 cases kept.
- workspace-authorization.spec: trailing-backslash test restored to tolerant (true); header comment.
- type-script-diagnostics-provider.spec: new legacy-escape scope refusal test.
- fixtures listed above.

## Checks (Windows host; no nx/verify)
`npx jest --config libs/backend/<proj>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
- platform-core path-containment.spec: 24/24
- rpc-handlers workspace-authorization, resume-working-directory, session-rpc.handlers, tasks-rpc.handlers, agent-message-rpc.handlers: 5 suites, 558/558
- cli-agent-runtime agent-spawn-environment.service.spec: 70/70
- vscode-lm-tools mcp-caller-workspace-resolver + ptah-api-builder.service: 2 suites, 75/75
- task-specs normalize-workspace-root.spec: 5/5
- workspace-intelligence type-script-diagnostics-provider.spec: 56/56
- eslint on changed files: clean except one pre-existing warning (session-rpc.handlers.spec non-null assertion). `tsc -p platform-core/tsconfig.lib.json`: run, no output beyond the above (see risks).
- prettier: path-containment.ts/spec and workspace-authorization.spec formatted; other touched spec files were already not prettier-clean at HEAD (lint-staged formats on commit).

**Not reproducible locally**: the Linux-only failures. On Windows the fixtures pass either way (`path.join` yields `\`). Linux behaviour is reasoned (host reading of `D:\x\y` is one segment) and the POSIX rule itself is exercised with `platform='linux'` in path-containment.spec. CI is the proof.

## Audit verdict update (report.md)
Any caller that feeds a string to fs/git/spawn after `isPathWithinRoots` is now closed under both readings on POSIX (backslash traversal refused). Callers that normalize keys (normalizeWorkspaceRoot) remain tolerant by decision; that tolerance is safe because the gate precedes it and both readings must agree.

## Remaining risks
- Other specs elsewhere with hard-coded `D:\` fixtures on Linux may fail the same way; CI will show them (fix = host-separator fixtures).
- A real POSIX path containing a literal backslash that expresses `..\` is refused (fail-closed).
- Symlink/junction escapes remain out of scope (lexical containment, per TASK_2026_191 F1).
- tsc only run for platform-core; other projects' type changes are spec-only.
