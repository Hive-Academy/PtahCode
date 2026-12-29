# PR3 B4 · Source section F

TASK_2026_2533_90cd · Electron renderer · feat/router-pr3-base-knowledge

## Files

- `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.html`
- `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.css`
- `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.html`
- `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-dashboard.store.ts`
- `.ptah/specs/TASK_2026_2533_90cd/batch-b4-report.md`

## Decisions

- The standalone OnPush section follows the toolbar, independent of model selection, evidence availability and network access. It reads the whole registry through settings:get and uses the page store's existing capability response for optional summaries. No new matrix request on mount, per-source watchers, Node APIs, backend or shared edits.
- Missing settings use DEFAULT_BENCHMARK_SOURCES. Invalid settings show Retry. The shared schema supplies the four caps and the packaged entry’s shared weight validator supplies minValue and maxValue. File size is checked before File.text(), then parseSourceDocument validates UTF-8 size and shape. On failure only, bounded text is checked against SourceDocumentSchema for up to five field paths with one-based rows. No raw parser or host messages, model IDs, references or file paths appear in errors.
- New imports get a browser-generated ID. Reimports keep identity, enabled state and weight. Preview validates the whole candidate, including conflicts and total bytes. Confirmed controls determine shares. Host dates, model and task coverage, stale flag, unmatched count and override come from sourceSummaries. The wire reports a boolean for stale and no board names. Board counts and preview board names come from validated local rows.
- SettingsSaveFeedbackService handles feedback and Undo. Every write gets a validated read-back. Only matching changes without explicit refusal refresh the dashboard. A timeout can be confirmed by read-back. A refusal retains the prior display and preview when the registry is unchanged. On a concurrent external change, valid read-back wins without success or refresh. Unconfirmed writes preserve the list and lock edits until Reload sources succeeds. A matching reload after a non-refused write refreshes once.
- Used the approved design, repository ui-ux-designer and angular-frontend-patterns skills, and neighboring settings patterns. angular-developer was unavailable locally.

## Electron capture guide

Open Settings → Decision matrix. Use a disposable profile. Check dark and light themes, keyboard focus and the flow with no decision model and no network. Use this synthetic JSON file for import.

```json
{"schemaVersion":1,"name":"Docs review","rows":[{"board":"Docs board","revision":"1","reference":"https://example.org/board","row":"a","licenseId":"MIT","asOf":"2024-02-29","fetchedAt":"2024-03-01","modelId":"example-model","effort":"unspecified","taskKind":"docs","rank":1,"population":2,"tags":["writing"]}]}
```

| State | How to reach it |
| --- | --- |
| Empty | Start without the benchmarkSources setting. Check Ptah first, weight and switch, no Remove or Reimport, and the empty hint. |
| Preview | Import JSON and choose the file. Check coverage, dates, registry size, rights notice, single primary button and Escape focus return. |
| Populated | Add source. Set Ptah weight to 2 and press Enter. Check shares, dates, stale and unmatched badges when supplied. Disable the local row, Reimport with a renamed document, then Replace source. Open Remove, cancel with Escape, confirm and use Undo. |
| Disabled and cap | Disable all switches for the neutral-priors note. Add copies with different source names until eight locals for the cap message. |
| Error | Change rank to 3, then separately try malformed JSON and a file over 256 KiB. Check row 1 and rank without input excerpts. Enter weight 0, blur and press Escape in the field. |
| Unavailable and override | Omit sourceSummaries on the matrix test host or use an older host. Check Status unavailable and editable controls. Supply overrideActive true in the host summaries to check the warning. |
| Load, refusal and unconfirmed | Delay or fail initial settings:get for loading and Retry. Return success false from settings:set with unchanged read-back. Then fail only the read-back after an acknowledged save, restore reads and use Reload sources. |
| Narrow | Repeat populated, preview, error and remove confirmation at 400px and sidebar width with a long source name. Check stacked controls, 150–200% text, wrapping and visible focus. |

## Focused verification

Run from this worktree root, one check at a time.

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.spec.ts` passed, 18 tests in two suites.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` passed.
- `npx eslint libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.html libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.css libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.html libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-dashboard.store.ts` exited 0. One warning for CSS ignored because no matching ESLint configuration exists. Prettier formatted the new files.
- ptah_get_diagnostics reported no diagnostics in requested TypeScript files. It also listed 367 diagnostics in sibling files outside this scope.

Angular template compilation and Electron visual checks remain with the coordinator. Jest used simulated RPC responses. Live summary availability depends on the host snapshot described in B3H.

