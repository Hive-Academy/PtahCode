# Report G4d — separate Gemini background binding

## Status

The sink and runner work is complete. The focused checks pass. The host does not register the `gemini-api` binding yet (see open issue 1). No commit was made.

## Changed files (all in `libs/backend/cli-agent-runtime/src/lib/background-run/`)

- `background-approval-sink.ts`
  - `BackgroundAcpProviderId` now includes `gemini-api` (through `GeminiConnectionId`).
  - `gemini-api` uses the same Ptah MCP tool prefix as `antigravity-cli`.
- `provider-session-background-runner.ts`
  - Added the `gemini-api` command (`agy`).
  - Added `apiKeyEnv?(signal)` to `BackgroundAcpProviderBinding`. The runner calls it only for `gemini-api`, immediately before the launch.
  - A `gemini-api` binding without `apiKeyEnv` reports `not-admitted`. A run fails with `unsupported-on-host` before detection.
  - A missing, blank or unreadable key fails with `auth` / `signed-out` before a process starts.
  - Sessions get `credentialKind` `api-key` (`gemini-api`) or `cli-sign-in` (`antigravity-cli`).
  - Mode, permission, effort suffix and quota parsing are the same for the two Gemini ids.
  - The key has the same output, JSON, tool name and model echo guards as the MCP bearer.
- `provider-session-background-runner.spec.ts`
  - Added `gemini-api` to the mode, model, tools-off and quota cases.
  - Added cases for child-only key injection, a CLI pin with zero key reads, a missing key source, a missing, blank or unreadable key, and a key echo.
  - Keys are sentinel values. A non-Gemini-API binding has an `apiKeyEnv` getter that throws.
  - No case was removed.

## Not changed

`libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts` is in the write set but needs no edit:

- `gemini-api` is in `PROVIDER_SESSION_PROVIDER_IDS`, so the service asks the `provider-session` runner.
- A missing runner, or a `not-admitted` result, is already a denial.
- The background role matrix already has `gemini-api` cells.
- The facts adapter already reads only the key presence for `gemini-api`.

## Checks

| Check | Result |
|---|---|
| `jest` on `provider-session-background-runner.spec.ts` | 57 of 57 pass |
| `tsc --noEmit` `cli-agent-runtime/tsconfig.lib.json` | pass |
| `tsc --noEmit` `cli-agent-runtime/tsconfig.spec.json` | pass |
| `tsc --noEmit` `agent-sdk/tsconfig.lib.json` | pass |
| `eslint` on the brief's four files | pass |

Other lanes edited the worktree during these checks. Run the coordinator inner loop again after all lanes finish.

## Open issues for the coordinator

1. **Electron registration has no clear owner.** `apps/ptah-electron/src/di/provider-session-composition.ts` (about line 768) builds `providers` from profiles only. Thus `gemini-api` background runs are `not-admitted`. Plan row 88 requires the separate binding. That file is in the G4e write set, but the G4e goal does not name the background binding. Add this to the G4e brief:
   - Register `providers['gemini-api']` with the same profile, `detect` and `isInstalled` as `antigravity-cli`.
   - Set `apiKeyEnv` to return `NativeApiKeyAccess.forLaunch('gemini-api', revision)?.env`.
   - Do not set `apiKeyEnv` on the `antigravity-cli` binding.
2. **Rejected key in a background run.** The runner maps `auth-required` and `server-auth-failed` to `signed-out`. It does not record a rejection against the key revision. D-31 in the G4e brief names only the session side. Decide if background runs must also record it. The `apiKeyEnv` callback does not return the revision, so the composition must keep it.
3. **G4c outcome type.** If G4c adds a new `ProviderSessionErrorCode` for a rejected key, `sessionFailure` maps it to `unreachable`. Then add a `case` for it that returns `auth`.
4. **No coordinator notes.** `brief-G4d.md` has 52 lines and no "Coordinator" notes section. I followed the brief body.
