# Code Logic Review — `TASK_2026_2391_6671`

## Verdict

- **Recommendation: REVISE.** Confidence: MEDIUM. There are no blocking findings, 1 serious, 3 moderate and 3 minor.
- B1 (credentials and warnings) and B3 (prompt assembly) are sound on every path I traced.
- The serious finding is in B2. The schema projection authorized in decision 12 produces shapes that the Gemini function-declaration subset is known to reject. The specs pin those shapes, and no live agy run has confirmed them. If agy forwards them as they are, an agy lane breaks harder than it does today.
- Score: 6/10. The B1 and B3 paths are correct and covered by passing focused specs. One unverified B2 shape could break the whole agy lane, which keeps the score below 7.

Scope. I read the full production diff with `git diff`, excluding `.ptah/specs` and `*parity*.spec.ts`. I also read these files in full or at the changed functions:
- `antigravity-tool-compaction.ts`
- `lane-mcp-token-rule.ts`
- `lane-reporting-contract.ts`
- `ptah-mcp-tool-guidance.constant.ts`
- `buildTaskPrompt` and `buildArgvTaskPrompt`
- the `doSpawnSdk` and `trackSdkHandle` MCP branches
- the `provider-session-lane-handle.ts` prompt site
- `lane-mcp-attachments.ts`
- the `ptah-cli-lane-resumer.ts` resume path
- `route-namespace.builder.ts:160` (consumer of `laneMcpTokenCapability`)

Focused checks I ran (no nx, no verify):
- `antigravity-tool-compaction.budget.spec.ts`: 6/6 pass.
- `cli-adapter.utils.spec.ts`, `lane-reporting-contract.spec.ts` and `lane-mcp-token-rule.spec.ts`: 142/142 pass.

## Serious

### S1 — Collapsed nested schemas use shapes Gemini function declarations reject

