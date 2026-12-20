# Batch A — host-verified lane pins

## Public API for B and C

Import from `@ptah-extension/lane-routing`. Resolve the per-container singleton using `LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY` after `registerLaneRoutingServices`.

```ts
interface UserLaneIdentity { readonly id: string; readonly cli?: string; readonly displayName?: string; readonly name?: string }
interface UserLaneMessage { readonly tabId: string; readonly sessionId?: string; readonly nativeSessionId?: string; readonly text: string }
class UserLanePinRegistry {
  noteUserMessage(message: UserLaneMessage, inventory: readonly UserLaneIdentity[]): { undo(): void };
  verify(callerIds: readonly string[], lane: UserLaneIdentity, inventory: readonly UserLaneIdentity[]): 'named' | 'not-named';
  setHostRouteSession(tabId: string, sessionId?: string, nativeSessionId?: string): void;
  clearSession(id: string): void;
}
type RouteLaneSelector = { readonly cli: string } | { readonly ptahCliId: string };
interface RouteLaneFallback { readonly cli?: string; readonly ptahCliId?: string; readonly model?: string; readonly effort?: string }
class RouteDecideService {
  markPrimaryDispatched(routeId: string, phaseId: string, callerSessionId: string, executor: RouteLaneSelector): boolean;
  fallbackAllowed(routeId: string, phaseId: string, callerSessionId: string, candidate: RouteLaneFallback): boolean;
  sessionPhaseContext(sessionId: string, routeId?: string): SessionPhaseContext | null;
  rankForSpawn(input: RankForSpawnInput, source: RouteCandidateSource): Promise<RankForSpawnResult>;
}
function withIgnoredLanePins(brief: DecisionBrief, ignoredByPhase: ReadonlyMap<string, string>): DecisionBrief;
```

**Recording (C).** Supply the full host inventory when recording and verifying. Use the resolved system or Ptah CLI agent ID for `id`, the CLI type for `cli`, and the display and configured agent names for `displayName` and `name`. Passing inventory at submission extends the plan's example signature so the registry can discard the text immediately and keep only uniquely matched names and IDs. A missing inventory can be represented by an empty array. The registry scans the entire message and bounds storage to 256 sessions.

Record authored text before dispatch. On definite send failure call that submission's `undo()`. Alias updates preserve the current record. Use `setHostRouteSession` with the complete current SDK/native pair when an ID changes independently of a message. A message can update either ID while preserving an omitted one. A fork uses its own tab and session IDs. Clear through any current alias. Verification takes trusted IDs for one caller. Missing or conflicting identities fail closed.

**Fallbacks (B).** Mark with the resolved primary selector at the process-manager invocation boundary. Repeated matching marks succeed. The reader requires a live, owned, marked lane primary and exact selector, model and effort from a validated fallback card, including omitted fields. Supply the selector exactly as printed. A changed model or effort is refused. Other store paths have no fallback grants. Both methods are also optional members of `RouteRecordReader`.

**Replay (B).** Read `sessionPhaseContext(owner, routeId)`, select the matching stored phase and pass its `phase` as `hostPhase` and its `earlierAuthors` to `rankForSpawn`. Supply the caller, saved calibration and task type/depth as routing hints. Omit `pin`, `requestModel` and `sourceOverride`. Gate and reminder records already carried that context. The missing case was the route produced by an owned pinned spawn rank. It now retains its own phase snapshot across expiry without publishing it as the session's active phase. Existing ranking scores and ranking entry points suffice.

**Warnings (B).** The new `SpawnRoutingWarning` variant from `@ptah-extension/shared` is `{ code: 'pin-not-user-named', ignoredLane: string, startedLane: string }`. After decide, pass phase IDs mapped to ignored lane IDs into `withIgnoredLanePins`. The returned brief attaches warnings to the matching cards. Its `startedLane` is the selected CLI or Ptah CLI ID, or `null` for an unavailable or non-lane card.

## Files and verification

The changed TypeScript files are the arguments to ESLint below. The remaining changed file is this report. Commands use Bash brace expansion from the worktree root.

```bash
r=libs/backend/lane-routing
s=$r/src/lib
npx jest --config $r/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  $s/route/{user-lane-pin,route-record}.registry.spec.ts $s/contracts/decision-brief.schema.spec.ts \
  $s/di/register.spec.ts $s/route-decide.{gate,rank-for-spawn}.spec.ts
npx tsc --noEmit --project $r/tsconfig.spec.json
npx tsc --noEmit --project $r/tsconfig.lib.json
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
npx eslint $r/src/index.ts $s/brief/warnings.ts $s/contracts/decision-brief.schema{,.spec}.ts \
  $s/di/{register,register.spec,tokens}.ts $s/route/{route-record,user-lane-pin}.registry{,.spec}.ts \
  $s/route-decide.{service,gate.spec,rank-for-spawn.spec}.ts libs/shared/src/lib/types/agent-process.types.ts
```

Jest passed all 247 tests in six suites. The four TypeScript checks exited 0. ESLint exited 0 with a max-lines warning on route-decide.service.ts. The Nx module-boundary rule skipped because it had no cached project graph.

The vscode-lm-tools production type-check found no consumer requiring an edit for compilation. Its resolver, route namespace, formatter and transports still need the behavioral work assigned to B. Electron recording and lifecycle wiring belong to C. Host integration, full workspace, build and end-to-end checks were outside Batch A. No UI changed. No CLI skill was required.
