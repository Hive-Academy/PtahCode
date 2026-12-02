Verdict: changes-needed

Reviewed all 22 files in `git diff origin/main...HEAD` at `d5b6c20400`, with the status, decisions D1–D14, and fourth review as context.

## Findings

1. **Serious — Child permission requests lose their live-parent route.** `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:1276`, `:3541`, `:3895`, `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1202`, `:1229`, `:1334`.
   1. Start an unattended child from a live parent tab, or start its successor. The changed policy builder omits the parent routing ID on both paths.
   2. The child calls `AskUserQuestion` or `ExitPlanMode`. The permission handler cannot resolve the parent without that ID.
   3. The question is denied immediately and plan exit is allowed without showing the parent the approval card. The changed policy assertion at `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts:1754` accepts the omission.
   
   **Suggested fix.** Restore the parent routing ID and branch-qualified child label from the base branch on both paths. Restore the assertion for the registered policy.

2. **Serious — Corrected turns can remain pending permanently after delivery finishes.** `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2710`, `:2750`, `:2786`, `:2798`.
   1. A StopFailure begins delivery. Its `finally` callback captures the original map entry.
   2. The max-turns result arrives before delivery resolves. The same-status branch spreads the entry into a replacement, copying `deliveryPending: true`. The result-first branch that subsequently sees a hook also copies the flag.
   3. Delivery resolves and clears the flag on the detached object. Every later prune sees the replacement as pending and skips it. Each turn taking this interleaving can leave another permanent entry in a long-lived child, even when all notifier calls finish, and settlement scans the accumulated entries.
   
   **Suggested fix.** Preserve one pending-state object per delivery across metadata replacements, or clear the current entry only when it still owns the exact promise that resolved. Also define reclamation for genuinely stalled deliveries if a hard bound is required. Extend the round-four pruning regression to release all deliveries, settle further turns, and verify the corrected old entry is reclaimed.

3. **Moderate — The result-first dedupe test bypasses the SDK path that allocates the late hook’s ID.** `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts:2267`, `libs/backend/agent-sdk/src/lib/message-transform/result-message.transformer.ts:56`, `libs/backend/agent-sdk/src/lib/helpers/session-turn-state.registry.ts:406`, `:512`, `libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts:108`, `libs/backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.ts:96`.
   1. The spec injects the same revision into both bus events, so it establishes what the spawner does given a matching ID.
   2. If a result reaches the real transformer before its same-turn hook callback, it emits a failure with the current ID and then closes the turn. On the same session key the late hook calls `openTurn` and receives a fresh ID.
   3. Those events miss the spawner’s dedupe branch and can emit a second completion. A late Stop can record a completed turn after the max-turns failure. This result-first ordering follows from the code if the SDK permits the late callback. SDK ordering was not verified in a live run.
   
   **Suggested fix.** Exercise the actual result transformer and hook handlers with a shared registry. If the SDK guarantees hook-before-result, document that guarantee and scope the spawner spec to pre-correlated events. If the ordering is supported, allocate correlation at a query/turn boundary that can distinguish the late hook from the next turn’s hook.

4. **Moderate — A live parent can still receive the old cause after the authoritative result is known.** `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2748`, `:2945`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:1130`, `:1164`.
   1. A StopFailure starts notifier work with `provider-error`. The notifier awaits deliverable checks and parent resolution.
   2. The max-turns result arrives during those awaits. The spawner records the authoritative cause in memory and schedules no new notification, consistent with D7’s same-status rule.
   3. The live parent receives the original `Cause: provider-error.` text even if the result arrived before the actual send. `recordDelivery` corrects the envelope only after that send, so the registry and parent transcript disagree. The held-delivery regression exercises the registry envelope and does not inspect a live send.
   
   **Suggested fix.** Resolve the latest cause before rendering the live message, or finalize the cause before sending the single same-status completion. Cover a gated notifier send and assert the actual text passed to the parent adapter.

## Review-codex-4 closure

- **Finding 1 is closed for the reported in-flight eviction scenario.** The age-based prune at `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2798` preserves turn 1 while its delivery is unresolved. The gated test at `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts:2472` checks turn 1 before turns 2 and 3 can write `lastCompletion`. Finding 2 above covers the separate reclamation defect after delivery resolves.
- **Finding 2 is closed for the reported held-delivery scenario.** `recordDelivery` calls `correctEnvelopeCause` for a same-status hook delivery after result refinement. The regression at `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts:2545` checks the structured cause, the rendered envelope, and the nested parent signal. Finding 4 above covers a live send.

The shared union and SDK Zod enum have the same members, including `max-turns`.

## What I did not check

- This was a static review. I ran no Jest or TypeScript checks and did not verify the added regressions against the pre-fix version.
- I did not run a live SDK session, Electron or VS Code host, or exercise actual parent message transport. I did not verify SDK hook/result ordering or measure memory growth at runtime.
