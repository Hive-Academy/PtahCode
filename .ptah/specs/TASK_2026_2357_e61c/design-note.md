# Batch D1 design

Hosted queries expose raw SDK messages via the executor's stream tap.
`StreamTransformer` invokes it before dispatch to `SdkStreamProcessor`
and before `UserMessageTransformer` converts tool results to UI events.
Inspect raw user tool-result blocks here and correlate assistant tool-use
blocks by ID for the warning. A raw SDK result closes the observation window.
The adapter's existing result handler releases the pump's turn claim.

`SdkPermissionHandler.createCallback` centralizes permission decisions and
returns them to the options builder's gates. Record the final hosted
`canUseTool` deny at the query boundary, including any gate decision, against
the same query record and tool-use ID. The guard changes no permission result.

`PeerSessionMessenger` uses `SdkAgentAdapter.sendMessageToSession` through
`SessionLifecycleManager` and `SessionStreamPump.sendMessage`. Use that same
pump entry point from the result tap. The normal turn claim holds the notice
until the SDK result releases the queue. Check ownership, stop, pending input
and guard eligibility again synchronously before enqueue.

Add `helpers/session-lifecycle/false-cancellation-guard.ts` and its spec.
The registry owns one guard with an injected clock. Query state is weakly
keyed by the record so displaced streams cannot affect replacements.
Diagnostics retain the last eight host interrupt/abort records per query.
A two-per-hour rolling quota uses the resolved SDK session ID so a resume
retains the quota. Human input is recorded at send entry before message
construction can yield. The guard observes native Anthropic hosted queries.

## Decisions

- Use the raw stream tap instead of UI events. It sees original result text
  and the existing result boundary. This can be moved without a public API change.
- Use the shared pump instead of re-entering the adapter. Ownership and input
  can be checked at the queue boundary without scheduling another task.
- Use a visibly labeled Ptah message through ordinary chat input. The current
  renderer path drops echoed non-human, non-peer host input.
