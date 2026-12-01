# Visual review — QuestionCard `childLabel` badge (Gap 1)

Manual Electron visual check of `QuestionCardComponent`'s new child-label badge
(`[data-testid="child-label"]`), run against a real build of this branch
(`npx nx build-dev ptah-electron && npx nx copy-renderer-dev ptah-electron`, commit
`425c3ea9cf`), using a temporary, scoped Playwright spec
(`apps/ptah-electron-e2e/src/specs/harness/_visual-check-child-label.spec.ts`, deleted after
this review — not part of the suite).

## Method

Plain chat tab, no onboarding/new-project workflow (avoids the orchestrator's
"workflow-claimed" surface hiding a pushed question). A real `chat:start` was triggered by
sending one marker message, so the question routes to a genuinely bound tab, then
`ask-user-question:request` was pushed twice on the `to-renderer` IPC channel: once with
`childLabel: 'fix/child-questions-lane-permission'`, once with no `childLabel` field at all.

## Result: PASS

- **With `childLabel`**: the card shows an "Input needed" status pill plus a second pill with
  the child's branch/label, truncated with an ellipsis (`fix/child-questions-lane-permis...`),
  next to a "No timeout" indicator. Screenshot:
  `screenshots/question-card-with-child-label.png` (crop) and
  `question-card-with-child-label-fullpage.png` (full page).
- **Without `childLabel`**: only the "Input needed" pill and the question/options render — no
  stray badge, no layout shift. Screenshot: `screenshots/question-card-no-child-label.png`.

No visual defect found (no overlap, no clipped text beyond the intentional ellipsis
truncation, no missing fallback state).

## Notes

- Title truncation of the label is a CSS ellipsis; the full label is presumably available via
  a `title` attribute per the cross-family review's claim that both cards use text
  interpolation/attribute binding for the tooltip (`review-crossfamily.md` "Attribution and
  isolation"). Not re-verified pixel-by-pixel here (no hover screenshot taken); worth a
  real-mouse-hover screenshot in a follow-up if the exact tooltip text ever matters.