- **File:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts:102-121`.
  - The spec pins the shapes at `antigravity-tool-compaction.budget.spec.ts:97,108`.
- **Scenario:** `collapseProperty` turns an array of objects into `{ type: 'array' }` with no `items`. It turns an object into `{ type: 'object' }` with no `properties`.
  - This hits `ptah_route_decide.phases`, `ptah_session_start` and `ptah_agent_spawn`, which are exactly the tools decision 12 targets.
  - The Gemini `FunctionDeclaration` schema subset is documented to fail requests with "`properties[x].items: missing field`" and "`properties: should be non-empty for OBJECT type`".
- **Impact:** It depends on agy's internal sanitizer, which nobody has verified (B2 open risks: "still needs a live Antigravity run").
  - Best case: agy drops these tools silently again.
  - Worst case: one invalid declaration makes every model request in the lane fail with a 400. That would take down the whole agy lane, not just the 11 tools this task set out to restore.
  - The spec asserts the risky shape, so CI stays green either way.
- **Fix:** never emit a bare container.
  - For arrays, emit `items` with `type: 'object'` and the nested required keys, each typed by its scalar type only.
  - For objects, keep the nested `required` names with scalar types, one level deep. Collapse anything deeper to `type: 'string'` only if a host validator accepts that form, which it does not today. Otherwise keep one level and strip deeper levels.
  - Re-measure against the 1,400 B budget.
  - Gate the merge, or at least the agy rollout, on a live agy `tools/list` run plus one `ptah_route_decide` call. Record the result in the task folder.

## Moderate

### M1 — Size measure assumes `JSON.stringify` escaping; agy's cache serializer may be larger

- **File:** `antigravity-tool-compaction.ts:18-27` and `:38-40`.
- **Scenario:** the budget measures `JSON.stringify` bytes. If agy writes its cache with a Go-style encoder, which HTML-escapes `<`, `>` and `&` into 6-byte `<` sequences, the cached size grows by 5 bytes per such character.
  - Lane tool descriptions contain `<absolute root>`, `<project>`, `<files>` and `&`.
  - The margin is only 120 B (1,400 against the 1,520 observed).
  - A declaration compacted to about 1,400 B with 24 or more such characters crosses the 1,562 B drop threshold. The tool vanishes silently from the model's tool list.
- **Fix:** measure conservatively by adding 5 bytes per `<`, `>` and `&` in the serialized declaration. Alternatively, confirm the agy serializer from the live cache files (`~/.gemini/antigravity-cli/mcp/ptah_lane/*.json`) and record that evidence in decisions row 9.

### M2 — A declaration still over budget is kept silently, with an empty description

- **File:** `antigravity-tool-compaction.ts:181-192`.
- **Scenario:** `collapseNestedFields` returns `undefined` when no property can be collapsed, for example a long enum or an upstream gateway schema with only scalar properties (B2 open risk 3). The function then returns `projected`:
  - its description is `''`, so even the shortened first sentence is gone;
  - it is still over 1,400 B;
  - nothing is logged.
- **Impact:** agy drops it exactly as before the fix. The host never says which tool and how large, so the parity defect comes back silently for gateway tools. Requirement 4 (gateway tools reach every lane) fails with no signal.
- **Fix:**
  - Keep `shortenDescription(tool.description, max(0, budget − size(projected)))`, or `NESTED_VALIDATION_HINT`, rather than `''`.
  - In `handleToolsList`, log one warning per over-budget declaration with the tool name and byte size (`protocol-dispatcher.ts` near the `compactToolsForAntigravity` call). Do not log the schema contents.

### M3 — Ptah CLI explicit resume re-sends the messaging block into a restored thread

- **File:** `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts:651`.
- **Scenario:** `includeMessaging: true` is unconditional. A `ptah_agent_spawn` call with `resume_session_id` for a `ptahCliId` lane restores the SDK thread and appends the full two-way messaging block again. The thread history then holds it twice or more.
  - The requirement is "exactly once ... on restored-context resume".
  - `buildTaskPrompt` respects this through `resumeDeliveredPreambles`; this assembly point does not.
  - The message resumer (`ptah-cli-lane-resumer.ts:130`) sends a bare task, so only the explicit-spawn resume path is affected.
- **Fix:** set `includeMessaging: !prepared.resumeSessionId`, or key it on the resume decision, so that a `fresh` fallback still gets the block. Add a spec for the resume branch.

## Minor

- **m1:** `cli-adapter.utils.ts:477`. The `PTAH_LANE_POLICY` content changed materially: the nx instruction was removed and the headless rule added. The id still reads `ptah-lane-policy-v1`.
  - Restored threads with `resumeDeliveredPreambles.lanePolicy === true`, such as pi and codex app-server, keep the old "nx test/typecheck/lint" text in their history.
  - Nothing tells the lane, or a log reader, which version applies.
  - Bump the id to `v2`.
- **m2:** `cli-adapter.utils.ts:477-492`. The rewrite dropped three rules: "Never run workspace-wide checks", "Ptah file tools are read-only" and "source/type checks do not prove visual quality".
  - The Verify row restricts commands to `npx jest/tsc/eslint`, but it does not forbid `npx eslint .` or a repo-wide `jest`.
  - Add "changed files only; never workspace-wide" to the Verify row. Budget allowing.
- **m3:** `cli-adapter.utils.ts:545` and `:649`. `carriesMessagingBlock` is just port plus agentId, so pi, which has no MCP transport, still receives the messaging block and `canUsePtahMcp: true`.
  - Its completion contract is therefore the weaker "Summarize the outcome in your final message".
  - It does not get the explicit "absolute path of each file, and anything you could not do" line.
  - The messaging fallback sentence prevents a silent failure, but pi's report quality drops.
  - Thread `adapter.supportsMcp`, or `mcpToken` presence, into `canUsePtahMcp`.

## Checks that passed (with evidence)

### B1 — `missingCredential` and the probe

- `trackSdkHandle` (`agent-process-manager.service.ts:2185-2196`) checks `!expectsMcp`, then `!mcpPort`, before `missingCredential`. So:
  - pi gets `not-configured`, because `expectsMcp` is false via `supportsMcp = false` (`pi-cli.adapter.ts:266`, `:1039`);
  - a lane without a port gets `no-port`;
  - there is no false `no-credential` warning.
- The probe is now skipped only when `expectsMcp && port && !token`, which is correct: an unauthenticated probe would only produce a duplicate warning.
- `claude` and `ptah-cli` stay `missingCredential: false` through `laneMcpUsesSdkAssembly`.
- `spawnFromSdkHandle` (`:1942`) never passes `missingCredential`, so it is unchanged.

### B1 — Kimi token

- The token is issued in `doSpawnSdk` (`:1610-1621`) with scope `agentId`, `workingDirectory`, `privileged` and `request.phase`, the same scope as codex and grok.
- Every spawn and resume of a kimi lane runs `doSpawnSdk`, so a resume gets a freshly scoped token.
- `buildLaneMcpAttachments` (`lane-mcp-attachments.ts:19`) needed this token and returned `[]` without it. That was the root cause of defect 1.
- `route-namespace.builder.ts:160` now lists the kimi tools, which is consistent.

### Secrets

- The bearer token is sent only in the `session/new` header (`lane-mcp-attachments.ts:28`).
- stderr is redacted by `redactLaneStderr` (`lane-stderr-redaction.ts:80`).
- The new prompt text renders only the display name, never the token or the URL.

### B2 — Measure, projection and isolation

- **Measure:** `declarationSize` is exactly `JSON.stringify({name, description, parameters})` (`:18-27`).
- **Projection keeps names and requirements:** no tool, name or top-level `required` is ever dropped. `stripSchemaAnnotations` keeps `required` and `enum`, and treats map keys literally, so a property named `description` survives (`:80-86`).
- **No mutation:** every step builds new objects. Shared arrays (`required`, `enum`) are referenced, never written. The cached canonical declarations are untouched.
- **Agy only:** compaction runs only when `_callerCli === 'antigravity'`, and gateway tools are compacted only for that caller (`protocol-dispatcher.ts:612-630`). Other callers receive the same array objects as before.
- **Calls are validated against canonical schemas:**
  - Host tools are checked against their own Zod schemas (for example `AgentSpawnArgsSchema`, `protocol-dispatcher.ts:1377`), and the route and session handlers validate their own arguments. None of this reads the advertised schema.
  - Gateway calls are validated by the upstream server.

### B3 — Prompt assembly

- **Messaging appears once:** `buildTaskPrompt` emits the messaging block at one point (`:639-641`), and the completion contract no longer repeats the MCP guidance.
- **Restored provider sessions:** these pass no `resumeDeliveredPreambles`, so the block appears exactly once (`provider-session-lane-handle.ts:472-490`).
- **Display name:** `ptah_lane` reaches the only agy prompt site, `ANTIGRAVITY_ACP_PTAH_MCP_NAME`. Kimi and grok use the default `ptah`, which matches `lane-mcp-attachments.ts:22`.
- **Interactive contract:** `PTAH_MCP_TOOL_GUIDANCE` renders the same text as before, so `session-child-contract.ts:45` is unaffected.
- **Byte budget:** the 3,400 B policy budget and the argv budget are held by the passing specs.
- **Consumers:** no `platform-cli` or `cli-engine` consumer of the changed exports exists (grep across `libs/` and `apps/`).

## Residual uncertainty

- There has been no live agy, kimi or gateway run (S1, M1 and M2 depend on it).
- The `*parity*.spec.ts` files were excluded as instructed.
