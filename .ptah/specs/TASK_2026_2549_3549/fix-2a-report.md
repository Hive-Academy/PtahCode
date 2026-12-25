# Batch 2A fix report

The bridge now uses the async lane approval contract. Both Serious findings, all seven Moderate findings and all six local Minor items are addressed. No change outside this lane is needed for routing enforcement. Eight focused suites passed with 645 tests passed and four skipped. The backend type check passed. ESLint reported 75 warnings and zero errors.

## Changed files and references

The backend files below are under `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`.

- `native-tool-bridge.ts` and `native-tool-bridge.spec.ts`
- `effective-tool-list.ts`, `mcp-caller-policy.ts` and `protocol-dispatcher.ts`

The Electron files are under `apps/ptah-electron/src/di/pi/`.

- `pi-tools.ts` and `pi-tools.spec.ts`
- `pi-prompt.ts` and `pi-prompt.spec.ts`

The only other write is this report. References below use basenames. Test references B, T and P mean `native-tool-bridge.spec.ts`, `pi-tools.spec.ts` and `pi-prompt.spec.ts` respectively. Evidence combines tracing the previous call paths with regression tests on the revised code. The initial bridge test compile failed before runtime assertions could run.

## Lane contract

| Item | Finding and change | Test |
| --- | --- | --- |
| a · Changed | The old synchronous preview and nested options diverged from the manager. `native-tool-bridge.ts:584–615` returns the manager promise for spawn, resume or message. It spreads `piOptions` to pass model, modelTier, effort, role, files, deliverables, taskFolder and timeout at the top level. `pi-tools.ts:287–305` awaits and freezes the preview. | B:345 `previews the owned spawn, resume or message with the lane manager` |
| b · Changed | Schema parsing could remove host-owned fields. `native-tool-bridge.ts:512–522` applies `rejectPiHostChoices` to raw lane arguments after structural checks and before AJV or Zod. Worker-supplied lease is also forbidden at :185. | B:345, including nine forged fields and no extra manager calls |
| c · Changed | A relative worker folder and a missing lease could disagree with the approved call. `pi-tools.ts:308–317` forwards execute's third argument. `native-tool-bridge.ts:618–652` checks a fresh spawn card's folder and binds card and lease to `withPiCall`. `protocol-dispatcher.ts:1516–1520,1567–1575` requires native approval and sets the canonical folder before deduplication and routing. | T:191 `uses the Gate kind of the final target and carries the card to dispatch` and B:434 below |
| d · Changed | Enforced pins require a reason, but the model cannot supply one. `protocol-dispatcher.ts:1567–1575,1602–1604,1650–1663` gives a named CLI the host reason `Pi chat: lane approved by the user` for native approved calls only. | B:434 `dispatches a user-approved pin under enforce through the namespace (ranked %s)` for both ranking outcomes |
| e · Changed | The shared spawn declaration advertised refused options. `effective-tool-list.ts:304–369` and `pi-tools.ts:172` now project a strict native schema. It offers task, cli, workingDirectory, permission, network, timeout, files, taskFolder, deliverables, model, modelTier, resume_session_id, role, effort and idempotencyKey. The description requires task, cli, permission and network for fresh lanes. Only task is universally required because resume uses an owned session ID. Registry-only ptah-cli and host choices including pinReason are absent. | T:45 `shows only supported spawn choices and explains message limits` and B:177 `replays HTTP list and diagnostics after closing the listener` |

The enforcement test uses the real dispatcher, route resolver and `buildAgentNamespace`. It substitutes the policy and rank services and stops at the manager's begin/execute boundary. The same non-native request fails for missing pinReason under enforce. The approved Pi request reaches the manager with the canonical root, returns lane-42, resolves once and retains the identical lease for a later check. `spawn-route-resolver.ts:215,249–253,639` may synthesize a route for a ranked pin. The Pi process input must omit that route and routingSource under `agent-spawn-environment.service.ts:199,262`. The dispatcher keeps the routing context for host checks and audit. `agent-namespace.builder.ts:699` therefore skips a second resolution. No model-provided pin reason or namespace change is needed.

