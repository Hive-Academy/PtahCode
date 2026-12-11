# Cross-Provider Logic Review, Follow-up (TASK_2026_2402_f31d)

## Verdict

**REVISE.**

Four of the five prior blocking items are resolved or justified. The guidance root change adds a new failure path that is not resolved and has no test that reaches the real state store. Fix that path, or record an explicit decision, before approval.

## Scope and method

- Diff base: commit `710df9d97d`. Final uncommitted working tree, 12 modified files and one new file (`libs/backend/rpc-handlers/src/lib/chat/ptah-native-tool-policy.ts`).
- Read only. No code, test or git history was changed. No build, lint or Jest run was made by this review.
- Test results are the orchestrator's reports (rpc-handlers 101/101, cli-agent-runtime 104/104, vscode-lm-tools 143/143). I did not re-run them. `test-report.md` was not updated in the diff.
- Prior report: `cross-provider-logic-review.md`.

## Prior blocking findings

| Prior item | Status | Evidence |
| --- | --- | --- |
| F1 Apps profile loses "prefer Ptah" guidance | **Resolved** | The apps branch again says "Prefer ... listed for this session over native tools for supported operations" (`provider-session-open-request.ts:79`). The spec checks it (`provider-session-open-request.spec.ts:164`). |
| F2 ACP catalog gate applies to all vendors, timing unknown (U3) | **Justified, residual risk** | `decisions.md:7` records the choice: continue after a bounded timeout with a distinct catalog warning, and state that vendor timing is unverified. The latency cost is accepted. Vendor evidence is still needed before any live claim (R1). |
| F3 Stale observer record can release a new lane early | **Open, accepted as residual** | Unchanged in the diff. It is listed as F4 in `cli-lane-inventory.md`. See R2. |
| F4 Catalog sentinel `ptah_grep` is hard-coded | **Open, low** | Unchanged (`http-server.handler.ts:647`). |
| F5 Server-name sentence joins the table row | **Resolved** | The sentence now follows a blank line (`provider-session-open-request.ts:84`). The spec asserts the `\n\n` prefix (`provider-session-open-request.spec.ts:240`). |
| F6 Hard-coded "15s" | **Resolved** | The message uses `MCP_ATTACHMENT_TIMEOUT_MS / 1000` (`provider-session-lane-handle.ts:369-370`). |
| F7 Indentation | **Resolved in source** | `codex-chat-host-ports.ts:467-472` and `provider-session-open-request.ts:236` are aligned. Spec indentation remains at `provider-session-open-request.spec.ts:161` and `agent-namespace.builder.spec.ts:149` (style only). |
| T6 Changed rpc-handlers specs have no recorded run | **Resolved on the orchestrator's report** | The orchestrator reports rpc-handlers 101/101. `test-report.md` was not updated, so the record is not in the task folder. |
| T1 to T3 Lane-handle exit, abort, no-initialize tests | **Open** | `provider-session-lane-handle.spec.ts` is unchanged (62 insertions, same as before). |
| T4 Codex credential-failure policy absence | **Open** | `codex-chat-host-ports.spec.ts` gained two assertions only. No test covers the `catch` at `codex-chat-host-ports.ts:389-393`. |
| T5 No unit spec for the policy module | **Open** | No `ptah-native-tool-policy.spec.ts` exists. |

## Guidance root change (vscode-lm-tools)

### What changed

- `getProjectGuidance` now takes a workspace root (`agent-namespace.builder.ts:250`).
- The spawn path passes `request.workingDirectory ?? getWorkspaceRoot()` (`agent-namespace.builder.ts:765-773`).
- The API builder reads guidance for the path it receives (`ptah-api-builder.service.ts:825-833`).
- The Ptah CLI path already reads guidance for the lane `cwd` (`ptah-cli-spawn-options.service.ts:245`, `:486-499`). The system CLI change makes both paths consistent. This matches `decisions.md:10`.

### Finding G1. High for correctness, Medium for scope. Lanes with an explicit directory lose workspace guidance

