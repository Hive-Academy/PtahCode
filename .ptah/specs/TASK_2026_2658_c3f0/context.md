# Remove the error reporting service

## Goal

Remove the error reporting SDK from the project. Errors stay in the local log. The desktop app no
longer sends error reports, traces or breadcrumbs.

Closes #1695.

## Plan

1. Remove the `@sentry/node` package from the root, Electron and vscode-core package files, the
   Electron bundle externals and the lock file.
2. Remove the reporting key and its build define, and the initialization, flush and shutdown in
   the Electron boot and quit paths.
3. Keep `SentryService` as a local class with the same methods and no network, SDK or timer, so
   that the call sites stay unchanged in this step. It does not log: the call sites already log.
4. Add one logger call at each site whose error reached only the reporting service.
5. Register `NoopTracer` as the only tracer; delete the SDK tracer adapter.
6. A guard spec fails when a package file, source file or bundle config refers to the SDK or to
   a reporting key.

## Scope notes

- The privacy page changes with the release that ships this.
- Docs, skills and test data that name the service as an example MCP server stay.
- TASK_2026_2659_69f5 renames or deletes the local class and its call sites later.
