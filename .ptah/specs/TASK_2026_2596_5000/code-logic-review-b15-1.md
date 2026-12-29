# Code Logic Review - TASK_2026_2596_5000, batch B15-1

Reviewed-Run: a6ffbc8d-2ddc-4da5-b43c-f5aabbb6219d

Score 6/10. NEEDS_REVISION: 0 Blocking, 1 Serious, 2 Moderate, 5 Minor.
The guard is sound. The Codex handoff opens the wrong thing. Nothing is live before B16.
Paths: R = libs/frontend/onboarding/src/lib/ready, C = libs/frontend/chat/src/lib/settings.

## Open defects

### S1 Serious - Codex settings request opens the setup wizard
- Where: R/ready-cli-tools.component.ts:81-84; C/settings.component.ts `applyPendingTab`; C/providers/providers-settings.component.ts:1540-1556.
- Reach (after B16): CLI tools, Codex or Codex (API) lane, edit/settings action.
- Effect: `providerId: 'openai-codex'` with no section sets `requestedProviderId`, which calls `openWizard`. The user gets a connect/setup flow.
- Expected: the same action inside Settings opens the Codex drawer on `credentials` (C/settings.component.ts:286-293).
- `PendingSettingsTab.drawer` allows only `claude-accounts`, so the component cannot ask for that drawer. The B11 contract does not name Codex, and its write set has no core type.
- Fix: give this request an owner now (core drawer value plus Settings mapping, or a gemini-api style mapping in `applyPendingTab`). The component spec asserts the present payload; change it too.
- Evidence: code reading. Not run in a mounted Settings page.

### M1 Moderate - matrix links from setup write no return record
- Where: C/ptah-ai/lanes-add-more-strip.component.ts:270 (`openSettingsTab`), app-state.service.ts:1700-1703.
- Reach (after B16): CLI tools, "Check Claude account".
- Effect: `settingsReturn` is set to null, so Settings cannot offer Back to setup. The user loses the setup step.
- The matrix has no output for this link, so the B15 component cannot fix it. B16 needs a matrix API change or another way to mark "opened from setup".

### M2 Moderate - return focus names the whole content, not the opening control
- Where: R/ready-cli-tools.component.ts:30-31, :87; R/ready-link.guard.ts:28.
- Effect: B11 accepts "focus goes back to the control that opened Settings". The record holds only `cli-tools`, a host with no role and no name. A keyboard or screen reader user restarts at the top of the matrix.
- Fix: decide in B11/B16; either a key on the Codex control, or accept the container and give it a role and label.

### m1 Minor - a chained redirect can leave the request and the subscription
- Where: R/ready-link.guard.ts:30-58.
- Proven by probe: `/settings` redirects with its own `info`, then is refused: request stays, 1 subscription stays. A UrlTree redirect to another page that succeeds also keeps the request.
- Not reachable today: the `/settings` route has no guard. Matters only if one is added.

### m2 Minor - `replaceUrl` removes the previous page from history
- Where: R/ready-link.guard.ts:61. Probe: start, other, ready link, Back gives `/start`; `other` is gone.
- This follows the plan text (8.1). Right for a restored or deep link; for an in-app link, Back skips one page. Test router Location only.

### m3 Minor - `@defer` probably does not split, so Reload may be unreachable
- Where: R/ready-cli-tools.component.ts:4-7, :33. The matrix and the eager toast share one import statement; other onboarding files also import that barrel statically.
- Angular keeps such a statement static. Inferred, not proven (no build). The legacy page has the same shape.

### m4 Minor - loading label is not announced
- Where: R/ready-cli-tools.component.ts:38-42. `aria-label` on a `div` with no role. Add `role="status"`.

### m5 Minor - tests that pass without the named behavior
- ready-link.guard.spec.ts "two fast navigations": the first is cancelled before the second writes, and the second overwrites. It passes if the guard never cancels a superseded request.
- "leaves another caller's newer request intact": the identity check lives in the mock. It proves only the argument passed.
- "reruns the guard on query changes": the spec route sets `runGuardsAndResolvers` itself. It tests the router; B16 must set and test it on the real route.
- "not-yet-connected host" (report): no test has a connection state.

## Checks of the brief
1. Table 8.1: all rows pass, with repeated keys and a same-route query change. No redirect loop: CLI returns true.
2. Request: written once. Removed by identity on cancel, error and skip. Probes: a plain redirect, a UrlTree chain that fails or throws (1 cancel, 0 leaks). A later sibling guard that returns false or throws loses to the redirect. See m1, m2.
3. Codex: target wrong (S1); record `{step:'cli', focusKey:'cli-tools'}` written; refused or rejected navigation removes its own request. Open until B11: Claude Accounts drawer (`drawer` is ignored by Settings now), Back to setup, focus restore, clearing the record on other exits, S1.
4. Component: matrix only, toast, state `open()` once, page providers from the route, no own heading (frame owns h1). Error text is 14/20; tokens and `ptahButton` only.
5. Cutover: no component or guard API change is needed to mount them. Missing: S1 (core type and Settings), M1 (matrix), M2 (decision). B16 supplies providers, frame, banner, route guard and query rerun.

## Design differences of the component

| Item | Design | Built |
| --- | --- | --- |
| Heading and lead | frame, step CLI tools | not in component, as planned |
| Codex settings action | Codex settings output kept | wizard instead (S1) |
| Claude account link | to Settings | no return record (M1) |

| State without a design | Built |
| --- | --- |
| Chunk loading | empty 6rem box, label "Loading CLI tools" |
| Chunk load error | "The CLI tools page could not load. Reload the window to try again." and Reload (legacy text; design only says "deferred Reload") |

## Ran and not proven
- Jest under the verify lock: guard spec and component spec with a temporary probe spec (23 passed, 1 probe setup error in the probe itself), then the corrected probe (2 passed). The probe file is deleted.
- Not run: tsc, ngc, eslint, visual check, real Settings page, real app routes.
- Not proven: S1 on screen, m3, focus ring on the focusable host, texts inside the shared matrix (not reviewed).

## Decisions
- S1 rated Serious, not Blocking: no data loss and the component is not live yet. Reversible.

Verdict: REVISE
