# Review 2A — native Ptah bridge and first prompt

Verdict: **REVISE** (0 Blocking, 2 Serious, 7 Moderate, Minor list below).

Scope read in full: `native-tool-bridge.ts`, `pi-tools.ts`, `pi-prompt.ts`, and the `git diff HEAD` of `protocol-dispatcher.ts`, `effective-tool-list.ts`, `mcp-caller-policy.ts`, `http-mcp-server.service.ts`, `http-server.handler.ts`, `index.ts`. Paths are relative to `libs/backend/vscode-lm-tools/src/lib/code-execution/` unless stated.

## Answers

### 1. HTTP regression
No regression found.
- The dispatcher forks on `deps.nativeSkills` (an array, so `[]` still counts as native). `dispatchDependencies('http')` builds the same field set as the removed inline literal. It reads `toolResultCallback` and `disabledMcpNamespaces` per call, as before. It sets `gateway` only for `http`, so native hides gateway tools.
- The `ptah_get_diagnostics` move into `diagnosticsResponse` keeps the HTTP branch the same: the native-only `unavailable` check and `structuredContent` are guarded by `deps.nativeSkills`.
- `isToolPermitted` is unchanged for HTTP. The `ptah_skill_read` bypass applies only when `nativeSkills` is set.
- `MAX_BODY_SIZE` is still 1 MiB.
- The agent-spawn root change in `protocol-dispatcher.ts:~1549` applies only when native.
- Not verified: I did not run the HTTP specs.

### 2. Capability, session, root, `withPiCall`
- `prepareRequest` always runs `admitted()` first. It checks session, port, generation, mode, plan implies read-only, root membership, and canonical-root equality. It then builds the binding, and every request carries `_callerBinding` and the `_caller*` fields.
- `validateNativeArguments` rejects every key that starts with `_`, plus the listed caller fields, at any depth.
- Strict spawn/message schemas back this up.
- The effect always runs inside `withPiCall` (`native-tool-bridge.ts:518`).
- A lane/session tool with no card, or an ordinary tool with a card, is denied (`:510`).
- The blocklist is a denylist: new caller-ish arg names added later are not covered, but none exist now.
- Not verified: `permits` (host-owned).

### 3. Classification
`nativeToolKind` (`mcp-caller-policy.ts:~262`) is an explicit allowlist, and `READ_TOOLS` is the existing read class. I found no read-class tool with a write effect.
- `ptah_task_check`, `ptah_get_diagnostics`, `ptah_inspect` (git ops are fixed read-only) and the cron read tools are correctly read.
- `ptah_json_validate` is correctly `file`, because it writes the file back.
- `ptah_run_check`, `worktree_add/remove`, `task_cleanup_completed`, `harness_*` and `artifact_publish` are `ordinary`, with the same prompt matrix as shell. Plan mode is also blocked in the dispatcher, because plan implies `read-only` capability.
- Dropped silently: cron writes, `ptah_route_decide`, `agent_message_control/ack/report`, all `session_*` writes (decision 28), browser, `execute_code`, gateway, `task_close_out`, `harness_install_mcp_server`.
  - Dropping most of these is correct.
  - `ptah_agent_message_control` (retry/cancel) is dropped while `ptah_agent_message_status` is exposed. A model can see a stuck message and cannot cancel it. See M6.
- `kind === 'session'` is unreachable. `ptah_session_start` and `ptah_session_send` are returned `undefined` by the first guard at `:~259`. The `session` branches in `previewLane` and `pi-tools` are dead code. The same applies to `ptah_session_stop` and `ptah_session_close` in the `ordinary` list.

### 4. Paths
- `checkPaths` is fine for `..`, `~` (it stays inside as the literal `root/~`), symlinks (realpath, nearest existing ancestor, dangling symlink denied), arrays and nested objects.
- **Escape found: S1.**
- A legitimate symlink inside the workspace that points out is refused. That is acceptable.
- Refused legitimate calls:
  - Absolute paths in a second open workspace root or in a sibling worktree. `admitted` binds one root, and `workspaceRoot` must equal it exactly. This is consistent with the design but should be stated in the refusal text. See M3.
  - A `workspaceRoot: '.'` argument is accepted (it resolves to root). Minor.

