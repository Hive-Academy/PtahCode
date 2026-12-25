# Pi live fixes review

**Verdict — Request changes**

## Findings

1. **High — The retry can approve a different tool call.** `apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts:350–378` uses the first visible matching button anywhere on the page, including notification actions. The probe checks the count and payload once, before click one. If that click succeeds and another request replaces it between polls, click two can allow an unchecked command or deny an unrelated request. The approved file can still pass the assertion at lines 430–435. The same ID is protected on the chat path because `libs/frontend/chat-streaming/src/lib/permission-handler.service.ts:605–618,637–639` removes the pending entry synchronously and rejects unknown IDs. A new ID passes that guard. A brief gap between cards can also end polling early. Remove the blind retry. Prefer one click on a stable card for the validated request. If retrying, require evidence of the banner-to-row move, the same pending ID and no prior response. Fail on any extra request. The row currently lacks the banner’s request-ID attribute.

2. **Medium — A previous limit error can misclassify a later harness failure.** `apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts:421–438,719–734,781–785` combines a new failed journal count with a substring anywhere in the pane. Model failures let the next scenario run in the same chat. An old error or ordinary chat text can therefore satisfy the check for an unrelated failure. Both classifications still fail the suite (842–845), but the wrong one allows the run to continue and skips checks such as ensuring the denied file is absent. Check that invariant independently. Tie classification to the current turn’s terminal reason or its newly rendered error element. The worker derives `length` from the assistant stop reason (`apps/ptah-electron/src/di/pi/pi-worker.ts:624,716–726`), and only that branch emits this runtime message (`apps/ptah-electron/src/di/pi/pi-runtime.ts:445–455`). A generic harness error alone does not produce it. Even a genuine length stop cannot rule out a misconfigured token budget.

## Other conclusions

- **User impact — Medium.** The move is expected. Losing a visible click is a product defect a user can encounter. The animated outgoing banner (`libs/frontend/chat/src/lib/components/templates/chat-view.component.html:260–268`) and inline card (`libs/frontend/chat/src/lib/components/molecules/tool-execution/tool-call-item.component.ts:115–121`) are separate instances. The reported timing can leave the user waiting until the 60-second default decline unless they click again. It fails closed. A silent retry hides this defect and could also conceal a broken first click on a stationary card. Cover the transition separately with a single-click response assertion. This assessment uses the supplied observation and source inspection.
- **Deny is direct.** `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:447–460` sends hard deny. The message popover has its own control. The notification action also distinguishes denial with a message (`libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.ts:129–132`). Both selectors share the request identity risk above.
- **Fixture budget.** `apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts:111–119,183` gives reasoning more room for contexts of at least 8192 tokens. For smaller windows the picker rejects 4096 while the backend clamps it (`apps/ptah-electron/src/di/pi/pi-settings.ts:317–327`, `libs/shared/src/lib/types/rpc/rpc-providers.types.ts:622–627`, `libs/backend/auth-providers/src/lib/auth/pi-model-source.ts:139–146`). Cap the fixture at the shared default or explicitly validate the required window.
- **Composition order is preserved.** `apps/ptah-electron/src/di/surface-composition.spec.ts:533–556` matches the only awaited call at `apps/ptah-electron/src/activation/bootstrap.ts:629–630`. The other occurrence is an import at line 57. The test still orders core, Codex, provider sessions, core finish and adapter startup. It no longer checks the first argument incidentally. The call still passes `container`.

## Focused checks

`npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/surface-composition.spec.ts` exited 0.

```text
Test Suites: 1 passed, 1 total
Tests:       14 passed, 14 total
Snapshots:   0 total
Time:        4.698 s, estimated 11 s
Ran all test suites within paths "apps/ptah-electron/src/di/surface-composition.spec.ts".
```

`npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.json` exited 0 with no output. The config at lines 17–23 has empty files and include lists and references a separate spec project. This invocation does not verify the live spec’s types.

`npx eslint apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts apps/ptah-electron/src/di/surface-composition.spec.ts` exited 0 with no output.

The live Electron spec was not run, as requested.
