# Review round 1: child-start lane

Verdict: APPROVE (no blocking or serious findings; 3 moderate, 2 minor).

Scope: `session-spawner.service.ts` (previewPiChild ~1949-2042, piStartFailure/preparePiStart 2044-2088), `pi-tools.ts` (42-43, 297-302), `pi-child.spec.ts` (273-289). I did not re-run the checks; I relied on the lane report.

## Correctness of error mapping
- Eligibility, root and resolution codes are fixed unions or literals: `checkStartEligibility` codes (spawner 725+), `resolveRoot` refusal `no-workspace`, and `resolution.code` `invalid-model | model-catalog-unavailable` (child-setting-resolution.ts:21). They contain no free text, so `piStartFailure(code)` is safe.
- `preparePiStart` catch (2068-2078) discards the raw message and logs only a fixed code. The two matched strings equal the real host throws (chat-session.service.ts:1865, 1879). Anything else maps to `provider-preparation-failed`.
- The model sees only `refusal.childStart` or `refusal.child`; `piToolRefusalReason` forwards fixed text only. The thrown `Pi child start unavailable (code)` never reaches the model, because pi-tools.ts:297-302 replaces it.

## Safety (public repo)
- One fixed-label `warn` with `{ code }` only. No path, task, branch, model or error text. Good.
- `resolveRoot` / `refuseStart` still pass `errorMessage(error)` and the root path as detail (spawner ~1722-1745). That is the pre-existing non-Pi path. The Pi path now keeps only `root.refusal`. OK.

## Non-Pi behaviour and bridge messages
- `piStartFailure` is reached only through `previewPiChild` and the `pi` branch of `preparePiStart`. Non-Pi start paths do not use it. `NativeToolFailure` messages still pass through (pi-tools.ts:298), and the `ptah_session_` action check keeps `child`.

## Findings
- Moderate (spawner:2071-2075): the host errors are matched by exact message text across two libs. There is no shared constant or error class. If chat-session.service.ts rewords them, the result silently degrades to `provider-preparation-failed`, which is still safe but loses the diagnosis. Fix: export the message constants, or use a typed error with a code.
- Moderate (pi-tools.ts:42-43, 299-301): the model gets one generic start text for every failure. It cannot tell consent missing from model mismatch from non-git or plan mode. The code is only in the log. Consider a small fixed per-code hint (still safe text) so the model can tell the user what to fix.
- Moderate (spawner:2044-2047 plus the start path ~1500+): `preparePiStart` runs in both preview and the approved start. A refusal at start can log twice, and the preview-time mismatch is already caught earlier. This is only log noise. Be aware of it.
- Minor (spawner:2074): the long string literal on one line is not prettier-formatted. Lint passes with two warnings (file length, existing non-null assertion).
- Minor (pi-child.spec.ts:273-289): the test checks the thrown text contains the start hint and that the warn payload equals `{code}` for the private-message case. It does not assert that the private strings are absent from the thrown message, from other logger levels (`error`, `info`) or from the `request` mocks. Add `expect(JSON.stringify(allLoggerCalls)).not.toContain('/home/example/private')` plus a check that the rejection message lacks it. The test also does not cover the eligibility, no-workspace or `launch-policy-unconfirmed` codes. It does not exercise the real resolver, as the report states.

## Five questions (short)
1. Silent failure: the unknown-error case now yields a coded warn plus a refusal, not silence. OK.
2. User action: starting in plan mode gets the same generic text as other refusals (see the second moderate finding).
3. Wrong answer: none found. Mismatch is refused, not accepted.
4. Dependency failure: host `prepareChild` rejection is mapped. A non-Error rejection maps to an empty message and then `provider-preparation-failed`. OK.
5. Missing: the shared-constant coupling, and the user-visible reason (UI card or message) for a refused start. The model is the only recipient.
