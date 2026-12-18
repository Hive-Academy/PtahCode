# AFTER capture and visual verdict - TASK_2026_2479_bef6 (Codex API lane)

## Environment

- Worktree under test: `.claude-worktrees/feat-codex-api-lane-9a1dc8350b6a` (uncommitted task changes on top of `7264503b21`).
- Build: `build-dev` + `copy-renderer-dev` of `ptah-electron`, under the verify lock (task `after-visual-build`), exit 0, 63.9 s. Log: `.ptah/tmp/after-build.log`.
- Harness: same as BEFORE (`real-rpc-fixtures`, temp HOME, fresh userData, isolated `PTAH_DB_PATH`, fresh `CODEX_HOME` via mktemp, deleted afterwards). Fake key `sk-test-not-a-real-key` only. OS user name masked in all PNGs. Production app, real `~/.codex`, credentials: not touched.
- Window 1200 wide, output 1800x1650 (same as BEFORE). Themes: Ptah Glass (dark), Ptah Glass Light.
- Output: `visual/after/` (26 PNG + `manifest-after.json`), suffix `-after.png`.

## Commands

```
cd <worktree> && NX_DAEMON=false node scripts/verify.mjs --exec --task after-visual-build -- \
  npx nx run-many -t build-dev,copy-renderer-dev -p ptah-electron --parallel=1 > .ptah/tmp/after-build.log 2>&1
export PTAH_E2E_ROOT=$PWD PTAH_SHOT_DIR=$V/after PTAH_SHOT_SUFFIX=after \
  PTAH_SHOT_OUT_DIR=/tmp/ptah-codex-api-visual-results CODEX_HOME=$(mktemp -d ...) NX_DAEMON=false
node scripts/verify.mjs --exec --task after-visual -- node node_modules/@playwright/test/cli.js test \
  --config $V/scripts/codex-api.visual.config.js
```

Capture runs: 2 failed with the launch defect below (no PNGs), 1 passed with the workaround, 1 final pass (adds matrix-with-key-saved shots; this is the run that produced the PNGs). Last run: exit 0.

## BLOCKING defect found before capture: Electron main process does not start

The freshly built `dist/apps/ptah-electron/main.mjs` crashes on load:

```
App threw an error during load
Error: tsyringe requires a reflect polyfill. Please add 'import "reflect-metadata"' to the top of your entry point.
    at tsyringe/dist/cjs/index.js:5:11
```

Evidence: the Playwright launch timed out twice (`electronApplication.firstWindow` 120 s, no window); starting `electron main.mjs` by hand with a temp HOME printed the error above. In the bundle, the first `import ... from "tsyringe"` is at line 27168 (module `libs/backend/vscode-core/src/error-handling/error-handler.ts`), while the first `import "reflect-metadata"` is at line 264034/266352 (`libs/backend/user-layer-composition/src/index.ts`) and `apps/ptah-electron/src/main.ts` is at 290018. In the BEFORE bundle (`../codex-api-before`) `reflect-metadata` was at line 16245 (module `main.ts`), before the first tsyringe import at 20197. So the task changes altered the esbuild module ordering and `main.ts` (whose first line is `import 'reflect-metadata'`) is now emitted after tsyringe consumers (likely a new or removed import edge that moved `main.ts` behind its dependencies, for example an import cycle through `apps/ptah-electron/src/di/codex-*-composition.ts`). ESM hoists the tsyringe import ahead of the polyfill, so the shipped app cannot start. The unit tests and `typecheck` do not catch it. This needs a source fix (make `reflect-metadata` the first import of the real entry, or remove the cycle); I did not touch source.

Workaround used for capture only (build artifact, not source, restored afterwards): inserted `import "reflect-metadata";` as line 2 of `dist/apps/ptah-electron/main.mjs`. With that, the app boots and all RPCs work. After the capture the original (crashing) `main.mjs` was put back, so `dist/` again equals the real build output. Everything below is therefore a render of the task code with that one-line start-up patch.

## Adaptations to `visual/scripts/codex-api.visual.ts` (outside the tracked tree)