### 5. Small-model usability
- Schema translation covers `properties`, `required` and `items` only.
  - `anyOf`/`oneOf`/`allOf`/`$ref`/`additionalProperties`/`patternProperties` are not aliased.
  - `verifyDeclarable` recurses into all of them and throws if a nested `properties` key is not declarable. One such tool makes `buildPiCatalog` throw, so every native Ptah tool is lost (M4).
  - Alias round trip is correct for nested objects and arrays. The raw original name is rejected after aliasing. No collision with `pi_field_N`.
- Small profile deletes node-level `description` for every parameter (`pi-tools.ts:87`). The tool description is cut to the first sentence (`:171`), which splits on `e.g.`. See Minor.
- Error text:
  - Schema failures list up to 3 `path message` items, which is good.
  - Authority failures are one generic string. See M3.
  - Dispatcher `isError` text is forwarded up to 2000 characters verbatim (`unwrap`, `:250-266`), so internal exception messages (absolute paths, upstream API errors) reach the model and the provider. See M5.
- **Result lost after effect: S2.**

### 6. Prompt builder
- Limits are enforced: per-layer budgets, the first-request ceiling, and a 512-token tool-response reserve.
- Memory is dropped as a whole and `omittedMemory` reports it. If the required context does not fit, it throws with the overshoot.
- **Defects: M1, M2, M7.**

## Serious

### S1. `ptah_search_files` pattern is not path-checked (read class, no prompt, works in plan mode)
- File: `native-tool-bridge.ts:185-197` (`pathKeys` has no `pattern`). The sink is `core-namespace.builders.ts:163-173` and `platform-core/src/utils/bounded-glob-walk.ts:185`.
- Scenario: after prompt injection, the model calls `ptah_search_files {pattern:"/home/<user>/.ssh/*"}` or `"../../**/.env*"`. `walkGlobMatches` supports absolute patterns. `toWorkspaceRelative` returns absolute paths unchanged for results outside the root, so the model gets the outside file listing. The tool is `read`, so the gate allows it in every mode with no card.
- Why guards do not stop it: `checkPaths` looks only at keys in `pathKeys`; `pattern` is not one. Ajv sees a plain string.
- Impact: name and metadata enumeration of the whole disk, with no approval. File contents are not read.
- Fix: in `prepareRequest`, for `ptah_search_files` (and `ptah_grep.glob`, `ptah_inspect` list `glob`) reject patterns that are absolute, start with `~`, or contain a `..` segment. Better, enforce it in the findFiles handler so HTTP callers get the same rule.
- Not verified: I did not run the glob against a live workspace. I read the code path only.

### S2. The final `recheck()` throws after the effect, so the result is lost and the failure looks like "not executed"
- File: `native-tool-bridge.ts:512-528`.
- Scenario: `handleMCPRequest` completes (a lane started, a task created, a worktree removed, a check run). Then `recheck()` runs `live.throwIfAborted()`, `check()` and a full `validate()`.
  - It fails if the user changes mode or cancels, if the turn ends, or if `permits(name,args)` evaluates differently after the effect. The last case includes stopping a lane that is no longer "owned and active", removing a worktree path, or a message target that has finished.
  - The caller gets a `refused` "Native tool unavailable for this session", or an `AbortError`. The reply with the lane ID or task ID is discarded.
- Impact: the model believes the action did not happen and retries (duplicate lane, duplicate task). Orphan lanes the model never learns the ID of.
- Why guards do not stop it: the recheck is designed as a pre-effect guard, but it is repeated after the effect with the same failing semantics.
- Fix: use the post-effect check only for cancellation, and when it fails after the effect return a success-shaped result marked as completed. Or return `unwrap(reply)` plus a note such as "completed, but the session changed". Do not re-run `permits` or Ajv after dispatch.

