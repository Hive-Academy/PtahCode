# Review 1A: admission of Pi chats (commit 552028cd61)

Verdict: APPROVED, with two moderate items that need an owner. No blocking or serious defect traced.

## Answers
1. Non-Pi behavior: unchanged in ordering, errors and pooling that I could trace. Pi branches in `provider-session-open-request.ts` `request()` after the pair check and `relay()`. `pool.open` keeps the credential subject and `onSpawn` for non-Pi. Two small non-Pi deltas: `sameConnection` in `provider-session-pool.ts` now also compares `entry.profile` (same providerId with another profile cannot occur today), and `provider-session-chat-options.ts` uses `Reflect.get` and `Object.keys` (same semantics).
2. Fail-closed: yes. A missing runtime, a disabled generation, a missing or invalid selection, a model mismatch, a pair mismatch (`hasConsistentPiSessionPair`) and a `binding.profile` mismatch all throw typed `unavailable` errors. `runtimeFor('pi')` returns the runtime even when disabled, but the builder (`piPoolRequest`) and the wrapper in `provider-session-composition.ts` both check `generation()`. An unknown profile finds no runtime and throws.
3. Cross-chat: entries are keyed by `sessionId`, and `runId` is checked against it in `pool.open`. The reuse key includes generation, workspace, source snapshot, model, tool profile, policy fingerprint and instructions. `assertCurrent` runs before reuse, before the open and after it. A late open is closed. No cross-chat leak traced.

## Moderate
- M1 `provider-session-pool.ts` (`retireStaleKeys` matches only providerId plus keyRevision; Pi has no keyRevision). Nothing in 1A releases a live Pi entry when Pi is disabled or the generation changes. `piRuntime.dispose()` runs only at app shutdown (`provider-session-composition.ts`). Scenario: the user disables Pi; the open session keeps its worker, source and key until the idle sweep (the sweep skips running turns). Fix: have the disable path call `pool.releaseAll()` or a profile-scoped release. Confirm that 1B or 1C owns it.
- M2 `provider-session-pool.spec.ts:810-895` ("Pi pool admission") is mock-based. `fixture()` returns one runtime for any profile. It tests parallel open, profile mismatch and a late open after disable. It does not test any of these:
  - a live entry after disable or a generation change
  - `openRequest.runId !== sessionId`
  - a resume `nativeSessionId` mismatch in `sameConnection`
  - the `acquireForHistory` Pi path
  - two chats with different Pi sessions
  The "isolated opens" claim in the report is not proven by this spec.

## Minor
- `provider-session-open-request.ts:150`: a model switch in an existing Pi chat throws `pi-source` instead of a typed model-change message.

## Not verified
- Linux/unsupported-host gating (not in 1A; presumably the runtime supplier).
- Consumers of the new global `PI_PROVIDER_ENTRY` registry row (`authType: 'apiKey'`) in VS Code, CLI and benchmark hosts.
- Where `chatOpen` entries are cleared.
- Persisted-identity refine behavior on existing data.
- All specs (nothing run).
