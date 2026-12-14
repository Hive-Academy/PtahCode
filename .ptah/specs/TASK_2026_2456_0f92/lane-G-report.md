# Batch G · Command Center Electron captures

Run these commands in order from the worktree root under the coordinator's memory lock. The design preview config selects .shot.ts files. The standard e2e config only discovers .spec.ts files in src/specs.

```sh
node scripts/verify.mjs --exec --task command-center-main -- npx nx run ptah-electron:build-dev
node scripts/verify.mjs --exec --task command-center-renderer -- npx nx run ptah-electron:copy-renderer-dev
node scripts/verify.mjs --exec --task command-center-nodes -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts command-center-nodes.shot.ts --grep 'Command Center atmospheric nodes'
```

The test writes full-window PNGs to `.ptah/specs/TASK_2026_2456_0f92/electron-screenshots/`. It uses the docs shooter's window sizing and motion helpers, the accessibility harness theme helper and Playwright's PNG writer. The docs shoot() function targets the public docs WebP directory.

- `after-dark-motion.png` uses anubis with normal motion.
- `after-dark.png` and `after-dark-hover.png` use anubis with reduced motion. The hover capture waits for the Approve rollout tooltip.
- `after-light.png` uses anubis-light with reduced motion after the tooltip closes.

## Seed and assertions

The spec opens New session and binds the root to a fixture UUID. Persisted-only children all receive the label “Child session” in work-projection.ts. The fixture therefore calls the public tab manager methods through the development renderer’s Angular component hook, then pushes agent-monitor spawn and exit events through UiDriver. The session list is empty to isolate the fixture. No live provider calls or chat turns are needed.

| Displayed child | Provider | Renderer input | Expected state |
| --- | --- | --- | --- |
| Build artifacts | openrouter | CLI running | running |
| Review #1234 | codex-cli | tab fresh | starting |
| Approve rollout | anthropic | tab awaiting-background | awaiting input |
| Release notes | openai | CLI completed | completed |
| Smoke tests | grok | CLI failed | failed |
| Deploy preview | ollama | CLI stopped | cancelled |
| Cross-platform accessibility audit | cursor | tab loaded | idle |
| Review #5678 | copilot | tab draft | queued |
| Collect metrics | kimi | CLI starting | unknown |

The two Review labels intentionally share a base name. Their UUID suffixes produce distinct chips through the real collision logic. The spec checks for one root, ten plates, each child's state in its accessible label and a visible #1234 chip. CLI starting currently falls through workStateForStatus to unknown. A future explicit mapping will require a new unknown input.

## Verification and open risk

- Passed `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json`. This config excludes design-preview. A separate in-memory TypeScript no-emit check using the same compiler options and just the two new entry files also passed.
- Passed `npx eslint apps/ptah-electron-e2e/src/design-preview/command-center-nodes.*.ts`. Ptah diagnostics reported zero errors or warnings.
- Builds and Playwright were reserved for the coordinator. No PNGs were generated or visually reviewed in this lane. Confirm Angular dev hook availability, agent event delivery and plate visibility at the harness window size. Compare the captures with prototype/dark.png and prototype/light.png.
