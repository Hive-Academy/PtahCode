# Visual review — run-detail pane (Electron)

Spec: `apps/ptah-electron-e2e/src/design-preview/review-run-detail.shot.ts` (mocked RPC; no
GitHub, no lanes). Run with:

```bash
node scripts/verify.mjs --exec --task electron-visual-build -- npx nx run ptah-electron:build-dev
node scripts/verify.mjs --exec --task electron-visual-copy -- npx nx run ptah-electron:copy-renderer-dev
PTAH_PREVIEW_OUT=<dir> node scripts/verify.mjs --exec --task electron-visual-shots -- \
  npx playwright test --config=apps/ptah-electron-e2e/design-preview.config.ts review-run-detail
```

Captures (16 JPG, local only, not committed — `screenshots/`): empty, running, failed (+lanes),
partial (+lanes) in Ptah Glass dark and Ptah Glass Light at 1440 px; failed and partial in dark
at 960 px and 1920 px. Earlier pre-fix captures in non-glass themes: `screenshots/solid/`.

## Result: PASS after three fixes

| # | Finding | Where | Fix |
|---|---------|-------|-----|
| V1 | Cause detail and stage reason ran together ("format.Output") | cause summary | space before each detail span; spec added |
| V2 | In solid (non-glass) themes the soft tone badges were unreadable on the solid alert fill (red on red, orange on orange) | cause summary | rows sit on a neutral `bg-base-100` surface inside the alert |
| V3 | Running stage card read "Running · running"; long stages showed "900s" | stage card | no duration text while running; `formatStageDuration` (s, then m s); specs added |

Checked against design-spec §3 (layout: 1 / 3 / 4 stage columns at 960 / 1440 / 1920, the
repository rail appears at 1920), §4 (contrast in both glass themes), §5 (cause rows, model
substitution, limit-check note, GitHub status-sync alert with retry time and sanitized error),
§9 (copy, empty state).

## Accepted / follow-ups

- V4: the shared `ptah-alert` content column is start-justified (daisyUI grid), so the neutral
  cause surface is content-wide, not full-width. Stretching it is a shared `@ptah-extension/ui`
  change: follow-up F5.
- V5: the timeout cause copy states a fixed "(15 min)" (design-spec §5 copy). It is not read
  from the lane timeout setting: follow-up F6 to derive it or drop the number.

## F3 "Now at limit" chip (added after user approval)

The shot spec mocks `review:listLanes` with codex `at-limit`. Failed run, dark and light glass
at 1440 px: the warn chip "Now at limit" appears beside `codex` in the usage-limit row only,
readable on the neutral surface; its title says it is the current lane state, not part of the
run's record (DS6 misreading concern). No chip for auth / timeout rows or for lanes with room.
