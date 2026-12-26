# Context

- Release PR #1969, review thread on `redact-secrets.ts`: `secretKey` and `clientSecretKey` stay unredacted.
- Reproduced on `e4ca3afa7b`: `secretKey`, `clientSecretKey`, `jwtSecretKey` and `dbPass` keep a quoted value.
- Knowledge ingestion stores the text. An unchanged document keeps its stored row, so a later fix does not clean it. The fix must ship with the feature in v2.1.5.

## Change

Add the missing names to the shared name list. `pass` counts only after a service name, because `pass` alone is an ordinary word.

## Not covered

Values in wrappers, such as `Some("x")` or `os.getenv("X", "x")`.
