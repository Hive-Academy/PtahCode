# P2 Kimi ACP test-fix report

## Failure triage

(a) P2 source defect. (b) Spec or fixture needs to reflect the P2 migration. (c) Unrelated failure.

| Original failure | Class | Root cause and fix | Files | Check |
| --- | --- | --- | --- | --- |
| ProviderModelsService.reapplyTiersForWarmedCatalog › replaces a tier preference the warmed catalog retired | b | P2 moved the fixture from Kimi to Z.AI. The existing policy prefers the surviving same-family `glm-5.2` over the named `glm-opus-next` candidate when `glm-5.3` retires. Assert the replacement in both the auth environment and process environment, and keep the assertions for the two surviving defaults. | `provider-models.service.spec.ts` | Auth |
| PlanLimitOwnerDiscoveryService › reads a provider-session main Kimi session as its CLI-store account | a | Discovery resolved the Kimi CLI-store owner but dropped it because the shared read planner returned no plan. Return a known `no-usage-source` snapshot under that owner. Assert the selected route, exact owner, status, and empty windows without a provider-key lookup. | `limits/plan-owner-read.ts`, `limits/plan-limit-owner-discovery.service.ts`, `limits/plan-limit-owner-discovery.service.spec.ts` | Runtime |
| LaneLimitLookupService › reads Kimi lane limits before a remembered run | b | The rewritten spec still drove the retired credential-backed Ptah CLI route, with Z.AI substituted for Kimi. Exercise the official system Kimi lane before a run. Resolve its CLI-store owner and use the same known-status planner as main chat. Assert that lookup uses neither a Ptah CLI key, a remembered run, nor a usage reader. | `limits/lane-limit-lookup.service.spec.ts`, `limits/lane-limit-lookup.service.ts`, `limits/lane-owner.resolver.ts`, `limits/lane-owner.resolver.spec.ts`, `limits/plan-owner-read.ts` | Runtime |
| AntigravityCliAdapter ACP lane › drops the Windows ConPTY noise from agy stderr and keeps every other line | c | The original run hit the 5-second test deadline. The failure did not reproduce in the focused suite. The spec, both Antigravity adapter modules and the owning Jest config have no diff from `f31b00639^` to `HEAD`. The timing trigger remains unconfirmed. | None | Antigravity |
| CliDetectionService role stamp › stamps preamble delivery and the adapter channel on every successful detection | b | The expected channel table omitted the registered Kimi slot. Mock Kimi and require it to receive the task-prompt channel and preamble stamp along with the existing peers. | `cli-detection.service.spec.ts` | Runtime |
| CliDetectionService role stamp › starts peer detection while the Codex binary probe is still pending | b | The expected peer roster omitted Kimi. Include the Kimi double in the peer-start and ordered-result assertions. | `cli-detection.service.spec.ts` | Runtime |
| CliDetectionService role stamp › serves stamped rows from the cache without re-detecting | b | The cached-result expectation omitted Kimi. Include Kimi in the fixture so the test checks its cached row and detection call count too. | `cli-detection.service.spec.ts` | Runtime |
| Batch 26 system Claude roster activation › appends claude to the tuple after the unchanged previous seven | b | The tuple expectation omitted Kimi. Assert the ordered eight non-Claude entries followed by Claude, and retain the exclusion of `ptah-cli`. | `agent-process-manager.account-binding.spec.ts` | Runtime |
| Batch 26 system Claude roster activation › detects the real Claude adapter beside the seven without starting a query | b | Kimi was a real host-dependent probe in a fixture that expects every peer to be installed. Add a Kimi adapter double and retain the all-installed and Claude no-query checks. | `agent-process-manager.account-binding.spec.ts` | Runtime |
| Batch 26 system Claude roster activation › isolates a missing Claude SDK: claude is uninstalled, the seven are untouched | b | The peer list omitted Kimi. Require every peer, including the Kimi double, to stay installed when the Claude SDK is unavailable. | `agent-process-manager.account-binding.spec.ts` | Runtime |
| Batch 26 system Claude roster activation › keeps the previous seven-adapter roster when no Claude adapter is supplied | b | The expected non-Claude roster omitted Kimi. Require all eight peers in order and retain the absent-Claude assertion. | `agent-process-manager.account-binding.spec.ts` | Runtime |
| Batch 26 typed Claude runtime policy › honours preferred order, skips unknown IDs and ptah-cli, and respects the disabled set | b | The fixture intended to disable every non-Claude CLI but left Kimi eligible. Disable all eight peers in that case and exercise disabling an explicitly preferred Kimi. | `agent-process-manager.account-binding.spec.ts` | Runtime |

Auth file paths are relative to `libs/backend/auth-providers/src/lib/`. Runtime file paths are relative to `libs/backend/cli-agent-runtime/src/lib/cli-agents/`.

## Decisions

- Model Kimi quota as a known status at the shared planning seam. A read target would require a quota reader and the official CLI exposes no verified usage source for this phase. Both surfaces can show the CLI-store owner and preserve applicable ledger evidence without starting a usage probe. The change is reversible when a verified reader is available.
- Keep Z.AI's same-family precedence in the warmed-catalog fixture. The service already applies this policy and the failure appeared after P2 changed the fixture provider. The spec change is reversible independently of runtime code.
- Leave the Antigravity deadline and assertions intact because the focused rerun passed and the relevant files were unchanged across P2.

## Exact Jest commands and results

### Runtime

```powershell
npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.account-binding.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/kimi-cli.adapter.spec.ts
```

Exit 0. 6 suites passed, 209 tests passed, 0 failed.

### Antigravity

```powershell
npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts
```

Exit 0. 1 suite passed, 51 tests passed, 0 failed.

### Auth

```powershell
npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/provider-models.service.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts
```

Exit 0. 2 suites passed, 166 tests passed, 0 failed.

The three commands ran serially. Across them, 9 suites and 426 tests passed. Verification covered the failing backend specs and directly related regressions. Full-project suites, Electron and renderer integration suites, and benchmark projects were outside these focused runs.

`git diff --check` passed. Scoped `ptah_get_diagnostics` returned no completed TypeScript result for the ten changed files after its 45-second deadline and one retry. The Jest results are the completed verification.
