# Completion signal tests

Each spec ran once. All 404 existing tests and the new empty-queue guard passed. The other 12 new tests failed as expected.

| Spec | Test | Result |
| --- | --- | --- |
| session-spawner.service.spec.ts | signals only the last turn when queued input drains | FAIL — the first turn signals with input queued. |
| session-spawner.service.spec.ts | signals both revisions when the queue stays empty | PASS — each revision signals once. |
| session-spawner.service.spec.ts | settles a queued turn after 30 seconds without another turn end | FAIL — a signal already exists at 29,999 ms. |
| session-spawner.service.spec.ts | cancels the deferred settle when the child stops | FAIL — the turn signals before stop can cancel it. |
| session-spawner.service.spec.ts | stops only live child lanes across both ids even if one stop rejects | FAIL — the child ends but neither lane receives a stop. |
| session-stream-pump.service.spec.ts | counts human, peer and task input until each is yielded | FAIL — queuedInputCount is missing. |
| session-stream-pump.service.spec.ts | renders once at yield with replacement | FAIL — the pump never calls the renderer. |
| session-stream-pump.service.spec.ts | renders once at yield with throw | FAIL — the pump never calls the throwing renderer. |
| session-stream-pump.service.spec.ts | renders once at yield with undefined | FAIL — the pump never calls the renderer returning undefined. |
| lane-completion-notifier.service.spec.ts | marks a signal stale when the child stops after admission | FAIL — the adapter receives no renderAtDelivery callback. |
| lane-completion-notifier.service.spec.ts | preserves admitted text with endState absent | FAIL — the missing callback yields undefined instead of the admitted text. |
| lane-completion-notifier.service.spec.ts | preserves admitted text with endState undefined | FAIL — the missing callback yields undefined instead of the admitted text. |
| parent-delivery-drainer.service.spec.ts | declines activation of a stopped child recipient with reason stopped | FAIL — the activation host receives one call. |

Focused ESLint exited successfully with two existing unused-variable warnings and a skipped project graph rule. After Jest, the notifier test gained an explicit undefined initializer for lint.
