# Lane C report

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts:651` and `nav/inspect.ts:32`: existing expression requires first character from `[A-Za-z0-9._/]` and 0–199 subsequent characters from `[A-Za-z0-9._/-]`; equivalent to requested 1–200 characters with no leading hyphen.
- `effective-tool-list.spec.ts`: recursive scan of generated tool schemas, IDE enabled, for lookarounds, Unicode properties, backreferences and named groups. `nav/inspect.spec.ts`: origin/main accepted, -x and empty rejected.
- `scripts/lane-health.mjs`: provider totals and per-error newest timestamps, retaining breakdown. Glog timestamps use the year from the filename and retain their local timestamp; ISO timestamps retain their zone.
- `npm run lane-health -- --days 7 > .ptah/tmp/lane-c-health.log 2>&1`: exit 0. Seven-day totals: anthropic 54 delivered/48 failed; antigravity 86/91/13 no-deliverable; kimi 2 delivered; openai-codex 450/1; claude 1 unverified. Log counts: RESOURCE_EXHAUSTED 26, quota reached 26, invalid parameter schema 2. This single run preceded the fix for glog timestamp parsing, so shows null timestamps.
- Focused checks were launched; see .ptah/tmp/lane-c-jest.log, lane-c-tsc-lib.log, lane-c-tsc-spec.log and lane-c-eslint.log for results.

Commands launched sequentially:

```sh
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/inspect.spec.ts > .ptah/tmp/lane-c-jest.log 2>&1
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json > .ptah/tmp/lane-c-tsc-lib.log 2>&1
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json > .ptah/tmp/lane-c-tsc-spec.log 2>&1
npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/inspect.spec.ts scripts/lane-health.mjs > .ptah/tmp/lane-c-eslint.log 2>&1
```

At report time Jest was still running after six minutes with no output; the two TypeScript checks and ESLint were queued in the same sequential shell and have not started. Their results are not yet verified. The generated-schema scan is therefore implemented but its result is pending; the source scan of builder literal patterns found no unsupported constructs. Timestamp parsing change after the single requested health run has not been verified against a second run.
