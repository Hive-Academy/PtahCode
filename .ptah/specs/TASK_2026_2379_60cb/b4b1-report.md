# TASK_2026_2379_60cb B4b part 1

## Files changed

All code and specs live under `libs/backend/vscode-lm-tools/src/lib/code-execution`.

- `mcp-core/spawn-route-resolver.ts` and spec implement the policy snapshot, typed refusals, internal audit, watchdog, identity fallback and trusted routing context.
- `mcp-core/agent-spawn-args.schema.ts` and spec validate `pinReason`. `mcp-core/tool-description.builder.ts` and spec advertise the same guidance for both transports.
- `mcp-core/agent-spawn-limit-gate.ts` and spec classify the pinned effective model and validate a catalog-backed same-owner, different-pool retry.
- `namespace-builders/route-namespace.builder.ts` and spec, `ptah-api-builder.service.ts`, `namespace-builders/agent-namespace.builder.ts` and spec, and `types.ts` wire policy, lane identity, and runtime model resolution.

- `mcp-core/__snapshots__/effective-tool-list.spec.ts.snap` updates only the three `ptah_agent_spawn` schema hash entries for the intended `pinReason` addition.

## Dispatcher API for part 2

```ts
resolveSpawnRoute(
  input: ReturnType<typeof AgentSpawnArgsSchema.parse>,
  deps: SpawnRouteResolverDependencies,
): Promise<SpawnRouteResolution>

interface SpawnRouteResolverDependencies {
  readonly route: Partial<SpawnRouteReader>;
  readonly resumeRecord?: AgentNamespace['resumeRecord'];
  readonly callerSessionId?: string;
  readonly transport?: 'http' | 'stdio';
  readonly debug?: (message: string) => void;
}

interface SpawnRouteResolution {
  readonly spawnArgs: ReturnType<typeof AgentSpawnArgsSchema.parse>;
  readonly routing?: TrustedSpawnRouting;
  readonly routingBypass?: SpawnRoutingBypass;
  readonly refusal?: {
    readonly code: 'policy-unjustified-pin' | 'unknown-lane' | 'non-lane-executor';
    readonly message: string;
  };
  readonly audit: SpawnRouteAudit;
}
```

1. Inside the deduped attempt, pass validated arguments, `ptahAPI.route ?? {}`, `ptahAPI.agent.resumeRecord`, the route caller's tab/session ID, and the transport name. The route namespace supplies the policy, context, ranker and lane identity ports. `debug` is useful for a host-supplied policy port that throws. The production settings reader logs the underlying read failure itself.
2. Return a typed refusal as a tool error before `beginSpawn`. Keep `audit` internal and send one outcome event at the transport audit boundary. Keep explicit route expiry and unnamed HTTP resume errors on the current error path.
3. Build the target and request from `spawnArgs`. Preserve the caller's explicit model and effort independently of trusted route facts. Run the limit preview and namespace execution inside `spawnRouteContext.run(resolution.routing, ...)`.
4. Get the effective model with `agent.spawnLimitModel?.(spawnRequest)` when the port is available, otherwise use the request model. Use it for the owner lookup and as `options.model` in `evaluateSpawnLimitGate(target, force, lookup, { model, alternative: resolution.routing?.alternative })`. Use `force` only at admission and the quota gate.
5. Use `publicSpawnRouting(resolution.routing)` for any client routing fallback. Runtime responses formatted by the agent namespace have already had execution-only fields removed. Attach `routingBypass` only after a successful start. It is the only response field that echoes the trimmed `pinReason`. Keep the audit, context flags and reason text out of logs and runtime arguments.

## Acceptance and carry-overs

- The generated `spawn policy %s` matrix covers all five intents for all policies. `enforces before admission even with force`, `preserves authoritative unknown-lane`, `degrades a %s ranker`, and `reports unavailable ranking to enforce` cover the remaining resolver branches, including native unpinned stdio fallback.
- `preserves original IDs and ranks an override with the recorded review context (14/15)` checks the original identifiers and the exact phase kind, author-family inputs and caller passed to ranking. `refuses a route-only subagent and preserves its explicit lane override (34)` checks role guidance. `keeps an installed override without an alternative ... (35)` exercises both unavailable cause codes.
- `holds a pin for a ranked sibling model in the same lane (I6)` uses a supplied ranking result. `offers a confirmed same-owner sibling pool first and clears an explicit retry (I6)` checks gate classification, refusal ordering, forced and unforced handling, explicit retry, and same-pool/no-candidate controls.
- Schema coverage exercises trimmed bounds and rejects `routeFacts` and `pinOverride`. Tool coverage checks identical HTTP/stdio guidance and runs the existing RE2 portability walk.
- (a) `ignores mismatched trusted context even when it carries a pin override` checks both preview and execution. The boundary validates route ID, phase ID and spawned lane ID. `keeps trusted override facts separate from the caller model and effort for preview and execution` checks the matching case.
- (b) The schema rejects host-only fields. Namespace tests check discarded client facts and attribution for admission, system CLI and provider SDK paths. The resolver discards client attribution and emits source only from a host-verified choice.
- (c) The owned agent namespace reader requires `spawnContext` through a narrowed type. The transport dependency remains partial for hosts without route services.
- (d) `logs policy read failure without the exception or reason and discards client attribution` checks the resolver fallback. The production workspace provider bridge logs the same fixed debug string before the B4a reader catches the exception. `reads the live policy without a registered ranker` checks accessor independence.

## Deviations and dependencies

- The landed B4a ranker explicitly filters alternatives to a different lane and its public input has no request model. The resolver and gate can carry and validate a trusted same-lane result, but current production ranking cannot originate that result. Full I6 requires a lane-routing change to accept the effective pinned model and emit a catalog-backed sibling with its score. The parent was notified. The off mode cannot obtain a ranked sibling because it bypasses ranking.
- The lane-routing deadline helper is absent from the public entry point. The resolver uses public budget constants, a scoped monotonic watchdog and an abort signal on the identity port. The ranker receives an absolute `deadlineAtMs`, which its public contract supports. Registry and list APIs have no abort parameter, so cancellation suppresses late results at the port boundary.
- Both transport dispatchers remain at their prior integration boundary for part 2. In particular, a transport must act on typed refusals, attach bypass metadata and use the effective model during admission before its policy is fully active.
- Off uses the native fallback for unrouted calls. It retains verified HTTP route selection and native stdio dispatch. Raw client `routingSource` is discarded in every mode to honor the trusted-attribution requirement.

## Focused checks

- `npx.cmd --no-install jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limit-gate.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts` — 7 suites, 424 tests, 4 snapshots passed.
- `npx.cmd --no-install eslint libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limit-gate.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limit-gate.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts libs/backend/vscode-lm-tools/src/lib/code-execution/types.ts` — exit 0. Four max-lines warnings. The Nx module boundary rule skipped because a cached project graph was unavailable.
- `npx.cmd --no-install tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — exit 0.