### Coordinator follow-up after 2C

- **Owned external worktrees · Changed.** The previous blanket card check rejected legitimate resumes and messages. `agent-process-manager.service.ts:542–575` verifies parent ownership and derives the canonical folder from the lane record. `native-tool-bridge.ts:635–637` now checks the card folder only for spawn. Raw arguments still pass schema and path validation at `:562–578` on every action. B:846 `accepts an owned %s in an external worktree but rejects worker-supplied paths` exercises resume and message through the dispatcher with a temporary external directory and a stubbed manager preview. It verifies raw workingDirectory is rejected by path checks for resume and schema checks for message. B:580 `dispatches an approved privileged spawn and refuses the same tool without a card` also rejects a fresh spawn card outside the root before service entry.
- **Field-specific refusals · Changed.** `agent-spawn-environment.service.ts:199–231` builds the refusal with a key from a fixed list. `native-tool-bridge.ts:516–521` preserves that message. B:345, assertions at :409–432, checks the exact message for nine fields including `Pi cannot set pinReason on a lane` and excludes the supplied value. No batch 2D signatures changed.

## Serious findings

**S1 · Changed.** The previous field-name check missed search patterns. The non-native search path reaches `core-namespace.builders.ts:163` and `bounded-glob-walk.ts:183,231,310,324`, where an absolute or parent base can escape and directory symlinks can be followed. `native-tool-bridge.ts:266–298,576` now checks path patterns, including brace arms, negation, escaped forms, home prefixes, absolute paths, drive paths and parent segments. `native-tool-bridge.ts:302–335,449–453` confines native search to the selected root, checks the static base, directory symlinks and each canonical result, and observes the call signal. `protocol-dispatcher.ts:1356–1367` requires that native callback and keeps HTTP on the existing provider.

B:683 `contains native glob walks in a real root including braces and symlinks` creates a temporary root, a sibling private file, a directory link and a file alias. A non-native dispatcher call backed by the real walker lists private.txt. Native validation refuses the unsafe inputs across all four argument locations below. Native search and inspect list return ok.txt and omit the private file, link contents and alias. This comparison uses a fixture search dependency, without a live HTTP client.

| Argument | Existing HTTP behavior left intact |
| --- | --- |
| `ptah_search_files.pattern` | Forwards a nonempty pattern to the provider with the result limit. Absolute, parent, tilde and brace text can reach it. There is no shell expansion of tilde. Absolute outside listing was reproduced. |
| `ptah_grep.glob` | Accepts a nonempty trimmed glob up to 200 characters. Navigation grep applies a filter under its own root rules (`nav/grep.ts:59`, `nav/grep-engine.ts:558,774`). Acceptance of text alone does not establish an outside listing. |
| `ptah_inspect` list `pattern` | The actual list field is pattern. `nav/inspect.ts:49,83–100,191` and `glob-pattern-validation.ts:25` already guard canonical bases, symlinks, NUL, leading absolute/drive paths and parent segments including many brace cases. HTTP has no blanket rejection of tilde or absolute brace arms. |
| `ptah_inspect` grep `glob` | Delegates to navigation grep. The same HTTP filter rules apply. |

Standalone and inspect grep `pattern` values are content searches, so literal and regex text remains valid. The grep type selector is constrained separately at `nav/grep.ts:514–522`. No other path-pattern argument was identified. This narrows the review's suggested HTTP change to the native-only scope in the fix brief.

