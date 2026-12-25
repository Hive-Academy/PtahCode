## Verdict

REVISE. Commit `13110f4420` preserves the HTTP contract and the order of live checks. A single caller can still generate an unlimited stream of additional log writes, contrary to the justification in the endpoint. The tests also miss one stage. This was a static comparison of the three requested TypeScript files with the parent. No tests were run. Paths below are relative to `libs/backend/remote-access/src/lib/`.

## Findings

### Moderate — Pairing limits do not bound refusal logging

**Evidence** at `http/pairing-endpoint.ts:83-102,107-127` and `pairing/pairing-code-manager.ts:93-102`. Every endpoint refusal adds one synchronous event. A caller reaching the route can repeatedly send an unsupported media type without consuming a single attempt. Both 413 paths, the post-read 403, early 503s and an already-paused 429 also bypass `attempt()`. The 403 requires an authority change or mismatch on re-check. A stable stream of 415s alone suffices.

For N such requests, the caller can cause N extra writes plus N existing `http` events if all responses finish (`http/http-host.ts:154-162`). An aborted response can still produce the extra event without a finish event. The increase is linear and bounded per request, with no per-caller or time-window bound here. Doubling these writes on a cheap unauthenticated path is unacceptable for the no-flood requirement. It adds host work before replies and can bury the rare failures this change aims to diagnose.

**Remedy** — Keep one event call per refusal and coalesce repeated writes at the host sink by fixed stage and time window. Emit the first occurrence immediately and summarize repeats with the allowlisted `count` field (`log.ts:14`). Give each stage its own budget so media errors cannot suppress post-exchange evidence. Correct the comment and test a burst with a fake clock.

### Minor — The authority re-check stage is untested

**Evidence** at `http/pairing-endpoint.ts:118-124` and `http/pairing-endpoint.spec.ts:59-76,86-230`. The helper requires an initial authority match. No case changes that result during body reading. A different valid stage at the 403 site would pass all stage assertions.

**Remedy** — Start a request with the normal match, mock the next `allowed.matchHost` lookup to miss before ending the input, then assert 403, the exact `{"reason":"forbidden"}` body, zero attempts and one `pair-refused` event with reason `forbidden-host`.

## Acceptance bar 1-7

1. **Pass for HTTP and side effects.** Parent `http/pairing-endpoint.ts:67-151` and current `:83-184` preserve all response arguments, callback guards and revocation. Timing is addressed below.
2. **Pass.** Parent `http/pairing-endpoint.ts:131-142` and current `:162-175` have identical predicate order and first-match exit.
3. **Pass for wire data, timing unproven.** `http/pairing-endpoint.ts:91-94` sends only the old status, headers and reason. The added write precedes the response.
4. **Pass.** `http/pairing-endpoint.ts:32-44,91` supplies fixed literals only. `log.ts:4-6,26-32,39-42,53-61` retains every stage unchanged.
5. **Fail.** `http/pairing-endpoint.ts:91-127,176-184` adds zero events on success and one per refusal, unlimited across requests from one caller.
6. **Pass.** `http/http-host.ts:30-41,185-190` retains and forwards the logger supplied by `service/remote-access.service.ts:320-321,700-714`.
7. **Partial.** `http/pairing-endpoint.spec.ts:86-230` pins 11 of 12 stages. The priority case is valid and the destroyed-response case proves branch selection only.

## Checked and clean

- **Response equivalence.** Parent `http/pairing-endpoint.ts:67-107,111-127` and current `:83-135,139-156` use the same incomplete-request keep-alive assignment, `securityHeaders('api')` and JSON serialization of the sole field `reason`. The pairs remain 415/unsupported-media-type, 413/too-large, 503/store-failed, 403/forbidden, 429/paused and 400/rejected on all seven 400 paths.
- **Effects.** Parent `http/pairing-endpoint.ts:105-151` and current `:131-184` call `onPairingChanged` on failed attempts and guard `onExchangeRejected` by matching manager generation. Admission closure still bypasses save-failure reporting. Other save errors call `onSaveFailed` after replying. Supersession still starts one unawaited revocation of the created device with the same failure callback. The 200 block is textually unchanged through API headers, JSON field order (token, deviceId, expiresAt) and `onPaired(record.label)`.
- **Live reads.** `http/pairing-endpoint.ts:105-106,139-141,162-175` stores functions only, including the existing `unavailable` reference. It checks admission currency, availability, manager generation, epoch and destruction in sequence. Returning on the first match skips every later predicate. The separate manager read in the callback guard already existed at parent line 112.
- **Disclosure and latency.** `log.ts:26-32,39-61` allows `reason`. All twelve literals are short lowercase words with optional hyphens. None match the prefix, 64-hex, case-sensitive uppercase/digit or newline patterns. No event value comes from code material, credentials, IDs, authorities, headers or labels. Formatting and the synchronous writer can add latency varying with string length and sink load. Every refusal uses the same call and the service catches writer exceptions (`service/remote-access.service.ts:113-119`). No reliable timing distinction was established. Constant timing cannot be guaranteed.
- **Wiring.** `http/pairing-endpoint.ts:23` requires only `event`. The final callback spread cannot replace the service logger (`service/remote-access-status.ts:176-182`). Both in-scope test setups supply event spies, including the host options spread (`http/pairing-endpoint.spec.ts:46-54,67-75`, `http/http-host.spec.ts:34-40,63,109`). No other in-scope library construction sites were found.
- **Test scope.** `http/pairing-endpoint.spec.ts:86-158` covers unsupported-media-type, too-large, code, paused, admission-closed and store-failed. Lines 159-192 cover admission-generation, unavailable, code-generation, epoch and response-destroyed. Lines 24-40 and 193-216 show epoch moving from zero to one during the suspended save. Manual revocation also increments the admission version (`service/admission-control.ts:33-47`). Both predicates would match. The assertion proves priority, while the loop itself proves skipped reads. Flipping the plain object's flag during the save models the live boolean correctly. Its write spy records an attempted 400 and cannot demonstrate delivery or finish on a disconnected socket. Lines 217-230 assert the exact generic body for wrong code alone.
