# Lane B report — partial

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts:651`: replaced the lookahead in the advertised base pattern with an equivalent leading-character class. `nav/inspect.ts:32` uses the same expression.
- `scripts/lane-health.mjs:1` and `package.json:34`: added a read-only SQLite diagnostic using Electron's Node. Log output reports matching counts only, to avoid exposing prompts or secrets.
- `libs/backend/review-core/src/lib/lanes/review-lane-attempt.ts:78` already has a shared observed-stop map and marks stopped lanes at limit in choose; further tracing and fixes are needed to ensure all usage-limit paths are recorded and antigravity model pools respected.

Check: `npm run lane-health -- --days 7 > .ptah/tmp/lane-b-health.log 2>&1` passed. Seven-day outcomes: anthropic 54 delivered, 48 usage-limit; antigravity 86 delivered, 91 user-stop, 13 no-deliverable; openai-codex 449 delivered, 1 timeout; kimi 2 delivered. Review failures: context/unknown 29, discovery/unknown 13, lanes/lane-failed 13, context/git-timeout 10, lanes/lane-timeout 5, publication/unknown 5, verification/unknown 3. Latest 40 agy logs: 24 RESOURCE_EXHAUSTED matches, 24 quota reached matches, 2 invalid parameter schema matches. These counts can overlap.

Unfinished: comprehensive advertised schema scan and regression spec; review selection and specs; focused Jest, TypeScript, and ESLint checks. The diagnostic groups durations and last failure by verdict and failure class rather than one aggregate row per provider, and reports log counts rather than the latest error timestamps. No out-of-write-set runtime change identified yet. The required report itself is in the requested deliverables directory.
