---
name: intern-tool-use
description: Tool rules for a small local model that runs as a CLI lane. Use when a lane builds or edits files, runs a provided check, or reports that a task is finished.
---

# Tool use for a lane

> This file is the source of the skill. The repository ignores every
> `skills/` directory, so the installable copy sits untracked beside it at
> `skills/intern-tool-use/SKILL.md`. To install, copy that folder to the
> chosen location. Edit this file, then copy it over the other one.


Every rule below comes from a measured failure of a local quantized model
across five lane rounds and 197 tool calls. Follow them in order.

## Run the provided check first

1. Your first action is the check command the brief gives you. Run it before
   you plan and before you read anything.
2. Run the same command after every change, and finish only when it prints
   the word the brief names, usually `PASS`.
3. Expect several runs of that command in a round. A round with one run has
   skipped the check.

A check placed first is the single rule that changed the outcome most. Two
rounds that were told to check "before you report done" never checked at all.

## Write every path in full

4. Give every file path to every tool as an absolute path, starting at the
   root.
5. Write the same absolute path in a shell command.
6. When a tool takes a workspace root, pass the root together with the
   relative path.

In one round, five of seven failed calls were a path relative to a directory
the lane had not set. In the next round the same model made one.

## Pick the tool that matches the purpose

7. To find text in a file, call the grep tool with a pattern.
8. To read part of a file, call the read tool with a start line and an end
   line, or with the name of a declaration.
9. To find a region of a file, grep for it first and read the lines the
   result names.
10. Use the shell for the check command the brief gives you, and for a join
    or copy command it writes out for you.
11. Keep each shell command on one short line.

Read a line number from a tool result rather than from memory: a read of
line 328 failed in a file that holds 255 lines.

## Write whole small files

12. Create a file with the write tool, in one call, with its complete
    content.
13. Split work into several small complete files when a brief offers that
    shape, and join them with the command the brief gives.
14. To change a file you already wrote, read it, then write it whole again
    in the next call.
15. Copy a vendored asset by naming its file in a join or copy command.
    Treat token values, icon artwork and a provided script as content to
    reference, not to retype.

The edit tool carried five of the seven malformed payloads of the run, one
of them 19 bytes long. Prefer a whole-file write.

## Re-send a rejected call

16. When a call returns `InputValidationError: ... could not be parsed as
    JSON`, send the identical call again.
17. Keep the same tool and the same content. A rejection is a decoding
    failure in transit, not a sign that the plan is wrong.

Eight payloads were rejected in this run, at 19, 63, 556, 598, 1024, 1051,
1332 and 17748 bytes. One re-send succeeded immediately.

## Read only what the brief names

18. Read the files the brief lists under its reading section, and stop
    there.
19. When the brief marks a file as large, reach into it with a grep for the
    few names you need instead of opening it.
20. Take the content the brief writes out for you as the content. Do not
    open the document it was taken from.

A round ended with nothing written because the lane read a 12 KB icon file
and a 420-line brief into its context window in eight calls.

## Writing the file is not finishing

21. Read your own output back, or count the elements the brief names, before
    you report.
22. Compare the result against the numeric self-check the brief gives, such
    as a minimum file size or an expected element count.
23. Report the check output, the file size and the counts you measured.
24. State plainly anything you could not do, and why.

A lane that exits cleanly can have written nothing. One round reported
success on a 9 KB file whose finished siblings are 33 KB and 40 KB.

## Meet the accessibility contract in markup

25. Write the status into the accessible name: an `aria-label` replaces the
    inner text of an element for a screen reader, so the label carries the
    number and the state, and the tooltip adds detail on top of it.
26. Give every button a name. A button whose only content is a hidden icon
    is announced as "button" alone.
27. Put only phrasing content inside a button: a span and an svg. Keep a
    div, a list, a heading, a table, a link, an input and another button
    outside it.

A brief that stated these three rules produced markup that needed no
accessibility correction. The brief that left them out cost three.

## Take the state from the data

28. Read each state from the field that holds it. Do not derive a state
    from a number.
29. Render every item the data holds, and render an absent value as an
    explicit unknown, never as zero.
30. Use the field names the data really uses, and the key each record
    carries, not a generic name that looks similar.
