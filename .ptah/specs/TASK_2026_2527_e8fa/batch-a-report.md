# TASK_2026_2527_e8fa — Batch A

Implemented Gemini Decision in shared types, lane routing and RPC persistence. No frontend or Electron fixture changes.

## Shared contract for settings

- Both `DecisionModelSelectionInputDto` and `DecisionModelSelectionDto` accept `{ kind: 'gemini-decision', model: 'gemini-decision-2' }`. The shared export `GEMINI_DECISION_MODEL` supplies the literal. Send the selection alone as `decisionModel` to `agent:setConfig`. The strict host schema rejects alternate models, URLs and embedded credentials. Storage uses the existing decision-model setting.
- `DECISION_MODEL_CATALOG_SOURCES` and `DecisionModelCatalogSource` include `gemini-decision`. For that source, `agent:listDecisionModels` returns `{ models: ['gemini-decision-2'], filter: 'applied', undetermined: 0 }` without network access.
- `agent:getConfig.decisionModel` uses `DecisionModelStatusDto` with remote locality, `reportsConfidence: true` and no `apiKeyStored`. The optional routing status targets `provider` with null backoff. The host uses probe mode `none`.

| Stored Gemini credential | state | routingStatus.kind |
| --- | --- | --- |
| Present | ready | configured |
| Missing or blank | no-credential | unavailable |
| Storage read failed | unreachable | unknown |

Use the existing `gemini-api` connection editor. Refresh status after the write completes. The host reads the native slot via `nativeApiKeySlotFor` on each resolution. Configuration does not establish that Google accepts the key.

## Transport and fallback

Both the decision caller and failure classifier use the same adapter. Only a pinned POST to `https://generativelanguage.googleapis.com/v1beta/decisions` gets the `x-goog-api-key` header. Redirects are rejected. The serializer uses JSON text for input and retains phase IDs and choice labels. Request sizing includes the escaped input. The adapter enforces the Part 1 limits of 2–255 options and 1–1,000 questions. Existing lower routing limits still apply.

Missing confidence stays absent. Provided distributions must cover the offered labels, sum to one and agree with the selected maximum and any confidence within rounding tolerance. Usage maps the documented total input and output counters. Feedback, unexpected answer sets and malformed responses fail closed. No retry or Ollama probe follows a safety block or Gemini HTTP error. No scoring changes or live Google requests were made. Wire behavior was tested with mocks against the supplied research.

## Files changed

- `libs/backend/lane-routing/src/lib/decision-model/decision-caller.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-model.catalog.spec.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-model.catalog.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-model.config.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-model.keys.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-model.target.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-model.types.ts`
- `libs/backend/lane-routing/src/lib/decision-model/gemini-decision.spec.ts`
- `libs/backend/lane-routing/src/lib/decision-model/gemini-decision.ts`
- `libs/backend/lane-routing/src/lib/decision-model/skill-ranking-caller.service.ts`
- `libs/backend/lane-routing/src/lib/decision-model/system-one.client.ts`
- `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts`
- `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts`
- `libs/backend/lane-routing/src/lib/pipeline/model-refine.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts`
- `libs/backend/lane-routing/src/lib/routing-constants.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.decision-endpoint.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/decision-model-writer.ts`
- `libs/shared/src/lib/types/rpc/rpc-agents.types.ts`
- `libs/shared/src/lib/types/rpc/rpc-decision-model-catalog.types.ts`

## Focused checks

- Lane-routing Jest passed 483 tests in 13 suites covering Gemini, catalog, decision caller, config and endpoint config, types, target, keys, System One client, skill ranking, model refine, model call and failure classification.
- RPC Jest passed 99 tests in 3 suites covering decision endpoints, decision models and catalog. Node emitted a Jest config module-loading warning. The suites ran successfully.
- All 582 tests used project Jest configs with `--runInBand --coverage=false --runTestsByPath`.
- Ptah combined diagnostics exceeded the tool's 1 GB memory limit. Sequential `npx tsc --noEmit --project` checks passed for shared, lane-routing and rpc-handlers library configs and the lane-routing spec config.
- ESLint on all 20 changed TypeScript files passed with one max-lines warning in decision-model.config.ts. The Nx boundary rule skipped because no project graph was cached.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` passed with zero unsuppressed sites across 5,269 files.
