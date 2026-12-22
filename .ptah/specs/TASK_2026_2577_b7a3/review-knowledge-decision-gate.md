# Independent review — knowledge decision gate and project binding

## Verdict
2 blocking defects

## Blocking defects

### 1. `setBinding` leaves previously enabled bases `enabled = 1` for the same `scope_key`, silently resurrecting an old base and widening `decision_branch` — libs/backend/knowledge-ingestion/src/lib/store/knowledge.store.ts:755-788
**What is wrong:** `knowledge_project_binding` is keyed by `PRIMARY KEY(base_id, scope_key)` (`libs/backend/persistence-sqlite/src/lib/migrations/0104_knowledge_store.ts:285`), while `enabledBinding(scopeKey)` (`libs/backend/knowledge-ingestion/src/lib/store/knowledge.store.ts:690-710`) models a single active base per scope using `WHERE scope_key = ? AND enabled = 1 ORDER BY updated_at DESC LIMIT 1`. When `setBinding` is called with `enabled: true` for a second `baseId` on the same `scopeKey`, it only updates/inserts the target `(base_id, scope_key)` row and never sets `enabled = 0` on other rows for that `scope_key`.

**Why it is wrong:**
1. **Silent base resurrection and silent `decision_branch` widening:** If Base A is enabled on `/proj` with `decision_branch = 'product-accepted'`, and the user switches to Base B (`enabled: true`, `decision_branch = 'open'`) — which `KnowledgeBaseSelectorComponent.turnOn()` does directly without disabling Base A — both rows stay `enabled = 1`. When the user later turns Base B off (`enabled: false`), Base B becomes `enabled = 0`, and the next `enabledBinding('/proj')` silently matches Base A (`enabled = 1`), continuing to retrieve and send passages from Base A to the chat model after the user turned knowledge off (violating U8) **and** widening `decision_branch` from `'open'` (or disabled) back to `'product-accepted'`.
2. **Non-deterministic `ORDER BY updated_at DESC LIMIT 1` tie:** If two bases for the same `scope_key` are enabled within the same millisecond (or under a deterministic test clock), both rows have `enabled = 1` and identical `updated_at`, so `enabledBinding` has no deterministic tie-breaker and can return the older base and its wider `decision_branch`.

**How to reproduce / test that catches it:**
In `libs/backend/knowledge-ingestion/src/lib/pipeline/knowledge-pipeline.spec.ts`:
1. Create two bases `baseA` and `baseB`.
2. Call `store.setBinding({ baseId: baseA, scopeKey: '/workspace/project', enabled: true, disclosureAcknowledged: true, decisionBranch: 'product-accepted' })`.
3. Call `store.setBinding({ baseId: baseB, scopeKey: '/workspace/project', enabled: true, disclosureAcknowledged: true, decisionBranch: 'open' })`.
4. Call `store.setBinding({ baseId: baseB, scopeKey: '/workspace/project', enabled: false, disclosureAcknowledged: false })`.
5. Assert `expect(store.enabledBinding('/workspace/project')).toBeNull()`. Today this fails and returns `{ baseId: baseA, decisionBranch: 'product-accepted', ... }`.

**Minimal fix:** Wrap `setBinding` in `this.db.transaction(...)` and, when `input.enabled` is `true`, disable any other enabled row for the same scope before writing the target row:
```sql
UPDATE knowledge_project_binding
   SET enabled = 0, updated_at = ?
 WHERE scope_key = ? AND base_id != ? AND enabled = 1
```
(Optionally also guard the invariant at schema level with a pure `CREATE UNIQUE INDEX idx_knowledge_binding_one_enabled ON knowledge_project_binding(scope_key) WHERE enabled = 1` in `0104_knowledge_store.ts`.)

---

