# Batch B — host-verified lane pins

The consuming host enables verification only with the recursive `LaneRoutingUserPinRecording` marker. It resolves Batch A’s registry and calls `userLaneInventory` with the configured Ptah CLI agents. HTTP, stdio and Code Mode bind spawn and decide to the authenticated lane’s own ID or the host session. A missing identity grants no pin. SDK subagents sharing their parent’s MCP session also share its authorization.

## Files

Paths below are relative to `libs/backend/vscode-lm-tools/src/lib/code-execution`.

- `mcp-core/agent-spawn-limits.transport.spec.ts`
- `mcp-core/mcp-response-formatter.ts`
- `mcp-core/protocol-dispatcher.spec.ts`
- `mcp-core/protocol-dispatcher.ts`
- `mcp-core/route-tools.ts`
- `mcp-core/spawn-bypass-audit.ts`
- `mcp-core/spawn-route-resolver.spec.ts`
- `mcp-core/spawn-route-resolver.ts`
- `mcp-core/tool-description.builder.spec.ts`
- `mcp-core/tool-description.builder.ts`
- `mcp-stdio/agent-tool.dispatcher.spec.ts`
- `mcp-stdio/agent-tool.dispatcher.ts`
- `namespace-builders/agent-namespace.builder.spec.ts`
- `namespace-builders/agent-namespace.builder.ts`
- `namespace-builders/route-namespace.builder.spec.ts`
- `namespace-builders/route-namespace.builder.ts`
- `ptah-api-builder.service.spec.ts`
- `ptah-api-builder.service.ts`
- This report in the task specification directory.

## Behavior and evidence

| Under enforce with recording active | Evidence |
| --- | --- |
| A user-named system or configured lane wins with a reason. | Resolver parameterized “accepts a named selector” covers Gemini, slash-command text and a configured agent. |
| An unnamed pin without a route ranks unpinned. Missing identity cannot borrow a parent grant. | Resolver “replaces the Codex incident pin” inspects the rank input. “does not borrow a parent grant” covers a child, authenticated lane and absent identity. |
| An unnamed lane matching the ranked primary uses the existing route. | Resolver “uses a matching ranked primary” checks audit selection and zero rank calls. |
| A formerly pinned live, expired or republished phase reranks without its lane or model and retains phase constraints and earlier authors. | Resolver “rechecks the user turn” dispatches each stored route through stdio with the real registry, real route service and a spawn spy. “replays the full host phase” checks recovered rank inputs. |
| An unnamed override of a lane primary launches the primary. | Resolver “drops the provider credential” and “admits the exact card fallback” inspect the primary choice and dispatch. |
| An exact fallback becomes eligible after the host attempts the primary, including a launch exception. An accepted override still needs a reason. | Resolver “admits the exact card fallback” checks both actual spawn calls and a model mismatch. Agent namespace “marks … after role preflight” checks role refusal and launch failure for system and configured agents. |
| An unnamed override of a non-lane primary returns `non-lane-executor`. | Resolver “keeps the … refusal” covers both subagent and child-session without ranking. |
| A trusted resume uses its recorded selector. | Resolver “fails closed on missing ranking and unknown resumes” checks the recorded Claude lane against the caller’s Codex pin on HTTP and stdio. |
| A resume missing its record and grant refuses. | Same tests use a generated resume task naming Codex and check absent selector and reasoned and unreasoned selectors. A new named grant permits the external resume. |
| Missing ranking after a dropped pin returns `ranking-unavailable`. | Same tests cover an unavailable ranker and missing ranking API on both transports. |

- The HTTP and stdio incident replay tests record two messages in a real registry, assert the launch arguments and check normal and replay text. The replaced lane cannot restore its model, effort, tier, native connection, account or reason. Code Mode tests inspect the actual process-manager arguments.
- A successful replacement emits `routed` under the started agent ID and `refusal` under `ignored-pin:<agentId>`. Launch failure and deduplicated replay add no events. Consequently `enforceRefusals` includes ignored pins on successful starts.
- Gate checks reject duplicate phases before filtering, remove unverified lanes and their models, then require reasons on retained pins. Route namespace tests inspect the submitted pins, validated attestation set and projected card warnings.
- The real `execute_code` bridge test passes a forged parent identity to decide and attempts host-only ranking. It uses the real registry and route and agent namespaces. The process-manager call receives Kimi, and the result includes the replacement notice. Direct HTTP and stdio retain their host route methods. API builder tests cover marker on and off with the same registered registry.

## Checks

All Jest commands used `npx jest --config <config> --runInBand --coverage=false --runTestsByPath <paths>`.

- Mutation check, `vscode-lm-tools/jest.config.ts`, resolver and agent-spawn-limits transport specs. Temporarily making the verification predicate always accept caused **21 failures** across both suites (139 passed). Failures included the incident launch, stale route in all three states, missing identity and fallback selection. Restored the predicate before the final checks.
- `libs/backend/platform-cli/jest.config.ts`, `src/implementations/spawn-routing-compat.spec.ts` passed, 1 test.
- `libs/backend/cli-engine/jest.config.cjs`, `src/lib/bootstrap/harness-boot.spec.ts` passed, 15 tests. Retried with the repository’s CJS config after the TS config path was unavailable.
- `libs/backend/vscode-lm-tools/jest.config.ts` with the following specs (paths relative to the code-execution directory above) passed **15 suites, 1,282 tests, 6 skipped**. No snapshots updated.
  - `mcp-core/agent-spawn-limits.transport.spec.ts`
  - `mcp-core/protocol-dispatcher.spec.ts`
  - `mcp-core/spawn-route-resolver.spec.ts`
  - `mcp-core/tool-description.builder.spec.ts`
  - `mcp-stdio/agent-tool.dispatcher.spec.ts`
  - `namespace-builders/agent-namespace.builder.spec.ts`
  - `namespace-builders/route-namespace.builder.spec.ts`
  - `ptah-api-builder.service.spec.ts`
  - `mcp-core/agent-spawn-surface-parity.spec.ts`
  - `mcp-core/spawn-bypass-audit.spec.ts`
  - `mcp-core/http-spawn-owner-scope.spec.ts`
  - `mcp-core/agent-spawn-accounts.spec.ts`
  - `mcp-core/route-tool-handlers.compaction.spec.ts`
  - `mcp-core/eager-tool-definitions.budget.spec.ts`
  - `mcp-core/antigravity-tool-compaction.budget.spec.ts`
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` and the same command with `tsconfig.spec.json` both exited 0.
- `npx eslint <the 18 TypeScript files listed above>` exited 0 with 89 warnings. The module-boundaries rule reported that it skipped evaluation because no cached project graph was available.

## Changed expectations and scope

- The HTTP pinReason property description assertion now expects latest-message authorization instead of suggesting a self-attestation. The stdio equality assertion stays in place. The resolver fixture’s exact no-eligible-lane refusal text now directs the caller to a fresh routing decision. No existing behavioral assertion was removed.
- Kept the existing reason requirement on an accepted card override. Recording and generated-turn behavior belong to Batch C. No shared API edit was required by this implementation.
- No workspace-wide checks, build, e2e, serve, or Nx targets were run.
