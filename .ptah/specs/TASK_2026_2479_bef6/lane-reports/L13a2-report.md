# L13a2 independent review follow-up

All three findings were confirmed. Only the assigned three implementation files and their adjacent specs changed in this pass.

## F3 · Lane MCP isolation

The original adapter accepted an inherited server named `ptah` when the projected profile contained Ptah's own HTTP server. The new test got a live mock handle before the fix. The API lane now checks the complete list of inherited names from the profile and discovery, regardless of the HTTP override. A collision or incomplete discovery raises `codexApiConfigRejected` before binary selection, key acquisition or runtime open. The subscription policy is unchanged. Chat and shared MCP config are separate L14b work.

## F6 · Executable guard probe

The old cache retained failed promises for an unchanged executable. A simulated spawn exception followed by a timeout and a successful probe still produced an unsupported-binary error on the third call. The cache now shares pending checks and retains successes only. A finally block removes a false or rejected result if that promise still owns the entry, so a late failure cannot remove a newer executable's check. Every failed attempt still denies admission.

The probe copies only SYSTEMROOT, WINDIR, TMP, TEMP and TMPDIR from the host with Windows case normalization. It still sets its own temporary HOME, USERPROFILE and CODEX_HOME and keeps the network restrictions. The regression test uses a fake environment and child to verify retries, success reuse, path forwarding and exclusion of fake secrets. Existing fixture coverage checks concurrent probes, executable changes, fallback rejection and temporary home cleanup. Native Windows execution was not exercised.

## F9 · Electron resume

The Electron resolver threw the generic account error on direct cross-provider resumes in both directions. The new tests reproduced it using a temporary Codex home and in-memory session metadata. The resolver now matches cli-engine by keeping the prior context ID and binding the requested provider. The adapter compares the stored identity before selecting a binary and returns `CodexLaneResumeIdentityError` with the fixed guidance in both directions. The tests check the exact message and absence of an account probe.

## Verification

- Focused Jest passed all 186 tests across three suites. Lane adapter passed 134, executable selector passed 24 and Electron composition passed 28. Jest issued a config module warning on the backend suites.
- Combined ptah_get_diagnostics exceeded its 1024 MB limit. Sequential npx tsc --noEmit --project checks passed for the spec configs of cli-agent-runtime, codex-runtime and ptah-electron.
- ESLint passed all six changed TypeScript files with zero errors and one existing max-lines warning in the adapter.