### 2. `KnowledgeDecisionResolver` / `knowledgeQueryFromToolInput` does not recognise `ptah_knowledge_search`, pinning explicit agent searches to `open` — libs/backend/knowledge-contracts/src/lib/knowledge-injection.ts:216-246, libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.ts:71-85, libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.ts:109-115
**What is wrong:** `KnowledgeDecisionResolver.resolveForTool` (`libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.ts:109-115`) delegates decision-area matching to `this.gate.matchDecisionArea(...)`, which extracts query text exclusively via `knowledgeQueryFromToolInput(input.toolName, input.toolInput)` (`libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.ts:75-79`). `knowledgeQueryFromToolInput` (`libs/backend/knowledge-contracts/src/lib/knowledge-injection.ts:223-245`) only handles `AskUserQuestion`, `/^(?:mcp__ptah__)?ptah_artifact_publish$/`, and `UserPromptSubmit`. However, the explicit agent search path already calls `decisions.resolveForTool({ toolName: 'ptah_knowledge_search', toolInput: { query: trimmed, capability: options.capability }, workspaceRoot: workspaceRoot || null })` (`libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/knowledge-namespace.builder.ts:119-123`).

**Why it is wrong:** For every `ptah_knowledge_search` call, `knowledgeQueryFromToolInput` returns `''`, so `matchDecisionArea` returns `null`, and `KnowledgeDecisionResolver.resolveForTool` unconditionally returns `openContext()` (`branch: 'open'`, `resolvedByFallback: true`). Even when the user explicitly set `decision_branch` to `'class-accepted'` or `'product-accepted'` in Setup Hub, or `.ptah/scope-decisions.md` has a valid record, and even when the caller explicitly passes `capability: 'authentication'`, `ptah_knowledge_search` can never release `class-bound` or `vendor-specific` passages and always reports `decisionAssumedOpen: true`. Existing tests in `knowledge-namespace.builder.spec.ts` did not catch this because they mock `resolveForTool`.

**How to reproduce / test that catches it:**
In `libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.spec.ts`, call `resolver.resolveForTool({ toolName: 'ptah_knowledge_search', toolInput: { query: 'How should we authenticate users?', capability: 'authentication' }, workspaceRoot: '/tmp/fixture/project' })` with `projects('product-accepted')` and assert `context.branch === 'product-accepted'` and `context.resolvedByFallback === false`. Today it returns `{ branch: 'open', resolvedByFallback: true }`.

**Minimal fix:** Decide one contract for `ptah_knowledge_search` across `knowledge-contracts` and `knowledge-decision.resolver.ts`: either recognise `'ptah_knowledge_search'` in `KnowledgeDecisionGate.matchDecisionArea` / `knowledgeQueryFromToolInput` (honouring an explicit valid `capability` via `isKnowledgeDecisionArea`, otherwise extracting `input['query']` and matching a single area via `CAPABILITY_TERMS`), while keeping `PreToolUse` strictly limited via `isKnowledgeInjectionTool` (`knowledge-injection-gate.ts:83-85`).

---

## Non-blocking findings

### 1. Missing tests for stored `'open'` (narrowing + `NULL !== 'open'`), `releaseBranchOf`, and INSERT with explicit `decisionBranch` — libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.spec.ts:210-244, libs/backend/knowledge-ingestion/src/lib/store/knowledge-rows.ts:162-167, libs/backend/knowledge-ingestion/src/lib/pipeline/knowledge-pipeline.spec.ts:619-655
- **Resolver `open` vs `null`:** `knowledge-decision.resolver.spec.ts` never calls `projects('open')` or `projects('proposed')`. Neither narrowing (`adapterWith(record('product-accepted'))` + `projects('open')` -> `{ branch: 'open', resolvedByFallback: false }`) nor distinguishing explicit `'open'` from `null` (`adapterWith(null)` + `projects('open')` -> `{ branch: 'open', resolvedByFallback: false }` vs `projects(null)` -> `resolvedByFallback: true`) is tested. A regression like `if (!chosen || chosen === 'open') return record.context;` would silently widen `'open'` to `'product-accepted'` while all 17 existing tests still pass.
- **`releaseBranchOf`:** Has zero direct unit tests anywhere in the repository covering unknown/corrupt strings (`'OPEN'`, `'all'`, `''`), non-string values (`123`, `undefined`, `{}`), `null`, and all four valid branches.
- **`setBinding` INSERT path with explicit `decisionBranch`:** `knowledge-pipeline.spec.ts:619-655` only inserts with `decisionBranch` omitted and supplies `decisionBranch` on UPDATE; an INSERT with `decisionBranch` set directly is untested.
- **`knowledgeQueryFromToolInput`:** `knowledge-injection-gate.spec.ts:406-426` does not test `KNOWLEDGE_MAX_QUERY_CHARS` truncation, `UserPromptSubmit`, or nested malformed values (`questions: [null, { options: [null, { label: 123 }] }]`).

