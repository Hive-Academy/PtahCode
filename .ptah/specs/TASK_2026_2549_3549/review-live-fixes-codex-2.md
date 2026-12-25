# Pi live fixes re-review

**Verdict — Approve.** The revised test addresses both blocking findings. No further change is required for this patch.

## Findings

- **Approval and denial** — `apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts:349–377` waits for a visible button inside a permission card within the selected pane’s assistant output. It checks for exactly one new request, validates the expected command or target and clicks once. The outgoing banner and notification actions are outside this selector. The direct Deny button sends a hard denial. The separate message control opens the popover (`libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:447–460`). The second-click risk is gone. The coordinator reports bash and deny each passed 2/2 with one click per request.
- **Cutoff classification** — `pi-live.spec.ts:341,420–430` requires a new failed journal entry, growth in assistant outputs and the reason in the last output. An earlier cutoff alone cannot classify the next failure. The denied file must still be absent. Rendered text remains a heuristic because an assistant could quote the phrase in the same failed turn. That risk is low for these fixed prompts. The check does not override the separate stop and disable assertions.
- **Output budget** — `pi-live.spec.ts:183–184` retains 1024 tokens through an 8192-token window, then scales up to 4096 at 32768. This removes the new small-window regression. The comment overstates the one-eighth cap below 8192, where the existing 1024 floor wins. Optional wording is “Scale with the context window, keeping the 1024 floor and 4096 cap.”

## Disable timing

**Keep the assertion and report the failed attempt.** At `pi-live.spec.ts:379–414` the test observes three text increases, a visible Stop control and a live worker. Then `apps/ptah-electron-e2e/src/specs/chat/pi-live.main.ts:300–307` writes the setting. The app observes it separately through `apps/ptah-electron/src/di/pi/pi-connection.ts:821–826,282–304`. Normal completion can occur in between. Zero workers proves cleanup but cannot prove interruption.

The coordinator’s 1958 ms failure is consistent with an intermittent model-timing race. Three earlier passes support that interpretation. Elapsed time and final counters alone cannot establish the order of completion and settings observation. Record this as a failed disable assertion with suspected timing as the cause. The test records a harness failure at `pi-live.spec.ts:732–738`. Accepting normal completion or automatically reclassifying it as a model failure could hide a broken cancellation path. If it recurs, capture the order of the terminal event and settings observation, or hold an in-flight response in a controlled test until disable is observed.

## Shared chat follow-up

**Medium severity, appropriate to defer.** A user can click the outgoing banner and see the request remain pending until a second click or the reported 60-second decline. The animated banner and tool row use separate card instances (`libs/frontend/chat/src/lib/components/templates/chat-view.component.html:259–267` and `libs/frontend/chat/src/lib/components/molecules/tool-execution/tool-call-item.component.ts:115–122`). The Pi test now avoids that transition. The lost click remains a shared product issue. Track it separately to preserve behavior without Pi setup. A regression test should deliver a request before its row, click once during the transition and verify exactly one host response for that request for both Allow and Deny.

## Focused checks

| Command | Exit code | Exact output |
| --- | --- | --- |
| `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json` | 0 | No output |
| `npx eslint apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts` | 0 | No output |

The spec configuration includes `src/specs/**/*.ts` at `apps/ptah-electron-e2e/tsconfig.spec.json:9–10`. Live results above were supplied by the coordinator. No live test was run during this review.
