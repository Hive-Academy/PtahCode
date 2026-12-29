# Lane "card" report

## Changes
- `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:62-214`: added `FIELD_PRIORITY`, `KNOWN_FIELD_LABELS`, `isKnownInputShape`, `isPiFileToolInput`, `extractUrlHost`, and `buildApprovalInputDetails` to order risk fields first (`effectiveMode`, `model`, `provider`/`providerId`, `folder`/`cwd`/`grantRoot`, `network`, `target`, `host`, `url`, `separateLaneSpending`), extract a separate `Host` row from `url`, join scalar arrays, count skipped nested objects/non-scalar arrays, and keep unknown field names verbatim.
- `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:339-375`: rendered non-matching `toolInput` entries as a scrollable `<dl>` (`max-h-48 overflow-y-auto`, `tabindex="0"`, `role="region"`) using text-only interpolation (`approvalTextParts`) and wrapped values (`[overflow-wrap:anywhere]`), keeping action buttons visible outside the scroll box and showing `"N more value(s) not shown"` when nested values are skipped.
- `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:454-466`: added `inputDetails` computed signal (`OnPush`); left Claude/Codex known shapes (`command`, `file_path`, `pattern`) and `ptah_browser_*` cards unchanged.
- `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:642-644,682-684`: handled Pi file cards using `target` via `shortenPath` in the header like `file_path`.
- `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.spec.ts:208-408`: added 6 tests (child start, lane, 2,000+ char web fetch URL, Pi file edit, nested objects/scalar arrays/XSS text binding, unchanged Claude Edit card).

## Checks
- `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/permissions/browser-approval.spec.ts`: PASS (2 suites, 37 tests passed).
- `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json`: PASS (exit 0).
- `npx ngc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json`: PASS (exit 0; 1 pre-existing warning in `libs/frontend/ui/src/lib/patterns/settings-layout/settings-layout.component.ts:200`).
- `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.spec.json`: FAIL (exit 2) on 19 pre-existing errors in sibling spec/test files (`agent-avatar.component.spec.ts`, `streaming-quotes.component.spec.ts`, `compact-session-*`, `skill-sh-browser.component.spec.ts`, `thinking-block.component.spec.ts`, `tool-output-display.component.spec.ts`, `display-file-viewer.component.spec.ts`, `mock-rpc-service.ts`, `libs/shared/...`); `ptah_get_diagnostics` confirmed 0 errors in both changed files.
- `npx eslint libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.spec.ts`: PASS (exit 0).

## Limits & Skills
- Loaded `.claude/skills/ui-ux-designer/SKILL.md` and `.claude/skills/angular-frontend-patterns/SKILL.md`; both available.
- No Electron build or visual screenshot verification was run in this lane (prohibited by lane rules; coordinator runs mandatory visual checks).
- Write set strictly limited to `permission-request-card.component.ts` and `permission-request-card.component.spec.ts`.
