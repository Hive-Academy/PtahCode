# Enhancement previews with tools off

Worktree branch `feat/background-roles-all-providers`. Enhancement generation sends `toolPolicy: 'none'` with `ptahMcp: 'off'`. The request type permits the existing optional MCP metadata, and runners ignore the attachment when policy is off. Generation still has one turn and zero corrections, validates the candidate text, and leaves the existing Save/apply path in place.

## Runtime behavior

| Runtime | Preview behavior and evidence |
| --- | --- |
| Codex | Uses the existing tools-off thread configuration and non-message item guard. No Ptah MCP. |
| Claude SDK | `SdkBackgroundRunner.submit` forwards `toolAccess: 'none'` and one turn. The one-shot runner passes no MCP servers, disables built-ins and skills, and denies permission fallbacks. Enhancement's pinned default tier, inherited auth handling, and turn ceiling are preserved. Checked through source and the focused Enhancement spec. |
| Kimi | Requires a confirmed ACP `plan` mode before prompting, disables client auto-approval, supplies no Ptah MCP, and declines every ACP permission request. Existing P3 observed a workspace read without a request. P4 observed writes only to Kimi's own plan directory, with no permission request for those writes. Requests to leave plan mode were refused and no workspace file was created. The probe did not show a per-edit request for an in-workspace edit in plan mode. |
| Antigravity | Uses the profile's `plan` permission and confirms mode, disables auto-approval and the skip flag, supplies no Ptah MCP, and declines every ACP permission request. Existing P3/P4 observed built-in workspace reads and vendor-owned plan writes without a permission request. The default-mode P4 write requested permission and the denial held in that configuration. The profile documents a stock default-mode configuration that wrote without asking, so default mode is unsuitable for this restriction. |
| Copilot | Uses the same plan-mode and refusal policy. The vendor's mode support remains unverified. The runner fails before prompting if the CLI cannot confirm plan mode. |

For ACP, the adapter selects an offered `reject_once` option or cancels. Default tool policy keeps its automatic-mode confirmation and existing approvals. The read-only workspace behavior depends on the provider honoring plan mode. Ptah's approval sink controls the requests it receives. The run can still produce vendor-owned history and plan files. No live Electron or vendor CLI run was performed in this lane. Prior vendor observations are from [P3/P4](./runtime-capability-matrix.md) and the Antigravity profile comments.

## Changed files

- `libs/backend/skill-synthesis/src/lib/skill-enhancer.service.ts`
- `libs/backend/skill-synthesis/src/lib/skill-enhancer.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/background-run/background-approval-sink.ts`
- `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts`
- `libs/shared/src/lib/providers/background-role-matrix.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts`
- `libs/shared/src/lib/providers/background-role-matrix.spec.ts`

- `libs/shared/src/lib/providers/background-admission.spec.ts`

No ACP profile or permission-policy edits were needed. The Settings tests exercise both the disclosure copy and the renderer agreement with the shared decisions. The checked visual reference was the existing Settings provider disclosure in source. Rendered inspection was unavailable because there was no active browser session and the lane disallows starting a serve target. The out-of-scope `apps/ptah-docs/src/content/docs/providers/index.md` still carries the old description.

## Focused verification

PowerShell blocked the `npx.ps1` shim. The focused commands used `npx.cmd --no-install` instead.

| Command | Final result |
| --- | --- |
| `npx.cmd --no-install jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts libs/backend/cli-agent-runtime/src/lib/background-run/background-approval-sink.spec.ts` | 50 tests passed |
| `npx.cmd --no-install tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` | Passed |
| `npx.cmd --no-install eslint libs/backend/cli-agent-runtime/src/lib/background-run/background-approval-sink.ts libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts` | Passed |
| `npx.cmd --no-install jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/skill-enhancer.service.spec.ts` | 60 tests passed |
| `npx.cmd --no-install tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json` | Passed |
| `npx.cmd --no-install eslint libs/backend/skill-synthesis/src/lib/skill-enhancer.service.ts libs/backend/skill-synthesis/src/lib/skill-enhancer.service.spec.ts` | Passed with one existing `max-lines` warning |
| `npx.cmd --no-install jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/background-role-matrix.spec.ts libs/shared/src/lib/providers/background-admission.spec.ts` | 32 tests passed |
| `npx.cmd --no-install tsc --noEmit --project libs/shared/tsconfig.lib.json` | Passed |
| `npx.cmd --no-install eslint libs/shared/src/lib/providers/background-role-matrix.ts libs/shared/src/lib/providers/background-role-matrix.spec.ts libs/shared/src/lib/providers/background-admission.spec.ts` | Passed |
| `npx.cmd --no-install jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts` | 3,549 tests passed |
| `npx.cmd --no-install tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | Passed |
| `npx.cmd --no-install eslint libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts` | Passed |

The first Enhancement and shared admission runs flagged assertions for the old behavior. The assertion updates passed on rerun. Jest printed a Node module-loading warning for some TypeScript configs and completed successfully.
