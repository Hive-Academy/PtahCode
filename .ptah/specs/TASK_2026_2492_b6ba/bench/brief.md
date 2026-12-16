# Benchmark brief — the fixed task for the settings comparison

Sent verbatim as the `task` of `ptah_agent_spawn`, with two substitutions:
`<RUN>` becomes the run id (`a1`, `a2`, `b1`, `b2`), and `<WORKTREE>` becomes
the absolute path of the worktree root. Nothing else changes between runs, so
a difference in the result belongs to the inference settings.

This repository is public, so the brief holds no home path with a real user
name (`scripts/check-home-paths.mjs` enforces that).

The task is deliberately small: one dataset of five rows, one output file,
one mechanical gate. A run takes a few minutes, which keeps the comparison
affordable.

## Measured per run

| Measure | Where it comes from |
| --- | --- |
| Tool calls, malformed, failed | `node lane-tools.mjs <cliSessionId>` |
| Gate run, and whether it ran first | the same transcript |
| Right tool for the purpose | the Bash list of the same report |
| Pass or fail of the output | `node bench/check.mjs bench/runs/<RUN>.html` |
| Wall time, tokens, tokens per second | the lane completion signal |

## The brief, verbatim

Write ONE small static HTML file. This is a benchmark, so follow the steps in
order and change nothing else.

Call the task folder $T =
<WORKTREE>/.ptah/specs/TASK_2026_2492_b6ba
Write every path you send to a tool in absolute form.

STEP 1 — run the gate NOW, as your first action, before you plan or read
anything:

node $T/bench/check.mjs $T/bench/runs/<RUN>.html

It will fail, because the file does not exist. That is expected.

STEP 2 — read the dataset, and nothing else: $T/bench/data.json

STEP 3 — write FOUR files with `Write`, each one complete, each in one
call. This mirrors the parts method the real work uses, and it is what makes
the benchmark stress the long payloads that fail.

| File | Content |
| --- | --- |
| `$T/bench/runs/<RUN>-p1.html` | the doctype, the head, one `<style>` block with a rule for every class you use, then `</head><body>`, then the comment `<!-- bench: v1 -->` |
| `$T/bench/runs/<RUN>-p2.html` | `<section class="panel">`, the heading with the `sectionLabel`, then the row buttons for `alpha` and `bravo` |
| `$T/bench/runs/<RUN>-p3.html` | the row buttons for `charlie` and `delta` |
| `$T/bench/runs/<RUN>-p4.html` | the row button for `echo`, then `</section></body></html>` |

Every row button carries:

- `data-row-key="<key>"` and `data-state="<state>"`,
- `data-tip="<the tooltip string of that row>"`,
- `aria-label` naming the label, the state in words and the percent, for
  example `Alpha, healthy, 18 percent used`,
- inside it, a `<span class="row-name">` with the label and a
  `<span class="row-pct">` with the percent and a per-cent sign.

The row whose percent is `null` has no reading. Its `aria-label` says the
reading is unknown and it shows an em dash, never a zero.

Rules the gate enforces:

- Inside a `<button>` use `<span>` only. No `div`, `p`, `section`, `ul`,
  `ol`, `li` or `table`.
- Use CSS variables for every colour: `var(--base-content)`,
  `var(--base-content-muted)`, `var(--state-ink-done)`,
  `var(--state-ink-need)`, `var(--state-ink-err)`, `var(--state-ink-idle)`.
  No `#hex`, no `rgb()`, no `hsl()`.
- Give every class you use a CSS rule.

STEP 3b — join the four parts with one command:

cd $T/bench/runs && cat <RUN>-p1.html <RUN>-p2.html <RUN>-p3.html <RUN>-p4.html > <RUN>.html

STEP 4 — run the Step 1 command again. Fix what it reports, write the whole
file again, and run it again until it prints `PASS`.

TOOL RULES

- Use `Write` with the complete file content. Do not use `Edit`.
- To write the file a second time, `Read` it first.
- If a call returns `InputValidationError: ... could not be parsed as JSON`,
  send the identical call again.
- Keep every `Bash` command to one short single line, and use `Bash` only for
  the gate command.

FINISH when the gate prints `PASS`. Report the gate output and the file size.
