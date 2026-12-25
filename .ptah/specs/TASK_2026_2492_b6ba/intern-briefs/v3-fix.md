# Intern prompt — V3 fix round

Your file `prototypes/v3.intern.html` has the page shell and nothing else.
`<!--SPRITE-->`, `<!--SEC_LIMITS-->` and `<!--SEC_TASKS-->` are still
placeholders, and the `<script>` block is empty. The gate fails on 15
checks. You also did not run the gate: of your 53 tool calls only one was
`Bash`, and it was `ls`.

Three of your nine `Edit` calls were rejected as malformed JSON. Your single
`Write` call succeeded. So this round uses `Write` only.

## Step 1 — run the gate NOW, before you plan anything

```
node .ptah/specs/TASK_2026_2492_b6ba/review.mjs .ptah/specs/TASK_2026_2492_b6ba/prototypes/v3.intern.html
```

Read the failure list. You will run this same command after every step
below, and you are finished only when it prints `PASS`.

## Step 2 — do not use Edit in this round

Use `Write` only. `Write` creates a whole file, so write the page in parts,
each part a separate small file, then join the parts with one command.

Create these files with `Write`, each one complete and under 3 KB:

| File | Content |
| --- | --- |
| `prototypes/parts-v3/01-head.html` | `<!doctype html>`, `<html lang="en">`, `<head>`, the meta tags, `<title>`, then the opening `<style>` tag. Nothing else. |
| `prototypes/parts-v3/03-css-a.html` | The harness CSS and the inspector frame CSS. No `<style>` tag. |
| `prototypes/parts-v3/04-css-b.html` | The chip CSS and the task CSS, then the closing `</style>`, then `</head>`, then `<body>`. |
| `prototypes/parts-v3/06-shell.html` | The harness bar, the stage, and the opening `<aside class="inspector">`. |
| `prototypes/parts-v3/07-limits.html` | The whole PLAN LIMITS section. |
| `prototypes/parts-v3/08-tasks.html` | The whole TASKS section, then `</aside>`, `</main>`, and the tooltip panel `<div id="tooltip" role="tooltip" class="tooltip" hidden></div>`. |
| `prototypes/parts-v3/10-foot.html` | `</body>`, `</html>`, and your closing HTML comment. |

Two parts you must NOT write by hand. They already exist, and you will join
them in with the rest:

- `prototypes/tokens.css` becomes part 02.
- `prototypes/provider-marks.svg.html` becomes part 05.
- `prototypes/harness-script.html` becomes part 09. It holds the complete
  tooltip script, the theme toggle and the tooltip toggle, taken from the
  finished V2 prototype. Do not write your own.

Never retype a token value or an SVG path. Copying is the whole point of
this step.

## Step 3 — join the parts with one command

```
cd .ptah/specs/TASK_2026_2492_b6ba/prototypes && cat parts-v3/01-head.html tokens.css parts-v3/03-css-a.html parts-v3/04-css-b.html parts-v3/06-shell.html provider-marks.svg.html parts-v3/07-limits.html parts-v3/08-tasks.html harness-script.html parts-v3/10-foot.html > v3.intern.html
```

This is one line. Run it exactly as written.

Note the order: `tokens.css` sits between part 01 and part 03 because the
tokens must be the first thing inside `<style>`. The sprite sits after the
shell because it must be inside `<body>`.

## Step 4 — run the gate again

Run the Step 1 command. Fix what it names, rewrite only the part file that
owns the problem, join again, and run it again. Repeat until `PASS`.

Expect about six `Bash` calls in this round: one gate run at the start, one
join, and a gate run after each fix. That is the correct number. A round
with one `Bash` call has failed.

## What the content must be

Unchanged from `intern-briefs/v3.md`: concept C, "Ticker", one strip of
chips for the six providers, then the five task rows. Keep every rule of
that brief, including the focus ring on `var(--base-content)`, a `data-tip`
and an `aria-label` on every chip and row, and a CSS rule for every class
you use.

## Before you report

- The gate prints `PASS`.
- `v3.intern.html` is larger than 25 KB. The shell alone was 9 KB, so a
  smaller file means a part is missing.
- Your closing comment states only what the file really contains. Count the
  chips and the rows in the file before you write that comment.
