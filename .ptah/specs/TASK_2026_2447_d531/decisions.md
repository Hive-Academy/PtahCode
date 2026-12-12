# Decisions — TASK_2026_2447_d531

| # | Decision | Evidence |
| - | -------- | -------- |
| 1 | Type DOCUMENTATION, depth Minimal, single phase `visual-review` run by the orchestrator. | The request names the phase kind; no product code changes; one app session. |
| 2 | No CLI lanes. | A lane cannot drive the same running Electron window; the pass is sequential. |
| 3 | Drive the app over CDP (`--remote-debugging-port=9333`) with Playwright `connectOverCDP`. | The `ptah_browser_*` tools start their own Chromium and cannot attach to Electron. The request asks for `npm run electron:launch`, which forwards extra args to Electron. |
| 4 | Use only state that already exists in the Ptah Dev profile. Enter no credentials. | Request rule: never enter, copy or read real keys or token files. |
| 5 | Also run `nx run ptah-electron:copy-renderer-dev` under the verify lock. | `build-dev` wrote no `renderer/index.html`; the app cannot load without it. It is part of the approved dev build. |
| 6 | Do not add a named Claude account or a Codex key, and do not save a main-agent change. | Adding an account starts a real sign-in; a saved provider change alters the Dev profile. #1731 note and the Codex API-key state are reported as not reached. |
| 7 | Rate D1 (sibling-copy badge on 475/480 cards) Moderate, no issue. | Follows the 0f.2 design; no data loss or wrong action; issue rule is Serious or worse. |
| 8 | Commit cropped screenshots only. | Full-window captures show local home paths in chat text. |
| 10 | Do not force-add the screenshots (`git add -f`). Keep them in the worktree. | `.gitignore:124` `.ptah/specs/**/*.png` with the comment "Screenshots stay local: they are large binary evidence, not history." The brief asked to commit them; the repository rule wins unless the user says otherwise. |
| 9 | No independent code review. | The task changes no code (lean rule 3: docs-only work gets no review). |