**Minimal fix:** Add focused unit tests for `projects('open')` (against both `adapterWith(null)` and `adapterWith(record('product-accepted'))`), `releaseBranchOf` corrupt/valid inputs, `setBinding` INSERT with explicit `decisionBranch`, and `knowledgeQueryFromToolInput` truncation and malformed nested shapes.

### 2. Substring matching on `'auth'` in `CAPABILITY_TERMS` false-matches common English words — libs/backend/knowledge-ingestion/src/lib/pipeline/chunker.ts:206, libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.ts:81-84
`KnowledgeDecisionGate.matchDecisionArea` checks `query.includes(term)` against `CAPABILITY_TERMS`, where `authentication` includes bare `'auth'`. Ordinary words like `author`, `authored`, `authors`, `authority`, and `authoritative` trigger `'authentication'`:
- `"Who is the author of this spec?"` falsely matches `'authentication'`.
- `"What is the authoritative multi-tenant isolation model?"` or `"Which pricing model do the authors recommend?"` matches two areas (`tenancy-model`/`billing-model` plus `authentication`) and falsely drops to `null`.

**Minimal fix:** Match `CAPABILITY_TERMS` entries on non-alphanumeric token boundaries (e.g. `(?<![a-z0-9])` / `(?![a-z0-9])` or `(?:^|[^a-z0-9])...(?:[^a-z0-9]|$)`) instead of raw `.includes()`.

### 3. `knowledge:getBinding` hides a stored `decisionBranch` while the base is disabled — libs/backend/rpc-handlers/src/lib/handlers/knowledge-rpc.handlers.ts:293-304
`knowledge:getBinding` delegates to `this.store.enabledBinding(scopeKey(p))` (`WHERE scope_key = ? AND enabled = 1`). Because `setBinding` preserves `decision_branch` when a base is disabled (and allows setting it before enabling), reloading while disabled returns `decisionBranch: null` ("Not set") even though the disabled row still stores e.g. `'product-accepted'`. Re-enabling without passing `decisionBranch` then immediately reactivates the hidden `'product-accepted'` branch, contradicting the `"Not set"` state the caller had just read.

**Minimal fix:** Either return the most recent row's `decisionBranch` from `getBinding` (while keeping `enabled: false, baseId: null`) or document/clear the UX expectation when a base is disabled.

### 4. `buildKnowledgePromptBlock` trims `input.prompt` outside its `try` block and duplicates `knowledgeQueryFromToolInput` — libs/backend/agent-sdk/src/lib/helpers/knowledge-injection-gate.ts:133-136
`buildKnowledgePromptBlock` runs `input.prompt.trim().slice(0, MAX_QUERY_CHARS)` at line 133 before entering `try` at line 136, unlike `createKnowledgeInjectionGate` (line 175) which calls `knowledgeQueryFromToolInput` inside `try`. If a runtime caller ever passes a non-string/undefined `prompt`, `buildKnowledgePromptBlock` rejects instead of invoking `input.onError` and returning `''`.

**Minimal fix:** Build `toolInput = { prompt: input.prompt }` and call `knowledgeQueryFromToolInput(KNOWLEDGE_PROMPT_SEAM_TOOL, toolInput)` inside the `try` block.

---

