# Context — TASK_2026_2530_1ca5

## User request (2026-12-18)
"Use our CLI lanes for the heavy lifting; you delegate and orchestrate."

In the PR review pipeline (setting already configured on this machine), when lane usage is short
the review steps (lenses) are not divided according to the available lanes.

Evidence from screenshot (PR #1925 run, head 0b45fae8cc, trigger Poll):
- "Why lanes stopped — 1 of 4 lenses":
  - `No lane with room` codex — "Every lane was at its limit when this stage started."
  - `Lane failed` ptah-cli:pc-23b5bd72-c44b-4422-ad71-b647c96e3bbd — "ptah-cli CLI is not installed.
    Install it and run authentication before using." (this is the "llama code" Ollama Cloud
    ptah-cli lane, which IS available per ptah_agent_list)
  - `Ran without a limit check` antigravity — usage limits could not be checked.
- Result: Partial coverage, 3 of 4 lenses ran (security-privacy partial; stage "Earlier lens try
  (security...)" Partial coverage, 3s, on ptah-cli:pc-23b5bd72 kimi-k2.7-code:cloud).
- Lenses: correctness-lifecycle, contracts-callers, security-privacy, host-di-config.
- Settings: Lane pool (in order) 1 codex gpt-6.1-terra, 2 antigravity gemini-4-neon-medium
  (Limit unknown), 3 llama code ollama-cloud kimi-k2.7-code:cloud. Lane cap per PR 6.
  Pins: all roles "Follow the pool".
- Many runs show "Partial coverage" / "Superseded"; others "publication: GitHub bot lacks permiss...".

Second question: can a user mention PtahCode (bot) in a PR to request a review? Initial grep
found no issue_comment / mention trigger in review code (triggers seen: Poll, Manual).

## Gate 0.1
- Preference source: current user instruction (use CLI lanes). Mode: enabled. Approval: lane-review.
- Route 9c8ec81b: research→codex gpt-6.3-astra, implement→codex gpt-6.2-astra,
  review→antigravity gemini-4-neon-high (limit unknown). Unavailable: copilot, cursor, opencode,
  pi (not installed), kimi (at limit), claude (disabled).

## Lanes
| Phase | Lane | Agent ID | State |
| ----- | ---- | -------- | ----- |
| research (root cause) | codex | 903dfbbc-fe95-43f5-aac4-b0dda138469f | running |
| research (root cause) | codex | 903dfbbc | delivered, accepted (root cause verified at gateway.ts:239 / manager:940) |
| research (mention trigger) | llama code pc-23b5bd72 | 0fb0df97-5737-430a-8ed9-1ef1748c931f | failed: ECONNREFUSED, 0 tool calls (infrastructure) |
| research (mention trigger) retry | grok | (see status) | running |
| implement Batch A (gateway) | codex | aa3b46de-baed-4107-b871-56c8306895ca | running |
| implement Batch B (review-core) | codex | 135b308c-f217-4adf-8486-698426bf5113 | running |

Batch A resumed as 1a643a3f (delivered: 49 gateway + 436 runtime tests). Batch B 135b308c delivered (118 review-core + 8 review-runs-ui tests). Mention research retry grok cddbf6a2 delivered.
Review: antigravity gemini-4-neon-high (cross-family vs codex authors) → review-logic.md.

## Orchestrator verification (2026-12-18)
- `npm run verify -- -t lint,typecheck -p <5 projects>`: 10/10 succeeded.
- `npm run verify -- --related -p <5 projects>`: 17/17 succeeded, exit 0.

## Flow
BUGFIX Partial: research (root cause) → batch → implement → review → tests → completion.
