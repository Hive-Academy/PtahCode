# Project Profile — PtahCode (`@ptah-extension/source`)

## Tech Stack

### Languages
- TypeScript 6.0.3 (primary; `tsconfig.base.json`: target ES2022, module esnext, `strict: false`)
- JavaScript / ESM / CJS (scripts, configs: `.js`, `.mjs`, `.cjs`)
- HTML, CSS (Tailwind 3.4 / PostCSS), one SCSS file
- Markdown (documentation, Starlight docs, agent/plugin content)

### Frameworks
- Angular ~22.2.7 (renderer `ptah-extension-webview`, landing page, frontend libs)
- Electron ^44.4.3 (desktop host `apps/ptah-electron`, package name `ptah-desktop`, main `main.mjs`)
- Astro ^7.3.3 + @astrojs/starlight ^0.42.2 (docs app `ptah-docs`)
- Nx 24.0.6 (monorepo build system)
- tsyringe ^4.10.0 (DI), RxJS 7.8.2, zone.js 0.16.3
- Tailwind CSS ^3.4.18, DaisyUI ^4.12.24

### Runtime
- Node.js 24.x (`engines.node`, `.nvmrc` = 24)
- Electron main process (esbuild bundled), worker processes (embedder, search, tree-sitter, voice, etc.)
- SQLite via better-sqlite3 ^13.0.3 + sqlite-vec 0.1.9

## Dependencies

