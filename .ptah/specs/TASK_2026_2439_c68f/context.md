# Context: #1730 Codex sign-in mode on its card

- Type: BUGFIX. Depth: Partial (renderer only, libs/frontend/chat + core). Parent session: 58074372. Sibling: #1758/#1732 (provider id rule).
- Lanes: enabled. Approval mode: lane-review. Implementer: codex lane (review in lane-report.md). Reviewer: claude lane (review-logic.md, APPROVED).
- Surfaces changed: connection card badge/subtitle, main-agent picker label, "Used By" (inheritedConsumerProvider).
- Verification: `verify --related -p chat,core`, lint+typecheck chat,core, typecheck-templates webview all exit 0; degradation audit 0 sites.
- Not done: Electron before/after screenshots (needs a build; not run). Follow-ups: connection drawer still says "Provider sign-in" (review Moderate 1); extra key-block test assertions (Minor 2); label follows stored key (Minor 4) - revisit in #1732.
