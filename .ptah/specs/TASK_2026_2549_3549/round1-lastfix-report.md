# Round 1 last-fix report

## Changes

- A. `host-profile/manifest.ts:647` assigns `provider:piSettings` to the default-off capability. Electron enables it in `rpc-host-profile.ts:59` and registers one handler through phase 4. `host-profile/pi-settings-rpc-handlers.ts:19` checks the desktop source before resolving the optional settings service. Unsupported hosts and early desktop calls receive the unavailable result. CLI and worker profiles exclude the method.
- B1. `di/pi/pi-prompt.ts:15` raises the small profile to 3,300. Lines 147–173 preserve the 1.3 factor, trim memory, skills and rules in order, and check required instructions against the actual window and output reserve. Both captured provider request formats fit with a role, near-limit rules, 40 skills, a 32,768-token window and 4,096 reserved for output.
- M1. `provider-session-chat-adapter.ts:341` preserves an open Pi chat’s permission on typed commands. The closed-session path at line 308 still prepares and applies the current permission. Tests exercise Pi, Antigravity, Copilot and Kimi.
- Minors 1 and 2. `di/pi/pi-composition.ts:335` invalidates pending effects on mode change and returns a retry explanation to the model. `di/pi/pi-gate.ts:236` keeps reads, questions and command expansion on the session lifetime. At line 363 a dispatched fetch can finish, while pending approvals and new fetch hops still require current authorization.
- Chatfix join. `chat/session/live-turn-settings.ts:46` suppresses the unsupported-option warning for inherited effort. Explicit config refusals, model errors and ordinary failures retain their existing handling.

## Changed files

- Electron src: `rpc-host-profile.ts`, `di/{phase-4-handlers,provider-session-composition,rpc-surface.spec}.ts`, `di/pi/{pi-composition,pi-gate,pi-prompt}.ts` and their three specs.
- RPC handlers lib: `host-profile/{capabilities,host-profile,index,manifest,manifest.spec,pi-settings-rpc-handlers}.ts` and `chat/session/live-turn-settings{,.spec}.ts`.
- CLI engine lib: `rpc/{expected-absent,rpc-surface.spec}.ts`. Agent SDK lib: `provider-session/provider-session-chat-adapter{,.spec}.ts`. Worker capability expectations derive from the host profile and required no edits.

## Verification

- Electron: 24 suites, 760 tests passed, including all Pi specs. All five DI suites (188 tests) passed again after moving the handler into the shared library.
- RPC handlers: five suites, 148 tests passed and one config test skipped. CLI surface: 20 passed. Agent SDK adapter: 83 passed. Worker runtime and worker host: four tests passed across three suites.
- TypeScript: all eight app/lib and spec configurations for Electron, RPC handlers, CLI engine and agent SDK passed with `--noEmit`.
- ESLint: zero errors, four warnings across the changed files. Three files exceed the length limit and the adapter spec has a non-null assertion at line 356.

## Joins and open points

The chatfix join is complete. Renderer approval-card work belongs to the separate M2 lane. No outstanding last-fix items. Verification used fixtures and captured requests. Live Electron startup and real model inference were outside the permitted checks.
