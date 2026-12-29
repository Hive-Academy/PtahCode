# Limit the content of error reports

## Goal

Error reports and traces of the desktop app carry only minimal technical data:
error type, a scrubbed message, stack frames with app-relative file names,
line and function, app version, platform and a short list of tags.

## Plan

1. Explicit allowlist of SDK integrations; no default integrations.
2. No server name, no trace headers to any host, `sendDefaultPii: false`.
3. A barrier in `beforeSend`, `beforeSendTransaction`, `beforeBreadcrumb` and
   the envelope hook that builds each outgoing item from an allowlist of
   fields and scrubs free text. A scrubber failure drops the item.
4. App spans stay only with allowlisted names and attributes.
5. Tests with the real SDK, a local HTTP server and a loopback ingest.

## Scope notes

- The user setting that turns reporting on or off is not in scope.
- The public API of `SentryService` stays the same.