**S2 · Changed.** Previously, the full post-dispatch recheck could throw after a successful spawn. `native-tool-bridge.ts:638–672` keeps full checks before effects. Once the dispatcher succeeds, cancellation, failed host checks, a stale turn or a changed binding or policy append a completion warning to the result for effects. Original text, IDs and structured fields survive. No post-effect AJV or permits call runs. Read results can still be dropped. Dispatcher failures stay failures. B:537 `keeps the lane ID after a late %s` covers cancellation, mode change and turn replacement and verifies a single spawn and no late permits call. B:638 `surfaces tool failures and suppresses late results after cancellation` covers the read path.

## Moderate findings

| Item | Evidence and change | Test |
| --- | --- | --- |
| M1 · Changed | Default encoding rejects literal special-token text. `pi-prompt.ts:27–29,116` counts every layer and the serialized request with special-token rejection disabled. | P:109 `counts literal special tokens and skips invalid or duplicate skill metadata` |
| M2 · Changed | Invalid metadata, duplicates and stale directory realpaths could abort open. `pi-prompt.ts:46–74,121` skips invalid, duplicate and oversized entries. `native-tool-bridge.ts:39–63` keeps the first valid canonical directory per name. Each returns skipped input indices to the host. | P:109 and B:776 `skips bad skill directories and duplicates while keeping the first enabled skill` |
| M3 and part 2.4 · Changed | The old generic denial obscured recoverable failures. `native-tool-bridge.ts:237–261,406–407,544–554,574–581` distinguishes plan, read-only, missing capability, phase, target ownership/policy, memory scope and bad directories. Worker paths in other open roots and external worktrees remain refused with explicit guidance. Forged authority and stale bindings retain a generic refusal. | B:760 `explains plan, ownership, capability and invalid path refusals`, B:652 `refuses cross-root file reads and global memory before service entry`, B:98 `explains argument and tool selection errors without exposing values` and B:123 `keeps authority refusals generic` |
| M4 · Changed | One translation failure could abort catalog construction. `pi-tools.ts:145–201` checks nested branches, rejects unsupported references and unrepresentable declarations per tool, logs the name, returns skipped names and installs decoders only for accepted entries. | T:64 `skips an unmappable branch and keeps abbreviations and field constraints` and T:106 `round trips nested nondeclarable names and avoids a literal alias collision` |
| M5 · Changed | Dispatcher errors could include upstream exception text. `native-tool-bridge.ts:337–357` returns fixed failure guidance or a protocol code, retaining the unavailable classification. `pi-tools.ts:56–60` exposes approved public errors. | B:137 `keeps dispatcher secrets out of tool and protocol errors` |
| M6 · Changed guidance | Status was exposed while control and ack had no executor. Retry, cancel and acknowledgement remain unavailable. `pi-prompt.ts:6` and both message descriptions at `effective-tool-list.ts:311–323` say so. | T:45 `shows only supported spawn choices and explains message limits` |
| M7 · Changed | The fixed reserve alone did not address tokenizer variance. `pi-prompt.ts:32–40,99–129` allows 30% inflation for both profiles and gives size and recovery guidance. Required rules are preserved, optional memory can be omitted. | P:130 `reserves tokenizer headroom and suggests a fix for oversized rules`, P:157 `preserves binding context and reports an actual capacity shortfall`, P:47 `counts both complete first POST bodies for %s` |

## Local Minor findings

