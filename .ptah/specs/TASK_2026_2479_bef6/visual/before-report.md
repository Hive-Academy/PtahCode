# BEFORE capture - TASK_2026_2479_bef6 (Codex API lane)

Baseline of the unchanged base commit (`7264503b21`, worktree `.claude-worktrees/codex-api-before`).
Electron app, real backend (nothing mocked), isolated profile. All images are in `visual/before/`,
suffix `-before.png`. Machine-readable list: `visual/before/manifest-before.json`.

## Environment

- Build: `build-dev` + `copy-renderer-dev` of `ptah-electron`, Nx cache 0/2 hit (fresh build from the base worktree). Bundle contains `codex-api-key-block`.
- Harness: `real-rpc-fixtures` of `apps/ptah-electron-e2e` (temp `HOME`/`USERPROFILE`, fresh `userDataDir`, `PTAH_DB_PATH` isolated, scratch git repo as workspace). `CODEX_HOME` pointed at a fresh temp dir (deleted afterwards). No real credentials read; `~/.codex` never touched.
- Window: Electron default window, CDP metrics override 1200x1100. Output PNGs are 1800x1650 (the window paints larger than the override; same for the AFTER run).
- Themes: dark = "Ptah Glass", light = "Ptah Glass Light" (theme picker, `data-theme-mode`). Single width (1200); `PTAH_SHOT_WIDTH` changes it.
- The OS user name is masked to `user` in every screenshot (text-node masking before capture).
- Machine state leaking in: CLI detection is real (`5/9 CLIs found` on PATH), so the matrix shows installed Codex, Antigravity, Grok, Kimi and Claude lanes with real version strings; Cursor is "Needs API key"; Copilot, OpenCode and Pi are "Not installed".

## Scenario files (outside the checkouts' tracked tree)

- `visual/scripts/codex-api.visual.ts` and `visual/scripts/codex-api.visual.config.js`. They load the fixtures from `$PTAH_E2E_ROOT/apps/ptah-electron-e2e/src/support/real-rpc-fixtures`, so the same file runs on any worktree.
- Nothing was added to either checkout (`git status` of `codex-api-before` is clean).

## Commands

Build (run in the worktree under test; for AFTER use the changed worktree):

```
cd <worktree> && NX_DAEMON=false node scripts/verify.mjs --exec --task before-visual-build -- \
  npx nx run-many -t build-dev,copy-renderer-dev -p ptah-electron --parallel=1 > .ptah/tmp/before-build.log 2>&1
```

Capture (about 46 s; every PNG below came from this one command):

```
cd <worktree> && V=<task worktree>/.ptah/specs/TASK_2026_2479_bef6/visual && \
export PTAH_E2E_ROOT=$PWD PTAH_SHOT_DIR=$V/before PTAH_SHOT_SUFFIX=before \
  PTAH_SHOT_OUT_DIR=/tmp/ptah-codex-api-visual-results \
  CODEX_HOME=$(mktemp -d /tmp/ptah-before-codex-home-XXXX) NX_DAEMON=false && \
node scripts/verify.mjs --exec --task before-visual -- \
  node node_modules/@playwright/test/cli.js test --config $V/scripts/codex-api.visual.config.js \
  > .ptah/tmp/before-capture.log 2>&1
```

For the AFTER run: use the changed worktree for `<worktree>` / `PTAH_E2E_ROOT`, set `PTAH_SHOT_DIR=$V/after` and `PTAH_SHOT_SUFFIX=after`, then `rm -rf` the temp `CODEX_HOME`. File names then differ only in the `-after` suffix. Only one Electron run at a time.

## Screenshots

All taken by the Capture command above.

| PNG (`visual/before/`) | Surface | Theme |
| --- | --- | --- |
| providers-overview-{dark,light}-before.png | Settings > Providers, full Connections section (all cards incl. Codex API and Codex subscription) | dark, light |
| codex-api-card-missing-{dark,light}-before.png | `codex-api` connection card, element shot, key missing | dark, light |
| codex-api-drawer-missing-{dark,light}-before.png | `codex-api` detail drawer, Credentials tab, key missing ("No key saved. Codex (API) needs a key to run.") | dark, light |
| codex-api-key-block-missing-{dark,light}-before.png | `codex-api-key-block` element, key missing | dark, light |
| codex-api-drawer-typed-dark-before.png | drawer with the fake key typed (field filled) | dark |
| codex-api-confirm-dark-before.png | confirmation prompt after "Save key" | dark |
| codex-api-card-saved-{dark,light}-before.png | `codex-api` card, key saved | dark, light |
| codex-api-drawer-saved-{dark,light}-before.png | drawer Credentials tab, key saved | dark, light |
| codex-api-key-block-saved-{dark,light}-before.png | key block element, saved ("•••• -key · Active", "Replace key", "Remove key") | dark, light |
| codex-signin-drawer-{dark,light}-before.png | Codex (subscription) drawer, Credentials tab: "Signed out", Sign in with ChatGPT, API-key pointer, Agent behavior, sandbox | dark, light |
| codex-signin-panel-{dark,light}-before.png | `credentials-codex` panel element of that drawer | dark, light |
| cli-matrix-viewport-{dark,light}-before.png | `cli-matrix` scrolled into view, full window | dark, light |
| cli-matrix-element-{dark,light}-before.png | `cli-matrix` element (Codex, Antigravity, Grok, Kimi, Claude, Cursor rows; Ptah CLI instances; Add more CLI agents) | dark, light |

The fake key was the string `sk-test-not-a-real-key`. It was saved into the isolated profile only. Observed status after save: "•••• -key · Active ... Codex now uses the API key. Codex (subscription) stays signed out." The saved-state shots were taken after that save, so the saved Codex home (temp) state is part of the baseline.

## Surface notes and limits

1. Providers cards and `codex-api` drawer: reached. Both themes, missing and saved states.
2. `codex-sign-in-block`: only partly reachable. In the base code the `data-testid="codex-sign-in-block"` element is rendered only while a sign-in is running, failed or cancelled (compact layout in the Credentials tab) or in the onboarding provider panel. In the ready state the drawer shows the surrounding `credentials-codex` panel and its "Sign in with ChatGPT" button instead; the manifest records `codex-sign-in-block` count 0 in both themes. So the shipped surface was captured (the drawer and `credentials-codex` panel) but not the running/failed states. Reaching those needs `codex login` to start (browser or network); it was deliberately not triggered.
3. Orchestration matrix: in the base layout the CLI lanes matrix (`cli-matrix`) sits on Settings > Providers, not under a "Ptah AI" tab (tabs are Providers, Context Management, Decision matrix, Advanced, Search & Voice). The CLI rows including Codex were captured there. The separate "Decision matrix" tab was not captured.
4. Only one width (1200) was captured. Narrower widths are available through `PTAH_SHOT_WIDTH`.

## Verdict

BEFORE baseline captured: 3 surfaces reached (codex-sign-in-block only in its ready-state host panel), 2 themes, 24 PNGs; run passed (1 test, 45.8 s), no leftover processes.