1. Post-save confirmation prompt wait cut from 15 s to 3 s. The prompt is gone in the new flow; the script records `no-confirmation-prompt` and continues. (`codex-api-confirm-dark` therefore has no AFTER image, which is expected.)
2. Added: in the saved state, click `codex-api-key-delete` and capture the removal confirmation (`codex-api-key-block-remove-confirm-{dark,light}-after.png`), then Cancel.
3. Added: after saving the key, capture `cli-matrix` again in both themes (`cli-matrix-element-saved-{dark,light}-after.png`) to look for a codex-api row.
4. No selector for the Check step was needed: a "Check connection" action is on the card (`codex-api-card-saved-*`), not in the drawer. It was not clicked (it would spawn the real `codex` binary against a fake key; not needed for visuals).

## Pairs

| Before PNG | After PNG | Surface | Theme | Verdict |
| --- | --- | --- | --- | --- |
| providers-overview-dark-before | providers-overview-dark-after | Providers connections | dark | OK. Codex API card now "Needs key / Add key", no layout change |
| providers-overview-light-before | providers-overview-light-after | Providers connections | light | OK |
| codex-api-card-missing-dark-before | codex-api-card-missing-dark-after | codex-api card, key missing | dark | OK ("Needs key", "Add key") |
| codex-api-card-missing-light-before | codex-api-card-missing-light-after | same | light | OK |
| codex-api-drawer-missing-dark-before | codex-api-drawer-missing-dark-after | drawer Credentials, missing | dark | OK, new copy present; see Minor 1 |
| codex-api-drawer-missing-light-before | codex-api-drawer-missing-light-after | same | light | OK |
| codex-api-key-block-missing-dark-before | codex-api-key-block-missing-dark-after | key block, missing | dark | OK. Copy matches L10. Reveal (eye) toggle gone (Minor 1) |
| codex-api-key-block-missing-light-before | codex-api-key-block-missing-light-after | same | light | OK. Contrast fine (dark text on light panel) |
| codex-api-drawer-typed-dark-before | codex-api-drawer-typed-dark-after | field filled | dark | OK |
| codex-api-confirm-dark-before | (none) | old post-save confirmation | dark | Removed by design |
| codex-api-card-saved-dark-before | codex-api-card-saved-dark-after | card, key saved | dark | OK ("Not checked / Check connection", no false Connected) |
| codex-api-card-saved-light-before | codex-api-card-saved-light-after | same | light | OK |
| codex-api-drawer-saved-dark-before | codex-api-drawer-saved-dark-after | drawer, saved | dark | OK |
| codex-api-drawer-saved-light-before | codex-api-drawer-saved-light-after | drawer, saved | light | OK. Old "Key ... Active / Codex now uses the API key" toast gone |
| codex-api-key-block-saved-dark-before | codex-api-key-block-saved-dark-after | key block, saved | dark | OK ("Key saved in Ptah.", Replace key, Remove key) |
| codex-api-key-block-saved-light-before | codex-api-key-block-saved-light-after | same | light | OK, red "Remove key" legible |
| (new) | codex-api-key-block-remove-confirm-dark-after | confirmed removal | dark | OK copy matches; Minor 2 |
| (new) | codex-api-key-block-remove-confirm-light-after | confirmed removal | light | OK; Minor 2 |
| codex-signin-drawer-{dark,light}-before | codex-signin-drawer-{dark,light}-after | Codex subscription drawer | both | OK, no degradation |
| codex-signin-panel-{dark,light}-before | codex-signin-panel-{dark,light}-after | `credentials-codex` panel | both | Pixel-identical to BEFORE in the light pair viewed; OK |
| cli-matrix-element-{dark,light}-before | cli-matrix-element-{dark,light}-after | CLI matrix | both | See Major 1 |
| cli-matrix-viewport-{dark,light}-before | cli-matrix-viewport-{dark,light}-after | CLI matrix viewport | both | See Major 1 |
| (new) | cli-matrix-element-saved-{dark,light}-after | CLI matrix with fake key saved | both | See Major 1 |

## Checks