### Production (notable; 70 listed in package.json)
- AI/agents: @anthropic-ai/claude-agent-sdk >=0.3.318, @anthropic-ai/sdk 0.127.0, @agentclientprotocol/sdk 1.7.0, @cursor/sdk ^1.0.13, @modelcontextprotocol/sdk ^1.29.0, @huggingface/transformers 3.8.1, kokoro-js 1.2.1, gpt-tokenizer
- Messaging/bots: @slack/bolt 5.1.0, discord.js 14.28.1, grammy 1.46.0
- Search/web: @tavily/core, exa-js, chrome-remote-interface, chrome-launcher
- Storage/data: better-sqlite3, sqlite-vec, zod 4.6.7, yaml, smol-toml, gray-matter
- Code intelligence: web-tree-sitter ^0.27.0, @vscode/tree-sitter-wasm, graphology, sigma
- UI: @angular/* (common, core, forms, router, aria, ssr, platform-server), @codemirror/*, mermaid, shiki 4.4.3, marked, lucide-angular, gridstack, @pierre/diffs, @hive-academy/angular-gsap
- Infra: @sentry/node, chokidar, @parcel/watcher, croner, ws, axios, bottleneck, ffmpeg-static, lru-cache, ulid, uuid

### Dev (66 listed)
- Build: @nx/* 24.0.6 (angular, esbuild, eslint, jest, js, web, workspace), @angular/build, ng-packagr, esbuild ^0.28.2, electron-builder 26.16.1, @swc/core, @swc-node/register
- Test: jest ^30, jest-preset-angular 17.0.0, ts-jest ^29.4, jest-environment-jsdom/node, @playwright/test ^1.50, @axe-core/playwright
- Lint/format: eslint ^10.11.0, typescript-eslint, angular-eslint 22.6.0, prettier ^3.8.1, husky ^9.1.7, lint-staged ^17.5.1, @commitlint/cli ^21.2.3
- Other: ts-morph ^28, ts-node, svgo, gsap, electron

### Counts
- dependencies: 70, devDependencies: 66, optionalDependencies: 5 (@nx/nx-* native binaries)
- Overrides: lucide-angular, tar, onnxruntime-node 1.24.3, @hono/node-server, @module-federation/dts-plugin

## Stack Summary

```stack-summary
{"items":[
{"kind":"language","name":"TypeScript 6.0.3","evidence":"package.json devDependencies typescript 6.0.3; 9644 tracked .ts files","sourcePhase":"project-profile"},
{"kind":"language","name":"JavaScript (ESM/CJS)","evidence":"58 .js, 132 .mjs, 11 .cjs tracked files (scripts, configs)","sourcePhase":"project-profile"},
{"kind":"framework","name":"Angular 22.2","evidence":"@angular/core ~22.2.7 in package.json; apps/ptah-extension-webview","sourcePhase":"project-profile"},
{"kind":"framework","name":"Electron 44","evidence":"electron ^44.4.3; apps/ptah-electron/electron-builder.yml","sourcePhase":"project-profile"},
{"kind":"framework","name":"Nx 24.0.6","evidence":"nx.json; @nx/* packages 24.0.6","sourcePhase":"project-profile"},
{"kind":"framework","name":"Astro 7 + Starlight","evidence":"astro ^7.3.3, @astrojs/starlight; apps/ptah-docs/astro.config.mjs","sourcePhase":"project-profile"},
{"kind":"framework","name":"Tailwind CSS 3 + DaisyUI 4","evidence":"tailwindcss ^3.4.18, daisyui ^4.12.24; apps/ptah-extension-webview/tailwind.config.js","sourcePhase":"project-profile"},
{"kind":"library","name":"tsyringe","evidence":"tsyringe ^4.10.0 dependency; reflect-metadata","sourcePhase":"project-profile"},
{"kind":"library","name":"RxJS 7.8.2","evidence":"rxjs 7.8.2 in package.json","sourcePhase":"project-profile"},
{"kind":"library","name":"zod 4","evidence":"zod 4.6.7 in package.json","sourcePhase":"project-profile"},
{"kind":"library","name":"better-sqlite3 + sqlite-vec","evidence":"better-sqlite3 ^13.0.3, sqlite-vec 0.1.9; libs/backend/persistence-sqlite","sourcePhase":"project-profile"},
{"kind":"library","name":"Claude Agent SDK","evidence":"@anthropic-ai/claude-agent-sdk >=0.3.318; libs/backend/agent-sdk","sourcePhase":"project-profile"},
{"kind":"library","name":"Model Context Protocol SDK","evidence":"@modelcontextprotocol/sdk ^1.29.0","sourcePhase":"project-profile"},
{"kind":"library","name":"Agent Client Protocol SDK","evidence":"@agentclientprotocol/sdk 1.7.0; libs/backend/acp-runtime","sourcePhase":"project-profile"},
{"kind":"library","name":"web-tree-sitter","evidence":"web-tree-sitter ^0.27.0; apps/ptah-electron/tsconfig.tree-sitter-worker.json","sourcePhase":"project-profile"},
{"kind":"library","name":"discord.js / grammy / @slack/bolt","evidence":"dependencies; libs/backend/bots, messaging-gateway","sourcePhase":"project-profile"},
{"kind":"library","name":"Mermaid / Shiki / CodeMirror","evidence":"mermaid ^11.17.2, shiki 4.4.3, @codemirror/* in package.json","sourcePhase":"project-profile"},
{"kind":"test-tool","name":"Jest 30","evidence":"jest ^30.0.2, jest.config.ts, jest.preset.js, jest-preset-angular 17.0.0","sourcePhase":"project-profile"},
{"kind":"test-tool","name":"Playwright","evidence":"@playwright/test ^1.50.0; apps/ptah-electron-e2e, apps/ptah-landing-page-e2e","sourcePhase":"project-profile"},
{"kind":"test-tool","name":"axe-core","evidence":"@axe-core/playwright ^4.12.1","sourcePhase":"project-profile"},
{"kind":"test-tool","name":"ESLint 10 + Prettier","evidence":"eslint ^10.11.0, eslint.config.mjs, .prettierrc","sourcePhase":"project-profile"},
{"kind":"pattern","name":"Nx monorepo with apps/libs layering","evidence":"nx.json; 97 projects under apps/ and libs/{backend,frontend,shared,web,worker-protocol}","sourcePhase":"project-profile"},
{"kind":"pattern","name":"Worker-process architecture","evidence":"libs/worker-protocol, libs/backend/worker-host, worker-runtime; apps/ptah-electron/worker-host and tsconfig.*-worker.json","sourcePhase":"project-profile"},
{"kind":"pattern","name":"Conventional commits + husky","evidence":".commitlintrc.json, .husky/, .lintstagedrc.mjs","sourcePhase":"project-profile"}
]}
```

## File Structure

```
/
├── apps/            ptah-docs, ptah-electron, ptah-electron-e2e, ptah-extension-webview, ptah-landing-page, ptah-landing-page-e2e
├── libs/
│   ├── backend/     46 libs
│   ├── frontend/    31 libs
│   ├── shared/      shared contracts (src/: index.ts, schemas.ts, lib, angular, mcp-apps-contracts, testing)
│   ├── web/         core, landing, legal, ui
│   └── worker-protocol/
├── plugins/         ptah-angular, ptah-core, ptah-dotnet, ptah-nx-saas, ptah-react
├── tools/           ci, degradation-audit, di-lint, mcp-bench, migration, perf, process-sampler, review-eval, role-census, ui-class-audit
├── scripts/         agent-usage, brand-icons, dev, diagnostics, lib, nav-benchmark, orchestration-skill, perf, windows-hide-patch, verify.mjs, etc.
├── docs/            design-system, development
├── assets/          tree-sitter
├── __mocks__/, type-dts/ (vscode mocks/types)
├── .github/workflows/  ci, connectors-probe, content-manifest, decision-model-live-eval, deploy-docs, deploy-landing, electron-e2e, mcp-bench, model-lists-probe, nightly-coverage, publish-electron, semgrep, sync-release-branch, webview-e2e
└── .husky/
```

### Tracked files by type (git ls-files; total 16,509)
| Ext | Count |
|---|---|
| .md | 5201 |
| .ts | 9644 |
| .json | 544 |
| .mjs | 132 |
| .html | 112 |
| .css | 64 |
| .js | 58 |
| .cjs | 11 |
| .yml/.yaml | 20 |
| .scss | 1 |
| .tsx / .py | 0 |

## Entry Points & Configuration

### Entry points
- `apps/ptah-electron/src/main.ts` (Electron main), `src/preload.ts` (preload); dirs: activation, di, ipc, services, windows, menu, replay, usage-import
- Worker entries configured via `tsconfig.{embedder,integrity,search,state-storage,tree-sitter,usage-import,voice,wal-checkpoint}-worker.json`, `tsconfig.worker-host.json`, `tsconfig.workspace-watch-host.json`; `apps/ptah-electron/worker-host/`
- `apps/ptah-extension-webview/src` (Angular renderer), `apps/ptah-landing-page/src`, `apps/ptah-docs/src` (Astro)
- `libs/shared/src/index.ts`

### Configuration files
- Root: `nx.json`, `tsconfig.base.json`, `jest.config.ts`, `jest.preset.js`, `eslint.config.mjs`, `eslint.angular.config.mjs`, `eslint.spec-change-detection.mjs`, `.prettierrc`, `.prettierignore`, `.editorconfig`, `.commitlintrc.json`, `.lintstagedrc.mjs`, `.markdownlint.json`, `.npmrc`, `.nvmrc`, `.nxignore`, `.gitattributes`, `.coderabbit.yaml`, `.sonarcloud.properties`, `content-manifest.json`, `agent-pack-manifest.json`
- Electron: `esbuild.config.cjs`, `electron-builder.yml`, `electron-builder.local-production.cjs`, `jest.config.ts`, `jest.setup.ts`, `esbuild-plugins/`
- Webview/landing: `tailwind.config.js`, `postcss.config.js`, `project.json`, `tsconfig.app.json`
- Docs: `apps/ptah-docs/astro.config.mjs`
- Playwright: `apps/ptah-electron-e2e/*.config.ts`, `apps/ptah-landing-page-e2e/playwright.config.ts`
- Docs/guides: `CLAUDE.md`, `CONTRIBUTING.md`, `CONVENTIONS.md`, `DESIGN.md`, `PRODUCT.md`, `SECURITY.md`, `README.md`

### Environment
- No `.env*` files at root; CI/workflow config in `.github/workflows/`; `scripts/verify.mjs` env vars: `PTAH_VERIFY_SLOTS`, `PTAH_VERIFY_MIN_FREE_GB`, `PTAH_VERIFY_SETTLE_SEC`, `PTAH_VERIFY_LINT_PARALLEL`

## Monorepo Structure
- Tool: Nx 24.0.6 (`nx.json`, `parallel: 1`, shared cache `~/.nx/<workspace-id>/`), npm (package-lock.json); 97 projects
- Apps:
  - `ptah-electron` — Electron desktop host
  - `ptah-extension-webview` — Angular renderer for Electron
  - `ptah-landing-page` — Angular landing site
  - `ptah-docs` — Astro Starlight docs
  - `ptah-electron-e2e`, `ptah-landing-page-e2e` — Playwright e2e
- Backend libs (`libs/backend/`, 46): acp-runtime, agent-generation, agent-sdk, auth-providers, auth-providers-tokens, bots, cli-agent-runtime, cli-engine, codex-runtime, cron-scheduler, gateway-chat-bridge, harness-sync, lane-outcomes, lane-routing, memory-contracts, memory-curator, messaging-gateway, output-styles, persistence-sqlite, platform-cli, platform-core, platform-electron, plugin-marketplace, provider-session-contracts, remote-machines, review-contracts, review-core, review-github, rpc-handlers, session-organization, settings-core, skill-synthesis, task-end-hook, task-specs, thoth-runtime, tool-output-reducers, usage-analytics, user-layer-composition, voice-contracts, voice-providers, vscode-core, vscode-lm-tools, windows-job-native, worker-host, worker-runtime, workspace-intelligence
- Frontend libs (`libs/frontend/`, 31): bots-ui, canvas, chat, chat-execution-tree, chat-routing, chat-state, chat-streaming, chat-types, chat-ui, command-center, core, cron-scheduler-ui, dashboard, declarative-dashboard, git-ui, machines-ui, markdown, marketplace, mcp-apps-page, memory-curator-ui, messaging-gateway-ui, notification-center, onboarding, review-runs-ui, setup-wizard, skill-synthesis-ui, tasks-ui, thoth-shell, ui, webview-e2e-harness, workspace-indexing
- Shared: `libs/shared` (contracts, zod schemas), `libs/worker-protocol`
- Web libs: `libs/web/{core,landing,legal,ui}`
- Plugins (content): `plugins/{ptah-angular,ptah-core,ptah-dotnet,ptah-nx-saas,ptah-react}`
- Tooling: `tools/*` (di-lint, mcp-bench, review-eval, etc.)

## Language Distribution (tracked source-like files, excluding .md)
| Language | Files | Approx % |
|---|---|---|
| TypeScript | 9644 | ~92.5% |
| JSON | 544 | ~5.2% |
| JS/MJS/CJS | 201 | ~1.9% |
| HTML | 112 | (<1.1%) |
| CSS/SCSS | 65 | (<0.7%) |

(Percentages relative to ~10,566 non-markdown code/config files of these types; Markdown: 5,201 files tracked.)
