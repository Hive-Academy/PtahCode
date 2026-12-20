# Visual Review — TASK_2026_2553_03d0 (PR #1961, voice reply coalescing)

**Verdict: PASS.** No visual-breaking, serious, or moderate finding; one pre-existing Minor
positioning item recorded as a follow-up, not fixed here. Scoped narrowly per the peer
coordinator's own request: this round's code change (`command-voice-loop.ts`, round 7 attack
review's three fixes) touches no template, style, or component file, so this is a rendering
regression check of the Stop and Retry controls, not a full design audit.

## Environment

- Worktree `/home/dev/PtahCode/.claude-worktrees/feat-voice-reply-coalescing-81543c8a3250`,
  branch `feat/voice-reply-coalescing`, head `4f8fbcc70d` (after merging `origin/main` at
  `7a4f0ca242` and the hook-gap reformat fix).
- Build: `node scripts/verify.mjs --exec --task cc-voice-visual-build -- npx nx run-many -t
  build-dev copy-renderer-dev -p ptah-electron --parallel=1` — 2/2 tasks succeeded.
- Launch: the existing `apps/ptah-electron-e2e` Playwright-Electron harness
  (`electron-launcher.ts`), which already isolates `userData`, home, and the SQLite DB path to a
  fresh `mkdtemp` directory per launch by default — the running app never touched the real user's
  `~/.ptah` state or database. Run: `node scripts/verify.mjs --exec --task cc-voice-visual-shots
  -- npx playwright test --config=apps/ptah-electron-e2e/design-preview.config.ts
  command-stop-local-only.shot.ts command-retry-speech.shot.ts` — 2/2 passed.
- Themes: light and dark, toggled through the existing `setTheme` test helper (both are the app's
  own theme states, not a separate design system).
- Scenario, both shots: a fresh in-memory session, Command Center view, voice state set directly
  through the page's own public store API (`setVoiceSpeechQueued`, `setToast`) — no real audio or
  backend RPC round-trip, since the round-7-attack fixes are deep in `CommandVoiceLoop`'s private
  `replies` map, not reachable by direct store injection. Behavioral correctness of those fixes is
  covered by `command-voice-loop.spec.ts`'s unit tests and two independent code-logic reviews, not
  repeated here; this check is rendering only.
- `command-retry-speech.shot.ts` is new this round (`apps/ptah-electron-e2e/src/design-preview/`),
  alongside the pre-existing `command-stop-local-only.shot.ts` from an earlier round of this same
  task. Both are opt-in design-preview specs, never part of the default e2e target.

## Screenshots

All under `.ptah/specs/TASK_2026_2553_03d0/visual/` (git-ignored, not committed):

- `stop-visible-{light,dark}.png`, `composer-normal-{light,dark}.png`,
  `stop-after-click-{light,dark}.png` — pre-existing Stop-control shot, rerun this round as a
  regression check. Unchanged from expectation: Stop button renders, click clears it to a
  "Work stopped." info toast, no error toast, in both themes.
- `retry-speech-with-stop-{light,dark}.png` — new this round: a queued reply (Stop button live in
  the dock) and an unrelated already-failed reply (`retry-speech` error toast, top-right) shown
  together. Both controls render correctly, legible, with the expected error styling (red left
  border, `!` icon) in both themes, and do not overlap each other.
  The toast and Stop state shown are produced directly by the shot's own test setup
  (`setVoiceSpeechQueued(true)` and `setToast({...})` on the page's store), not by a real audio
  failure — no backend RPC or real synthesis/playback ran in this capture. The session shown is
  otherwise idle ("Voice not set up", "0 Agents"), which is why no other header content is visible
  behind the toast in these two images.

## Toast position vs. the side panel header

The toast (`.page-toast`, `absolute right-4 top-16`) sits over the top-right of the side panel's
rail header row. This positioning is pre-existing, not introduced by this round: the diff to
`command-center-page.component.html` in this branch is a pure reformat (indentation only, verified
by reading it), so `main` renders the toast in the exact same position.

In the idle session these screenshots show, that row holds only the hero status ("Idle · No work
yet") and a "0 Agents" stat badge, so nothing is meaningfully hidden. Read the rail header's
source (`command-rail-header.component.ts`, `command-rail-stats-rows.ts`) to check what the same
row holds with active agents: up to three stat badges (`headerMetrics()` — e.g. agents running,
elapsed time, tokens/cost), all plain read-only text/icon badges with no click handler in either
file. So in an active-agents state the toast would cover those stat badges' information, but not
a button or other interactive control — confirmed by reading both components, not captured in a
screenshot (this task's own scope is the retry-speech toast, not an active-agents orchestration
run). Recorded as a Minor follow-up below; not changed in this PR.

## Findings

None visual-breaking, serious, or moderate. No deviation from the existing design system (the
toast and Stop button reuse already-established `ptahButton`/`alert` styling, unchanged by this
round).

- **Minor (follow-up, not fixed here)** — the `retry-speech` toast's existing, pre-round `absolute
  right-4 top-16` position covers the side panel rail header's stat-badge row (agents/elapsed/
  tokens) while any agents are running. Nothing interactive is covered, so this is a visibility
  annoyance, not a broken control. Worth a reposition or z-index review in a future round if a
  user reports not seeing agent counts while a reply toast is up.

## Scope note

This check does not cover: the six-viewport/contrast/accessibility audit a full UI-change visual
review would require (not triggered — no template/style/component file changed by this round's
actual code diff), or an end-to-end click-through of the Retry button itself (the click depends on
private in-memory state this harness cannot drive without duplicating the unit-test harness;
tracked as a known gap, not a defect).
