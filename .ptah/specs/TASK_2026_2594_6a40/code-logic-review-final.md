REVISE

## Moderate — Ollama Cloud discovery ignores the lane’s own credential

`libs/backend/auth-providers/src/lib/provider-models.service.ts:784-788,831-832` and `libs/backend/auth-providers/src/lib/providers/local/ollama-model-discovery.service.ts:243-244,262,354-357`

Give an Ollama Cloud lane its own key and configure a different main key. The run and connection test use the lane key. Both model lists pass that key to `fetchModels` (`ptah-cli-rpc.handlers.ts:352-357`, `lane-model-listing.adapter.ts:295-306,325`). But `provider-rpc.handlers.ts:214,671-673` registers a zero-argument fetcher. The catalog service calls it without the resolved key and uses an empty credential fingerprint for dynamic fetchers. Discovery reads the main slot again and uses it for the remote tags request. If only the lane has a key, that request is anonymous. The metadata client attaches authorization only when supplied a key (`ollama-cloud-metadata.service.ts:241-249,545-550`).

This pre-existing behavior defeats the stated agreement between runs and both model lists in `ptah-cli-lane-key.ts:9-19`. The credential mismatch is confirmed. Whether the returned catalog differs by account is unknown. The request still goes to Ollama Cloud.

Pass the resolved lane credential through the Ollama fetcher and scope cached results to that credential. Preserve main-account discovery for callers without a lane. Test the registered fetcher with distinct lane and main credentials and with only a lane credential. The new adapter test stops at a mocked `fetchModels` (`lane-model-listing.adapter.spec.ts:384-396`).

## Other review results

- The earlier rounding defect is fixed. Both parser inputs use the same conversion. Only a remaining fraction of 1 yields zero usage. The spec checks that 0.9996 yields 0.1% and stays unconfirmed without a reset (`antigravity-usage.parser.ts:74-79,101,147-148,181-182`, `antigravity-usage.parser.spec.ts:38-47,82`).
- The run, profile and connection test agree with the meter on empty, whitespace and Ollama sign-in slots (`provider-owner.resolver.ts:313-315,439-445`, `plan-credential.source.ts:130-143`). The registry’s `hasStoredKey` describes the instance slot. Cloud availability remains true through its auth type (`ptah-cli-registry.ts:302-325`). I found no other conflicting slot reader or change to valid native Claude, Anthropic API, local or proxy lane behavior.
- I found no confirmed key disclosure or wrong-provider or wrong-endpoint delivery. The direct Cloud URL is selected for a real key (`ptah-cli-registry.ts:1577-1591`). The existing connection-test catch logs an exception message before sanitizing the returned error (lines 721-732). I could not establish that an exception contains the key.
- `window-state.ts:238-248,270-299` preserves exhaustion, reset passage, missing usage, estimate and age checks. Active limits still take precedence in `lane-state.ts:410-445`. I checked the other direct callers in `limits-view.ts:353`, `plan-tile-view.model.ts:46` and `plan-window.model.ts:76` and found no further defect.

Reviewed `main...799207e407` including `2b50c19c18`. All nine changed Jest suites passed in focused runs, 300 tests total. No live provider calls were made for verification.
