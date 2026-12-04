# Lane C — native Setup phase validation

- `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts:156` unwraps a single outer Markdown fence for validation and writing. The native path saves the inner document with its existing EOL normalization.
- `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts:171` canonicalizes both required and observed headings. Validation preserves the UTF-8 ceiling and the existing rules for ATX headings and fenced examples.
- `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts:196` classifies validation failures. `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts:229` formats the check and 1-based missing indices for native `bad-output` records. `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts:933` tracks the latest outcome and clears the previous failure on success.
- `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.spec.ts:470` covers cross-phase heading uniqueness, phase 4 heading variants, outer and inner fences, write suppression for rejected output, validation check names, and replacement or clearing of diagnostics after a correction.

## Focused checks

PowerShell rejected the initial `npx.ps1` invocation under its execution policy. The checks used `npx.cmd`.

- `npx.cmd jest --config libs/backend/agent-generation/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.spec.ts` exited 0. One suite passed, 91 tests passed, zero failed, and zero snapshots. Node emitted a Jest config module-loading warning before the suite ran.
- `npx.cmd tsc --noEmit --project libs/backend/agent-generation/tsconfig.lib.json` exited 0 with no diagnostics.
- `npx.cmd tsc --noEmit --project libs/backend/agent-generation/tsconfig.spec.json` exited 0 with no diagnostics.
- `npx.cmd eslint libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.spec.ts` exited 0 with zero errors and 28 warnings from existing code. ESLint reported 27 non-null assertions in the spec and one max-lines warning for the service.

## Scope

A runner-side byte-cap rejection that occurs before the validation callback carries the existing `bad-output` fields. The service emits `check=too-large` when its callback receives oversized text. Focused verification used the runner contract in Jest. The workspace skill search found no matching CLI skill.
