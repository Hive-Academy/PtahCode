# Context: Sentry error reporting opt-in (#1695)

## Where the code is

- DSN define: `apps/ptah-electron/esbuild.config.cjs` (`__SENTRY_DSN__`, prod only)
- Init: `apps/ptah-electron/src/activation/bootstrap.ts` (formerly unconditional)
- Service: `libs/backend/vscode-core/src/services/sentry.service.ts`
  (every capture is already a no-op before `initialize`)

## How a persisted setting reaches bootstrap

1. `registerElectronSettings(container)` (`libs/backend/platform-electron/src/settings/electron-settings-registration.ts`)
   wires `SETTINGS_TOKENS.SETTINGS_STORE` over `ElectronWorkspaceProvider.fileSettings`
   (`PtahFileSettingsManager`, `~/.ptah/settings.json`).
2. The renderer writes a file-based key through `settings:set`
   (`libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts`),
   which calls `IWorkspaceProvider.setConfiguration`; for a key in
   `FILE_BASED_SETTINGS_KEYS` that writes the same `PtahFileSettingsManager`
   and fires `onDidChangeConfiguration`.
3. Bootstrap reads the key after settings registration and before the old
   Sentry init block, and subscribes to `onDidChangeConfiguration` so the
   toggle applies without a restart (the tray watches the same manager in
   `apps/ptah-electron/src/main.ts`).

## Setting surface

- `FILE_BASED_SETTINGS_KEYS` / `FILE_BASED_SETTINGS_DEFAULTS`
  (`libs/backend/platform-core/src/file-settings-keys.ts`)
- `ADVANCED_SETTINGS` (`libs/shared/src/lib/types/advanced-settings.types.ts`):
  the table the Settings advanced groups render, validate `settings:set`
  values with, and derive file defaults from.
- Settings page Advanced tab: `libs/frontend/chat/src/lib/settings/advanced-settings.component.ts`

## Constraints

- Registry-backed store: the Electron bootstrap reads through
  `IWorkspaceProvider`, so `sentry.enabled` must be registered as file-based.
- Electron is the only host that calls `SentryService.initialize`.
- No secrets, prompts or file contents in reports; the workspace path is
  already hashed (`SentryService.hashWorkspacePath`).
