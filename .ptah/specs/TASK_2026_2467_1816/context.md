# Context - TASK_2026_2467_1816 (GitHub issue #1816)

## Request

Follow-up from PR #1811: the Ptah AI CLI agents table still says
"Needs API key" while provider cards say "Needs key". Align it.

## Findings

- The table's missing-key status is the single `CURSOR_NEEDS_KEY` constant in
  `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts:321`
  (`label: 'Needs API key'`). It is the only production string with this wording
  left in the repository; the provider cards already read "Needs key"
  (`provider-connection-card.state.ts:127`, `:568`, `:574`).
- The referenced completion report exists:
  `.ptah/specs/TASK_2026_2464_8bf0/completion-report.md` section 4 records this
  alignment as a deferred follow-up (decision 44), because Settings > Ptah AI is
  a different surface from the providers redesign.
- `rg "Needs API key"` outside `.ptah/**` found the wording in one production
  file and six spec files (five unit specs in the chat project plus the
  `settings-orchestration` e2e harness spec).

## Plan

1. Change the label to `Needs key` in `cli-matrix-rows.ts` (and its doc
   comment). No behaviour change.
2. Update every live expectation/fixture that pins the old wording:
   - `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts`
   - `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-status.component.spec.ts`
   - `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts`
   - `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.visual.component.spec.ts`
   - `libs/frontend/chat/src/lib/settings/ptah-ai/lane-row-identity.component.spec.ts`
   - `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-orchestration.e2e.spec.ts`
     (asserted text only; e2e is not run in this task)
   Historical `.ptah/specs/**` records are not rewritten.
3. Focused Jest run for the chat specs; scoped lint/typecheck for
   `@ptah-extension/chat` and `@ptah-extension/webview-e2e-harness`; related tests
   for the chat project.

No visual check is needed: the change is pure wording, with no template, style
or component rendering change.
