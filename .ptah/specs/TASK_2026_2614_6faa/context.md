# Apply host rules to subresource requests

## Context

The request guard of the agent browser applied the network address rules to page loads. This
task applies them also to the HTTP requests of page resources, frames, workers, shared workers
and popups that the guard receives, on the address that the host resolves to.

## Design

- Interception patterns: `file:*` and `*` at the Request stage, on the tab, on attached targets
  and on popups.
- Host lookups: a small helper process (Ptah's executable in Node mode, minimal environment)
  runs the system resolver, so a slow name does not delay other names or Ptah's own work.
  Without the helper, lookups run in Ptah's process with a small limit.
- Cache: one second per host, at most 256 names, shared lookups in progress. Only addresses
  are kept, so a changed `ptah.browser.allowLocalhost` value applies to the next request.
- A failed or timed-out lookup blocks the request.

## Pull request

- PR 2022 (`fix/browser-guard-requests`).
