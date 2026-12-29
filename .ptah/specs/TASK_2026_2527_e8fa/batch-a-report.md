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

## Fix round

Reviewed `.ptah/tmp/review-gemini.md` for commit `76aa27efc0`. This section supersedes the earlier response handling notes. No changes to the selection or catalog contract.

- **S1** — Accept additional answer fields and normalize only offered choices. Partial, malformed or inconsistent probability or confidence evidence is discarded together. A valid choice survives, with no invented confidence. Blocked responses, missing questions and unoffered labels still fail closed.
- **M1** — Compare Gemini credential fingerprints in memory during status and target reads. Rotation, removal and successful calls clear the previous failure detail. The independent classifier now clears it on success too.
- **M2** — Cancel non-success bodies before parsing. Use the existing bounded reader with a 1 MiB cap on success and the call's abort signal.
- **M3** — HTTP 429 yields a typed `rate-limit` failure and the existing routing fallback `model-busy`. HTTP 5xx stays `provider-error`. Invalid local questions return `bad-output` with fixed detail before fetch. No retries were added.
- **M4** — Treat control characters anywhere in the stored Gemini credential as missing before trimming. The adapter also checks the header value before transmission.
- **Minor** — Restored the custom record documentation and compact status formatting. Kept classifier changes local to Gemini and included fixed failure detail in its warning. Paired the fixed model label with a native output and associated help text. Corrected the row spec's Jest mock typing.

### Fix round checks

- 356 lane-routing tests in 9 suites and 41 settings-row tests passed. Coverage includes response extensions, inconsistent evidence, HTTP status and streaming limits, key changes, controls, classifier diagnostics, live quota fallback and the accessible label. An initial run named a nonexistent standalone bounded reader spec. The corrected run includes the catalog suite and direct Gemini stream tests.
- Lane-routing library and spec TypeScript checks passed. The chat spec TypeScript project still reports 388 errors elsewhere, including drag-event fixtures and BigInt target errors. No errors remained in the decision-model row files.
- ESLint passed for all 11 changed source and test files with the existing max-lines warning in decision-model.config.ts. The degradation audit found zero unsuppressed sites in 5,269 files.
- Mock HTTP only. The label relationship was checked in the Angular DOM test. No Electron builds, screenshot scenarios or e2e runs were performed in this lane.

### Fix round files

- `libs/backend/lane-routing/src/lib/decision-model/decision-model.config.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-model.keys.ts`
- `libs/backend/lane-routing/src/lib/decision-model/gemini-decision.spec.ts`
- `libs/backend/lane-routing/src/lib/decision-model/gemini-decision.ts`
- `libs/backend/lane-routing/src/lib/decision-model/system-one.client.ts`
- `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts`
- `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts`
- `libs/backend/lane-routing/src/lib/pipeline/model-call.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/model-call.ts`
- `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.html`
- `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.spec.ts`
