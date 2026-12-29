# Re-review of fixes 1–3

Verdict: REVISE

Review family: codex; implementer family: claude

## Findings

1. **Minor — stale background entries can still delay a search.** `libs/backend/memory-curator/src/lib/embedder/inference-queue.ts:48-67`

   **Trigger.** While a unit runs, queue background A and four searches. Cancel A before the first search starts. Worker cancellation only flips a flag (`embedder-worker.ts:369-383`). Each search increments `burst` because A still occupies the array. During the fourth search, enqueue live background B and another search.

   **Effect.** With `burst === 4`, dispatch rejects A, loops with the same burst and runs B before the search. The search waits one batch even though no live background work waited through the four dispatches. Expiry produces the same result. A live background unit still gets service after at most four overtakes once it reaches the head.

   **Smallest fix.** Before choosing a lane, reject and remove cancelled or expired background heads. Reset `burst` if that empties the lane. Add the above order to `inference-queue.spec.ts` and assert the last search precedes B. Lines 7–62 cover fairness and empty runs, but the stale requests there are interactive.

## Other checks

- No missed update found on paced reclaim. Retry emits its own preparation event. A peer sequence change refreshes counts before the next stage publishes the snapshot, clearing any previous waiting or failure reason (`reembed-coordinator.ts:167-184,236-239,531-546,667-669`). The specs check peer progress through retry and both index kinds without repeated preparation (`reembed-coordinator.spec.ts:936-954,988-1001`).
- The worker imports a dependency-free sibling module. The Electron worker configuration includes that directory and bundles local imports (`apps/ptah-electron/tsconfig.embedder-worker.json:3-7`, `apps/ptah-electron/project.json:158-166`). The budget and worker specs check saturation, invalid inputs and clamping above the shared cap. Bundle safety was checked statically.
- Focused Jest run passed all 73 tests in the four reviewed suites.
