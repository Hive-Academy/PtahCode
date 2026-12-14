## Verdict
REVISE

## Defects

1. **Blocking** `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:361` — The production process checks the returned home during initialization and throws on mismatch (`codex-app-server-process.ts:316–327`). The catch returns `startFailure()`, which never sets `homeMissing`. Successful initialization sets the verified home to the profile path, which resolves lexically to the requested path for a missing directory. Thus the new post-start mismatch check at line 364 misses the ordinary first-run path. Detect an absent home before launching the child, after executable selection, and test with the production startup contract.
2. **Serious** `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:373` — `existsSync` also returns false for inaccessible parents and path resolution errors. If this branch runs, it can turn a real failure into “Not configured”. Use an error-preserving filesystem check, accept only confirmed absence and retain unknown for permission errors, invalid paths and broken links.
3. **Serious** `libs/frontend/chat/src/lib/settings/providers/connection-usage.ts:151` — An enabled Codex CLI with a `homeMissing` snapshot has no owner, but the snapshot is an object. The new null exception fails, so settled reads still trigger the shared drawer error at `providers-settings.component.ts:1348` for both API cards. Conversely, a failed snapshot read also yields no home (`auth-status-cache.ts:285–288`), which line 1288 of the settings component converts to a falsely conclusive null. Distinguish confirmed absence from failed reads and test both with Codex enabled.
4. **Moderate** `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts:845` — The missing-home branch also catches a saved Ptah key, for example after the Codex directory is removed. The card says “API key · saved” while offering “Add key” and reporting “Needs API key”. Limit that state to a missing slot and provide a recovery state for a saved key without a home.
5. **Moderate** `libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.ts:133` — A universal `tabindex="-1"` removes the only sequential focus target for read-only panels. For example, Marketplace Server details → Targets can contain just a paragraph (`server-detail.component.html:254–262`). After arrow selection, Tab skips the panel entirely. Keep a focusable fallback for static content or scope the opt-out to panels with controls. Test navigation through both cases.

## Per-finding check

- **S1** Incomplete (1, 2, 4). `isUnconfirmed()` retains all previous unknown-account guards. The subscription route selects missing only for `codexHomeMissing`, but the probe cannot reliably establish that flag.
- **S2** Incomplete (3). The new test covers null and misses the actual first-run snapshot.
- **M3** Correct by inspection. Both compact card variants now use the same padding. The gallery uses the surface card too. Diagnostics and clone cards use a separate native spine implementation.
- **M4** Correct for the affected retry button. The shared busy directive blocks repeat activation and applies spinner styling.
- **M5** Correct for initial entry. Cancel remains available during explicit replacement, where it exits editing.
- **m6** Correct. Empty-key labels use “No key saved”. The separate unreadable-key message and retry branch remain intact.
- **m7** Partial (5). The Gemini reveal button and input clearance grow together. Arrow keys still focus the selected tab, and Tab reaches projected controls directly where present.

## Notes

- On branch `fix/gemini-codex-api-cards-visual-followup`, `git diff main...HEAD` was empty at `a472db3e74`. Reviewed the 24 matching uncommitted files using `git diff HEAD`. They must be included in the commit before push.
- Static review only. Inspected tab-group uses in output style, provider and voice drawers, Git review, machine pairing, Marketplace, memory curator and skill clones. No Electron rendering, keyboard run or automated test execution.
- The unreadable-key tests still forbid the old “No key stored” string. Add “No key saved” to their negative assertions to retain coverage.