- **Abbreviations and field guidance · Changed.** The previous first-period split could truncate e.g. and i.e., and compact translation removed all field descriptions. `pi-tools.ts:88–95,181–185` protects both abbreviations and keeps descriptions up to 120 characters plus longer ones containing must, required, only or cannot. T:64 covers both and P:47 measures the cost.
- **Repeated composition · Changed.** `native-tool-bridge.ts:502–542` caches definitions per bridge, keyed by mode, phase, disallowed tools, enabled skill names, IDE capabilities and disabled namespaces. `:403–441` still checks the immutable binding and live admission. B:665 `invalidates cached definitions when live phase, skills or namespaces change`.
- **Dead session paths · Changed.** The child-session guard precluded the later session branches. `mcp-caller-policy.ts:260–279`, `native-tool-bridge.ts:591–600` and `pi-tools.ts:280–304` remove unreachable classifications and previews. Child writes remain disabled under decision 28. B:320 `excludes child session writes in yolo while retaining lane instructions`.
- **Relative workspaceRoot · Changed.** Dot previously resolved to the root in the bridge but could be reinterpreted relative to the process. `native-tool-bridge.ts:239–242` requires omission or the exact canonical absolute root. B:760 covers dot.
- **Linked SKILL.md · Changed.** Direct no-follow open refused even a local link. `native-tool-bridge.ts:67–105` resolves the target beneath the pinned enabled directory, checks containment and the opened descriptor, and retains size, regular-file, consistency and UTF-8 checks. Outside links remain refused. B:786 `reads only a complete regular skill file under an enabled directory`.

## First request measurements

P:25–108 captures complete JSON bodies from the installed SDK with a scripted fetch, ten active tools, the short user message “Inspect the workspace” and no project context. Counts use gpt-tokenizer locally. The usable estimate is `floor(min(profileLimit, loadedWindow - outputReserve - 512) / 1.3)`. These counts are estimates for that fixture, with no provider billing or tokenizer guarantee.

| Profile | OpenAI completions before → now | Anthropic messages before → now | Estimate limit in fixture | Profile limit |
| --- | ---: | ---: | ---: | ---: |
| Small | 1,196 → 1,541 | 1,252 → 1,597 | 1,923 | 2,500 |
| Full | 1,695 → 1,705 | 1,751 → 1,761 | 6,301 | 8,192 |

## Batch 2D integration

Keep the live port, session, generation, canonical root, mode, explicit capability, tool profile, phase restrictions, enabled skills, current turn, cancellation and target ownership in Electron main. `NativeToolSession.permits(name, args)` must check live host policy and ownership before dispatch. Return undefined from current on close. The existing manager and Gate contracts suffice. No additional coordinator port is required.

```ts
CodeExecutionMCP.createNativeToolBridge(current: () => NativeToolSession | undefined): NativeToolBridge
bridge.list(): Promise<MCPToolDefinition[]>
bridge.validate(turnId: string, name: string, args: unknown): void
bridge.previewLane(turnId: string, name: string, args: Record<string, unknown>, manager: Pick<AgentProcessManager, 'previewPiLane'>): Promise<PiInstruction>
bridge.call(turnId: string, name: string, args: Record<string, unknown>, signal: AbortSignal, check: () => void, card?: PiInstruction, lease?: PiLaneCall['lease']): Promise<Record<string, unknown>>
nativeToolDefinition(tool: MCPToolDefinition): MCPToolDefinition
validateNativeArguments(input: unknown): asserts input is Record<string, unknown>
nativeToolKind(name: string): 'read' | 'file' | 'ordinary' | 'lane' | undefined
createNativeSkillSource(enabled: readonly { name: string, directory: string }[]): NativeSkillSource
buildPiCatalog(tools: readonly MCPToolDefinition[], profile: 'small' | 'full'): {
  entries: Array<{ name: string, description: string, parameters: Record<string, unknown>, deferred: boolean }>
  profile: 'small' | 'full'
  skipped: string[]
  decode(name: string, input: unknown): Record<string, unknown>
}
createPiToolResolver(options: ResolverOptions): (name: string) => PiHostOperation<unknown> | undefined
piToolRefusalReason(error: unknown): string
buildPiPrompt(input: PiPromptInput): { instructions: string, tokens: number, skippedSkills: number[], omittedMemory: boolean }
```