- Copy matches L10: both paragraphs ("Ptah stores this key. Only Codex (API) uses it. Your ChatGPT sign-in stays the same." and "OpenAI bills this key for token use. Ptah shows token spend only. There are no plan limits."), "No key saved. Paste your OpenAI API key to use Codex (API).", "Key saved in Ptah.", "Remove this key from Ptah? Codex (API) needs a key to run.", "Needs key / Add key / Not checked / Check connection". The migration (legacy API login) note, unreadable and stale states were not reachable in the isolated profile and were not captured.
- No activation or consent prompt after Save key (manifest: `no-confirmation-prompt`; status text "Key saved in Ptah.").
- No overflow, clipping or overlap in the key block, card or drawer at 1200 wide in either theme. Light theme text on the panel is dark and readable (visual check; contrast ratios not measured).
- Subscription Codex sign-in panel: unchanged ("Signed out", "Sign in with ChatGPT").
- Claude: Claude cards in Providers (API "Needs key", Subscription "Sign-in required") look the same as BEFORE. No Accounts tab exists in this Settings build (tabs: Providers, Context Management, Decision matrix, Advanced, Search & Voice), so no separate Claude Accounts capture; no Claude path was expected to change and none visibly did.
- Width: 1200 only. Narrow widths were not captured.

## Defects

### Blocking 1 - app crashes at start (reflect-metadata ordering)
See the section above. Evidence: both failed capture logs (`.ptah/tmp/after-capture.log`, `after-capture2.log`), the manual run error, bundle line numbers. Not a rendering defect but the app does not open for any user.

### Major 1 - CLI matrix has no codex-api row; "Codex (API)" shows "Not installed"
Evidence: `cli-matrix-element-{dark,light}-after.png` and `cli-matrix-element-saved-{dark,light}-after.png`. Manifest rows are `codex, antigravity, grok, kimi, claude, cursor` before and after saving a key. The CLI-agents list is unchanged (6), and a new "Codex (API)" tile appears in "Add more CLI agents" (count 3 -> 4) with "Not installed / Install" even though `codex v0.177.3` is installed and shown as Installed in the row above, and a key is saved. The lane is expected to be listed as an installed row once detected (L10: "API CLI ... when enabled, detected and backed by a saved key"). In this environment detection of the `codex-api` lane reports not installed (see `cli-detection.service.ts` `codex-api` adapter). Not verified whether this is an artifact of the isolated CODEX_HOME or the missing real `codex login`; the result should be checked by the owner.

### Minor 1 - key field lost the reveal (eye) toggle and the "Saved encrypted on this machine." helper
BEFORE showed an eye icon and helper text; AFTER shows a bare password field whose floating label ("OpenAI API key") reads like a placeholder, and the `Paste the API key` placeholder is not visible. Intentional per L10 or not, users cannot check a pasted key.

### Minor 2 - removal prompt text is larger than the surrounding copy
In `codex-api-key-block-remove-confirm-*-after.png`, "Remove this key from Ptah? Codex (API) needs a key to run." renders at a larger size than the `text-xs` paragraphs above it ("Key saved in Ptah." also stays visible during the prompt).

## Curated pairs for the PR comment (8)

1. codex-api-key-block-missing-dark-before / -after
2. codex-api-key-block-missing-light-before / -after
3. codex-api-key-block-saved-dark-before / -after
4. codex-api-key-block-saved-light-before / -after
5. codex-api-key-block-remove-confirm-light-after (new, no BEFORE)
6. codex-api-card-saved-light-before / -after
7. cli-matrix-element-dark-before / -after (shows the new "Codex (API)" tile, once Major 1 is settled)
8. codex-signin-panel-light-before / -after (no regression)

Do not post the matrix pair until Major 1 is resolved or explained, and do not post any AFTER image as "ready" until Blocking 1 is fixed.

## Verdict

NEEDS FIX BEFORE READY: Blocking 1 (the Electron app does not start: tsyringe loads before reflect-metadata), Major 1 (codex-api lane not shown as installed in the CLI matrix), Minor 1 and 2. With the start-up patch the new Codex (API) Credentials UI renders correctly in both themes, copy matches L10, and the subscription sign-in panel and Claude cards are not degraded.
