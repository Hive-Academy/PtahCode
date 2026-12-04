## Changes

- `onboarding.routes.ts`, `onboarding-routes.ts` and their specs route the legacy `/onboarding/analyze/agents` URL to `/onboarding/team-builder`. The redirect drops the obsolete run query and fragment. The restored-route test in `surface-router.service.spec.ts` verifies that a stale tab ID cannot block the redirect. The generation page and skills-review routes still validate their saved run identities.
- `setup-run-entry.service.ts`, `setup-run-entry.ts` and `setup-generation-open.handler.ts` send legacy agent setup requests to the AI team builder when there is no existing non-terminal run. The handler opens the team builder directly on hosts without the entry provider. Their specs and the Electron renderer's `setup-run-entry-wiring.spec.ts` exercise the fallback and saved-run navigation.
- `onboarding-home.component.ts` shows the scan status on Analyze and retains the single AI team builder tile. Its spec verifies the three destinations and the scan-only status with a configured agent workspace.
- `setup-status.store.ts` and `readiness-ring.component.ts` leave scan and skills as the two Chat readiness checks. Their specs, the Chat empty-state and workspace-vitals specs, and the canvas fixture exercise the two-check model.
- `analyze-done.page.ts` offers Build a team on the Setup summary. `agent-generation-run.page.ts` offers the same destination to a saved record that reached the former preview step before generation began. Adjacent specs exercise both actions.
- `setup-run-steps.ts` and its spec describe the existing saved-run targets. Running, failed, interrupted and needs-input agent-generation records use `analyze/generate`. Completed records use the summary and cancelled records return to skills. `setup-runs-list.component.spec.ts` drives a live agent run row and verifies both its Setup tab and analysis IDs. The live page and Setup Run Store specs also cover stop, completion, checkpoint resume and replay.
- `generation-step.store.ts`, `generation-workflow.store.ts`, `wizard-rpc.service.ts`, the Setup Wizard barrel and `error-handling.ts` drop the unused selection and preview entry points. The workflow and Setup Run Store specs exercise shared initial-start behavior through guidance and retain agent-run retry and observation coverage. The bound generation RPC wrapper continues to support the saved-run resume request.

## Decisions

- **Team builder is a Setup path.** The options were to keep scan and skills as the readiness checks or count completing a team builder run as a third check. Both Chat empty-state and workspace vitals already derive readiness from project scan and the skill catalog. Team builder is a separate workspace workflow and can be used independently even after both checks pass. Retained the two-check model. Reversible through a future readiness change.
- **Route by the existing run record.** The options were to redirect every agent request or first use its non-terminal record. The user reserved re-entry for existing runs, and the entry provider can resolve the active workspace's saved target. The team builder is the fallback for a new request. Legacy selection URLs open the builder with a clean URL because they no longer represent a generation page.
- **Preserve the scan-to-guidance flow.** Review skills already advances to Project guidance and has no generation action. The Setup summary offers the builder as a separate action, and the saved preview state's builder link replaces its obsolete instructions for starting generation. The existing Home tile covers the Home entry. These link placements are reversible.
- **Keep the workspace status request.** Setup Home uses its resolution and `WORKSPACE_NOT_OPEN` result for loading and folder gating. Removed the agent-derived readiness signal and copy while keeping those host behaviors. An independent workspace availability signal could replace that request later.

## Removals

- `SetupStatusStore.agentsReady`, the Home agent-count chip and the generic readiness ring's old `agents` check ID exposed agent configuration as a readiness check. Removed their supporting mocks, chip collection and old readiness examples.
- `SetupStatusStore.launchGeneration` was the retired Chat-side launcher. Caller searches found only its specs and mocks. Replaced the declined-start and hidden-link expectations with team-builder routing specs.
- `retiredAgentRedirect` sent the old selection address to skills with its previous tab ID. The route now redirects directly to the team builder.
- `GenerationStepStore.bindAgents` supplied the removed selection page's binding. `GenerationWorkflowStore.startAgents` submitted its fresh agent selection. `WizardRpcService.previewGeneration` and `submitAgentSelection` were frontend preview and selection RPC wrappers. The old selection example in `error-handling.ts` referenced the removed wrapper.
- Removed `generation-preview.store.ts` for management of the former selection preview and `agent-preview-dialog.component.ts` for displaying it. Removed both adjacent specs and their barrel exports.
- Removed the preview-only modules below and their adjacent specs. Production caller searches across the renderer and frontend libraries found no use outside the removed preview.

  | File | Former purpose |
  | --- | --- |
  | `bulk-decision-bar.component.ts` | Apply a single keep or replace choice across preview rows |
  | `diff-disclosure.component.ts` | Expand the differences for a previewed file |
  | `file-decision-row.component.ts` | Show one file and its decision controls |
  | `keep-replace-control.component.ts` | Choose whether to retain or replace a file |
  | `model-origin-note.component.ts` | Explain the source of the generation model |
  | `preview-decisions.state.ts` | Track preview rows and their choices |
  | `target-root-choice.component.ts` | Choose the folder to preview and write |

## Checks run

