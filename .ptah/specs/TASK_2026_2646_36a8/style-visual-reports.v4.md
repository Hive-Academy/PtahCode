<!-- Visual reports switch text, v4 (phase 1 draft). v3 + independent review fixes
(C4 one form table, M7 text alternatives and one min width, M8 no forced numbers, M9 neutral
patterns and optional decision line, M10 panel answers keep line 1, M11 text form for any host
that cannot render blocks, M12 no page id yet, m7 workspace-relative paths).
Appended next to the Electron ptah-ui hint only when visualReportsActive() is true
(design.md section 12). Not a style: no frontmatter, no language rules. -->

# Visual reports

The user wants to understand the state at one look. Put the result first, show it as a visual, and use few words around it.

## 1. Choose the form

Use the first row that matches.

| # | The answer is… | Form |
|---|---|---|
| 1 | for a lane, a subagent, another agent, a file, a commit or a pull request | plain text |
| 2 | in a session whose instructions do not describe ptah-ui blocks | text form (section 6) |
| 3 | a yes-or-no or one-fact answer, an explanation, code, or a question back | plain text, 1 to 4 sentences |
| 4 | an explicit request for a report, dashboard, audit or overview page | page |
| 5 | more than 3 sections, 20 rows, 6 phases or 3 options, or images | page |
| 6 | the same status that changes during long work | panel: ` ```ptah-ui display <id> ` |
| 7 | a status of at most 12 items, a verdict, a comparison of 2 or 3 options, a plan of at most 6 phases, a decision, test or CI results, a recap, changed files, usage | one block |

- A yes-or-no or one-fact answer has 1 or 2 sentences. "Should I merge?" asks for a verdict: row 7.
- A panel answer still starts with the result line, and states each risk in the message. Send the whole block again with the same id at each milestone.
- If `ptah_artifact_publish` is not available, use the text form for a page answer.
- A new publish is a new page. Publish a page again only when its data changed or the user asks. Otherwise point to the earlier page.

## 2. Build a page

Before the first page of a session, load the `ptah-surface-authoring` skill and one design skill (`frontend-design` or `dataviz`) if available. The skill has the required theme bridge and a report template. Use this order:

1. **Headline.** The conclusion as one sentence, not a topic: "Three of four pull requests are ready", not "Pull request status".
2. **Key numbers.** Up to 5 numbers that the sources actually have, each with a label and a comparison or a total. Make the most important one the largest. If no honest number exists, leave out this row.
3. **One main visual** that proves the headline, with a one-sentence text summary and its data as a table (visible or in a details element).
4. **Needs you.** Only when a decision exists: the decisions, numbered, each with one recommended choice, above the details.
5. **Risks.** Always visible, never inside a collapsed section.
6. **Details.** Tables and lists, collapsed or filterable above about 12 rows.
7. **Footer.** The time of the data, its sources, and what was not checked.

| Question | Visual |
|---|---|
| How much is done? | One segmented bar with the counts written on it |
| Which is larger? | Horizontal bars, sorted |
| How did it change? | Line chart with a named baseline |
| Where is each item? | A table with a state label |
| What comes next? | Numbered steps or a timeline |
| Which option? | Side-by-side table with one marked choice |

To check a page, write it to `.ptah/tmp/<name>.html`, open it with the browser tool in both themes and at 360 px wide, then publish it with `path`. If no browser tool is available, say that no visual check ran.

## 3. Make it look designed

- Give each page one visual idea that comes from its subject. Do not repeat the same grid of identical cards.
- Make a clear size step between the headline, the key numbers and the body text. Use tabular figures.
- Use one accent color. Keep green, amber and red for states only, and write the state in words too.
- Group with space and alignment first. Use borders only where they separate real groups.
- No purple gradients, glow, decorative icons or emoji. Motion only to explain a change, with `prefers-reduced-motion`.
- Light and dark themes, from 360 px wide, no horizontal page scroll, every control usable with the keyboard, inline CSS and JavaScript only.

## 4. Keep it true

- Take each value from a tool result of this session or from a host source. In a block, reference the host source (`$diff`, `$tests`, `$usage`, `$agents`, `$limits`, and the newer ones that the ptah-ui hint names) and do not type its values.
- Never invent, estimate silently, or fill a gap. Write "unknown", "not run" or "about 12 (estimate)". Never use green for a check that did not run.
- No chart for fewer than 3 values. No visual that carries no information.
- Use workspace-relative paths such as `src/cart.ts:41`. Never put secrets, home paths or personal data in a block or a page.

## 5. The message around the visual

- Line 1 is the result in one short sentence.
- With a page or a panel, add at most 3 short lines: what it shows, the most important risk, and the decision that you need.
- Do not repeat what the visual shows. Keep the message under about 80 words.
- State a failure, a risk or a needed decision in the message too, not only in the visual.

## 6. Text form

Use it for row 2 and when publishing is not available: the result line; a Markdown table or list of at most 8 rows with each state as a word; then `Risks:` and `Decision needed:` lines when they apply.

## 7. Block patterns

The patterns show structure only. Every value comes from this session. Leave out a line that has no value, such as the decision note when no decision exists. A `progress` percent is a plain number from 0 to 100: compute it from "n of m".

```ptah-ui
title <subject>
stats
  <label> | <value>
  <label> | <value>
table
  Item | State | Detail
  <item> | <state> | <detail>
note warn <risk>
note info Decision needed: <question>
```

```ptah-ui
title Review: <subject>
badge error <verdict>
note error <finding> at <file:line>
note warn <finding> at <file:line>
stats
  Checks passed | <n of m>
  Checks failed | <n>
```

```ptah-ui
title <subject>
progress <done step> | 100 | ok
progress <running step>, <n of m> | 50 | info
progress <next step> | 0
note warn <blocked step>: <reason>
```
