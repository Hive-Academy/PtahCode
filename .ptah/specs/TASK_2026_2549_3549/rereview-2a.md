# Re-review 2A fix round

Verdict: **APPROVED** (0 Blocking, 0 Serious, 1 Moderate, 4 Minor). Both earlier Serious findings and M1 to M6 are fixed in the committed code. M7 is only partly fixed (see N1).

Read: committed `ccc32c90fc` / `0078bffd60` versions of `native-tool-bridge.ts`, `protocol-dispatcher.ts`, `mcp-caller-policy.ts`, `effective-tool-list.ts`, `glob-pattern-validation.ts`, `bounded-glob-walk.ts`, `agent-process-manager.service.ts` (`previewPiLane`), `pi-tools.ts`, `pi-prompt.ts`, and the HTTP diff. Scratch: `.ptah/tmp/rereview-2a/t.cjs` replays the `checkPatterns` regex and `validateWorkspaceGlob` on 23 patterns. Specs and jest were not run.

## Earlier findings

| Finding | State | Evidence |
| --- | --- | --- |
| S1 search pattern escape | Fixed | `native-tool-bridge.ts` `checkPatterns` runs for `ptah_search_files.pattern`, `ptah_grep.glob`, `ptah_inspect` op `glob` and list `pattern`. `findNativeFiles` runs `checkPaths` on the static base, follows directory symlinks only when `inside(link)`, and drops any result whose realpath is outside. Dispatcher uses it only when `deps.nativeSkills` is set, so HTTP callers keep `ptahAPI.search.findFiles` (dispatcher `:1356-1367`). |
| S2 result lost after effect | Fixed | `call()` post-effect block returns the result plus a note for non-read kinds, and rethrows only for `read`. `unwrap` still throws on a failed effect, which is right. |
| M1 to M6 | Fixed | Seen in code: special-token counting (`pi-prompt.ts:27-29`), skill skip lists (`:58-74`), per-tool catalog skip (`pi-tools.ts:160-196`), fixed error text (`unwrap`), message text in `nativeToolDefinition`. |
| M7 tokenizer margin | Partly fixed | 30% inflation margin added (`pi-prompt.ts:99-105`). See N1. |

## Checks you asked for

- **Glob escape and wrong refusals.** Replay result: accepted `**/*.{ts,tsx}`, `src/[a-z]*.ts`, `.ptah/specs/**`, `{src,lib}/**`, `src/{a,b}/*.ts`, `src/(a|b)/**`, `!(node_modules)/**`, `**/~backup/*`, `src/**/a:b.ts`, `**/foo\*bar`. Refused: `src/../x`, `{a,..}/x`, `**/*.{ts,\/x}`. `.ptah/specs/**` also keeps the specs exclude lifted (`explicitSpecs`). Static bases with a symlink out are refused by `checkPaths(base)`; a missing base goes to the walker, which reports the root failure, no escape. Result paths are realpath-checked, so a race can only change which in-root file is listed.
- **Unknown path keys.** `pathKeys` covers `workspaceRoot, cwd, workingDirectory, worktreePath, taskFolder, file(s), deliverables, path, filePath, directory, folder`. Catalog keys I found beyond that: `ptah_get_symbol_index.pathPrefix` (filters the index only, no fs access) and `handoffPath` (session tool, not in the native catalog). I found no native tool with a path under another key. Not scanned: every builder in the repo (only `tool-description.builder.ts` and `artifact-tools.ts` by key grep).
- **Deliverables not yet existing.** `checkPaths` walks up on ENOENT to the nearest existing ancestor and checks its realpath. Accepted. An ancestor that is a file gives ENOTDIR and a refusal, which is correct.
- **Windows-like string in a non-path argument.** `checkPaths` looks at path keys only and `checkPatterns` at the three glob fields, so `task`, grep regex and `message` text are untouched.
- **Resume and message.** Raw `workingDirectory` is still path-checked on every action. `previewPiLane` (`agent-process-manager.service.ts:523-590`) sets the folder from the owned record and throws "differs from the owned target" when a supplied folder differs. The dispatcher then overrides `workingDirectory` with `card.folder`. A model cannot move a lane. Only a record with no stored folder falls back to the request folder, which is root-checked.
- **Catalog cache key.** The catalog depends on mode (fixed per open), phase, `disallowedTools`, skill names, `hasIDECapabilities` and `disabledMcpNamespaces`, and all are in `policyKey`. `disabledMcpNamespaces` is read from settings on each `dependencies()` call, so a toggle changes the key. `permits` and `admitted()` run live on every call. I found no stale-callable path.
- **HTTP.** The `ccc32c90fc` diff only moves the dependency literal into `dispatchDependencies('http')` (gateway kept for HTTP, dropped for native) and ties the body limit to `MCP_REQUEST_BYTE_LIMIT`. List, error, search and spawn paths are unchanged for HTTP. `nativeSkills` is the only native discriminator and an HTTP caller cannot set it.

## Moderate

### N1. `buildPiPrompt` throws for any workspace rules over 350 tokens (small) or 1800 (full)
- File: `apps/ptah-electron/src/di/pi/pi-prompt.ts:32-42,78`.
- Scenario: a normal repo rules file (this repo's `CLAUDE.md` is several thousand tokens) is passed as `workspace`. `bounded('workspace', ...)` throws "Pi workspace exceeds its prompt budget", so the chat does not open on the small profile. The message now gives a hint, but nothing truncates.
- Not confirmed end to end: `buildPiPrompt` has no production caller in this commit, so I could not see whether the host truncates or selects a summary first.
- Fix: truncate the workspace layer to its budget (with a marker) in the builder or the host, and report `truncatedWorkspace`, the way memory is omitted. Keep the throw only for the required identity layer.

## Minor

- `native-tool-bridge.ts` `findNativeFiles`: `inside(file)` calls `realpathSync` with no guard. A file deleted during the walk throws a raw ENOENT, so the whole search fails (the model sees the generic "execution failed"). Catch ENOENT and skip the file.
- `checkPatterns` regex lets `@(a|..)/x` through (`..` followed by `)`). It cannot match, since directory reads never return `..`. Add `)` to the lookahead for tidiness.
- `checkPatterns` refuses a pattern that starts with an escape such as `\[id\]/**` (the `\\` start rule). A rare false refusal.
- `checkPaths` requires `workspaceRoot` to equal the root string exactly, so a trailing slash is refused.

## Not verified

Specs and jest, lint and tsc were not run. The `permits` host implementation (2D) and the Electron host caller of `buildPiPrompt` were not read. The working tree is being edited by two lanes, so only committed versions were read. Runtime glob behavior on a real filesystem was not run.
