# Context

A review that ends partial (a stage ran out of time, the verifier was cut short) always gave the
commit status `error`, even when the review had already found a Critical or Major issue. `error`
does not block a merge the way `failure` does.

## Scope

- A partial review with a Critical or Major accepted finding now gives `failure`. The text starts
  with the level and says that the review is partial.
- The partial text names the findings that the verifier could not judge (withheld) and the
  severities of findings that its lane budget never reached (unverified).

## Not in scope

- No success state for a partial review, even a triage-only one.
- The local run store is not opened; the counts come from the verifier results of the attempt.
- Unverified Critical or Major findings are named, but they do not change the state.

## Follow-up (not in this task)

`libs/backend/review-github/src/lib/github-review-status.adapter.ts` compares the untruncated status
text with the latest public status before it retries an uncertain write, but GitHub stores only 140
characters. For a text longer than 140 characters the comparison never matches, so a retry can add a
duplicate status row. Compare against the text cut to 140 characters. Longer partial texts make this
more likely.

## Release note

The status texts and states come from the review host. The change takes effect only in an app release
that contains it.
