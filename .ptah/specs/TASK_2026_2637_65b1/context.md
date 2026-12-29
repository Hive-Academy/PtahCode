# Context

CI failed on many pull requests that did not cause the failures. Cause, from the CI logs of 2026-12-26:

- Tests with real time limits failed on slow runners: `usage-summary` (100,000 rows), the Pi host, `VoiceSessionLoop` and `AppConnectionManager`.
- macOS runners were often not available. That change is in #2055.

This task makes those tests count work instead of time, and adds `CLAUDE.md` rules for merges, new CI attempts, GitGuardian and questions to the user.
