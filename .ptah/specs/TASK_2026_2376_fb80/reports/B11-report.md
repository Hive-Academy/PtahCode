# B11 — Worker helper package assertions

B11 source and configuration acceptance passed. The Debian payload still needs inspection.

## Changed files

- [electron-builder.yml](../../../../apps/ptah-electron/electron-builder.yml) stages both B10 files alongside the worker launcher and unit in Linux `resources/bin/` and sets the Debian FPM payload owner and group to root.
- [worker-host-packaging.spec.ts](../../../../apps/ptah-electron/src/config/worker-host-packaging.spec.ts) reads the builder YAML and resolves the actual staged source files relative to the Electron builder project directory. It checks the `/opt/Ptah/resources/bin` destination, Debian ownership arguments, regular source files, helper-to-core invocation, and Git modes `100755` for the helper and `100644` for the core. It retains the launcher, unit, and RunAsNode checks and checks the controller reporter's separate source and destination.

## Decisions

- Used the existing Linux resource filter and Debian FPM ownership options. A new staging hook would require another production file and duplicate the normal copy path. The installed builder passes `deb.fpm` arguments to FPM and maps the application tree to `/opt/<productName>`. FPM applies the requested ownership across payload entries, including directories. The YAML change is reversible. [FPM Debian implementation](https://github.com/jordansissel/fpm/blob/v1.9.3/lib/fpm/package/deb.rb)
- Checked Git modes and POSIX executability because working-tree metadata varies with checkout platform and umask. Git recorded the helper as executable and the core as non-executable. The current worktree had mode 0755 for the helper and 0664 for the core. A standard Linux release checkout with umask 0022 supplies 0755 and 0644 respectively.

## Checks

- **PASS** `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/config/worker-host-packaging.spec.ts`. Four tests passed. [Jest log](../../../tmp/B11-jest.log)
- **PASS with warning** `npx eslint apps/ptah-electron/electron-builder.yml apps/ptah-electron/src/config/worker-host-packaging.spec.ts`. The TypeScript spec passed. The ESLint configuration excludes YAML, which the Jest spec parsed. [ESLint log](../../../tmp/B11-eslint.log)
- **Unavailable** Scoped `ptah_get_diagnostics` exceeded its 1024 MB TypeScript memory limit. [Diagnostics log](../../../tmp/B11-diagnostics.log)

The lane verification followed the focused-check rules in [CLAUDE.md](../../../../CLAUDE.md).

## Residual risks

The lane ran no package target and inspected no built `.deb`. Record that gap in the PR and check the produced payload with `dpkg-deb --contents` when available. Confirm root:root and 0755 for the wrapper, root:root with no group/world write for the core and package-owned parent directories, and a regular file or directory at each expected path. A release checkout or staging environment with a permissive umask can preserve group-write bits, so the Git assertions establish source intent only.

Token usage: unavailable.
