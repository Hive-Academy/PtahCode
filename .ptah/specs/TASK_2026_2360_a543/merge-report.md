# PR #1557 merge resolution

Resolved the merge of origin/main at c96c9f8b4 into PR #1557. Staged the ten conflict resolutions. Merge commit remains pending.

| File | #1543 | Main #1554 | Resolution |
| --- | --- | --- | --- |
| auth-rpc.handlers.check-connection.spec.ts | Claude refresh and stale-positive regressions, deferred Antigravity coverage | Copilot ACP auth cache refresh coverage and Codex fixture in place of legacy Copilot | Kept both sets of regressions and exercised the same deferred route and check record for Antigravity and Copilot. |
| auth/effective-route-method.ts | Fresh ambient Claude status and verified-record suppression when current evidence is absent | Copilot from the provider-session row with legacy proxy auth removed | Kept ambient refresh and stale-record filtering. Both ACP profiles produce an unknown route verdict when sign-in is deferred. |
| connection-check.ts | Fresh Claude ambient status and failed deferred records | Removed legacy Copilot auth and refreshes the provider-session ACP profile on explicit check | Kept the Claude reader and ACP refresh. A deferred record carries authentication-deferred and only positive authentication verifies. |
| overview-tab.component.ts | Neutral Not verified for a deferred check | ACP deferred status and session-open explanation | Uses Not verified for the deferred status and check record and retains the session-open explanation. |
| providers-connection-setup.service.ts | Claude ambient sign-in read and reuse of the immediate route read after checking | Copilot ACP check before rereading status, install and login hints, provider-session draft verification, legacy login removal | Kept both evidence paths and Copilot hints. Deferred sign-in stays idle and deferred draft checks keep the failed outcome with Not verified detail. |
| provider-panel.component.ts | Not verified badge and explanatory copy | ACP session-open helper text | Uses the existing unverified badge and explains that sign-in is checked when ACP opens. |
| provider-readiness.derive.spec.ts | Expected unverified readiness with deferred metadata | Expected a dedicated deferred state | Asserts unverified readiness carrying the ACP metadata. |
| provider-readiness.derive.ts | Unverified state carries a session-open flag | Represented deferral with a separate state | Both ACP profiles use unverified plus the flag. Installed and authenticated rows without deferral can become ready. |
| ready-connection-step.page.ts | Announces unverified status and permits progress when ACP checks sign-in on open | Permits progress for the dedicated deferred state | Retained the same continuation behavior through the flag with an unverified announcement. |
| ready-strip.component.ts | Not verified with a needs-attention marker | Deferred label with a completed marker | Uses the unverified label and needs-attention marker. |

## Verification

- Conflict-marker scan of the ten files returned no matches. Git reports no unmerged index entries.
- Ran Jest serially with each owning library config and `--runInBand --coverage=false --runTestsByPath`. RPC handlers passed 78 tests across both connection-check specs. Onboarding passed 79 tests across the readiness derivation, readiness store, and ready connection step specs. Frontend core passed 88 tests in the connection setup service spec. Chat passed 54 tests in the overview tab spec. Total was 299 tests across seven suites.
- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` passed.
- `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` passed on rerun. The initial run caught main's deletion of the optional readiness flag outside the conflict markers. Restored the interface field and reran all 79 onboarding tests successfully.
- `npx.cmd eslint` on the ten resolved files exited 0 with 11 warnings and no errors. Warnings covered error cause, file length, and explicit member accessibility. The Nx module-boundary rule was skipped because its cached project graph was unavailable.
- `grep -rn '<<<<<<<\|>>>>>>>'` on all ten files returned empty output. `git diff --cached --check` on the same files passed.
- Electron DI smoke suite skipped as requested. No live Electron visual review was performed within the focused verification scope.
- Applied the Angular frontend and UI guidance from the repository's skill files. Native skill invocation was unavailable in this session.
