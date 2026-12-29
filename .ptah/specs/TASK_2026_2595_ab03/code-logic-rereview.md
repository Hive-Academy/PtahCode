REVISE

## Earlier findings

1. Not fixed — D5 blocks reuse after the 30 s TTL, but a failed explicit refresh can still leave a signed-out owner showing available within it.
2. Not fixed — D6 fixes the 45 s Antigravity recache example. The ordinary cache path still bypasses provider age for background callers.
3. Validly deferred — D7 covers the pre-existing Kimi launch after Electron disposal during temporary directory creation.
4. Fixed — `plan-usage.service.ts:414` excludes explicit refresh from background pinning. The sole cancellable waiter can abort the flight.

## Remaining failure paths

All service references are under `libs/backend/auth-providers/src/lib/quota/`.

**Serious — A failed refresh inside the TTL still permits confirmed room**  
`plan-usage.service.ts:376-390,419,675-703` and `readers/kimi-cli-usage.source.ts:511-514,547-561`

Cache low Kimi usage at 0 s. Sign out and complete a manual refresh at 10 s with `cli-not-signed-in`. Settlement marks the entry superseded and returns stale. A background route at 11 s takes the first side of the TTL condition, skips the marker and returns the old available windows without another read. Check supersession before either background cache path.

**Serious — An older success can undo a newer failure**  
`plan-usage.service.ts:398-402,457,673-678,705-709`

With cached sequence 1, start Codex refresh 2, then refresh 3 with CLI fallback enabled. The distinct flight keys allow overlap. If 3 fails first, it marks entry 1 but leaves its sequence at 1. A delayed pre-failure success from 2 then replaces it and clears the failure time. At 31 s after insertion, routing can again return available early despite failure 3. Track the latest completed sequence per scope even when no replacement is cached. The reverse order (older failure after newer success) is guarded correctly.

**Moderate — Recently inserted data can already exceed 15 minutes**  
`plan-usage.service.ts:380-390,418-422,636,708`

Use the Codex fixture at `plan-usage.service.spec.ts:1707-1716` but advance only 1 s. The observation is now 15 min 1 s old, yet routing returns it immediately. Apply the provider age check to background available hits inside the TTL too. Outside it, the fallback order of read time, fetch time and service time is sound.

## Coverage

Claude named routes, usage directories and Claude CLI readings bypass early reuse. Accepted Antigravity refreshes discard the entry and redirect older flights. Grok isolates sessions and account-only reads.
Focused Jest passed all 94 service tests. The scenarios above are code traces. The new failure and age tests both advance past the TTL.
