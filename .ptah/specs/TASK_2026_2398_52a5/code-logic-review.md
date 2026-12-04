# Code Logic Review — `TASK_2026_2398_52a5`

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 7/10 |
| Assessment | APPROVED |
| Blocking issues | 0 |
| Serious issues | 0 |
| Moderate issues | 0 |
| Failure modes found | 0 |

The revised code addresses the initially found silent projection failure: it checks target health, a native file, the manifest source, and collisions before reporting creation. Direct projection tests now exercise a resolved target failure, a wrong-source manifest, and selected-out behavior (`created-skill-projection.spec.ts:34-64`). The Grok list/call test covers the alias route. Gateway names are capped at 53 characters before Grok's underscore encoding, so the qualified name remains below Grok's catalog limit (`gateway-tool-naming.ts:18`; `gateway-tool-bridge.ts:137-143`). No remaining code-logic finding is supported by the reviewed paths. The active-provider picker and requested new-build native invocation are separate task-completion gaps. The task carrier/context in this folder describe an earlier MCP follow-up; this review uses the current user request and live fixture evidence for scope. `ptah_get_diagnostics` did not finish in its 45-second response window.

## Five logic questions

### 1. How does this fail silently?

The previously silent native-copy failure is now surfaced by `ptah-api-builder.service.ts:1082-1134`. Grok now reads each ancestor `AGENTS.md` between the workspace root and cwd (`provider-session-lane-handle.ts:100-128`). No supported current silent-failure scenario remains in the changed paths.

### 2. What user action produces unexpected behaviour?

The command picker still shows Claude catalog items for Codex and other providers (`command-discovery.service.ts:252-280`; `command-discovery.facade.ts:67-79`). This is a task-level gap outside the reviewed diff.

### 3. What input data produces a wrong answer?

A long gateway name is bounded by a 250-character alias plus Grok's six-character `ptah__` prefix (`gateway-tool-bridge.ts:138-143`), and reverse routing uses the saved original name (`gateway-tool-bridge.ts:190-218,303-345`). No current wrong-answer input was found in the changed path.

### 4. What happens when a dependency fails?

An unavailable reconciler or a thrown reconcile is reported as an authoring error with the source path (`harness-namespace.builder.ts:869-876`). A resolved reconcile with missing, foreign, or failed native copies is also rejected; a mismatched manifest source or collision is rejected (`ptah-api-builder.service.ts:1088-1134`). Unreadable `AGENTS.md` is warned and omitted (`provider-session-lane-handle.ts:107-115`).

### 5. What is missing that the requirements never mentioned?

The picker requires a provider-aware catalog contract, and the live retest must establish that each provider used its explicitly selected model. These are task-completion requirements outside the reviewed code diff.

## Failure modes

No failure mode remains supported by the revised diff. Direct tests now cover the reconciler's resolved-health failure and manifest ownership checks (`created-skill-projection.spec.ts:34-64`).

## Blocking issues

None found in the revised diff.

## Serious issues

None found in the revised diff.

## Moderate and minor issues

None identified in the revised diff.

## Data flow

1. Skill source is written, then an awaited reconcile is requested for the captured policy workspace (`harness-namespace.builder.ts:789-800,865-877`) — OK.
2. Detected native targets are checked for failed paths, expected file, manifest source, and collision (`ptah-api-builder.service.ts:1082-1134`) — OK.
3. Grok's MCP URL carries `?cli=grok` (`lane-mcp-attachments.ts:25-29`), which HTTP request assembly recognizes (`http-server.handler.ts:598`) — OK.
4. Gateway listing maps Grok aliases to originals and call routing rechecks policy against the original name (`gateway-tool-bridge.ts:179-218,303-345`) — OK for tested names.
5. Grok gets generated project guidance plus the root-to-cwd `AGENTS.md` chain (`provider-session-lane-handle.ts:100-128,505-515`) — OK.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Authored skill reaches native catalogs | PARTIAL | Code path fixed; new-build native invocation not yet observed. |
| Grok lists/calls installed connector | PARTIAL | Contract test passes; new-build live probe pending. |
| Grok receives project guidance | PARTIAL | Code path fixed; new-build live proof pending. |
| Picker reflects active provider catalog | MISSING | Picker remains Claude-only. |
| Explicit composer-model retest | MISSING | Not evidenced in this review. |

Implicit requirement not addressed in this diff: provider-aware picker catalog.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Empty or absent root `AGENTS.md` | YES | Omitted without failing lane | None |
| Unreadable guidance | PARTIAL | Warns and continues | Grok lacks that guidance |
| Intermediate guidance | YES | Bounded root-to-cwd traversal | None |
| Gateway tool name near catalog limit | YES | Source names capped at 53 characters; encoded name remains below Grok limit | None |
| Target copy failure or slug collision | YES | Health and manifest/source checks; direct regression tests | None |
| Selected-empty workspace | YES | Missing native copy becomes an explicit authoring failure | Source remains for later selection |

## Verdict

- Recommendation: APPROVE the changed code path; keep the task open for the picker and live verification.
- Confidence: MEDIUM
- Top risk: The provider-aware picker still advertises Claude commands under other providers.
- What a robust task completion would add: provider-aware catalog RPC and composer binding, and the requested live model-selected retest.
