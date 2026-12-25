# Turn-end background fallback tests

Updated three cases in `turn-end-handler.background.spec.ts` for `handleTurnEnded`, `handleSubagentEnded`, and `handleTurnFailed`. Each title now says “logs at debug”. Each test checks the original message and session ID payload on `console.debug` and verifies that `console.warn` stays silent, matching the neighboring service spec.

Kept the checks for no background update, known-agent completion, and no routing to `handleChatError`. The service was untouched.

## Checks

- Jest passed both requested suites, with 52 tests passed and 0 failed.
- ESLint passed on the background spec with exit code 0.
- Separate Ptah diagnostics reported TS2353 on the existing `knownEntry.summary` fixture field. `BackgroundAgentEntry` does not declare it. The fixture was outside the logging change and remains unchanged.
