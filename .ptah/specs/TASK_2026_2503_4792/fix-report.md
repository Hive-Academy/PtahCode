# Logic review fixes

All three findings were confirmed in code and reproduced before fixing. Six regression cases now pass.

1. Both the stream monitor and tool observer read unchecked assistant content. They now tolerate missing or null messages and skip malformed blocks while retaining valid tool requests. Tested with and without monitoring.
2. Cold resume lost the original SDK key on rebind. Budget, turn identity, result and terminal callbacks now use the stable tab key when available. The regression checks counting and teardown under the new SDK ID after the old key disappears.
3. Observing disabled budgeting via tools or usage now clears partial counts and withdraws the queued hint without disturbing other notices. The once-per-turn flag survives toggling. Config failures warn once and retry on the next tool frame. Tests cover both disable paths and recovery. Cleanup occurs when the service observes the setting change.

Focused agent-sdk Jest passed 308 tests across three suites. Library tsc --noEmit passed. ESLint on six files passed with five existing warnings. The degradation audit passed with zero unsuppressed sites. Coordinator tool descriptions were untouched.