- Use `buildPiCatalog(await bridge.list(), promptProfile)`. Send the worker only entries with name, description, parameters and deferred. Keep skipped names and the decoder in main. Use `PI_SMALL_EDIT_SCHEMA` for small edit. Use the same prompt profile for catalog, worker and serializer, independently of toolProfile.
- Pass `{ catalog, bridge, turnId, workspaceRoots, toolProfile, nativeOptions?, agentProcessManager }` to the resolver. The manager must implement async previewPiLane. Gate supplies the live check, signal and lease to execute. Keep all successful content blocks and structured results on the host, including late completion warnings. Use piToolRefusalReason for failed calls.
- `NativeSkillSource` exposes names, optional readonly skipped indices and `read(name, signal): Promise<string>`. Filter metadata by the source's zero-based skipped indices before building the prompt. Report prompt skippedSkills relative to that filtered input. Supply actual model, provider, cwd, skills, optional workspace/memory/role, loadedWindow, outputReserve and a complete `serializeFirstRequest(instructions)` callback. The host can surface omissions without exposing directories or raw errors.

## Focused verification

Commands ran sequentially in the worktree. Repeated invocations are grouped by command.

The initial bridge-only run exited 1 at compile time with TS2554 on the lease argument and TS2339 on missing skipped metadata. The rerun passed all 21 tests then present. Before the 2C follow-up fix, the same command exited 1 with three failing assertions and 21 passed. Both external folders were rejected and the field-specific message was missing. The final combined run includes the expanded bridge suite.

```sh
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts
```

Both formatting passes exited 0. Only the nine listed TypeScript files were targeted.

```sh
npx prettier --write libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts apps/ptah-electron/src/di/pi/pi-tools.ts apps/ptah-electron/src/di/pi/pi-tools.spec.ts apps/ptah-electron/src/di/pi/pi-prompt.ts apps/ptah-electron/src/di/pi/pi-prompt.spec.ts
```

The first two combined backend runs passed with 631 tests and four skipped. The first follow-up run exited 1 with 632 passed, one failed and four skipped. The new resume assertion omitted the dispatcher’s second argument, an undefined force flag. After correcting the assertion the final run exited 0 with 6 suites, 633 tests and 4 snapshots passed and 4 tests skipped. Node emitted a module-type warning loading the Jest config.

```sh
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-server.handler.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-mcp-server.service.spec.ts
```

All four focused Electron runs exited 0 with 2 suites and 12 tests passed each. Final token counts are above.

```sh
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-tools.spec.ts apps/ptah-electron/src/di/pi/pi-prompt.spec.ts
```

Both runs exited 0 with 0 errors and 75 warnings in protocol-dispatcher.ts. The warnings cover unused declarations, file length and an unused assignment. Unrelated cleanup was left out.

```sh
npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts apps/ptah-electron/src/di/pi/pi-tools.ts apps/ptah-electron/src/di/pi/pi-tools.spec.ts apps/ptah-electron/src/di/pi/pi-prompt.ts apps/ptah-electron/src/di/pi/pi-prompt.spec.ts
```

All four runs exited 0 with no diagnostics.

```sh
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
```

Both follow-up formatting runs and both follow-up ESLint runs exited 0. The last formatting pass left both files unchanged and ESLint emitted no warnings on these files.

```sh
npx prettier --write libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts
npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts
```

The separate Ptah diagnostics tool timed out twice at 45 seconds and returned unchecked files. The dependents graph was incomplete. Neither is counted as a pass.

## Remaining verification limits

No live provider request, real CLI launch, delayed process lifecycle, Electron IPC or end-to-end cancellation test ran. The fixture checks the host bridge result. Whether an already cancelled worker will display it depends on the runtime. Host permits implementation, live session wiring, UI approval behavior and actual first-request serialization in the integrated worker remain with their owning batches. The enforce test substitutes manager effects and ranking inputs. The filesystem test covers static links on Linux, without concurrent link replacement or cross-platform coverage. The unrestricted HTTP search behavior remains as requested. The two HTTP suites and dispatcher comparisons provide regression evidence within their coverage. No workspace-wide check or separate Electron project type check ran.
