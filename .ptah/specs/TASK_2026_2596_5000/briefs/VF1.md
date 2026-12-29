# VF1: fixes of the visual check of Connect and the CLI install cards

Read first, all binding: briefs/common.md, decisions.md (G5 to G8, H1 to H3, AL1 to AL4; newest entry wins), visual-review-connect.md (items 1 to 15 with
state, width and a proposed fix), design-spec.md (Connect, tokens, step strip), prototype/index.html. Files named here are relative to .ptah/specs/TASK_2026_2596_5000/
unless they start with libs/ or apps/.
Required Skills: angular-developer, tailwind-css-patterns.

Write set: the files that the items name in `libs/frontend/onboarding/src/lib/ready/` (`provider-panel`, `connection-choice`, `ready-connection-step.page`, `setup-strip`,
`ready-step-frame`) and `libs/frontend/chat/src/lib/settings/` (`ptah-ai/lanes-add-more-strip`, `providers/cli-setup/cli-setup-action`, `providers/cli-setup/cli-setup-guide`),
each + spec. Not `apps/ptah-extension-webview/src/styles.css` (item 5 waits), and no other file.

- Fix items 1 to 4 and 6 to 15. The approved design wins over the proposed fix. No new design: if the design does not answer an item, take the smallest change and say so.
- Item 1: at every column width from 320 px no text covers another text, and the state stays readable. Item 9: the strip follows the width of its column, not of the window.
- Item 2: 4.5:1 for each chip on the selected row in both themes; give the computed background layers in the report.
- Item 3: the action keeps its primary look on Connect; only the CLI cards change. Check each user of a changed shared component.
- Item 7: the focus still moves to the heading, and keyboard focus stays visible.
- Item 12: no nested `main`, and no jump of heading levels in each place that shows the guide (Connect, CLI cards, Settings).
- Keep test IDs, texts of the design, behavior and accessibility of the present components. Tests for behavior and structure that a unit test can prove; styles go to the second visual check.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task VF1-<name> -- <command>`):
`npx jest --config <libs/frontend/onboarding or libs/frontend/chat>/jest.config.ts --runInBand --coverage=false --runTestsByPath <your specs>`,
`npx ngc --noEmit --project <lib>/tsconfig.lib.json` for both libs, `npx eslint <your files>`. No build and no Electron run: the coordinator runs the visual check again.
Report: reports/VF1.md, maximum 70 lines: one row for each item (file:line, what changed, test or "visual").
