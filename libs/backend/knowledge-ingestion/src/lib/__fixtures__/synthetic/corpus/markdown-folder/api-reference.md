---
title: Widget platform API reference
date: 2026-04-02
version: 2.1
origin: user-authored
---

# Widget platform API reference

## `POST /events`

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `subject` | string | yes | Grouping key. Blank is rejected. |
| `kind` | string | yes | One of `view`, `click`, `dwell`. |
| `at` | integer | yes | Epoch milliseconds. |
| `weight` | number | no | Defaults to `1`. Negative is rejected. |

Returns `202` with an ingest id. A duplicate ingest id is idempotent: the
second call returns the first result and records nothing.

## `GET /feed`

Query parameters: `subject`, `limit` (max 50), `cursor`.

Returns `200` with `entries` and `nextCursor`. `nextCursor` is absent on the
last page, never empty-string.

## Errors

`409` means the subject is being re-ranked; retry after the `Retry-After`
header. The platform never returns `409` twice for the same subject.
