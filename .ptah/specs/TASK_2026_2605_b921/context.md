# Canvas running-session cap as a user setting

Release v2.1.5 item. The canvas running-session cap was a fixed 9. It is now the advanced
setting `canvas.maxRunningSessions` (whole number 0 to 50, default 15, 0 = no limit).

- Declared in `ADVANCED_SETTINGS` (libs/shared advanced-settings.types.ts), new group `canvas`
  ("Canvas sessions"), routed to `~/.ptah/settings.json` via `FILE_BASED_SETTINGS_KEYS`.
- Rendered in Settings, Context Management, below Background query limits.
- Read by `CanvasRunningCapService` (libs/frontend/canvas) with `settings:get`; re-read when the
  canvas surface becomes active. Invalid or unset value gives 15. A failed read keeps the old limit.
- The backend `ptah.agentSessions.maxConcurrent` setting is a different limit and is unchanged.