The final focused Jest runs passed 696 tests in 21 suites. The worktree has no local `node_modules` directory. The Jest invocations point the inherited `marked` mapper to the installed UMD file in the parent checkout and preserve project-specific mappers.

**Electron renderer** passed 2 suites and 111 tests.

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx jest --config apps/ptah-extension-webview/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-extension-webview/src/app/setup-run-entry-wiring.spec.ts apps/ptah-extension-webview/src/app/webview-routing.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'
```

**Core** passed 2 suites and 130 tests.

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/routing/onboarding-routes.spec.ts libs/frontend/core/src/lib/routing/surface-router.service.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'
```

**Chat UI** passed 2 suites and 28 tests.

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/setup-plugins/setup-status.store.spec.ts libs/frontend/chat-ui/src/lib/molecules/vitals/readiness-ring.component.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js","^@ptah-extension/git-ui/diff-renderer$":"<rootDir>/src/__mocks__/ptah-git-ui-diff-renderer.ts"}'
```

**Chat** passed 2 suites and 28 tests.

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/molecules/setup-plugins/chat-empty-state.component.spec.ts libs/frontend/chat/src/lib/services/vitals/workspace-vitals.store.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'
```

**Canvas** passed 1 suite and 16 tests.

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-empty-board.component.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'
```

**Onboarding** passed 6 suites and 93 tests.

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/onboarding.routes.spec.ts libs/frontend/onboarding/src/lib/home/onboarding-home.component.spec.ts libs/frontend/onboarding/src/lib/home/setup-runs-list.component.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-done.page.spec.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts libs/frontend/onboarding/src/lib/analyze/generation-step.store.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'
```

**Setup Wizard** passed 6 suites and 290 tests.

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-generation-open.handler.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run-steps.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/frontend/setup-wizard/src/lib/services/generation-workflow.store.spec.ts libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js","^ngx-markdown$":"<rootDir>/src/__mocks__/ngx-markdown.ts"}'
```

The first onboarding invocation stopped at module resolution with 5 suites unable to load and zero tests run. After the mapper override, all 5 suites and 71 tests passed. The first Setup Wizard run exposed two stale spec assertions after removing the launcher. The final run passed all 290 tests.

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/onboarding.routes.spec.ts libs/frontend/onboarding/src/lib/home/onboarding-home.component.spec.ts libs/frontend/onboarding/src/lib/home/setup-runs-list.component.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-done.page.spec.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/onboarding.routes.spec.ts libs/frontend/onboarding/src/lib/home/onboarding-home.component.spec.ts libs/frontend/onboarding/src/lib/home/setup-runs-list.component.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-done.page.spec.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'
```


The final onboarding invocation reused the command above and passed all 93 tests after two fixture type corrections. The Setup Wizard invocation is identical to its first run, which passed 288 tests and failed two assertions.

**TypeScript.** Two `ptah_get_diagnostics` calls scoped to the 35 changed TypeScript files reported all 35 unchecked after a 45-second wait. Native per-project checks returned exit code 2. The remaining diagnostics point to files outside the change. Examples include the ES2016 spec target rejecting BigInt literals in shared code and fixture-type errors in Core and Chat.

| Project | Final diagnostics |
| --- | ---: |
| Electron renderer | 21 |
| Onboarding | 14 |
| Setup Wizard | 10 |
| Core | 117 |
| Chat UI | 20 |
| Chat | 399 |
| Canvas | 15 |

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx tsc --noEmit --project apps/ptah-extension-webview/tsconfig.spec.json
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.spec.json
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx tsc --noEmit --project libs/frontend/setup-wizard/tsconfig.spec.json
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.spec.json
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json
set -o pipefail
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json 2>&1 | awk '/error TS[0-9]+:/ { count++; if ($0 ~ /chat-empty-state\.component\.spec\.ts|workspace-vitals\.store\.spec\.ts/) print } END { print "Total TypeScript diagnostics:", count }'
```

The first onboarding type check reported 18 diagnostics, including four in its two changed specs. Widening the existing workspace signal fixture and typing the new navigation button query resolved those four diagnostics. The Chat check was repeated with a counted output stream because the first output was truncated.

**ESLint.** Exit 0 over 35 files with 0 errors and 49 warnings, down from 50 on the first run. The module-boundary rule skipped because there was no cached project graph.

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx eslint apps/ptah-extension-webview/src/app/setup-run-entry-wiring.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-empty-board.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/setup-plugins/setup-status.store.ts libs/frontend/chat-ui/src/lib/molecules/setup-plugins/setup-status.store.spec.ts libs/frontend/chat-ui/src/lib/molecules/vitals/readiness-ring.component.ts libs/frontend/chat-ui/src/lib/molecules/vitals/readiness-ring.component.spec.ts libs/frontend/chat/src/lib/components/molecules/setup-plugins/chat-empty-state.component.spec.ts libs/frontend/chat/src/lib/services/vitals/workspace-vitals.store.spec.ts libs/frontend/core/src/lib/routing/onboarding-routes.ts libs/frontend/core/src/lib/routing/onboarding-routes.spec.ts libs/frontend/core/src/lib/routing/setup-run-entry.ts libs/frontend/core/src/lib/routing/surface-router.service.spec.ts libs/frontend/onboarding/src/lib/onboarding.routes.ts libs/frontend/onboarding/src/lib/onboarding.routes.spec.ts libs/frontend/onboarding/src/lib/home/onboarding-home.component.ts libs/frontend/onboarding/src/lib/home/onboarding-home.component.spec.ts libs/frontend/onboarding/src/lib/home/setup-runs-list.component.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-done.page.ts libs/frontend/onboarding/src/lib/analyze/analyze-done.page.spec.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts libs/frontend/onboarding/src/lib/analyze/generation-step.store.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-generation-open.handler.ts libs/frontend/setup-wizard/src/lib/services/setup-generation-open.handler.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run-steps.ts libs/frontend/setup-wizard/src/lib/services/setup-run-steps.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/frontend/setup-wizard/src/lib/services/generation-workflow.store.ts libs/frontend/setup-wizard/src/lib/services/generation-workflow.store.spec.ts libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.ts libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.spec.ts libs/frontend/setup-wizard/src/lib/utils/error-handling.ts libs/frontend/setup-wizard/src/index.ts
```

