# Context: invalid ptah-ui blocks (TASK_2026_2656_9d52)

Program goal: G24. GitHub issue: #2188 (full report, reproduction steps and code pointers).

## Problem

An agent wrote its `ptah-ui` blocks as JSON instead of the line grammar. Every block failed,
the reader saw the raw source plus a parser message, and the agent was never told, so it
repeated the mistake for the whole session.

## Scope (acceptance)

1. The agent is told on its next turn that a block was invalid, with the reason, once per
   failed block. Today blocks compile only in the frontend (`ptah-ui-block.component.ts`, the
   display panel), so a backend check of the finished reply is needed.
2. The near-miss tone `warning` in a `note` line is either accepted as `warn`, or the parser
   reason names the valid tones clearly. Today `parseNote` in
   `libs/shared/src/mcp-apps-contracts/ptah-ui-parser.ts` says "note needs a tone (info, ok,
   warn or error) and text".
3. The reader sees one plain line for a failed block, and its source is collapsed by default.
   A body that starts with `{` or `[` gets a clear reason ("this block is JSON; ptah-ui uses
   the line grammar").
4. Numbered lists in chat show their numbers.
5. The prompt hint (`libs/backend/agent-sdk/src/lib/prompt-harness/ptah-ui-hint.ts`) states that
   `ptah-ui` is a line grammar and gives a two-line sample. The Codex variant gets the sample
   without the skill sentence.

## Notes

- Duplicate check on 2026-12-29: no open task covers this. TASK_2026_630_2250 (display panel
  follow-ups) is a different scope.
- Electron first: renderer changes need the visual check in both themes.
