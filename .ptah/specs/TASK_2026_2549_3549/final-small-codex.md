REVISE

## Follow-up

1. **Refused send — partly closed.** For an existing tab, `provider-session-turn-stream.ts:189-193,216-224` restores the old route on refusal and commits the proposed one on admission. The real host map test at `provider-session-chat-host-ports.spec.ts:273-287` covers prompt and acquire failures. Startup approvals intentionally use the proposed tab. Two cases remain below.

2. **Registry publication — closed.** `pi-composition.ts:787-803,869-873` reads the array, rejects built-in IDs and returns the first schema-valid match without publishing. This matches `provider-registry.ts:554-593`. The empty registry stays empty after lookup in `pi-composition.spec.ts:1245-1248`.

3. **Transient read — partly closed.** `file-settings-manager.ts:352-376` retries read and parse errors three times, 5 ms apart. A brief unlink before replacement still fails the initial stat immediately. At cache expiry that retires active chats via `pi-connection.ts:269-277`. Include stat in the bounded retry and cache the version from the successful attempt. Keep explicit false immediate.

4. **Per-message disk access — closed for steady traffic.** `pi-composition.ts:767-778` reuses confirmed true for 250 ms and bypasses it for in-memory false. With a missed event the next check after expiry sees disk, including the idle heartbeat at `pi-runtime.ts:347-358`. The test at `pi-composition.spec.ts:1279-1295` advances the clock. Overlapping writes expose a separate regression below.

5. **Live test — partly closed.** `pi-live.spec.ts:567-614,707-721` rejects unknown survivors, verifies the main exit and tracked cleanup, and awaits the original close promise, preserving rejection. `pi-live.main.ts:109-133` suppresses monitored writes by default. However, `pi-live.spec.ts:107-125,200,208` accepts any key file with `PTAH_E2E_PI_FAKE_OUTPUT=1`. A leftover flag during a real run forwards a split key prefix before detection. Suppress output for all file-supplied keys or confine forwarding to a generated synthetic fixture.

6. **Deferred cases — open as agreed.** `file-settings-manager.ts:243-246,853-869` can still overwrite an outside edit from the older committed image. `pi-live.spec.ts:548-564,611` documents the detached child missed between samples. Neither drives this verdict.

## New finding

### Major — Honor a committed switch-off during queued writes

`pi-composition.ts:770-778` can reuse an earlier true even during a delivered false notification. Warm the cache, then call `set(false)` and `set(true)` on the switch without waiting. `file-settings-manager.ts:238-246,266-276` exposes the second value immediately and emits false after the first save. `pi-connection.ts:707-711` ignores the payload and rereads. Within 250 ms it sees cached true while disk is false. If both writes finish within that window, the old generation and grants survive the entire off/on cycle.

Invalidate the confirmation before invoking the switch listener so the first notification checks committed disk. Test back-to-back writes with a warm cache and assert retirement before re-enable.

## Remaining routing cases

**Major.** Resume without a tab, then refuse a send from a named tab. `provider-session-chat-adapter.ts:283-288,319` permits that resume and `provider-session-chat-session.ts:36,57` leaves the tab absent. `provider-session-chat-host-ports.ts:93,156,182-188` replaces the fallback route. The truthy guard at `provider-session-turn-stream.ts:217` skips restoration. Later approvals use the refused tab at `provider-session-approval-presentation.ts:168`.

**Moderate.** On prompt failure with process exit, `provider-session-turn-stream.ts:214-218` calls `broken` before restoration. `provider-session-chat-adapter.ts:501-503` immediately publishes the break notice and `provider-session-chat-host-ports.ts:238-244` captures the proposed tab. The original tab misses the notice.

Restore the previous host mapping before calling `broken`, deleting the override when no tab existed. Test both cases against the real map and the first notice payload.

Static review only. I did not run tests, launch Electron, inspect credentials or measure timing or process cleanup.
