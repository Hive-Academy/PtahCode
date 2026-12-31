# Context: "Visual reports" switch (phase 2 PR 1 of TASK_2026_2646_36a8)

Program: TASK_2026_2646_36a8 (visual agent reports). Design: `../TASK_2026_2646_36a8/design.md`
sections 5, 5.1, 6, 11, 12. Switch text source: `../TASK_2026_2646_36a8/style-visual-reports.v4.md`.
Plan: `implementation-plan.md` (this folder).

Branch `feat/visual-reports-setting-2`: the backend gate, the docs and skill (with the program
docs), the toggle, and review fixes.

## Scope
- `answerAudience: 'user' | 'agent'` on `AISessionConfig`, default `'agent'` (fail closed); set
  to `'user'` only for a main chat tab (host side, from `mainChat`).
- A global boolean setting, default OFF, and a toggle on the Output styles page.
- One pure gate `visualReportsActive(...)` in `prompt-harness`; the switch text is appended next
  to the ptah-ui hint in the Claude, Codex and provider builders. Lane builders never call it.
- "Never both": while the selected style is named "Visual Reports", the switch adds nothing and
  the toggle shows "Off while the 'Visual Reports' style is selected. It has the same rules."
- The one form table (design 5.1) in the hint (rows 4-5), the switch text and both skill copies.

Out of scope: the section 11 "Move to the Visual reports switch" dialog (follow-up).

## Decisions (recommended options taken; the user can change them)
- D1: the setting is global, not per workspace. The "never both" check still reads the
  per-workspace style selection.
- D2: a handoff session that continues a user tab stays `'agent'` in this PR (it has no hint today).
- D3: the row-5 hint sentence ships in this PR, accepting one prompt-cache miss at release and a
  golden fixture update.
- D4: Codex and provider sessions get a text variant without the skill-load sentence.
- D5: the "Move" dialog is a follow-up PR.
- D6: the skill table carries `<!-- prettier-ignore -->`, so it stays word for word equal to the
  switch text. Prettier formatted the rest of the plugin skill file; the `.claude` copy is a byte
  copy of it, so the two copies stay identical.
- D7: a bot session is never a main chat, on start or on resume. The switch does not change a
  bot's instructions (`chat-session.bot.spec.ts`).

## Batches
| Batch | Owner | State |
| --- | --- | --- |
| B-backend (components 1-7) | backend-developer subagent | done, `595b118314` |
| B-docs (component 9) | coordinator | done; agreement spec 1/1, manifest and mirrors pass |
| B-frontend (component 8) | frontend-developer subagent | done; 61 tests in 3 specs, lint, typecheck, templates |
| Electron visual check | visual-reviewer subagent | in progress |