## Moderate

- **M1.** `pi-prompt.ts:30,31,82-94` uses `gpt-tokenizer` `encode`, which throws on special-token text. I confirmed `encode('<|endoftext|>')` throws "Disallowed special token found". Workspace rules, memory, skill descriptions or tool descriptions that mention such a string abort the whole chat start with an unhelpful error. Pass `{allowedSpecial:'all'}` or `disallowedSpecial: new Set()`, or escape.
- **M2.** `pi-prompt.ts:36-44`: one skill with a multi-line description (YAML `|`), a description over 320 characters, or an odd name throws "Invalid Pi skill index" for the whole prompt, without the skill name. The same pattern at `native-tool-bridge.ts:34-42` makes `createNativeSkillSource` throw for the whole open on any duplicate name, for example a workspace skill shadowing a user skill. It also throws a raw ENOENT from `realpathSync` if a skill directory has gone. Skip and report the bad skill instead of failing the chat.
- **M3.** Authority refusals are one generic string (`deny()` at `native-tool-bridge.ts:422,438,439,462`). Plan mode, a non-owned target, a path outside the root and a missing capability are indistinguishable. `non-ENOENT` fs errors in `checkPaths:230` also give the generic text, so ENOTDIR gives no hint. Return fixed, secret-free reasons: "not allowed in plan mode", "target not owned by this chat", "path must be inside <root-relative>".
- **M4.** `buildPiCatalog` is all-or-nothing (`pi-tools.ts:160-166`). One tool with an unmappable property key, or one `anyOf` branch with a non-declarable property, disables all native Ptah tools. Skip that tool (and log it) instead. Alias keys inside `anyOf`/`oneOf`/`$ref` branches, or reject the tool explicitly.
- **M5.** `unwrap` forwards dispatcher `isError` text up to 2000 characters, built from raw exception messages (`native-tool-bridge.ts:250-275`). It can contain absolute paths, request URLs or token fragments from upstream services. Reflect only a safe subset, or run a redaction pass.
- **M6.** `ptah_agent_message_control` and `_ack` are unclassified. The model sees `ptah_agent_message_status` but cannot retry or cancel. If this is deliberate, say so in the prompt and the tool descriptions.
- **M7.** Token measurement uses a GPT tokenizer for every model (`pi-prompt.ts:94`). The only margin is the 512-token reserve. For non-GPT tokenizers the 2500 `small` ceiling can be missed by 10-30%. Add a ratio margin, or measure with the provider's counter when it is available. Required layers that are over budget throw ("Pi workspace exceeds its prompt budget") rather than being truncated, so the `small` profile rejects any workspace rules over 350 tokens with no fix hint.

## Minor
- `pi-tools.ts:171` first-sentence split cuts at "e.g." and "i.e.".
- `pi-tools.ts:87` small profile drops all parameter descriptions. Keep the ones that state constraints ("Must not be blank").
- `nativeEffectiveTools` plus `composeEffectiveToolList` is rebuilt three or more times per call (prepare, preview, validate, recheck x2). It is cheap now, but it grows with the tool list.
- `kind === 'session'` is dead (see 3).
- `workspaceRoot: '.'` passes `checkPaths` and is then handed to handlers that may resolve it against `process.cwd()`.
- Skill reads refuse a symlinked `SKILL.md` (`O_NOFOLLOW`). Legitimate setups that symlink skills will fail.
- Not examined: the specs themselves and their coverage of the above.

## Not verified
- `permits` and the host session, because they belong to 2D.
- jest, tsc and lint, which I was told not to run.
- Any runtime behaviour of the glob walk on a real filesystem.
- Handler-by-handler review of all read-class tools beyond `ptah_task_check`, the search/grep/inspect/diagnostics paths, and the key-name scan of `tool-description.builder.ts` and `artifact-tools.ts`. Tools defined elsewhere were not scanned.
