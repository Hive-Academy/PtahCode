# Brief G8g — G-VIEW tests (coordinator follow-up of G8e, D-51)

Goal: permanent spec cases for the G8e drawer behavior. Tests only; change no production file. If a test shows a production defect, report it, do not fix it.

Write set (all under libs/frontend/chat/src/lib/settings/providers/):
- modify: connection-detail-drawer.component.spec.ts
- modify: connection-drawer/models-tiers-tab.component.spec.ts
- modify: connection-drawer/connection-kind.spec.ts

Read: report-G8e.md, git diff of connection-detail-drawer.component.ts, connection-drawer/{connection-kind.ts,overview-tab.component.ts,models-tiers-tab.component.ts,credentials-tab.component.ts}, design-spec.md §8 (lines ~260-300).

Cases to cover:
1. Drawer `gemini-api`: tabs Overview & Used By, Credentials, Models & Tiers only (no Accounts, Advanced, Claude defaults); native state status/credential/last check from `resolveGeminiApiCardState`; auth mode and billing line from `credentialLabels`; "Open Antigravity" link emits `openSiblingRequested('antigravity-cli')`.
2. Drawer `antigravity-cli` with `siblingKeyHint` set: §8.2 alert on Overview and Credentials; credentials tab receives `showingSiblingHint=true` (no duplicate pointer); alert action emits `openSiblingRequested('gemini-api')`. Without the hint: no alert.
3. Unreadable or unavailable key: "Retry check" emits `keyRetryRequested`.
4. models-tiers-tab for `gemini-api`: tier read, write and undo go to the `antigravity-cli` catalogue id; labels keep the `gemini-api` connection name; shared-models note "Same models as Antigravity. Usage and limits are tracked separately." shows for the API id only.
5. connection-kind: `geminiApiCardInput()` mapping rows (key status, last check incl. `method-unsupported`, `usedByCount = null`); a native API id always maps to `api-key`.
Use sentinel values only (no realistic key shapes).
