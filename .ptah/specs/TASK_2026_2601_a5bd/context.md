# Bundle a dedicated runtime for script execution

Ship a pinned Node runtime (v26.15.1, SHA-256 checked) that only the execute_code
process uses. The host starts each candidate once with the flags of the process and uses
the first one that denies network access. If none does, it uses the first runtime that
supports the permission flag (the bundled one when it starts, else the host runtime) and logs
one warning. If no runtime supports the permission flag, the error of `execute_code` starts
with the note that the bundled runtime is missing or did not start. Windows (x64), macOS (arm64) and Linux (x64) packages carry the binary in
`sandbox-runtime/`. The VS Code extension has no bundled binary.

Follow-ups: check the pinned Node for security releases; move to the Electron runtime
when a stable Electron has Node 26.