- `getProjectGuidanceContent` loads state keyed by the exact path string (`enhanced-prompts.service.ts:984-988`; `enhanced-prompts-state-store.ts:38-53`).
- A path that was never a generated workspace gets `createInitialEnhancedPromptsState`, with `enabled: false` and no generated prompt (`enhanced-prompts.types.ts:168-178`). The reader then returns `null` (`enhanced-prompts.service.ts:988`).
- The builder then passes `undefined` as `projectGuidance`. There is no fallback to the active workspace (`agent-namespace.builder.ts:765-789`).
- Before the diff, every system CLI lane received the active workspace guidance, whatever its `workingDirectory`. After the diff, a lane in a git worktree or sub-directory that has no generated state receives no guidance. Nothing logs this.
- The new test (`agent-namespace.builder.spec.ts`, "reads guidance from the lane worktree") mocks `getProjectGuidance`. It does not reach the state store, so it cannot detect this.
- Required action: choose one behavior and test it through the real state store. Either fall back to the active workspace guidance when the lane directory has no enabled state, or record in `decisions.md` that the lane loses guidance and add a warning. The fallback is consistent with `decisions.md:10` only if the lane directory with its own state still wins.

### Finding G2. Medium. Non-canonical `workingDirectory` values produce a key miss

- The request schema accepts any string (`agent-spawn-args.schema.ts:92`). The MCP dispatch path does not resolve it before the builder (`protocol-dispatcher.ts:1475`; `agent-tool.dispatcher.ts:512`). Only the dedupe key resolves it (`agent-spawn-dedupe.ts:61`).
- A relative path, a trailing separator, a different case on Windows, or an empty string all miss the state key. The result is `null` guidance, as in G1.
- Before the diff, the same request received workspace guidance.
- Required action: resolve the path with the workspace root before the lookup, or normalize it. Treat an empty string as absent. Add tests for relative and empty inputs.

### Finding G3. Low. Unbounded in-memory cache keyed by agent input

- `load` stores an initial state for every new key (`enhanced-prompts-state-store.ts:38-53`). The keys are now agent-supplied paths. Each distinct `workingDirectory` adds a Map entry, and nothing evicts it. Nothing is written to `globalState`.
- Required action: skip caching for unknown keys, or cap the Map.

### Finding G4. Low. Production wiring has no spec

- No spec covers the `getProjectGuidance` callback in `ptah-api-builder.service.ts:825-833`. The changed signature and the removed `getWorkspaceRoot()` call are both untested in production wiring.
- Required action: add a focused test for the wiring with the real `EnhancedPromptsService` or a stub that records the path it receives.

### Checked and acceptable

- No file read occurs. `getProjectGuidanceContent` reads only the state store. An agent cannot use this change to read an arbitrary `CLAUDE.md` or `AGENTS.md`.
- The reader does not throw on an unknown key. The API builder `catch` returns `undefined` (`ptah-api-builder.service.ts:833`). The change does not add a new throw path.
- A missing or empty `workingDirectory` still resolves to the workspace root, except for the empty-string case in G2.

## New failure paths in the rest of the diff

- ACP hint for the apps profile: the sentence `Prefer ... over native tools for supported operations` is a new text. It is a deliberate change, now covered by the spec. No new failure path.
- Server-name sentence: now starts after a blank line. No new failure path.
- Catalog warning text: built from the constant. No new failure path.
- Codex: the policy gate is unchanged. The `catch` path still removes the entry and the policy (`codex-chat-host-ports.ts:389-393`, `:468`). T4 remains open.

## Residual unknowns

- **R1.** Whether Copilot, Grok, Kimi and Antigravity call `tools/list` before the first prompt (U3). `decisions.md:7` accepts the risk. Live evidence is still needed before any claim that the gate avoids the stall.
- **R2.** Whether agent ids are reused across respawn or resume, which decides the stale-record risk (F3).
- **R3.** Whether Electron registers worktree paths as enhanced-prompts workspaces. If it does, G1 may not occur in practice. The code does not show this. Verify with a worktree lane on the same build.
- **R4.** Whether `workingDirectory` can reach the builder as an empty string through the Electron path (G2).
- **R5.** Whether the orchestrator's test counts include the T1 to T5 tests. The lane-handle spec and the Codex spec do not contain them in this diff.
- **R6.** Outside the diff, the Codex CLI lane catalog wait has no provider-exit race (`codex-app-server-lane.adapter.ts:881-895`). This is pre-existing.
- **R7.** I did not run any test, lint or typecheck. Results depend on the orchestrator's report.