## What I checked and found correct
- **Migration 0104 (D16-REVISED) (`libs/backend/persistence-sqlite/src/lib/migrations/0104_knowledge_store.ts:1-325`):** Confirmed new on `feat/knowledge-ingestion` (absent from `main`), strictly `CREATE`-only (zero `ALTER`, `DROP`, or table rebuilds; never touches `embedding_index_meta`). `decision_branch` and its `CHECK (decision_branch IS NULL OR decision_branch IN ('open','proposed','class-accepted','product-accepted'))` are defined directly inside `CREATE TABLE knowledge_project_binding` at lines 274-286.
- **`releaseBranchOf()` (`libs/backend/knowledge-ingestion/src/lib/store/knowledge-rows.ts:162-167`):** Checks `typeof value === 'string'` and membership in `KNOWLEDGE_RELEASE_BRANCHES`; any `null`, non-string, or corrupt/unknown string returns `null` ("not set"), failing safe to the narrower branch.
- **Single-base `setBinding` preservation (`libs/backend/knowledge-ingestion/src/lib/store/knowledge.store.ts:742-789`):** When updating an existing `(base_id, scope_key)` row with `decisionBranch` omitted, `input.decisionBranch ?? (existing ? releaseBranchOf(existing['decision_branch']) : null)` preserves the stored branch and sanitises corrupt values to `null`; on a fresh INSERT with `decisionBranch` omitted it writes `NULL`, and when provided it writes the branch.
- **RPC schema & handler validation (`libs/backend/rpc-handlers/src/lib/handlers/knowledge-rpc.schema.ts:47-57`, `knowledge-rpc.handlers.ts:306-326`):** `KnowledgeSetBindingParamsSchema` is a `z.strictObject` validating `decisionBranch` against `z.enum(KNOWLEDGE_RELEASE_BRANCHES).optional()` (rejecting invalid strings and `null`); the handler omits `decisionBranch` when `undefined` and enforces `requireBase` plus U8 disclosure acknowledgement on enable.
- **`KnowledgeDecisionResolver` core logic (`libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.ts:95-139`):** Null `workspaceRoot` and unmatched area both return `openContext()`; stored branch (including `'open'`) overrides the record's branch via `chosen === null` check and sets `resolvedByFallback: false` while preserving `tenancyModel`, `classes`, and `conditions` from the record; a throwing `KnowledgeProjectDecisionReader` is caught in `safeProjectBranch` and falls back to `record.context` without crashing.
- **`KnowledgeDecisionGate` cardinality rule (`libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.ts:70-86`):** Returns `matched[0]` only when `matched.length === 1`; 0 and 2+ matched areas both return `null`.
- **`knowledgeQueryFromToolInput` totality and length cap (`libs/backend/knowledge-contracts/src/lib/knowledge-injection.ts:216-246`):** Guards `toolInput`, `questions`, each question element, `options`, each option element, and every string field (`question`, `header`, `label`, `title`, `prompt`) before reading, never reads artifact body/html, never throws on realistic malformed inputs (missing fields, wrong types, nested nulls, huge strings), and caps output at `KNOWLEDGE_MAX_QUERY_CHARS` (600).
- **`PreToolUse` hook safety (`libs/backend/agent-sdk/src/lib/helpers/knowledge-injection-gate.ts:160-214`):** Re-checks `isKnowledgeInjectionTool`, never emits `permissionDecision`, catches all errors and degrades to `{}`.

## Checks I ran
- `git show 80dea9c2ed --stat && echo "---" && git show 54449e527b --stat` — exit 0 (inspected changed file sets and commit history).
- `git log main..HEAD --oneline -- libs/backend/persistence-sqlite/src/lib/migrations/0104_knowledge_store.ts` — exit 0 (confirmed `0104_knowledge_store.ts` is new on branch).
- `npx jest --config libs/backend/knowledge-ingestion/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.spec.ts libs/backend/knowledge-ingestion/src/lib/pipeline/knowledge-pipeline.spec.ts` — exit 0 (2 suites, 34/34 tests passed).
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/knowledge-injection-gate.spec.ts` — exit 0 (1 suite, 20/20 tests passed).
- `npx tsc --noEmit --project libs/backend/knowledge-ingestion/tsconfig.lib.json && npx tsc --noEmit --project libs/backend/knowledge-ingestion/tsconfig.spec.json` — exit 0 (no errors).
- `npx tsc --noEmit --project libs/backend/knowledge-contracts/tsconfig.lib.json && npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0 (no errors).
- `npx eslint libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.ts libs/backend/knowledge-ingestion/src/lib/retrieval/knowledge-decision.resolver.spec.ts libs/backend/knowledge-ingestion/src/lib/store/knowledge.store.ts libs/backend/knowledge-ingestion/src/lib/store/knowledge-rows.ts libs/backend/persistence-sqlite/src/lib/migrations/0104_knowledge_store.ts libs/backend/knowledge-contracts/src/lib/knowledge-injection.ts libs/backend/agent-sdk/src/lib/helpers/knowledge-injection-gate.ts libs/backend/rpc-handlers/src/lib/handlers/knowledge-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/knowledge-rpc.schema.ts libs/backend/knowledge-ingestion/src/lib/pipeline/chunker.ts` — exit 0 (no errors or warnings).
