# Safety gap 1

SessionSpawnerService.stop now marks the child stopped and releases its resources before awaiting lane stops. Completion notices therefore see the stopped registry entry. The shared liveLaneIds helper matches live tracked lanes against the latest child tab and SDK IDs. Each stop runs independently under Promise.allSettled. A rejection is logged per lane, and the summary counts successful stops only.

Only session-spawner.service.ts changed in source. Specs, stop options and host shutdown are unchanged.

## Focused verification

- Jest passed all 1,082 tests in all 5 requested suites (service, succession, start guard, auto-clear and child close), including “stops only live child lanes across both ids even if one stop rejects”.
- Runtime library tsc --noEmit passed with exit code 0.
- ESLint exited 0 with 0 errors and 1 max-lines warning (4,659 lines against 700). The module-boundaries rule was skipped because no cached project graph was available.

Logs are in .ptah/tmp/gap1-{jest,tsc,eslint}.log.
