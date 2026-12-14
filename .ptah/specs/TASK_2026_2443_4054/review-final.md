# Final full-diff review · TASK_2026_2443_4054 · #1732

Reviewer: fresh-context Claude `code-logic-reviewer` subagent, read-only, `git diff main...HEAD`
at `05d5c4faf3`.

| # | Severity | Finding | Disposition |
| --- | --- | --- | --- |
| 1 | Critical | `AuthStatusProbes.probeNativeApiKeys` returned only `gemini-api`, so `nativeApiKeyStatus['codex-api']` was always undefined on a real host: the Codex API key block showed "Could not read", every command was disabled, and the card was marked unavailable. The specs injected `codex-api` by hand. | Fixed by the coordinator: the probe reports `codex-api` from `NativeApiKeyAccess.status('codex-api')` (independent of the provider-session rows; `disabled` without key access); probe spec updated. |
| 2 | Moderate | `hasAnyProviderKey` ignores a key saved only for Codex (API) (physical slot `codex`), so onboarding/redirect treats that user as having no key. | Fixed by the coordinator in `auth-status-cache.ts` (OR in the Codex slot like Gemini). |
| 3 | Moderate | The renderer may send a cached home revision; the host refuses with `confirmation-required` and the renderer refreshes. No wrong write. | Accepted (UX friction only; cache is invalidated on every Codex transition, so only an outside change to the home makes it stale). |
| 4 | Moderate | `readCodexHome` briefly returns a stale/unknown home during a transition; the check maps it to `unclassified`. | Accepted: conservative by design (D-77/D-78). |
| 5 | Minor | Display name "Antigravity (API)" vs "Gemini (API)" in the issue title. | D-65 is binding; the PR text uses the shared names. |
| 6 | Minor | Some helpers are Gemini-only (lane completion, resume, approval sink, provider rpc). | Accepted: Codex lanes are guarded in the Electron and cli-engine compositions. |

Checked and fine: four-id consistency, no subscription/API fallback in either direction, display
names only from `connection-display-names.ts`, key reads only through `NativeApiKeyAccess`, no path
or key in snapshots/logs/Sentry, whitelisted `codexHome` and command-outcome projections, refusal
paths leave no partial state, Electron/cli-engine DI registration, no leftovers.
