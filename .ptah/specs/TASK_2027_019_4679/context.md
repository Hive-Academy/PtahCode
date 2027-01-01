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
