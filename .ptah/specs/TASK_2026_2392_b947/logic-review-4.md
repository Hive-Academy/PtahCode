# Logic review part 4 (renderer) - TASK_2026_2392_b947

Working file, appended as findings are confirmed.

## R1 (major, confirmed, regression from main) - eligibility not ready disables the default Claude assignment
- provider-consumer-rows.ts decideConsumerAdmission: `if (!eligibility) return AVAILABILITY_UNCHECKED` (selectable/saveable false). makeRow then lists EVERY candidate (including claude-cli/anthropic) in `unsupportedProviders` with reason "could not check availability"; providerReadiness returns a blocking message.
- provider-consumer-assignments.component.ts `eligibility` computed returns null unless status === 'ready'. readSection (core/providers-settings-sections.ts:85-100) sets status 'loading' (data retained) on EVERY refresh, so the component sees null during each refresh, not only on first load or RPC failure.
- Effect: first open (loading), RPC error, and the window of every `state.refresh()` / commitSetupPair / undoSetupPair refresh: picker has all providers disabled, `readinessFor` blocks saveDraft/writeAssignment/commitSetup(pair), setupDraftComplete false (Save disabled). On main a Claude user could save at any time. Error state offers a retry link, but loading flicker and the failure case are regressions.
- Fix: use `data` when present even if status is 'loading' (stale-while-revalidate), and when there is no data at all admit the default Claude / inherit assignment (claude-cli, anthropic) through the existing main behaviour instead of AVAILABILITY_UNCHECKED.

## R2 (major, confirmed) - quick second save loses the draft during refresh
- component saveDraft loop (:1076-1111): after `feedback.save` the commit service always runs `hooks.refresh()` (commit.service :573), which now includes refreshBackgroundEligibility -> status 'loading' -> eligibility null. If the user changed the draft during the save, the next loop iteration calls readinessFor(row) (:1080) with null eligibility, gets a blocking readiness, and `revertDraft` resets the picker to the saved row: the second choice is dropped silently (no message). Same root cause as R1 plus ordering.

## R3 (major, confirmed, new-feature) - eligibility never refreshed after connect / sign-in / disconnect
- core/providers-settings-state.service.ts: refreshBackgroundEligibility is called only from refresh() (:326, i.e. open/checkConnection/commit refresh), commitSetupPair (:380) and undoSetupPair (:387). The connection-setup hooks (:1195-1202: refreshConnections, refreshRoute, refreshAuthStatus) and checkProviderConnection (:700) do not call it.
- Scenario: user signs in to Codex or installs/connects Kimi in the connection drawer on the same page. Rows still show the earlier "signed out / disconnected / not installed" facts and the provider stays disabled in the pickers until reload or an unrelated commit. A disconnect leaves a provider selectable; backend then refuses the save (message appears) - so no silent corruption, but stale gating.
- Fix: refresh eligibility from refreshConnections and refreshRoute (or from the setup hooks' completion).

## R4 (moderate, confirmed) - any failed Setup RPC is reported as "refused"
- core/providers-commit.service.ts ~:221-226: `code ? { ...feedback, rejection: { code } } : feedback` attaches a rejection for ANY errorCode (timeout, internal, transport). chat component setupCommitMessage prefers `commit.rejection` -> backgroundSaveRejectionMessage falls to "Could not save: the provider or model was refused." Wrong cause for a transient failure; replaces the correct "Could not confirm the Setup model save / Undo". Fix: attach rejection only for SETUP_MODEL_INVALID/AUTH_REQUIRED/MODEL_NOT_AVAILABLE.

## R5 (moderate, confirmed) - Undo cannot restore an inadmissible saved pin
- component writeAssignment (:1139-1145): readiness is checked with `isSavedPin = provider === row.provider`, where `row` is re-read from rows() after the save refresh (now the NEW pin). Undo of Codex(signed-out)->Claude targets the old pin, isSavedPin false, so Undo is refused with "not ready". A never-migrated saved pin cannot be put back by Undo. Fix: pass isSavedPin=true for the undo target.

## R6 (moderate, confirmed) - Codex disclosure wording
- shared matrix gives Codex 'native-automatic-mode' on setup-tools-off, memory and enhancement cells too; rows.ts DISCLOSURE_COPY shows "Steps with tools can read and write workspace files." to a Codex Setup row with no statement that its tools-off step has no tools. Not an outright claim of tools-off writes, but policy asks for plain statement; Setup row on Codex reads as a single tool-capable description. Fix: Setup-specific copy "Steps with tools can read and write workspace files; steps without tools have no tools."

## Minor / suspected
- R7 minor: Setup 'unavailable' causes not-installed and runtime-unavailable map to a "Retry" action in analyze-workspace.page.ts / analyze-skills.page.ts (only deferred-provider and role-exception are excluded); retry cannot fix a missing CLI. 
- R8 minor: cooling-down copy ("Try again in N seconds", safe-failure-copy.ts coolingDownCopy; rows.ts setupModelIssue) is computed from retryAfterMs at read time and stays frozen until the next refresh (no timer, as specified); can read as a stale countdown.
- R9 minor (suspected): makeRow `inherited.providerId !== workspaceProvider?.id` compares matrix id with route id; 'claude-cli' vs 'anthropic' counts as different, so the name falls to formatProviderDisplayName('claude-cli') (cosmetic, admission is unaffected because toBackgroundMatrixProviderId is applied).
- R10 minor: Setup-row `deferred`/Grok/OpenCode are listed disabled via ADMISSION_REASONS 'planned for a later phase' - fine; Copilot "Not verified on a real install." present.

## Answers
- anthropic: decideConsumerAdmission maps via toBackgroundMatrixProviderId for facts, cells and hosts (rows.ts); inherited lookups key by role. Admitted like claude-cli. Option ids stay raw (`anthropic`), excluded list uses the raw candidate id, which matches the picker option. OK.
- Inadmissible saved pin: kept (rowOptions pushes row.provider; picker keeps pinned option disabled with reason; readiness alert shown; no auto replace). OK.
- Setup pair: single RPC wizard:set-setup-model, atomic; refusal keeps committed pair. Memory/Enhancement: provider then model, model skipped via requiresSavedField when provider refused; refused rejection recorded; revertDraft restores. OK except R2.
- Picker inputs excludedProviders, excludedProviderReasons, providerNotices, savedProviderFallback, inheritedProvider all exist (picker :480-514). Notices keyed with Object.hasOwn. OK. No new effects writing read signals.
- Docs (providers/index.md, memory/how-it-works.md) agree with matrix (Codex tools-off no tools, ephemeral threads, ACP tools-off reads workspace, Copilot unverified, Grok/OpenCode unavailable). No contradiction found.

## Checked and found sound
safe-failure-copy.ts (no raw text, cooling-down NaN handled); analyze pages use safeFailureCopy(state); commit service prerequisite chain; rejections map only provider write; picker disabled-pinned handling.

## Not finished
Spec files not read; template lines 382-420 (setup issue buttons) skimmed only; connection-drawer sources of refresh not traced beyond grep; no runtime verification.
