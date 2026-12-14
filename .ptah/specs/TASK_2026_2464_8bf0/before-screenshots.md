# Settings > Providers before changes

36 JPEGs across six viewports. The new [Connections captures](#connections-cards-before) show eight resolved cards and the Claude (API) Credentials drawer. The original 24 gate images cover Lanes.

## Commands

From the worktree root, with output in `.ptah/tmp/providers-before-shots.log`.

```bash
mkdir -p .ptah/tmp .ptah/specs/TASK_2026_2464_8bf0/screens
node scripts/verify.mjs --exec --task providers-before-build -- npx nx run-many -t build-dev,copy-renderer-dev -p ptah-electron > .ptah/tmp/providers-before-shots.log 2>&1
PTAH_SHOT_DIR=.ptah/specs/TASK_2026_2464_8bf0/screens PTAH_SHOT_SUFFIX=before PTAH_SHOT_THEMES=dark,light PTAH_SHOT_WIDTHS=1200,800,560 node scripts/verify.mjs --exec --task providers-before-shots -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts settings-providers-gate.shot >> .ptah/tmp/providers-before-shots.log 2>&1
```

Directory creation and both Nx targets succeeded. The first capture exited 1 before any screenshot with `electron.launch: Process failed to launch!` and `Missing X server or $DISPLAY`. Display and executable checks found no usable default display or installed Xvfb. I extracted Xvfb locally and retried with a temporary display.

```bash
(cd .ptah/tmp && apt-get download xvfb >> providers-before-shots.log 2>&1 && dpkg-deb -x xvfb*.deb providers-x)
.ptah/tmp/providers-x/usr/bin/Xvfb :2464 -screen 0 1920x1200x24 -nolisten tcp >> .ptah/tmp/providers-before-shots.log 2>&1 &
display_pid=$!
trap 'kill "$display_pid"' EXIT
sleep 1
kill -0 "$display_pid" && DISPLAY=:2464 PTAH_SHOT_DIR=.ptah/specs/TASK_2026_2464_8bf0/screens PTAH_SHOT_SUFFIX=before PTAH_SHOT_THEMES=dark,light PTAH_SHOT_WIDTHS=1200,800,560 node scripts/verify.mjs --exec --task providers-before-shots -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts settings-providers-gate.shot >> .ptah/tmp/providers-before-shots.log 2>&1
```

The retry passed in 25.5 seconds. Log filtering confirmed the launch failure and final pass. `ls -1 .ptah/specs/TASK_2026_2464_8bf0/screens/` listed 24 JPEGs and `metrics-before.json`. A Python/Pillow check decoded all 24 and verified each filename width and 1100 px height.

## Images

| File | Theme | Width | What it shows |
|---|---|---:|---|
| [providers-defaults-dark-1200-before.jpg](screens/providers-defaults-dark-1200-before.jpg) | dark | 1200 | Main agent checking, Connections loading, Lanes below |
| [providers-defaults-dark-560-before.jpg](screens/providers-defaults-dark-560-before.jpg) | dark | 560 | Ptah CLI Defaults button and three install cards |
| [providers-defaults-dark-800-before.jpg](screens/providers-defaults-dark-800-before.jpg) | dark | 800 | Ptah CLI Defaults button and three install cards |
| [providers-defaults-light-1200-before.jpg](screens/providers-defaults-light-1200-before.jpg) | light | 1200 | Ptah CLI Defaults button and three install cards |
| [providers-defaults-light-560-before.jpg](screens/providers-defaults-light-560-before.jpg) | light | 560 | Ptah CLI Defaults button and three install cards |
| [providers-defaults-light-800-before.jpg](screens/providers-defaults-light-800-before.jpg) | light | 800 | Ptah CLI Defaults button and three install cards |
| [providers-instance-detail-dark-1200-before.jpg](screens/providers-instance-detail-dark-1200-before.jpg) | dark | 1200 | Synthetic Lane expanded |
| [providers-instance-detail-dark-560-before.jpg](screens/providers-instance-detail-dark-560-before.jpg) | dark | 560 | Synthetic Lane expanded |
| [providers-instance-detail-dark-800-before.jpg](screens/providers-instance-detail-dark-800-before.jpg) | dark | 800 | Synthetic Lane expanded |
| [providers-instance-detail-light-1200-before.jpg](screens/providers-instance-detail-light-1200-before.jpg) | light | 1200 | Synthetic Lane expanded |
| [providers-instance-detail-light-560-before.jpg](screens/providers-instance-detail-light-560-before.jpg) | light | 560 | Synthetic Lane expanded |
| [providers-instance-detail-light-800-before.jpg](screens/providers-instance-detail-light-800-before.jpg) | light | 800 | Synthetic Lane expanded |
| [providers-lanes-dark-1200-before.jpg](screens/providers-lanes-dark-1200-before.jpg) | dark | 1200 | Collapsed Lanes table |
| [providers-lanes-dark-560-before.jpg](screens/providers-lanes-dark-560-before.jpg) | dark | 560 | Collapsed Lanes table |
| [providers-lanes-dark-800-before.jpg](screens/providers-lanes-dark-800-before.jpg) | dark | 800 | Collapsed Lanes table |
| [providers-lanes-light-1200-before.jpg](screens/providers-lanes-light-1200-before.jpg) | light | 1200 | Collapsed Lanes table |
| [providers-lanes-light-560-before.jpg](screens/providers-lanes-light-560-before.jpg) | light | 560 | Collapsed Lanes table |
| [providers-lanes-light-800-before.jpg](screens/providers-lanes-light-800-before.jpg) | light | 800 | Collapsed Lanes table |
| [providers-system-detail-dark-1200-before.jpg](screens/providers-system-detail-dark-1200-before.jpg) | dark | 1200 | Codex expanded |
| [providers-system-detail-dark-560-before.jpg](screens/providers-system-detail-dark-560-before.jpg) | dark | 560 | Codex expanded |
| [providers-system-detail-dark-800-before.jpg](screens/providers-system-detail-dark-800-before.jpg) | dark | 800 | Codex expanded |
| [providers-system-detail-light-1200-before.jpg](screens/providers-system-detail-light-1200-before.jpg) | light | 1200 | Codex expanded |
| [providers-system-detail-light-560-before.jpg](screens/providers-system-detail-light-560-before.jpg) | light | 560 | Codex expanded |
| [providers-system-detail-light-800-before.jpg](screens/providers-system-detail-light-800-before.jpg) | light | 800 | Codex expanded |

## Build and harness notes

- No assertion failed. The unchanged `before` branch omits the Lane-cell width and select overlay checks. These widths run layout captures only. The dark 1824 and 600 interaction runs, including popovers, Claude Test, permission menus and field help, were outside the requested matrix.
- For comparison, rebuild both targets and run the same isolated real-backend configuration with `PTAH_SHOT_SUFFIX=after`, matching themes, sizes, display, CLI installations, synthetic instance, masking and JPEG settings. Match scroll position and loading state by eye, especially for dark 1200 defaults.

## Current state observed

In the original gate run, dark 1200 defaults shows “Checking...” and “Loading the provider catalog...” with zero visible Connections cards. The other gate views omit that list. Use the separate Connections captures below for vendor comparisons.

Lanes shows “6 of 7 enabled”. The six CLI agents have logos. Codex, Antigravity, Grok, Kimi and Claude say “Installed”. Cursor says “Needs API key” with “Sign in”. Synthetic Lane shows an icon and “Installed”. The separate **Add more CLI agents** cards use single initials for Copilot (C), OpenCode (O) and Pi (P).

| Theme | Width | CLI install cards | Badge | Status on each |
|---|---:|---|---|---|
| dark | 1200 | 3, one row | C, O, P | Not installed |
| dark | 800 | 3, two above Pi | C, O, P | Not installed |
| dark | 560 | 3, two above Pi | C, O, P | Not installed |
| light | 1200 | 3, one row | C, O, P | Not installed |
| light | 800 | 3, two above Pi | C, O, P | Not installed |
| light | 560 | 3, two above Pi | C, O, P | Not installed |

At 800 and 560 px, the defaults shots show all three cards. Pi falls below the lanes screenshot. The Settings sidebar remains at 800 px and disappears at 560 px.

## Connections cards (before)

**Yes, all six list images show all eight resolved provider cards.** The header shows “4 configured” and “9 available in catalog”. At 1200 px, most statuses sit to the right. At 800 and 560 px they wrap below the provider description. All six drawers show Claude (API) on Credentials without key entry.

| File | Theme | Width | Cards visible | Avatar or logo | Status text |
|---|---|---:|---|---|---|
| [providers-cards-dark-1200-before.jpg](screens/providers-cards-dark-1200-before.jpg) | dark | 1200 | 8 | Two initials each | Needs API key ×3, Sign-in required ×1, Not checked ×1, Connected ×2, Not installed ×1 |
| [providers-drawer-dark-1200-before.jpg](screens/providers-drawer-dark-1200-before.jpg) | dark | 1200 | 1 selected, list obscured | CA | No key stored |
| [providers-cards-dark-800-before.jpg](screens/providers-cards-dark-800-before.jpg) | dark | 800 | 8 | Two initials each | Needs API key ×3, Sign-in required ×1, Not checked ×1, Connected ×2, Not installed ×1 |
| [providers-drawer-dark-800-before.jpg](screens/providers-drawer-dark-800-before.jpg) | dark | 800 | 1 selected, list obscured | CA | No key stored |
| [providers-cards-dark-560-before.jpg](screens/providers-cards-dark-560-before.jpg) | dark | 560 | 8 | Two initials each | Needs API key ×3, Sign-in required ×1, Not checked ×1, Connected ×2, Not installed ×1 |
| [providers-drawer-dark-560-before.jpg](screens/providers-drawer-dark-560-before.jpg) | dark | 560 | 1 selected, list obscured | CA | No key stored |
| [providers-cards-light-1200-before.jpg](screens/providers-cards-light-1200-before.jpg) | light | 1200 | 8 | Two initials each | Needs API key ×3, Sign-in required ×1, Not checked ×1, Connected ×2, Not installed ×1 |
| [providers-drawer-light-1200-before.jpg](screens/providers-drawer-light-1200-before.jpg) | light | 1200 | 1 selected, list obscured | CA | No key stored |
| [providers-cards-light-800-before.jpg](screens/providers-cards-light-800-before.jpg) | light | 800 | 8 | Two initials each | Needs API key ×3, Sign-in required ×1, Not checked ×1, Connected ×2, Not installed ×1 |
| [providers-drawer-light-800-before.jpg](screens/providers-drawer-light-800-before.jpg) | light | 800 | 1 selected, list obscured | CA | No key stored |
| [providers-cards-light-560-before.jpg](screens/providers-cards-light-560-before.jpg) | light | 560 | 8 | Two initials each | Needs API key ×3, Sign-in required ×1, Not checked ×1, Connected ×2, Not installed ×1 |
| [providers-drawer-light-560-before.jpg](screens/providers-drawer-light-560-before.jpg) | light | 560 | 1 selected, list obscured | CA | No key stored |

## Card inventory

[The inventory](screens/cards-inventory-before.json) contains six matching sets of eight cards, plus the drawer ID `anthropic` and selected tab Credentials for each viewport. All 48 marks have `hasSvg: false`. The table joins line breaks in status text.

| Connection ID | Visible title | Mark | Status text |
|---|---|---|---|
| `anthropic` | Claude (API) | CA initials | Needs API key |
| `claude-cli` | Claude (subscription) | CS initials | Main agent · Needs attention · Sign-in required |
| `gemini-api` | Antigravity (API) | AA initials | Needs API key |
| `antigravity-cli` | Antigravity (subscription) | AS initials | Not checked |
| `codex-api` | Codex (API) | CA initials | Needs API key |
| `openai-codex` | Codex (subscription) | CS initials | Connected |
| `copilot-cli` | GitHub Copilot | GC initials | Not installed |
| `kimi-cli` | Kimi Code | KC initials | Connected |

## New harness

`settings-providers-cards.shot.ts` uses the isolated real RPC fixture without seeding a CLI lane. It waits for `aria-busy="false"` on `providers-connections-card` and a visible first card, scrolls Connections to the top, masks the OS username and saves quality-70 JPEGs. It opens `anthropic` or the first available card and selects Credentials if available. The inventory reads only card labels, mark information, IDs and tab names.

The warm build passed the following capture and typecheck commands. The capture used the temporary Xvfb setup above. The log recorded one pass in 15.0 seconds. `ls -l .ptah/specs/TASK_2026_2464_8bf0/screens/providers-{cards,drawer}-*-before.jpg` confirmed 12 new JPEGs ranging from 20,426 to 110,610 bytes.

```bash
DISPLAY=:2464 PTAH_SHOT_DIR=.ptah/specs/TASK_2026_2464_8bf0/screens PTAH_SHOT_SUFFIX=before PTAH_SHOT_THEMES=dark,light PTAH_SHOT_WIDTHS=1200,800,560 node scripts/verify.mjs --exec --task providers-cards-before-shots -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts settings-providers-cards.shot >> .ptah/tmp/providers-cards-before-shots.log 2>&1
node scripts/verify.mjs --exec --task providers-cards-typecheck -- npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json > .ptah/tmp/providers-cards-typecheck.log 2>&1
```

For the after pass, use the updated Electron bundle, the same isolated fixture and CLI environment, and a running temporary Xvfb display. Keep the 1100 px height and scale factor 1. Run from the repository root with the after suffix to preserve this baseline.

```bash
DISPLAY=:2464 PTAH_SHOT_DIR=.ptah/specs/TASK_2026_2464_8bf0/screens PTAH_SHOT_SUFFIX=after PTAH_SHOT_THEMES=dark,light PTAH_SHOT_WIDTHS=1200,800,560 node scripts/verify.mjs --exec --task providers-cards-after-shots -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts settings-providers-cards.shot > .ptah/tmp/providers-cards-after-shots.log 2>&1
```
