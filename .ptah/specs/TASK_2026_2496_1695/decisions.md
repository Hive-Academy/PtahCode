# Decisions: TASK_2026_2496_1695 (Sentry opt-in)

## D1. Setting key `sentry.enabled`, file-based, default off

- Options: `sentry.enabled` vs a generic `telemetry.errorReportsEnabled`.
- Evidence: sibling feature switches are named after the subsystem that owns
  them (`cron.enabled`, `gateway.enabled`, `memory.enabled`,
  `skills.telemetry.enabled`), and the code and README speak of Sentry. The key
  is registered in `FILE_BASED_SETTINGS_KEYS`
  (`libs/backend/platform-core/src/file-settings-keys.ts`) and described once in
  `ADVANCED_SETTINGS` (`libs/shared/src/lib/types/advanced-settings.types.ts`),
  from which `FILE_BASED_SETTINGS_DEFAULTS` derives `false`.
- Decision: `sentry.enabled: boolean`, default `false`.
- Reversible: yes (a rename is a settings migration).

## D2. Gate the one init call in the Electron bootstrap; keep the DSN build-time

- Options: remove the DSN define from `esbuild.config.cjs`, or keep it and gate
  `SentryService.initialize`.
- Evidence: `SentryService.initialize` is called from exactly one place,
  `apps/ptah-electron/src/activation/bootstrap.ts`. Every capture method is
  already a no-op before `initialize`, so gating the init is enough for "sends
  nothing".
- Decision: keep `__SENTRY_DSN__` as the destination and gate initialization on
  the setting in `wireErrorReporting`
  (`apps/ptah-electron/src/activation/error-reporting.ts`). An empty DSN
  (development builds) still means nothing starts.
- Reversible: yes.

## D3. Apply the toggle without a restart

- Options: require a restart (the Motion preference does), or react live.
- Evidence: `IWorkspaceProvider.onDidChangeConfiguration` fires for every
  `settings:set` write of a file-based key
  (`libs/backend/platform-electron/src/implementations/electron-workspace-provider.ts`
  `setConfiguration`), and the tray already watches the same settings manager
  (`apps/ptah-electron/src/main.ts`). `SentryService.shutdown()` already closes
  the client.
- Decision: subscribe in the bootstrap; on enables initialize, off calls
  `shutdown()`. `SentryService.shutdown` now clears its `initialized` flag
  before the close settles so a quick re-enable can start a new client.
- Reversible: yes.

## D4. Where the toggle lives

- Options: a dedicated RPC pair and card (like go vet consent), the theme
  popover (like Motion), or the Settings advanced-groups table.
- Evidence: the Advanced tab is the Settings surface for general app
  preferences and already renders `ADVANCED_SETTINGS` groups generically
  (`libs/frontend/chat/src/lib/settings/advanced-settings.component.ts`); the
  generic group gives validation on `settings:set` and the page's own row,
  toggle and toast patterns for free.
- Decision: a new `privacy` group with `sentry.enabled`, rendered as a Privacy
  section in the Advanced tab, Electron only (the only host that initializes
  Sentry). No new RPC method.
- Reversible: yes.

## D5. First-launch prompt is a follow-up

- The issue offers "ask once on first launch, or add a toggle". A one-time
  prompt needs a consent dialog, a "decided" marker and copy review; the toggle
  already makes the default safe (nothing is sent). Recorded as follow-up work,
  not implemented here.

## D6. Trace sample rate unchanged

- `SentryService.resolveTracesSampleRate` keeps 0.1 in production and 1.0 in
  development for builds that opt in. The opt-in decides whether tracing runs
  at all; the rate only applies once the user has chosen to send reports.
