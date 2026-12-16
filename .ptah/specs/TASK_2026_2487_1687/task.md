# Task: Scheduled run that gives up is still 'succeeded' and leaves no transcript

**Status:** in_review  
**Type:** BUGFIX  
**Branch:** fix/scheduled-run-success  
**Issue:** #1687

## Symptom

A scheduled run that stopped early after a tool call was refused was recorded as
`succeeded` with `error_message = null`, its `result_summary` was cut at 500
characters, and the run kept no transcript. Under `bypassPermissions` nothing
logged which command was refused or why, and the SDK session id on the row had
no transcript to read.

## Root cause

`JobRunner.run` marked every dispatched prompt run `succeeded` unless the SDK
terminal message was an error subtype. A refusal is not an SDK error: the model
receives a rejection tool result, ends its turn, and the SDK reports
`subtype: 'success'`. The runner also sliced every stored summary to 500
characters and kept only the SDK session id, never the tool calls.

## Fix

See `decisions.md` and the PR.