**Prettier.** Exit 1 with 34 files passing and one warning in the Canvas spec. Its one-line fixture change was kept local because formatting the existing file would rewrite hundreds of unrelated lines.

```sh
PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH npx prettier --check apps/ptah-extension-webview/src/app/setup-run-entry-wiring.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-empty-board.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/setup-plugins/setup-status.store.ts libs/frontend/chat-ui/src/lib/molecules/setup-plugins/setup-status.store.spec.ts libs/frontend/chat-ui/src/lib/molecules/vitals/readiness-ring.component.ts libs/frontend/chat-ui/src/lib/molecules/vitals/readiness-ring.component.spec.ts libs/frontend/chat/src/lib/components/molecules/setup-plugins/chat-empty-state.component.spec.ts libs/frontend/chat/src/lib/services/vitals/workspace-vitals.store.spec.ts libs/frontend/core/src/lib/routing/onboarding-routes.ts libs/frontend/core/src/lib/routing/onboarding-routes.spec.ts libs/frontend/core/src/lib/routing/setup-run-entry.ts libs/frontend/core/src/lib/routing/surface-router.service.spec.ts libs/frontend/onboarding/src/lib/onboarding.routes.ts libs/frontend/onboarding/src/lib/onboarding.routes.spec.ts libs/frontend/onboarding/src/lib/home/onboarding-home.component.ts libs/frontend/onboarding/src/lib/home/onboarding-home.component.spec.ts libs/frontend/onboarding/src/lib/home/setup-runs-list.component.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-done.page.ts libs/frontend/onboarding/src/lib/analyze/analyze-done.page.spec.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts libs/frontend/onboarding/src/lib/analyze/generation-step.store.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-generation-open.handler.ts libs/frontend/setup-wizard/src/lib/services/setup-generation-open.handler.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run-steps.ts libs/frontend/setup-wizard/src/lib/services/setup-run-steps.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/frontend/setup-wizard/src/lib/services/generation-workflow.store.ts libs/frontend/setup-wizard/src/lib/services/generation-workflow.store.spec.ts libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.ts libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.spec.ts libs/frontend/setup-wizard/src/lib/utils/error-handling.ts libs/frontend/setup-wizard/src/index.ts
```

## Not done

- Live Electron screenshot verification. The browser tool had no active app session, and the allowed commands did not include serving or building the renderer. Angular fixture tests rendered the Home tiles and scan chip, the summary action, the saved preview fallback, and the saved-run rows. The existing Home tile and summary controls served as markup references.

## Additional reads

- Workspace instructions and skill sources were `CLAUDE.md`, the Angular frontend patterns skill, and the UI/UX designer skill description for scope matching. The CLI has no skill invocation tool, so the Angular skill instructions were read from the worktree. The prior task's `impl-report-batch14.md` documents the hidden entry and D7 re-entry behavior.
- Routing and workflow reads named by the caller search or adjacent specs included `surface-router.service.ts`, `surface-routes.ts`, `setup-run-entry.ts`, `setup-run-entry.service.ts`, `setup-generation-open.handler.ts`, `setup-run.store.ts`, `setup-run-attempt.ts`, `generation-step.store.ts`, `generation-workflow.store.ts`, `wizard-rpc.service.ts`, `generation-preview.store.ts`, the Setup Wizard barrel and `error-handling.ts`.
- UI reads included `AnalyzeSkillsPage.continueToGuidance`, `AnalyzeDonePage`, `AgentGenerationRunPage`, `TeamBuilderStartPage`, `ReadinessRingComponent` and `WorkspaceVitalsStore.readiness`. Their adjacent specs, the Chat empty-state and canvas readiness specs, the renderer wiring and restore specs, and the Jest and TypeScript configs were read to verify the callers and focused commands.
- Native `rg` verified Home icon bindings and the remaining production generation references after `ptah_grep` returned zero hits for those scoped filters.
